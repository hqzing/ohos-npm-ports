import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'oxfmt';
const portPackage = '@ohos-npm-ports/oxfmt';
const slotUpstream = '@oxfmt/binding-openharmony-arm64';
const slotPackage = '@ohos-npm-ports/oxfmt-openharmony-arm64';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const upstreamPlatforms = [
  '@oxfmt/binding-darwin-arm64',
  '@oxfmt/binding-android-arm64',
  '@oxfmt/binding-win32-arm64-msvc',
  '@oxfmt/binding-linux-arm64-gnu',
  '@oxfmt/binding-linux-arm64-musl',
  '@oxfmt/binding-android-arm-eabi',
  '@oxfmt/binding-linux-arm-gnueabihf',
  '@oxfmt/binding-linux-arm-musleabihf',
  '@oxfmt/binding-win32-ia32-msvc',
  '@oxfmt/binding-linux-ppc64-gnu',
  '@oxfmt/binding-linux-riscv64-gnu',
  '@oxfmt/binding-linux-riscv64-musl',
  '@oxfmt/binding-linux-s390x-gnu',
  '@oxfmt/binding-darwin-x64',
  '@oxfmt/binding-win32-x64-msvc',
  '@oxfmt/binding-freebsd-x64',
  '@oxfmt/binding-linux-x64-gnu',
  '@oxfmt/binding-linux-x64-musl',
];

export default async function test({ projectDir, importPackage, resolvePackage, mode, version, revision, helper }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.bin.oxfmt, 'bin/oxfmt');

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotUpstream], `npm:${slotPackage}@${version}-${revision}`);
    for (const name of upstreamPlatforms) assert.equal(pkg.optionalDependencies[name], version, `${name} must retain the upstream version`);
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
    }

    const api = await importPackage(upstream);
    assert.equal(typeof api.format, 'function');
    const result = await api.format('sample.ts', 'interface Foo{bar:string}\n', {});
    assert.deepEqual(result.errors, []);
    assert.equal(result.code, 'interface Foo {\n  bar: string;\n}\n');

    const brokenSource = 'const = ;\n';
    const broken = await api.format('broken.js', brokenSource, {});
    assert.equal(broken.code, brokenSource);
    assert.ok(broken.errors.length > 0);
    assert.equal(broken.errors[0].severity, 'Error');

    if (enforceVersionCheck) {
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)), `OpenHarmony binding was not loaded: ${loaded.join(', ')}`);
    }

    const tools = await import(helper);
    const workDir = mkdtempSync(join(projectDir, '.oxfmt-port-'));
    try {
      const samplePath = join(workDir, 'sample.js');
      writeFileSync(samplePath, 'const  value={first:1,second:2};\n');
      const write = tools.cli(upstream, ['--write', samplePath], { cwd: workDir });
      assert.equal(write.status, 0, write.output);
      assert.equal(readFileSync(samplePath, 'utf8'), 'const value = { first: 1, second: 2 };\n');
      const check = tools.cli(upstream, ['--check', samplePath], { cwd: workDir });
      assert.equal(check.status, 0, check.output);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        format: true,
        cli: true,
        slot: enforceVersionCheck ? slotPackage : null,
        nativeBinding: binaryPath,
      },
      assets: [],
    };
  } finally {
    if (previousEnforcement === undefined) delete process.env.NAPI_RS_ENFORCE_VERSION_CHECK;
    else process.env.NAPI_RS_ENFORCE_VERSION_CHECK = previousEnforcement;
  }
}
