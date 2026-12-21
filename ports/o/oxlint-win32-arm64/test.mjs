// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a Windows arm64 N-API binary and marks the package win32-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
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

const upstream = '@oxlint/win32-arm64';
const portPackage = '@ohos-npm-ports/oxlint-win32-arm64';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const legacyBinary = 'oxlint.win32-arm64.node';
const expectedExports = ['Severity', 'getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported'];
const resultMarker = '__OXLINT_PORT_RESULT__';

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

function runLint({ run, packageRoot, workDir, args }) {
  const script = [
    `const addon = require(process.env.OXLINT_PACKAGE_ROOT);`,
    `const args = JSON.parse(process.env.OXLINT_ARGS);`,
    `(async () => {`,
    `  const ok = await addon.lint(`,
    `    args,`,
    `    async () => { throw new Error('unexpected plugin load'); },`,
    `    () => null,`,
    `    () => null,`,
    `    async () => {},`,
    `    () => {},`,
    `    async () => '',`,
    `  );`,
    `  process.stdout.write('\\n' + process.env.OXLINT_MARKER + JSON.stringify({ ok }) + '\\n');`,
    `})().catch((error) => { console.error(error); process.exit(1); });`,
  ].join('\n');
  const child = run(process.execPath, ['-e', script], {
    cwd: workDir,
    capture: true,
    timeout: 60000,
    env: {
      OXLINT_PACKAGE_ROOT: packageRoot,
      OXLINT_ARGS: JSON.stringify(args),
      OXLINT_MARKER: resultMarker,
    },
  });
  const index = child.stdout.lastIndexOf(resultMarker);
  assert.ok(index >= 0, `lint result marker is missing from stdout: ${child.stdout}\n${child.stderr}`);
  const markerLine = child.stdout.slice(index).split('\n')[0];
  const output = child.stdout.slice(0, index).trim();
  return { result: JSON.parse(markerLine.slice(resultMarker.length)), output, stderr: child.stderr };
}

export default async function test({ projectDir, requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const binaryPath = join(packageRoot, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.type, 'commonjs');
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.libc, undefined);
    assert.equal(pkg.license, 'MIT');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include the license');
    assert.ok(!pkg.files.includes(legacyBinary), 'Windows binary must not be published');
    assert.equal(existsSync(join(packageRoot, legacyBinary)), false, 'Windows binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), expectedExports);
  assert.equal(typeof addon.lint, 'function');
  assert.equal(typeof addon.parseRawSync, 'function');
  assert.equal(typeof addon.getBufferOffset, 'function');
  assert.equal(typeof addon.rawTransferSupported, 'function');
  assert.equal(addon.rawTransferSupported(), true);
  assert.equal(addon.Severity.Error, 'Error');
  assert.equal(addon.Severity.Warning, 'Warning');
  assert.equal(addon.Severity.Advice, 'Advice');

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
    const badFile = join(workDir, 'bad.js');
    const goodFile = join(workDir, 'good.js');
    writeFileSync(badFile, 'debugger;\n');
    writeFileSync(goodFile, 'const value = 1;\nconsole.log(value);\n');

    const bad = runLint({
      run,
      packageRoot,
      workDir,
      args: ['--format', 'json', '--deny', 'no-debugger', '--disable-nested-config', '--threads', '1', badFile],
    });
    assert.equal(bad.result.ok, false, 'denied lint diagnostic must report failure');
    const badReport = JSON.parse(bad.output);
    assert.ok(Array.isArray(badReport.diagnostics) && badReport.diagnostics.length > 0, 'no diagnostic was reported');
    assert.ok(bad.output.includes('no-debugger'), `no-debugger diagnostic is missing: ${bad.output}`);
    assert.equal(badReport.number_of_files, 1);

    const good = runLint({
      run,
      packageRoot,
      workDir,
      args: ['--format', 'json', '--disable-nested-config', '--threads', '1', goodFile],
    });
    assert.equal(good.result.ok, true, 'clean file must lint successfully');
    const goodReport = JSON.parse(good.output);
    assert.deepEqual(goodReport.diagnostics, []);
    assert.equal(goodReport.number_of_files, 1);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        openharmony: true,
        exports: expectedExports.length,
        rawTransfer: true,
        lintDiagnostic: true,
        lintClean: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
