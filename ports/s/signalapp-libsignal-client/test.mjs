import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@signalapp/libsignal-client';
const portPackage = '@ohos-npm-ports/signalapp-libsignal-client';
const nativeBinary = 'prebuilds/openharmony-arm64/@signalapp+libsignal-client.node';
const testingBinary = 'testing/prebuilds/openharmony-arm64/@signalapp+libsignal-client.node';
const desktopPlatforms = [
  '@signalapp/libsignal-client-darwin',
  '@signalapp/libsignal-client-linux',
  '@signalapp/libsignal-client-win32',
];

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
  assert.equal(stat.mode & 0o111, 0);
  const bytes = readFileSync(binaryPath);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(bytes[4], 2);
  assert.equal(bytes[5], 1);
  assert.equal(bytes.readUInt16LE(16), 3);
  assert.equal(bytes.readUInt16LE(18), 183);
  assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')));
  assert.ok(!bytes.includes(Buffer.from('GLIBC_')));
  assert.ok(!bytes.includes(Buffer.from('libc.so.6')));
}

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');
  assert.ok(pkg.files.includes('prebuilds/*/*.node'));
  assert.ok(pkg.files.includes('testing/prebuilds/*/*.node'));
  if (mode === 'overrides') {
    for (const name of desktopPlatforms) assert.equal(pkg.optionalDependencies[name], version, `${name} must retain the upstream version`);
  }

  const packageRoot = dirname(manifestPath);
  const binaryPath = join(packageRoot, nativeBinary);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assertAarch64Elf(binaryPath);
    assertAarch64Elf(join(packageRoot, testingBinary));
  }

  const { PrivateKey } = await importPackage(upstream);
  const alice = PrivateKey.generate();
  const alicePublic = alice.getPublicKey();
  const message = new TextEncoder().encode('OpenHarmony libsignal public API test');
  const signature = alice.sign(message);
  assert.equal(alicePublic.verify(message, signature), true);
  const bob = PrivateKey.generate();
  assert.deepEqual(alice.agree(bob.getPublicKey()), bob.agree(alicePublic));

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const nativeLoadPath = resolvePackage(`${upstream}/dist/NativeLoad.js`);
    const { default: native } = await import(pathToFileURL(nativeLoadPath).href);
    assert.equal(typeof native.PrivateKey_Generate, 'function');
    assert.equal(typeof native.HKDF_DeriveSecrets, 'function');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(loaded.some((file) => file === binaryPath || file.endsWith('/@signalapp+libsignal-client.node')), `OpenHarmony binding was not loaded: ${loaded.join(', ')}`);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      publicKeySignature: true,
      keyAgreement: true,
      nativeBinding: process.platform === 'openharmony' ? binaryPath : null,
    },
    assets: [],
  };
}
