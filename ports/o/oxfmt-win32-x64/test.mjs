// @test-platforms: openharmony
// @test-platform-reason: Upstream @oxfmt/win32-x64 ships a Windows x64 N-API binary and marks the package win32/x64; this port replaces it with a source-built OpenHarmony arm64 N-API binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@oxfmt/win32-x64';
const portPackage = '@ohos-npm-ports/oxfmt-win32-x64';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.win32-x64.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  const bytes = readFileSync(binaryPath);
  assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')), 'binding must register as a Node-API module');
}

function parseCliResult(stdout) {
  const match = /OXFMT_RESULT:([^\r\n]*)/.exec(stdout);
  assert.ok(match, `CLI result marker missing from stdout: ${stdout}`);
  return JSON.parse(match[1]);
}

function runCliChild({ run, packageRoot, args, cwd }) {
  const script = [
    'const api = require(process.env.OXFMT_PACKAGE_DIR);',
    'const init = async () => [];',
    'const embedded = async (options, parserName, code) => code;',
    'const file = async (options, parserName, fileName, code) => code;',
    'const tailwind = async (filepath, options, classes) => classes;',
    '(async () => {',
    '  const result = await api.runCli(JSON.parse(process.env.OXFMT_CLI_ARGS), init, embedded, file, tailwind);',
    "  console.log(`OXFMT_RESULT:${JSON.stringify(result)}`);",
    '})().catch((error) => { console.error(error); process.exit(1); });',
  ].join('\n');
  return run(process.execPath, ['-e', script], {
    cwd,
    capture: true,
    timeout: 60000,
    env: {
      OXFMT_PACKAGE_DIR: packageRoot,
      OXFMT_CLI_ARGS: JSON.stringify(args),
    },
  });
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.type, 'commonjs');
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.author, 'Boshen and oxc contributors');
    assert.equal(pkg.homepage, 'https://oxc.rs/docs/guide/usage/formatter');
    assert.equal(pkg.bugs, 'https://github.com/oxc-project/oxc/issues');
    assert.equal(pkg.libc, undefined);
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!pkg.files.includes(legacyBinary), 'Windows x64 binding must not be published');
    assert.equal(existsSync(join(packageRoot, legacyBinary)), false, 'Windows x64 binding must not be installed');
    assert.deepEqual(readdirSync(packageRoot).sort(), ['LICENSE', 'package.json', nativeBinary].sort());
    assertAarch64Elf(join(packageRoot, nativeBinary));
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.format, 'function');
  assert.equal(typeof api.runCli, 'function');
  assert.equal(typeof api.Severity, 'object');

  if (mode === 'overrides') {
    const binaryPath = join(packageRoot, nativeBinary);
    const loaded = (process.report.getReport().sharedObjects ?? []).map((file) => {
      try {
        return realpathSync(file);
      } catch {
        return file;
      }
    });
    assert.ok(loaded.includes(realpathSync(binaryPath)), `OpenHarmony binding was not loaded: ${loaded.join(', ')}`);
  }

  const calls = { init: [], embedded: [], file: [], tailwind: [] };
  const init = async (numThreads) => {
    calls.init.push(numThreads);
    return [];
  };
  const embedded = async (options, parserName, code) => {
    calls.embedded.push({ parserName, code });
    return 'a {\n  color: red;\n}';
  };
  const formatFile = async (options, parserName, fileName, code) => {
    calls.file.push({ parserName, fileName, code });
    if (parserName === 'json') return `${JSON.stringify(JSON.parse(code))}\n`;
    if (parserName === 'json-stringify') return `${JSON.stringify(JSON.parse(code), null, 2)}\n`;
    if (parserName === 'vue') return `<formatted-vue>${fileName}</formatted-vue>\n`;
    throw new Error(`Unexpected file parser: ${parserName}`);
  };
  const tailwind = async (filepath, options, classes) => {
    calls.tailwind.push({ filepath, classes: [...classes] });
    return [...classes].reverse();
  };

  const typescript = await api.format('a.ts', 'const x:number=42', {}, init, embedded, formatFile, tailwind);
  assert.equal(typescript.code, 'const x: number = 42;\n');
  assert.deepEqual(typescript.errors, []);

  const options = await api.format('a.ts', "const x={'y':1}", {
    quoteProps: 'as-needed',
    printWidth: 120,
    semi: false,
    experimentalSortPackageJson: false,
    experimentalSortImports: { partitionByComment: false },
  }, init, embedded, formatFile, tailwind);
  assert.equal(options.code, 'const x = { y: 1 }\n');
  assert.deepEqual(options.errors, []);

  const toml = await api.format('a.toml', 'key    =    "value"\n', {}, init, embedded, formatFile, tailwind);
  assert.equal(toml.code, 'key = "value"\n');
  assert.deepEqual(toml.errors, []);

  const jsx = await api.format('a.jsx', 'const el=<div><span>hi</span></div>', {}, init, embedded, formatFile, tailwind);
  assert.equal(jsx.code, 'const el = (\n  <div>\n    <span>hi</span>\n  </div>\n);\n');
  assert.deepEqual(jsx.errors, []);

  const sortedImports = await api.format('a.ts', 'import { foo } from "./foo";\nimport { util } from "~/utils/util";\nimport { store } from "~/stores/store";\n', {
    experimentalSortImports: {
      customGroups: [
        { elementNamePattern: ['~/stores/'], groupName: 'stores' },
        { elementNamePattern: ['~/utils/'], groupName: 'utils' },
      ],
      groups: ['stores', 'utils', 'sibling'],
    },
  }, init, embedded, formatFile, tailwind);
  assert.equal(sortedImports.code, 'import { store } from "~/stores/store";\n\nimport { util } from "~/utils/util";\n\nimport { foo } from "./foo";\n');
  assert.deepEqual(sortedImports.errors, []);

  const json = await api.format('a.json', '{"key":           "value"}', {}, init, embedded, formatFile, tailwind);
  assert.equal(json.code, '{"key":"value"}\n');
  assert.deepEqual(json.errors, []);
  assert.deepEqual(calls.file.at(-1), { parserName: 'json', fileName: 'a.json', code: '{"key":           "value"}' });

  const packageJson = await api.format('package.json', '{"version":"1.0.0","name":"my-package"}', {}, init, embedded, formatFile, tailwind);
  assert.equal(packageJson.code, '{\n  "name": "my-package",\n  "version": "1.0.0"\n}\n');
  assert.deepEqual(packageJson.errors, []);
  assert.equal(calls.file.at(-1).parserName, 'json-stringify');
  assert.equal(calls.file.at(-1).fileName, 'package.json');
  assert.equal(calls.file.at(-1).code, '{"name":"my-package","version":"1.0.0"}');

  const unsortedPackageJson = await api.format('package.json', '{"version":"1.0.0","name":"my-package"}', {
    experimentalSortPackageJson: false,
  }, init, embedded, formatFile, tailwind);
  assert.equal(unsortedPackageJson.code, '{\n  "version": "1.0.0",\n  "name": "my-package"\n}\n');
  assert.deepEqual(unsortedPackageJson.errors, []);
  assert.equal(calls.file.at(-1).code, '{"version":"1.0.0","name":"my-package"}');

  const vue = await api.format('Component.vue', '<template><div>Vue</div></template>', {}, init, embedded, formatFile, tailwind);
  assert.equal(vue.code, '<formatted-vue>Component.vue</formatted-vue>\n');
  assert.deepEqual(vue.errors, []);
  assert.deepEqual(calls.file.at(-1), { parserName: 'vue', fileName: 'Component.vue', code: '<template><div>Vue</div></template>' });

  const embeddedCss = await api.format('a.js', 'const s = css`a { color: red; }`;\n', {}, init, embedded, formatFile, tailwind);
  assert.equal(embeddedCss.code, 'const s = css`\n  a {\n    color: red;\n  }\n`;\n');
  assert.deepEqual(embeddedCss.errors, []);
  assert.deepEqual(calls.embedded, [{ parserName: 'css', code: 'a { color: red; }' }]);

  const tailwindResult = await api.format('a.jsx', 'export const x = <div className="b a" />;\n', {
    experimentalTailwindcss: {},
  }, init, embedded, formatFile, tailwind);
  assert.equal(tailwindResult.code, 'export const x = <div className="b a" />;\n');
  assert.deepEqual(tailwindResult.errors, []);
  assert.deepEqual(calls.tailwind, [{ filepath: 'a.jsx', classes: ['b a'] }]);

  const parseError = await api.format('a.ts', 'const = ;', {}, init, embedded, formatFile, tailwind);
  assert.equal(parseError.code, 'const = ;');
  assert.equal(parseError.errors.length, 1);
  assert.equal(parseError.errors[0].severity, 'Error');
  assert.equal(parseError.errors[0].message, 'Unexpected token');
  assert.deepEqual(parseError.errors[0].labels, [{ message: null, start: 6, end: 7 }]);
  assert.match(parseError.errors[0].codeframe, /a\.ts/);

  const optionError = await api.format('a.ts', 'const x=1', { semi: 'invalid' }, init, embedded, formatFile, tailwind);
  assert.equal(optionError.code, 'const x=1');
  assert.equal(optionError.errors.length, 1);
  assert.match(optionError.errors[0].message, /Failed to parse configuration/);

  assert.ok(calls.init.length > 0, 'init callback must be invoked');
  assert.ok(calls.init.every((threads) => threads === 1), `init callback threads must be 1: ${calls.init.join(', ')}`);

  const concurrent = await Promise.all(
    Array.from({ length: 4 }, (_, index) => api.format(
      `concurrent-${index}.ts`,
      `const value${index}=${index}`,
      { semi: index % 2 === 0 },
      init,
      embedded,
      formatFile,
      tailwind,
    )),
  );
  assert.deepEqual(concurrent.map((result) => result.code), [
    'const value0 = 0;\n',
    'const value1 = 1\n',
    'const value2 = 2;\n',
    'const value3 = 3\n',
  ]);
  for (const result of concurrent) assert.deepEqual(result.errors, []);

  const workDir = mkdtempSync(join(tmpdir(), 'oxfmt-port-'));
  try {
    writeFileSync(join(workDir, 'formatted.ts'), 'const value: number = 1;\n');
    writeFileSync(join(workDir, 'unformatted.ts'), 'const value:number=1\n');

    const versionRun = runCliChild({
      run,
      packageRoot,
      cwd: workDir,
      args: ['--version'],
    });
    assert.equal(versionRun.code, 0);
    assert.match(versionRun.stdout, new RegExp(`Version: ${version.replaceAll('.', '\\.')}`));
    assert.deepEqual(parseCliResult(versionRun.stdout), ['cli', 0]);

    const checkRun = runCliChild({
      run,
      packageRoot,
      cwd: workDir,
      args: ['--check', 'formatted.ts'],
    });
    assert.equal(checkRun.code, 0);
    assert.match(checkRun.stdout, /Checking formatting/);
    assert.match(checkRun.stdout, /All matched files use the correct format\./);
    assert.deepEqual(parseCliResult(checkRun.stdout), ['cli', 0]);

    const differentRun = runCliChild({
      run,
      packageRoot,
      cwd: workDir,
      args: ['--list-different', 'unformatted.ts'],
    });
    assert.equal(differentRun.code, 0);
    assert.match(differentRun.stdout, /unformatted\.ts/);
    assert.deepEqual(parseCliResult(differentRun.stdout), ['cli', 1]);
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      exports: ['format', 'runCli'],
      typescript: true,
      options: true,
      toml: true,
      jsx: true,
      sortImports: true,
      jsonCallback: true,
      packageJsonSort: true,
      vueCallback: true,
      embeddedCallback: true,
      tailwindCallback: true,
      diagnostics: true,
      concurrent: true,
      cliCheck: true,
      cliListDifferent: true,
    },
    assets: [],
  };
}
