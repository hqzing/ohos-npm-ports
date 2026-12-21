// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a macOS arm64 N-API binding and marks the package darwin-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@oxlint/darwin-arm64';
const portPackage = '@ohos-npm-ports/oxlint-darwin-arm64';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const legacyBinary = 'oxlint.darwin-arm64.node';
const expectedExports = ['Severity', 'getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported'];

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

const lintRunner = `
const addon = require(process.env.OXLINT_PACKAGE_DIR);
const args = JSON.parse(process.env.OXLINT_ARGS);
const asyncNoop = async () => undefined;
(async () => {
  const success = await addon.lint(
    args,
    async () => '{}',
    () => null,
    () => null,
    asyncNoop,
    () => undefined,
    async () => '{}',
  );
  console.log('__PORT_LINT_RESULT__' + JSON.stringify({ success }));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;
const marker = '__PORT_LINT_RESULT__';

function runLint(run, packageDir, cwd, args) {
  const child = run(process.execPath, ['-e', lintRunner], {
    cwd,
    capture: true,
    timeout: 60000,
    env: {
      OXLINT_PACKAGE_DIR: packageDir,
      OXLINT_ARGS: JSON.stringify(args),
    },
  });
  const index = child.stdout.indexOf(marker);
  assert.notEqual(index, -1, `lint result marker is missing:\n${child.stdout}\n${child.stderr}`);
  const output = JSON.parse(child.stdout.slice(0, index).trim());
  const summary = JSON.parse(child.stdout.slice(index + marker.length).split('\n')[0]);
  return { success: summary.success, output };
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.license, 'MIT');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'macOS binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), expectedExports);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }
  assert.equal(addon.rawTransferSupported(), true);
  assert.equal(addon.Severity.Error, 'Error');
  assert.equal(addon.Severity.Warning, 'Warning');
  assert.equal(addon.Severity.Advice, 'Advice');
  const alignmentOffset = addon.getBufferOffset(new Uint8Array(64));
  assert.ok(Number.isInteger(alignmentOffset) && alignmentOffset >= 0);

  const project = mkdtempSync(join(tmpdir(), 'oxlint-darwin-arm64-port-'));
  try {
    writeFileSync(join(project, 'good.mjs'), 'const value = 1;\nexport { value };\n');
    writeFileSync(join(project, 'bad.js'), 'debugger;\n');
    writeFileSync(join(project, 'new-wrapper.mjs'), "const value = new String('hello');\nexport { value };\n");

    const clean = runLint(run, packageDir, project, [
      '--threads', '1', '--format', 'json', '-D', 'no-debugger', 'good.mjs',
    ]);
    assert.equal(clean.success, true);
    assert.equal(clean.output.number_of_files, 1);
    assert.deepEqual(clean.output.diagnostics, []);

    const denied = runLint(run, packageDir, project, [
      '--threads', '1', '--format', 'json', '-D', 'no-debugger', 'bad.js',
    ]);
    assert.equal(denied.success, false);
    const deniedDiagnostics = denied.output.diagnostics;
    assert.equal(deniedDiagnostics.length, 1);
    assert.match(deniedDiagnostics[0].message, /debugger/i);
    assert.equal(deniedDiagnostics[0].severity, 'error');

    const fixed = runLint(run, packageDir, project, [
      '--threads', '1', '--format', 'json', '-D', 'no-new-wrappers', '--fix', 'new-wrapper.mjs',
    ]);
    assert.equal(fixed.success, true);
    assert.deepEqual(fixed.output.diagnostics, []);
    assert.equal(
      readFileSync(join(project, 'new-wrapper.mjs'), 'utf8'),
      "const value = 'hello';\nexport { value };\n",
    );

    writeFileSync(
      join(project, '.oxlintrc.json'),
      JSON.stringify({ categories: { correctness: 'off' }, rules: { 'no-debugger': 'error' } }),
    );
    const configured = runLint(run, packageDir, project, [
      '--threads', '1', '--format', 'json', '--config', '.oxlintrc.json', 'bad.js',
    ]);
    assert.equal(configured.success, false);
    const configuredDiagnostics = configured.output.diagnostics;
    assert.equal(configuredDiagnostics.length, 1);
    assert.match(configuredDiagnostics[0].message, /debugger/i);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: nativeBinary,
      exports: expectedExports.length,
      rawTransfer: true,
      diagnostics: true,
      config: true,
      fix: true,
    },
    assets: [],
  };
}
