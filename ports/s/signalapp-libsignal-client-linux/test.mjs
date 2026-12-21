// @test-platforms: linux,openharmony
// @test-platform-reason: Upstream publishes only Linux AArch64/x64 prebuilds and marks the package os linux; this port adds a source-built OpenHarmony arm64 binding while preserving the upstream Linux prebuilds, so functional verification covers those platforms.
import assert from 'node:assert/strict';
import { hkdfSync } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@signalapp/libsignal-client-linux';
const portPackage = '@ohos-npm-ports/signalapp-libsignal-client-linux';
const binaryName = '@signalapp+libsignal-client.node';
const openHarmonyBinary = `prebuilds/openharmony-arm64/${binaryName}`;
const openHarmonyTestingBinary = `testing/prebuilds/openharmony-arm64/${binaryName}`;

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
  assert.equal(header.readUInt16LE(16), 3, 'binding is not a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  const bytes = readFileSync(binaryPath);
  assert.ok(
    bytes.includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
  assert.ok(!bytes.includes(Buffer.from('GLIBC_')), 'binding must not depend on glibc symbols');
  assert.ok(!bytes.includes(Buffer.from('libc.so.6')), 'binding must not depend on glibc libc');
}

export default async function test({
  projectDir,
  resolvePackage,
  importPackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, 'index.js');
  assert.ok(Array.isArray(pkg.os), 'package os must be an array');
  assert.ok(pkg.os.includes(process.platform), `package os must include ${process.platform}`);
  assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');

  if (mode === 'overrides') {
    assert.ok(pkg.os.includes('linux'), 'package os must preserve linux');
    assert.ok(pkg.os.includes('openharmony'), 'package os must include openharmony');
    assert.ok(Array.isArray(pkg.files), 'published manifest must declare files');
    assert.ok(pkg.files.includes('prebuilds/*/*.node'), 'published files must include prebuilds');
    assert.ok(
      pkg.files.includes('testing/prebuilds/*/*.node'),
      'published files must include testing prebuilds',
    );
    assert.ok(existsSync(join(packageDir, openHarmonyBinary)), 'missing OpenHarmony binding');
    assert.ok(
      existsSync(join(packageDir, openHarmonyTestingBinary)),
      'missing OpenHarmony testing binding',
    );
    assertAarch64Elf(join(packageDir, openHarmonyBinary));
    assertAarch64Elf(join(packageDir, openHarmonyTestingBinary));
    for (const platform of ['linux-arm64', 'linux-x64']) {
      assert.ok(
        existsSync(join(packageDir, 'prebuilds', platform, binaryName)),
        `missing preserved Linux prebuild for ${platform}`,
      );
      assert.ok(
        existsSync(join(packageDir, 'testing', 'prebuilds', platform, binaryName)),
        `missing preserved Linux testing prebuild for ${platform}`,
      );
    }
    assert.equal(existsSync(join(packageDir, 'build')), false, 'build outputs must not be published');
  }

  const expectedPrebuild = join(
    packageDir,
    'prebuilds',
    `${process.platform}-${process.arch}`,
    binaryName,
  );
  assert.ok(existsSync(expectedPrebuild), `missing host prebuild: ${expectedPrebuild}`);

  const loadedModule = await importPackage(upstream);
  const native = loadedModule.default;
  assert.equal(typeof native, 'object');
  assert.ok(native !== null, 'native binding default export must be an object');
  const wrap = (handle) => ({ _nativeHandle: handle });

  const sharedObjects = process.report.getReport().sharedObjects.map((file) =>
    file.replaceAll('\\', '/'),
  );
  assert.ok(
    sharedObjects.some(
      (file) =>
        file.endsWith(`/prebuilds/${process.platform}-${process.arch}/${binaryName}`) ||
        file === expectedPrebuild,
    ),
    `host prebuild was not loaded: ${sharedObjects.join(', ')}`,
  );
  if (process.platform === 'openharmony') {
    assert.ok(
      sharedObjects.some(
        (file) =>
          file.endsWith(`/prebuilds/openharmony-arm64/${binaryName}`) ||
          file === join(packageDir, openHarmonyBinary),
      ),
      `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const expectedExports = [
    'PrivateKey_Generate',
    'PrivateKey_Serialize',
    'PrivateKey_Deserialize',
    'PrivateKey_GetPublicKey',
    'PrivateKey_Sign',
    'PrivateKey_Agree',
    'PrivateKey_HpkeOpen',
    'PublicKey_Deserialize',
    'PublicKey_Serialize',
    'PublicKey_GetPublicKeyBytes',
    'PublicKey_Equals',
    'PublicKey_Verify',
    'PublicKey_HpkeSeal',
    'HKDF_DeriveSecrets',
    'Aes256GcmSiv_New',
    'Aes256GcmSiv_Encrypt',
    'Aes256GcmSiv_Decrypt',
    'ProtocolAddress_New',
    'ProtocolAddress_Name',
    'ProtocolAddress_DeviceId',
    'AccountEntropyPool_Generate',
    'AccountEntropyPool_IsValid',
    'initLogger',
  ];
  for (const name of expectedExports) {
    assert.equal(typeof native[name], 'function', `missing native export ${name}`);
  }

  // EC key generation, serialization, signing, verification, and agreement.
  const alice = wrap(native.PrivateKey_Generate());
  const alicePublic = wrap(native.PrivateKey_GetPublicKey(alice));
  const aliceSerialized = Buffer.from(native.PrivateKey_Serialize(alice));
  assert.equal(aliceSerialized.length, 32);
  const aliceReloaded = wrap(native.PrivateKey_Deserialize(aliceSerialized));
  const aliceReloadedPublic = wrap(native.PrivateKey_GetPublicKey(aliceReloaded));
  assert.equal(native.PublicKey_Equals(alicePublic, aliceReloadedPublic), true);
  const publicBytes = Buffer.from(native.PublicKey_GetPublicKeyBytes(alicePublic));
  assert.equal(publicBytes.length, 32);
  const publicSerialized = Buffer.from(native.PublicKey_Serialize(alicePublic));
  assert.equal(publicSerialized.length, 33);
  const publicReloaded = wrap(native.PublicKey_Deserialize(publicSerialized));
  assert.equal(native.PublicKey_Equals(alicePublic, publicReloaded), true);

  const message = Buffer.from('OpenHarmony libsignal functional test');
  const signature = Buffer.from(native.PrivateKey_Sign(alice, message));
  assert.ok(signature.length > 0, 'signature must not be empty');
  assert.equal(native.PublicKey_Verify(alicePublic, message, signature), true);
  assert.equal(
    native.PublicKey_Verify(alicePublic, Buffer.from('tampered message'), signature),
    false,
  );

  const bob = wrap(native.PrivateKey_Generate());
  const bobPublic = wrap(native.PrivateKey_GetPublicKey(bob));
  const sharedAlice = Buffer.from(native.PrivateKey_Agree(alice, bobPublic));
  const sharedBob = Buffer.from(native.PrivateKey_Agree(bob, alicePublic));
  assert.equal(sharedAlice.length, 32);
  assert.deepEqual(sharedAlice, sharedBob);
  assert.notDeepEqual(sharedAlice, Buffer.alloc(32));

  // HKDF-SHA-256 matches Node's independent implementation.
  const ikm = Buffer.from('libsignal OpenHarmony ikm');
  const salt = Buffer.from('libsignal OpenHarmony salt');
  const label = Buffer.from('libsignal OpenHarmony label');
  const derived = Buffer.from(native.HKDF_DeriveSecrets(32, ikm, label, salt));
  const expectedDerived = Buffer.from(hkdfSync('sha256', ikm, salt, label, 32));
  assert.deepEqual(derived, expectedDerived);

  // HPKE public-key sealing and private-key opening.
  const hpkeInfo = Buffer.from('libsignal OpenHarmony hpke info');
  const hpkeAssociatedData = Buffer.from('libsignal OpenHarmony hpke aad');
  const sealed = Buffer.from(
    native.PublicKey_HpkeSeal(bobPublic, message, hpkeInfo, hpkeAssociatedData),
  );
  const opened = Buffer.from(
    native.PrivateKey_HpkeOpen(bob, sealed, hpkeInfo, hpkeAssociatedData),
  );
  assert.deepEqual(opened, message);
  assert.throws(() =>
    native.PrivateKey_HpkeOpen(bob, sealed, hpkeInfo, Buffer.from('wrong aad')),
  );

  // AES-256-GCM-SIV authenticated encryption and tamper detection.
  const aesKey = Buffer.alloc(32, 0x42);
  const nonce = Buffer.alloc(12, 0x24);
  const associatedData = Buffer.from('aes-gcm-siv associated data');
  const plaintext = Buffer.from('secret payload for OpenHarmony');
  const aead = wrap(native.Aes256GcmSiv_New(aesKey));
  const ciphertext = Buffer.from(
    native.Aes256GcmSiv_Encrypt(aead, plaintext, nonce, associatedData),
  );
  assert.equal(ciphertext.length, plaintext.length + 16);
  assert.notDeepEqual(ciphertext, plaintext);
  const decrypted = Buffer.from(
    native.Aes256GcmSiv_Decrypt(aead, ciphertext, nonce, associatedData),
  );
  assert.deepEqual(decrypted, plaintext);
  const tamperedCiphertext = Buffer.from(ciphertext);
  tamperedCiphertext[tamperedCiphertext.length - 1] ^= 1;
  assert.throws(() =>
    native.Aes256GcmSiv_Decrypt(aead, tamperedCiphertext, nonce, associatedData),
  );

  // Protocol address helpers and account entropy validation.
  const address = wrap(native.ProtocolAddress_New('+14155550123', 2));
  assert.equal(native.ProtocolAddress_Name(address), '+14155550123');
  assert.equal(native.ProtocolAddress_DeviceId(address), 2);
  const entropyPool = native.AccountEntropyPool_Generate();
  assert.equal(typeof entropyPool, 'string');
  assert.equal(entropyPool.length, 64);
  assert.equal(native.AccountEntropyPool_IsValid(entropyPool), true);
  assert.equal(native.AccountEntropyPool_IsValid('not a valid pool'), false);

  // Upstream testing prebuilds must load and expose the test-only bridge.
  const testingScript = `
    import assert from 'node:assert/strict';
    const { default: testing } = await import(process.env.LIBSIGNAL_PACKAGE_URL);
    assert.equal(testing.test_only_fn_returns_123(), 123);
    const loaded = process.report.getReport().sharedObjects.map((file) =>
      file.replaceAll('\\\\', '/'),
    );
    const suffix = '/testing/prebuilds/' + process.platform + '-' + process.arch + '/${binaryName}';
    assert.ok(
      loaded.some((file) => file.endsWith(suffix)),
      'testing prebuild was not loaded: ' + loaded.join(', '),
    );
    console.log(testing.test_only_fn_returns_123());
  `;
  const testingResult = run(
    process.execPath,
    ['--input-type=module', '-e', testingScript],
    {
      cwd: projectDir,
      capture: true,
      timeout: 60000,
      env: {
        LIBSIGNAL_TESTING: '1',
        LIBSIGNAL_PACKAGE_URL: pathToFileURL(join(packageDir, 'index.js')).href,
      },
    },
  );
  assert.equal(testingResult.stdout.trim(), '123');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: `prebuilds/${process.platform}-${process.arch}/${binaryName}`,
      exportedNativeFunctions: expectedExports.length,
      keySerialization: true,
      signingAndVerification: true,
      keyAgreement: true,
      hkdf: true,
      hpke: true,
      aesGcmSiv: true,
      protocolAddress: true,
      accountEntropyPool: true,
      testingBinding: true,
    },
    assets: [],
  };
}
