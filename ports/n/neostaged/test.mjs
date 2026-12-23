import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'neostaged';
const portPackage = '@ohos-npm-ports/neostaged';

const taskScript = [
  "const fs = require('node:fs');",
  "const mode = process.argv[2];",
  "const files = process.argv.slice(3);",
  "fs.appendFileSync('.neostaged-task-log', `${JSON.stringify({ mode, files })}\\n`);",
  "if (mode === 'fail') {",
  "  for (const file of files) fs.appendFileSync(file, 'modified-by-failing-task\\n');",
  "  process.stderr.write('intentional task failure\\n');",
  "  process.exit(3);",
  '}',
  'for (const file of files) {',
  "  if (mode === 'partial') {",
  "    const text = fs.readFileSync(file, 'utf8');",
  "    fs.writeFileSync(file, text.replace('alpha line 1', 'alpha processed'));",
  '  } else {',
  "    fs.appendFileSync(file, `processed:${mode}\\n`);",
  '  }',
  '}',
  '',
].join('\n');

const quoteArg = (value) =>
  process.platform === 'win32'
    ? `"${value.replaceAll('"', '\\"')}"`
    : `'${value.replaceAll("'", "'\\''")}'`;

const taskCommand = (mode) => `${quoteArg(process.execPath)} ${quoteArg('task.cjs')} ${mode} {files}`;

function createRepo(run, projectDir, name) {
  const repo = join(projectDir, '.port-tests', 'neostaged', name);
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  const git = (args, options = {}) => run('git', args, { cwd: repo, capture: true, ...options });
  git(['init', '-q']);
  git(['config', 'user.email', 'port-test@example.invalid']);
  git(['config', 'user.name', 'Port Test']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repo, 'task.cjs'), taskScript);
  return { repo, git };
}

function writeRepoFile(repo, path, content) {
  const fullPath = join(repo, ...path.split('/'));
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
}

function readRepoFile(repo, path) {
  return readFileSync(join(repo, ...path.split('/')), 'utf8');
}

function readTaskLog(repo) {
  const logPath = join(repo, '.neostaged-task-log');
  if (!existsSync(logPath)) return {};
  const byMode = {};
  for (const line of readFileSync(logPath, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    const files = byMode[entry.mode] ?? [];
    const entryFiles = Array.isArray(entry.files) ? entry.files : [entry.files];
    files.push(...entryFiles.map((file) => String(file).replaceAll('\\', '/')));
    byMode[entry.mode] = files;
  }
  for (const files of Object.values(byMode)) files.sort();
  return byMode;
}

export default async function test({ run, importPackage, requirePackage, projectDir, mode, version, revision, helper }) {
  const tools = await import(helper);
  const pkgRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const nativePath = join(pkgRoot, 'bin', 'neostaged.node');
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('bin/neostaged.node'),
      'published manifest must include the OpenHarmony addon');
    assert.ok(existsSync(nativePath), 'installed port package is missing bin/neostaged.node');
    const binary = readFileSync(nativePath);
    assert.ok(binary.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony addon must be an ELF file');
    assert.equal(binary[4], 2, 'OpenHarmony addon must be ELF64');
    assert.equal(binary[5], 1, 'OpenHarmony addon must be little-endian');
    assert.equal(binary.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
    if (process.platform === 'openharmony') {
      const addon = requirePackage(nativePath);
      assert.equal(typeof addon.run, 'function');
    }
  }

  const versionResult = tools.cli('neostaged', ['--version'], { cwd: projectDir });
  assert.equal(versionResult.stdout.trim(), pkg.version);
  const helpResult = tools.cli('neostaged', ['--help'], { cwd: projectDir });
  assert.match(helpResult.stdout, /Run commands against staged files/);
  assert.match(helpResult.stdout, /--list/);

  const configApi = await importPackage(`${upstream}/config`);
  assert.equal(typeof configApi.defineConfig, 'function');
  const declaredConfig = { tasks: { '*.txt': 'true' } };
  assert.equal(configApi.defineConfig(declaredConfig), declaredConfig);

  const main = createRepo(run, projectDir, 'main');
  writeRepoFile(main.repo, 'base.txt', 'base\n');
  main.git(['add', 'base.txt']);
  main.git(['commit', '-q', '-m', 'initial']);
  writeRepoFile(main.repo, '.neostaged.json', `${JSON.stringify({
    // The Windows build passes config-relative paths with native separators,
    // so use a separator-agnostic pattern for the nested ignored file.
    ignores: ['ignored.txt', '**skip.txt'],
    tasks: {
      '**/*.txt': taskCommand('txt'),
      '*.js': taskCommand('js'),
    },
  }, null, 2)}\n`);
  const mainFiles = {
    'alpha.txt': 'alpha\n',
    'nested/gamma.txt': 'gamma\n',
    'beta.js': 'const value = 1;\n',
    'ignored.txt': 'ignored\n',
    'nested/skip.txt': 'skip\n',
  };
  for (const [file, content] of Object.entries(mainFiles)) writeRepoFile(main.repo, file, content);
  main.git(['add', '--', ...Object.keys(mainFiles)]);

  const listResult = tools.cli('neostaged', ['--cwd', main.repo, '--list'], { cwd: projectDir });
  const listed = listResult.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).sort();
  assert.deepEqual(listed, Object.keys(mainFiles).sort());

  let taskResults = {
    tasks: 'skipped-upstream-windows-launcher',
    ignoredFilesPreserved: 'skipped-upstream-windows-launcher',
    restaged: 'skipped-upstream-windows-launcher',
    partialStaging: 'skipped-upstream-windows-launcher',
    failureRollback: 'skipped-upstream-windows-launcher',
    backupCleaned: 'skipped-upstream-windows-launcher',
  };
  // Upstream 0.3.2's Windows native launcher gives children an empty environment
  // and emits escaped quotes literally. Node tasks abort during crypto initialization
  // and file arguments are unusable. Keep CLI and native loading checks on Windows,
  // and exercise the task lifecycle on platforms whose launchers support it.
  if (process.platform !== 'win32') {
    const mainRun = tools.cli('neostaged', ['--cwd', main.repo], { cwd: projectDir });
    assert.match(mainRun.output, /done in/);
    assert.match(mainRun.output, /staged/);
    const log = readTaskLog(main.repo);
    assert.deepEqual(log, {
      txt: ['alpha.txt', 'nested/gamma.txt'],
      js: ['beta.js'],
    });
    assert.equal(readRepoFile(main.repo, 'alpha.txt'), 'alpha\nprocessed:txt\n');
    assert.equal(readRepoFile(main.repo, 'nested/gamma.txt'), 'gamma\nprocessed:txt\n');
    assert.equal(readRepoFile(main.repo, 'beta.js'), 'const value = 1;\nprocessed:js\n');
    assert.equal(readRepoFile(main.repo, 'ignored.txt'), 'ignored\n');
    assert.equal(readRepoFile(main.repo, 'nested/skip.txt'), 'skip\n');
    assert.equal(main.git(['show', ':alpha.txt']).stdout, 'alpha\nprocessed:txt\n');
    assert.equal(main.git(['show', ':beta.js']).stdout, 'const value = 1;\nprocessed:js\n');
    assert.equal(main.git(['show', ':ignored.txt']).stdout, 'ignored\n');
    assert.equal(main.git(['for-each-ref', 'refs/neostaged/backup']).stdout.trim(), '');

    const partial = createRepo(run, projectDir, 'partial');
    writeRepoFile(partial.repo, 'alpha.txt', 'alpha line 1\n');
    partial.git(['add', 'alpha.txt']);
    partial.git(['commit', '-q', '-m', 'initial']);
    writeRepoFile(partial.repo, '.neostaged.json', `${JSON.stringify({
      tasks: {
        '**/*.txt': taskCommand('partial'),
      },
    }, null, 2)}\n`);
    writeRepoFile(partial.repo, 'alpha.txt', 'alpha line 1\nalpha staged\n');
    partial.git(['add', 'alpha.txt']);
    writeRepoFile(partial.repo, 'alpha.txt', 'alpha line 1\nalpha staged\nalpha unstaged\n');
    const partialRun = tools.cli('neostaged', ['--cwd', partial.repo], { cwd: projectDir });
    assert.match(partialRun.output, /unstaged restored/);
    assert.equal(partial.git(['show', ':alpha.txt']).stdout, 'alpha processed\nalpha staged\n');
    assert.equal(readRepoFile(partial.repo, 'alpha.txt'), 'alpha processed\nalpha staged\nalpha unstaged\n');
    assert.equal(partial.git(['for-each-ref', 'refs/neostaged/backup']).stdout.trim(), '');

    const failing = createRepo(run, projectDir, 'failing');
    writeRepoFile(failing.repo, 'base.txt', 'base\n');
    failing.git(['add', 'base.txt']);
    failing.git(['commit', '-q', '-m', 'initial']);
    writeRepoFile(failing.repo, '.neostaged.json', `${JSON.stringify({
      tasks: {
        '*.txt': taskCommand('fail'),
      },
    }, null, 2)}\n`);
    writeRepoFile(failing.repo, 'bad.txt', 'bad original\n');
    failing.git(['add', '--', 'bad.txt']);
    const failRun = tools.cli('neostaged', ['--cwd', failing.repo], { cwd: projectDir, codes: [1] });
    assert.match(failRun.output, /intentional task failure/);
    assert.match(failRun.output, /Aborting commit\./);
    assert.equal(readRepoFile(failing.repo, 'bad.txt'), 'bad original\n');
    assert.equal(failing.git(['show', ':bad.txt']).stdout, 'bad original\n');
    assert.equal(failing.git(['for-each-ref', 'refs/neostaged/backup']).stdout.trim(), '');
    assert.deepEqual(
      failing.git(['diff', '--cached', '--name-only']).stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      ['bad.txt'],
    );
    taskResults = {
      tasks: log,
      ignoredFilesPreserved: true,
      restaged: true,
      partialStaging: true,
      failureRollback: true,
      backupCleaned: true,
    };
  }

  return {
    result: {
      cliVersion: true,
      help: true,
      configExport: true,
      stagedList: listed,
      ...taskResults,
    },
    assets: [],
  };
}
