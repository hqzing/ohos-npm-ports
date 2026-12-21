// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes only a macOS x64 N-API addon and marks the package darwin/x64; this port replaces it with a source-built OpenHarmony arm64 addon, so functional verification targets OpenHarmony while desktop installs keep upstream.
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

const upstream = '@oxlint/darwin-x64';
const portPackage = '@ohos-npm-ports/oxlint-darwin-x64';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const legacyBinary = 'oxlint.darwin-x64.node';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  const bytes = readFileSync(file);
  assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')), 'N-API registration symbol is missing');
}

function runNativeLint({ run, packageDir, fixtureDir, files }) {
  const childScript = `
const fileList = process.argv[1];
const api = require(process.env.OXLINT_PACKAGE_DIR);
const args = [
  '--format',
  'json',
  '--disable-nested-config',
  '--threads',
  '1',
  ...JSON.parse(fileList),
];
api.lint(
  args,
  async () => JSON.stringify({ Failure: 'JS plugins are not needed for this smoke test' }),
  () => null,
  () => null,
  async () => undefined,
  () => {},
  async () => JSON.stringify({ Success: [] }),
).then(
  (ok) => process.stdout.write('\\n__OXLINT_RESULT__' + JSON.stringify({ ok }) + '\\n'),
  (error) => {
    console.error(error);
    process.exit(2);
  },
);
`;
  const execution = run(process.execPath, ['-e', childScript, JSON.stringify(files)], {
    cwd: fixtureDir,
    capture: true,
    timeout: 60000,
    env: { OXLINT_PACKAGE_DIR: packageDir },
    allowExitCodes: [0],
  });
  const marker = execution.stdout.lastIndexOf('__OXLINT_RESULT__');
  assert.ok(marker >= 0, `lint child did not report a result: ${execution.stdout}\n${execution.stderr}`);
  const result = JSON.parse(execution.stdout.slice(marker + '__OXLINT_RESULT__'.length).trim());
  const reportStart = execution.stdout.indexOf('{ "diagnostics"');
  assert.ok(reportStart >= 0 && reportStart < marker, `lint child did not emit JSON output: ${execution.stdout}`);
  const reportEnd = execution.stdout.lastIndexOf('}', marker);
  const report = JSON.parse(execution.stdout.slice(reportStart, reportEnd + 1));
  return { result, report, output: execution.stdout + execution.stderr };
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.type, 'commonjs');
    assert.equal(pkg.license, 'MIT');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['LICENSE', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'macOS binary must not be installed');
    assertAarch64Elf(join(packageDir, nativeBinary));
  }

  const api = requirePackage(upstream);
  for (const name of ['getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported']) {
    assert.equal(typeof api[name], 'function', `missing native export ${name}`);
  }
  assert.deepEqual(Object.getOwnPropertyNames(api.Severity).sort(), ['Advice', 'Error', 'Warning']);
  assert.equal(api.Severity.Error, 'Error');
  assert.equal(api.rawTransferSupported(), true, 'OpenHarmony raw transfer must be supported');

  const offsets = new Set();
  const backing = new ArrayBuffer(64);
  const baseOffset = api.getBufferOffset(new Uint8Array(backing, 0, 8));
  assert.ok(Number.isInteger(baseOffset) && baseOffset >= 0 && baseOffset < 2 ** 32);
  for (let byteOffset = 0; byteOffset < 16; byteOffset++) {
    const offset = api.getBufferOffset(new Uint8Array(backing, byteOffset, 8));
    assert.equal(offset, (baseOffset - byteOffset) >>> 0, 'getBufferOffset must follow buffer alignment');
    offsets.add(offset);
  }
  assert.equal(offsets.size, 16, 'getBufferOffset must vary with pointer alignment');

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(realpathSync(join(packageDir, nativeBinary))),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const fixtureDir = mkdtempSync(join(tmpdir(), 'oxlint-port-'));
  try {
    writeFileSync(join(fixtureDir, 'good.js'), 'export const answer = 42;\n');
    writeFileSync(join(fixtureDir, 'bad.js'), 'debugger;\n');
    writeFileSync(
      join(fixtureDir, '.oxlintrc.json'),
      `${JSON.stringify({ rules: { 'no-debugger': 'error' } }, null, 2)}\n`,
    );

    const bad = runNativeLint({
      run,
      packageDir,
      fixtureDir,
      files: ['good.js', 'bad.js'],
    });
    assert.equal(bad.result.ok, false, 'lint with a no-debugger error must report failure');
    assert.equal(bad.report.number_of_files, 2);
    assert.equal(bad.report.diagnostics.length, 1, `unexpected diagnostics: ${bad.output}`);
    assert.equal(bad.report.diagnostics[0].code, 'eslint(no-debugger)');
    assert.equal(bad.report.diagnostics[0].severity, 'error');
    assert.match(bad.report.diagnostics[0].filename, /bad\.js$/);

    const clean = runNativeLint({
      run,
      packageDir,
      fixtureDir,
      files: ['good.js'],
    });
    assert.equal(clean.result.ok, true, 'lint of a clean file must succeed');
    assert.equal(clean.report.number_of_files, 1);
    assert.equal(clean.report.diagnostics.length, 0, `unexpected diagnostics: ${clean.output}`);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        rawTransfer: true,
        jsonLint: true,
        diagnostics: 1,
        cleanFile: true,
      },
      assets: [],
    };
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
