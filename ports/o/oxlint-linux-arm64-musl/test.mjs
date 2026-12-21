// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes this package only as a Linux arm64 musl N-API prebuild; this port retargets it to OpenHarmony arm64, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
import { dirname, join, resolve } from 'node:path';

const upstream = '@oxlint/linux-arm64-musl';
const portPackage = '@ohos-npm-ports/oxlint-linux-arm64-musl';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const legacyBinary = 'oxlint.linux-arm64-musl.node';
const expectedExports = ['Severity', 'getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported'];

function assertAarch64Elf(bytes, name) {
  assert.ok(bytes.length > 20, `${name} is too small to be an ELF file`);
  const header = bytes.subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${name} is not ELF`);
  assert.equal(header[4], 2, `${name} is not 64-bit ELF`);
  assert.equal(header[5], 1, `${name} is not little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${name} does not target AArch64`);
  assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')), `${name} is missing its N-API entry point`);
  assert.ok(bytes.includes(Buffer.from('libc.so\0')), `${name} does not link against the OpenHarmony libc.so SONAME`);
  assert.ok(!bytes.includes(Buffer.from('libc.so.6\0')), `${name} must not depend on glibc`);
  assert.ok(!bytes.includes(Buffer.from('ld-linux-aarch64.so.1\0')), `${name} must not use the glibc dynamic loader`);
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
  run,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const binaryName = mode === 'overrides' ? nativeBinary : legacyBinary;
  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(Object.hasOwn(pkg, 'libc'), false, 'OpenHarmony packages must not retain a Musl libc restriction');
    assert.ok(Array.isArray(pkg.files), 'published manifest must declare files');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include LICENSE');
    assert.equal(pkg.scripts, undefined, 'published package must not run install scripts');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'legacy Linux binding must not be published');
  }

  const binaryPath = join(packageDir, binaryName);
  assert.ok(existsSync(binaryPath), `installed package is missing ${binaryName}`);
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'native binding must be a regular file');
  assert.ok(stat.size > 0, 'native binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'native binding must not be executable');
  const header = Buffer.alloc(20);
  const descriptor = openSync(binaryPath, 'r');
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  const bytes = readFileSync(binaryPath);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2);
  assert.equal(header[5], 1);
  assert.equal(header.readUInt16LE(18), 183);
  assert.deepEqual([...header], [...bytes.subarray(0, 20)]);
  assertAarch64Elf(bytes, binaryName);

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), expectedExports);
  assert.equal(typeof addon.lint, 'function');
  assert.equal(typeof addon.parseRawSync, 'function');
  assert.equal(typeof addon.getBufferOffset, 'function');
  assert.equal(typeof addon.rawTransferSupported, 'function');
  assert.equal(typeof addon.rawTransferSupported(), 'boolean');
  assert.match(Function.prototype.toString.call(addon.lint), /\[native code\]/);

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => resolve(file) === resolve(binaryPath)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      shared.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not mapped: ${shared.join(', ')}`,
    );
  }

  const runNativeLint = (args, cwd) => {
    const script = `
const { createRequire } = require('node:module');
const requireFromProject = createRequire(${JSON.stringify(join(projectDir, 'package.json'))});
const binding = requireFromProject(${JSON.stringify(upstream)});
const noop = () => {};
const createWorkspace = async () => {};
const setupRuleConfigs = () => null;
Promise.resolve(binding.lint(${JSON.stringify(args)}, noop, setupRuleConfigs, noop, createWorkspace, noop, noop))
  .then((value) => {
    process.stdout.write('\\nOXLINT_PORT_RETURN=' + JSON.stringify(value) + '\\n');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
`;
    const result = run(process.execPath, ['-e', script], { cwd, capture: true, timeout: 60000 });
    const marker = '\nOXLINT_PORT_RETURN=';
    const index = result.stdout.lastIndexOf(marker);
    assert.ok(index >= 0, `missing native lint result marker: ${result.stdout}`);
    const output = result.stdout.slice(0, index).trim();
    const value = JSON.parse(result.stdout.slice(index + marker.length).trim());
    return { value, output };
  };

  const versionRun = runNativeLint(['--version'], projectDir);
  assert.equal(versionRun.value, true);
  assert.match(versionRun.output, new RegExp(`Version: ${version.replaceAll('.', '\\.')}`));

  const fixtureDir = mkdtempSync(join(tmpdir(), 'oxlint-port-'));
  let lintSummary;
  try {
    writeFileSync(join(fixtureDir, 'bad.js'), 'const unused = 1;\ndebugger;\n');
    const bad = runNativeLint(['-D', 'no-debugger', '-f', 'json', 'bad.js'], fixtureDir);
    assert.equal(bad.value, false, 'linting a file with a denied rule must report failure');
    const badReport = JSON.parse(bad.output);
    assert.equal(badReport.number_of_files, 1);
    assert.ok(badReport.number_of_rules > 0);
    const debuggerDiagnostic = badReport.diagnostics.find((diagnostic) => diagnostic.code === 'eslint(no-debugger)');
    assert.ok(debuggerDiagnostic, 'native linter did not report no-debugger');
    assert.equal(debuggerDiagnostic.severity, 'error');
    assert.equal(debuggerDiagnostic.filename, 'bad.js');
    assert.ok(Array.isArray(debuggerDiagnostic.labels) && debuggerDiagnostic.labels.length > 0);
    assert.equal(debuggerDiagnostic.labels[0].span.line, 2);

    writeFileSync(join(fixtureDir, 'good.js'), 'export function add(a, b) {\n  return a + b;\n}\n');
    const good = runNativeLint(['-f', 'json', 'good.js'], fixtureDir);
    assert.equal(good.value, true, 'linting a clean file must succeed');
    const goodReport = JSON.parse(good.output);
    assert.equal(goodReport.number_of_files, 1);
    assert.deepEqual(goodReport.diagnostics, []);
    lintSummary = {
      filesLinted: badReport.number_of_files + goodReport.number_of_files,
      rules: badReport.number_of_rules,
      diagnostics: badReport.diagnostics.length,
    };
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: expectedExports.length,
      rawTransferSupported: addon.rawTransferSupported(),
      versionOutput: true,
      lint: lintSummary,
    },
    assets: [],
  };
}
