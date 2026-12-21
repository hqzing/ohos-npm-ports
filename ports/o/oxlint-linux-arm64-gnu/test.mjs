// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a glibc linux-arm64 N-API addon and marks the package linux/glibc-only; this port replaces it with a source-built OpenHarmony arm64 addon, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@oxlint/linux-arm64-gnu';
const portPackage = '@ohos-npm-ports/oxlint-linux-arm64-gnu';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const legacyBinary = 'oxlint.linux-arm64-gnu.node';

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
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

function runLint(run, packageRoot, workDir, files, args) {
  const script = [
    "const addon = require(process.argv[2]);",
    'const args = process.argv.slice(3);',
    '(async () => {',
    '  const init = async () => undefined;',
    '  const noop = () => undefined;',
    '  const unexpected = async () => { throw new Error("unexpected JS plugin callback"); };',
    '  const result = await addon.lint(args, unexpected, noop, noop, init, noop, unexpected);',
    '  console.error(`OXLINT_LINT_RESULT=${result}`);',
    '})().catch((error) => { console.error(error); process.exit(1); });',
  ].join('\n');
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(workDir, name), content);
  }
  writeFileSync(join(workDir, 'run-lint.cjs'), `${script}\n`);
  const result = run(process.execPath, [join(workDir, 'run-lint.cjs'), packageRoot, ...args], {
    cwd: workDir,
    capture: true,
    timeout: 120000,
  });
  const marker = /OXLINT_LINT_RESULT=(true|false)/.exec(result.stderr);
  assert.ok(marker, `missing lint result marker in stderr: ${result.stderr}`);
  return { lintResult: marker[1] === 'true', output: `${result.stdout}\n${result.stderr}` };
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  const binaryPath = join(packageRoot, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.libc, undefined, 'glibc constraint must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(existsSync(join(packageRoot, legacyBinary)), false, 'glibc binary must not be packaged');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  for (const name of ['getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported']) {
    assert.equal(typeof addon[name], 'function', `missing native export ${name}`);
  }
  assert.equal(typeof addon.Severity, 'object');
  assert.equal(addon.Severity.Error, 'Error');
  assert.equal(addon.Severity.Warning, 'Warning');
  assert.equal(addon.Severity.Advice, 'Advice');
  assert.equal(addon.rawTransferSupported(), true);
  const bufferOffset = addon.getBufferOffset(new Uint8Array(64));
  assert.ok(Number.isInteger(bufferOffset) && bufferOffset >= 0 && bufferOffset < 2 ** 32);

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loadedBindings.includes(realpathSync(binaryPath)),
      `OpenHarmony binding was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'oxlint-port-'));
  try {
    const bad = runLint(
      run,
      packageRoot,
      workDir,
      { 'bad.js': 'debugger;\nexport const value = 1;\n' },
      ['-D', 'no-debugger', 'bad.js'],
    );
    assert.equal(bad.lintResult, false, 'debugger statement must fail linting');
    assert.match(bad.output, /no-debugger/);

    const good = runLint(
      run,
      packageRoot,
      workDir,
      { 'good.js': 'export const value = 1;\n' },
      ['-D', 'no-debugger', 'good.js'],
    );
    assert.equal(good.lintResult, true, 'clean file must pass linting');
    assert.doesNotMatch(good.output, /no-debugger/);

    const typed = runLint(
      run,
      packageRoot,
      workDir,
      { 'types.ts': 'const value: number = 1;\ndebugger;\n' },
      ['-D', 'no-debugger', 'types.ts'],
    );
    assert.equal(typed.lintResult, false, 'TypeScript debugger statement must fail linting');
    assert.match(typed.output, /no-debugger/);

    const configured = runLint(
      run,
      packageRoot,
      workDir,
      {
        'oxlintrc.json': `${JSON.stringify({ rules: { 'no-debugger': 'error' } })}\n`,
        'configured.js': 'debugger;\n',
      },
      ['-c', 'oxlintrc.json', 'configured.js'],
    );
    assert.equal(configured.lintResult, false, 'JSON config rule must fail linting');
    assert.match(configured.output, /no-debugger/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        binding: nativeBinary,
        nativeExports: ['Severity', 'getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported'],
        rawTransferSupported: true,
        lint: {
          javascriptError: bad.lintResult === false,
          javascriptClean: good.lintResult === true,
          typescriptError: typed.lintResult === false,
          jsonConfigError: configured.lintResult === false,
        },
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
