// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes no prebuilt binaries and compiles from source at install time; this port ships a source-built OpenHarmony AArch64 addon without install-time compilation, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = 'pkcs11js';
const portPackage = '@ohos-npm-ports/pkcs11js';
const fixtureSource = fileURLToPath(new URL('./pkcs11-fixture.c', import.meta.url));
const prebuildRelative = join('prebuilds', 'openharmony-arm64', 'pkcs11.node');

function assertAarch64Elf(file, label) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${label} must be a regular file`);
  assert.ok(stat.size > 0, `${label} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${label} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label} must be ELF`);
  assert.equal(header[4], 2, `${label} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${label} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${label} must target AArch64`);
}

function loadedSharedObjects() {
  return process.report.getReport().sharedObjects.map((file) => {
    try {
      return realpathSync(file);
    } catch {
      return file;
    }
  });
}

export default async function test({
  requirePackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const api = requirePackage(upstream);
  assert.equal(typeof api.PKCS11, 'function');
  assert.equal(typeof api.NativeError, 'function');
  assert.equal(typeof api.Pkcs11Error, 'function');
  assert.equal(api.CKR_OK, 0);
  assert.equal(typeof api.CKM_SHA256, 'number');
  assert.equal(typeof api.CKA_CLASS, 'number');
  assert.equal(typeof api.CKF_RW_SESSION, 'number');

  let prebuild;
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'development and install scripts must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const entry of ['index.js', 'index.d.ts', 'includes', 'README.md', 'LICENSE', 'prebuilds']) {
      assert.ok(pkg.files.includes(entry), `missing published files entry: ${entry}`);
    }
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    assert.ok(!pkg.files.includes('src'), 'build sources must not be published');
    assert.ok(!existsSync(join(packageDir, 'build')), 'local build tree must not be published');
    assert.ok(!existsSync(join(packageDir, 'binding.gyp')), 'binding.gyp must not be published');
    assert.ok(existsSync(join(packageDir, 'includes', 'pkcs11', 'pkcs11.h')), 'PKCS#11 headers must be published');

    prebuild = join(packageDir, prebuildRelative);
    assertAarch64Elf(prebuild, 'OpenHarmony prebuild');
    assert.ok(
      readFileSync(prebuild).includes(Buffer.from('.note.ohos.ident')),
      'OpenHarmony prebuild must carry the OHOS ELF note',
    );
    const loaded = loadedSharedObjects();
    assert.ok(
      loaded.includes(realpathSync(prebuild)),
      `loader did not select the packaged OpenHarmony prebuild: ${loaded.join(', ')}`,
    );
    const native = requirePackage(prebuild);
    assert.equal(typeof native.PKCS11, 'function');
    assert.equal(Object.getPrototypeOf(api.PKCS11), native.PKCS11);
  }

  const missingLibrary = join(projectDir, 'missing-pkcs11-module.so');
  assert.throws(
    () => new api.PKCS11(missingLibrary),
    (error) => error instanceof Error && /missing-pkcs11-module\.so|No such file|cannot open/i.test(error.message),
  );

  const fixtureDir = mkdtempSync(join(projectDir, '.pkcs11-fixture-'));
  const libraryPath = join(fixtureDir, 'libpkcs11_fixture.so');
  try {
    run('cc', [
      '-shared',
      '-fPIC',
      '-std=gnu11',
      '-I',
      join(packageDir, 'includes'),
      '-o',
      libraryPath,
      fixtureSource,
    ], { cwd: fixtureDir, capture: true });
    assert.ok(existsSync(libraryPath), 'failed to compile the PKCS#11 fixture module');
    chmodSync(libraryPath, 0o644);
    assertAarch64Elf(libraryPath, 'PKCS#11 fixture module');

    const pkcs11 = new api.PKCS11(libraryPath);
    assert.equal(pkcs11.libPath, libraryPath);

    pkcs11.C_Initialize();
    assert.throws(
      () => pkcs11.C_Initialize(),
      (error) => error instanceof api.Pkcs11Error &&
        error.name === 'Pkcs11Error' &&
        error.code === api.CKR_CRYPTOKI_ALREADY_INITIALIZED,
    );

    const info = pkcs11.C_GetInfo();
    assert.deepEqual(info.cryptokiVersion, { major: 2, minor: 40 });
    assert.equal(info.manufacturerID.trim(), 'OHOS Fixture');
    assert.equal(info.libraryDescription.trim(), 'pkcs11js OpenHarmony Test Module');
    assert.deepEqual(info.libraryVersion, { major: 1, minor: 0 });

    const slots = pkcs11.C_GetSlotList(true);
    assert.equal(slots.length, 1);
    assert.ok(Buffer.isBuffer(slots[0]));
    assert.equal(slots[0].readBigUInt64LE(0), 1n);
    const slot = slots[0];

    const slotInfo = pkcs11.C_GetSlotInfo(slot);
    assert.equal(slotInfo.slotDescription.trim(), 'OpenHarmony PKCS11 Fixture Slot');
    assert.equal(slotInfo.manufacturerID.trim(), 'OHOS Fixture');
    assert.equal(slotInfo.flags & api.CKF_TOKEN_PRESENT, api.CKF_TOKEN_PRESENT);
    assert.deepEqual(slotInfo.hardwareVersion, { major: 1, minor: 0 });
    assert.deepEqual(slotInfo.firmwareVersion, { major: 1, minor: 0 });

    const tokenInfo = pkcs11.C_GetTokenInfo(slot);
    assert.equal(tokenInfo.label.trim(), 'OpenHarmony Fixture Token');
    assert.equal(tokenInfo.manufacturerID.trim(), 'OHOS Fixture');
    assert.equal(tokenInfo.model.trim(), 'Fixture 1.0');
    assert.equal(tokenInfo.serialNumber.trim(), '0000000000000001');
    assert.equal(tokenInfo.utcTime, '2026010112000000');
    assert.equal(tokenInfo.flags & api.CKF_RNG, api.CKF_RNG);
    assert.equal(tokenInfo.flags & api.CKF_LOGIN_REQUIRED, api.CKF_LOGIN_REQUIRED);
    assert.equal(tokenInfo.totalPublicMemory, 4096n);
    assert.equal(tokenInfo.freePublicMemory, 2048n);

    const mechanisms = pkcs11.C_GetMechanismList(slot);
    assert.ok(mechanisms.includes(api.CKM_SHA256));
    assert.ok(mechanisms.includes(api.CKM_AES_KEY_GEN));
    const digestInfo = pkcs11.C_GetMechanismInfo(slot, api.CKM_SHA256);
    assert.equal(digestInfo.flags & api.CKF_DIGEST, api.CKF_DIGEST);
    const aesInfo = pkcs11.C_GetMechanismInfo(slot, api.CKM_AES_KEY_GEN);
    assert.equal(aesInfo.flags & api.CKF_GENERATE, api.CKF_GENERATE);
    assert.equal(aesInfo.minKeySize, 16);
    assert.equal(aesInfo.maxKeySize, 32);
    assert.throws(
      () => pkcs11.C_GetMechanismInfo(slot, 0xdeadbeef),
      (error) => error instanceof api.Pkcs11Error && error.code === api.CKR_MECHANISM_INVALID,
    );

    const session = pkcs11.C_OpenSession(slot, api.CKF_SERIAL_SESSION | api.CKF_RW_SESSION);
    assert.ok(Buffer.isBuffer(session));
    assert.equal(session.length, 8);
    let sessionInfo = pkcs11.C_GetSessionInfo(session);
    assert.equal(sessionInfo.slotID.readBigUInt64LE(0), 1n);
    assert.equal(sessionInfo.state, 2, 'new RW session must be in CKS_RW_PUBLIC_SESSION');
    assert.equal(sessionInfo.flags & api.CKF_RW_SESSION, api.CKF_RW_SESSION);

    assert.throws(
      () => pkcs11.C_Login(session, api.CKU_USER, '0000'),
      (error) => error instanceof api.Pkcs11Error && error.code === api.CKR_PIN_INCORRECT,
    );
    pkcs11.C_Login(session, api.CKU_USER, '1234');
    sessionInfo = pkcs11.C_GetSessionInfo(session);
    assert.equal(sessionInfo.state, 3, 'logged-in RW session must be in CKS_RW_USER_FUNCTIONS');

    const random = Buffer.alloc(16);
    assert.strictEqual(pkcs11.C_GenerateRandom(session, random), random);
    assert.notDeepEqual(random, Buffer.alloc(16));
    const randomAgain = Buffer.alloc(16);
    pkcs11.C_GenerateRandom(session, randomAgain);
    assert.notDeepEqual(randomAgain, random);
    assert.doesNotThrow(() => pkcs11.C_SeedRandom(session, Buffer.from('openharmony-seed')));

    pkcs11.C_Logout(session);
    assert.throws(
      () => pkcs11.C_Logout(session),
      (error) => error instanceof api.Pkcs11Error && error.code === api.CKR_USER_NOT_LOGGED_IN,
    );

    const objectValue = Buffer.from('pkcs11js on OpenHarmony');
    const object = pkcs11.C_CreateObject(session, [
      { type: api.CKA_CLASS, value: api.CKO_DATA },
      { type: api.CKA_TOKEN, value: false },
      { type: api.CKA_LABEL, value: 'openharmony-port' },
      { type: api.CKA_VALUE, value: objectValue },
    ]);
    assert.ok(Buffer.isBuffer(object));
    assert.equal(pkcs11.C_GetObjectSize(session, object), objectValue.length);

    pkcs11.C_FindObjectsInit(session, [{ type: api.CKA_LABEL, value: 'openharmony-port' }]);
    const found = pkcs11.C_FindObjects(session, 8);
    assert.equal(found.length, 1);
    assert.equal(found[0].compare(object), 0);
    pkcs11.C_FindObjectsFinal(session);

    const attributes = [
      { type: api.CKA_CLASS },
      { type: api.CKA_LABEL },
      { type: api.CKA_VALUE },
    ];
    const values = pkcs11.C_GetAttributeValue(session, object, attributes);
    assert.equal(values.length, 3);
    assert.equal(values[0].value.readBigUInt64LE(0), BigInt(api.CKO_DATA));
    assert.equal(values[1].value.toString(), 'openharmony-port');
    assert.deepEqual(values[2].value, objectValue);

    const data = Buffer.from('OpenHarmony');
    const expected = createHash('sha256').update(data).digest();

    const directOut = Buffer.alloc(32);
    const direct = pkcs11.C_Digest(session, data, directOut);
    assert.deepEqual(direct, expected);
    assert.deepEqual(directOut, expected);

    pkcs11.C_DigestInit(session, { mechanism: api.CKM_SHA256 });
    pkcs11.C_DigestUpdate(session, Buffer.from('Open'));
    pkcs11.C_DigestUpdate(session, Buffer.from('Harmony'));
    const streamedOut = Buffer.alloc(32);
    const streamed = pkcs11.C_DigestFinal(session, streamedOut);
    assert.deepEqual(streamed, expected);
    assert.deepEqual(streamedOut, expected);

    const asyncOut = Buffer.alloc(32);
    const asyncDigest = await pkcs11.C_DigestAsync(session, data, asyncOut);
    assert.deepEqual(asyncDigest, expected);

    const callbackOut = Buffer.alloc(32);
    const callbackDigest = await new Promise((resolve, reject) => {
      pkcs11.C_Digest(session, data, callbackOut, (error, digest) => {
        if (error) reject(error);
        else resolve(digest);
      });
    });
    assert.deepEqual(callbackDigest, expected);

    pkcs11.C_DestroyObject(session, object);
    assert.throws(
      () => pkcs11.C_GetAttributeValue(session, object, [{ type: api.CKA_LABEL }]),
      (error) => error instanceof api.Pkcs11Error && error.code === api.CKR_OBJECT_HANDLE_INVALID,
    );
    pkcs11.C_FindObjectsInit(session, [{ type: api.CKA_LABEL, value: 'openharmony-port' }]);
    const remaining = pkcs11.C_FindObjects(session, 8);
    assert.equal(remaining.length, 0);
    pkcs11.C_FindObjectsFinal(session);

    pkcs11.C_CloseSession(session);
    assert.throws(
      () => pkcs11.C_GetSessionInfo(session),
      (error) => error instanceof api.Pkcs11Error && error.code === api.CKR_SESSION_HANDLE_INVALID,
    );

    const secondSession = pkcs11.C_OpenSession(slot, api.CKF_SERIAL_SESSION);
    const secondInfo = pkcs11.C_GetSessionInfo(secondSession);
    assert.equal(secondInfo.state, 0, 'new RO session must be in CKS_RO_PUBLIC_SESSION');
    pkcs11.C_CloseAllSessions(slot);
    assert.throws(
      () => pkcs11.C_GetSessionInfo(secondSession),
      (error) => error instanceof api.Pkcs11Error && error.code === api.CKR_SESSION_HANDLE_INVALID,
    );

    pkcs11.C_Finalize();
    assert.throws(
      () => pkcs11.C_Finalize(),
      (error) => error instanceof api.Pkcs11Error && error.code === api.CKR_CRYPTOKI_NOT_INITIALIZED,
    );
    pkcs11.close();

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        cryptoki: `${info.cryptokiVersion.major}.${info.cryptokiVersion.minor}`,
        slots: slots.length,
        mechanisms: mechanisms.length,
        sessionStates: [2, 3, 0],
        objectAttributes: values.length,
        randomBytes: random.length,
        digest: expected.toString('hex'),
        asyncDigest: true,
        callbackDigest: true,
        pkcs11Headers: mode === 'overrides',
        nativePrebuild: Boolean(prebuild),
      },
      assets: [],
    };
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}
