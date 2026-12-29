import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'oxlint';
const portPackage = '@ohos-npm-ports/oxlint';
const slotUpstream = '@oxlint/binding-openharmony-arm64';
const slotPackage = '@ohos-npm-ports/oxlint-openharmony-arm64';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const desktopPlatforms = [
  '@oxlint/binding-win32-x64-msvc',
  '@oxlint/binding-win32-arm64-msvc',
  '@oxlint/binding-win32-ia32-msvc',
  '@oxlint/binding-darwin-x64',
  '@oxlint/binding-darwin-arm64',
  '@oxlint/binding-linux-x64-gnu',
  '@oxlint/binding-linux-arm64-gnu',
  '@oxlint/binding-linux-x64-musl',
  '@oxlint/binding-linux-arm64-musl',
  '@oxlint/binding-android-arm64',
  '@oxlint/binding-android-arm-eabi',
  '@oxlint/binding-linux-arm-gnueabihf',
  '@oxlint/binding-linux-arm-musleabihf',
  '@oxlint/binding-linux-ppc64-gnu',
  '@oxlint/binding-linux-riscv64-gnu',
  '@oxlint/binding-linux-riscv64-musl',
  '@oxlint/binding-linux-s390x-gnu',
  '@oxlint/binding-freebsd-x64',
];

export default async function test({ projectDir, importPackage, requirePackage, resolvePackage, mode, version, revision, helper }) {
  const tools = await import(helper);
  const manifestPath = join(tools.packageRoot(upstream), 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.bin.oxlint, 'bin/oxlint');

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotUpstream], `npm:${slotPackage}@${version}-${revision}`);
    for (const name of desktopPlatforms) assert.equal(pkg.optionalDependencies[name], version, `${name} must retain the upstream version`);
  }

  const enforceVersionCheck = mode === 'overrides' && process.platform === 'openharmony';
  const previousEnforcement = process.env.NAPI_RS_ENFORCE_VERSION_CHECK;
  if (enforceVersionCheck) process.env.NAPI_RS_ENFORCE_VERSION_CHECK = '1';
  try {
    let binaryPath = null;
    if (enforceVersionCheck) {
      const slotManifestPath = resolvePackage(`${slotUpstream}/package.json`);
      const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotManifest.name, slotPackage);
      assert.equal(slotManifest.version, `${version}-${revision}`);
      assert.equal(slotManifest.main, nativeBinary);
      assert.deepEqual(slotManifest.os, ['openharmony']);
      assert.deepEqual(slotManifest.cpu, ['arm64']);
      assert.equal(slotManifest.libc, undefined);
      binaryPath = join(dirname(slotManifestPath), nativeBinary);
      const stat = lstatSync(binaryPath);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
      assert.equal(stat.mode & 0o111, 0);
      const bytes = readFileSync(binaryPath);
      assert.deepEqual([...bytes.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(bytes[4], 2);
      assert.equal(bytes[5], 1);
      assert.equal(bytes.readUInt16LE(18), 183);

      const addon = requirePackage(slotUpstream);
      for (const name of ['applyFixes', 'commitBuffer', 'createBuffer', 'lint', 'parseRawSync', 'rawTransferSupported']) {
        assert.equal(typeof addon[name], 'function', `missing native export ${name}`);
      }
      assert.equal(addon.rawTransferSupported(), true);
      const buffer = addon.createBuffer();
      assert.ok(buffer instanceof ArrayBuffer);
      assert.ok(buffer.byteLength > 0);
    }

    const api = await importPackage(upstream);
    assert.equal(typeof api.defineConfig, 'function');
    const config = { rules: { 'no-debugger': 'error' } };
    assert.equal(api.defineConfig(config), config);

    const pluginsDev = await importPackage(`${upstream}/plugins-dev`);
    assert.equal(typeof pluginsDev.RuleTester, 'function');

    if (enforceVersionCheck) {
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)), `OpenHarmony binding was not loaded: ${loaded.join(', ')}`);
    }

    const workDir = mkdtempSync(join(projectDir, '.oxlint-port-'));
    try {
      const badPath = join(workDir, 'bad.js');
      writeFileSync(badPath, 'debugger;\nexport const value = 1;\n');
      const bad = tools.cli(upstream, ['-D', 'no-debugger', badPath], { cwd: workDir, codes: [1] });
      assert.match(bad.output, /no-debugger/);

      const goodPath = join(workDir, 'good.js');
      writeFileSync(goodPath, 'export const value = 1;\n');
      const good = tools.cli(upstream, ['-D', 'no-debugger', goodPath], { cwd: workDir });
      assert.doesNotMatch(good.output, /no-debugger/);

      writeFileSync(join(workDir, 'oxlintrc.json'), `${JSON.stringify({ rules: { 'no-debugger': 'error' } })}\n`);
      const configured = tools.cli(upstream, ['-c', 'oxlintrc.json', badPath], { cwd: workDir, codes: [1] });
      assert.match(configured.output, /no-debugger/);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        configApi: true,
        cli: true,
        nativeExports: enforceVersionCheck ? ['applyFixes', 'commitBuffer', 'createBuffer', 'lint', 'parseRawSync', 'rawTransferSupported'] : null,
        nativeBinding: binaryPath,
      },
      assets: [],
    };
  } finally {
    if (previousEnforcement === undefined) delete process.env.NAPI_RS_ENFORCE_VERSION_CHECK;
    else process.env.NAPI_RS_ENFORCE_VERSION_CHECK = previousEnforcement;
  }
}
