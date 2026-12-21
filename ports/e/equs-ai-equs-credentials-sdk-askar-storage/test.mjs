// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes prebuilt native bindings only for darwin-arm64, darwin-x64, and linux-x64-gnu; this port adds the OpenHarmony arm64 binding, so native runtime verification targets OpenHarmony while the generic install matrix still validates installs elsewhere.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@equs-ai/equs-credentials-sdk-askar-storage';
const portPackage = '@ohos-npm-ports/equs-ai-equs-credentials-sdk-askar-storage';
const nativeBinary = 'equs-credentials-sdk-askar-storage.openharmony-arm64.node';

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.equal(pkg.packageManager, undefined, 'published package must not require Yarn 4');

  const packageDir = dirname(manifestPath);
  const bindingPath = join(packageDir, nativeBinary);
  const loaderPath = join(packageDir, 'binary.js');
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(bindingPath), 'installed port package is missing its OpenHarmony binding');
    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be an ELF file');
    assert.equal(header[4], 2, 'binding must be 64-bit');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
    const loader = readFileSync(loaderPath, 'utf8');
    assert.match(loader, /case 'openharmony':/);
    assert.match(loader, /require\('\.\/equs-credentials-sdk-askar-storage\.openharmony-arm64\.node'\)/);
  }

  const api = requirePackage(upstream);
  for (const name of ['AskarStorage', 'AskarKms', 'AskarKeyHandle', 'AskarVault']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.equal(api.KeyMethod.DeriveKey, 0);
  assert.equal(api.KeyMethod.RawKey, 1);
  assert.equal(api.KeyMethod.Unprotected, 2);
  assert.equal(api.InnerVCFormat.JwtVcJson, 0);
  assert.equal(api.AskarVaultSortBy.Id, 0);
  assert.equal(api.AskarVaultParamsSortOrder.Ascending, 0);
  assert.equal(api.AskarVaultParamsSortOrder.Descending, 1);

  const esm = await importPackage(upstream);
  const esmApi = typeof esm.AskarStorage === 'function' ? esm : esm.default;
  assert.equal(typeof esmApi.AskarStorage, 'function', 'ES module import must expose AskarStorage');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const dbPath = join(projectDir, `askar-port-${process.pid}.db`);
  const dbUrl = `sqlite://${dbPath}`;
  const fileConfig = {
    dbUrl,
    keyMethod: api.KeyMethod.Unprotected,
    passKey: '',
    profile: 'file_profile',
  };
  let fileStorage = await api.AskarStorage.create(fileConfig, true);
  assert.equal(fileStorage.getActiveProfile(), 'file_profile');
  await fileStorage.close();
  fileStorage = await api.AskarStorage.open(fileConfig);
  assert.equal(fileStorage.getActiveProfile(), 'file_profile');
  await fileStorage.close();
  assert.equal(await api.AskarStorage.remove(dbUrl), true);

  const storage = await api.AskarStorage.create(
    {
      dbUrl: 'sqlite://:memory:',
      keyMethod: api.KeyMethod.DeriveKey,
      passKey: 'port-test-key',
      profile: 'initial_profile',
    },
    false,
  );
  assert.equal(storage.getActiveProfile(), 'initial_profile');
  assert.equal(await storage.ensureProfile('vault_profile'), 'vault_profile');
  assert.equal(await storage.ensureProfile('vault_profile'), 'vault_profile');
  await storage.changeActiveProfile('vault_profile');
  assert.equal(storage.getActiveProfile(), 'vault_profile');
  assert.equal(await storage.removeProfile('initial_profile'), true);

  const kms = new api.AskarKms(storage, 'vault_profile');
  const keys = [];
  for (const [keyType, expectedKty] of [[0, 'OKP'], [1, 'EC']]) {
    const kid = await kms.create(keyType);
    assert.ok(kid.length > 0);
    const key = await kms.get(kid);
    assert.ok(key.jwk, 'created key must expose a public JWK');
    assert.equal(JSON.parse(key.jwk).kty, expectedKty);
    const pubKey = Uint8Array.from(key.pubKey);
    assert.ok(pubKey.length > 0);
    const byPublicKey = await kms.getByPublicKey(pubKey);
    assert.equal(byPublicKey.jwk, key.jwk);
    assert.deepEqual(Uint8Array.from(byPublicKey.pubKey), pubKey);

    const message = new TextEncoder().encode('equs askar storage OpenHarmony');
    const signature = await key.sign(message);
    assert.ok(signature.length > 0);
    assert.equal(await key.verify(message, signature), undefined);
    await assert.rejects(() => key.verify(new TextEncoder().encode('tampered'), signature));
    keys.push({ kid, jwk: key.jwk, alg: key.alg });
  }
  await assert.rejects(() => kms.get('missing-key-id'));

  const vault = new api.AskarVault(storage, 'vault_profile');
  const credential = { format: 0, payload: 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJwb3J0In0.signature' };
  const metadata = {
    type: 'port-test',
    format: 0,
    kid: 'kid-1',
    alg: 0,
    fields: ['subject', 'issuer'],
  };
  const id = await vault.storeCredential(credential, metadata);
  assert.match(id, /^jwt_vc_json:/);
  const expectedEntry = { credential, kid: 'kid-1', id };
  assert.deepEqual(await vault.getCredential(id), expectedEntry);
  assert.equal(await vault.countAll(), 1);
  assert.equal(await vault.countAll('jwt_vc_json'), 1);
  assert.deepEqual(await vault.getCredentials(), [expectedEntry]);
  assert.deepEqual(await vault.getWithOptions([], { offset: 0, limit: 10, sortBy: 0, sortOrder: 0 }), [expectedEntry]);
  assert.deepEqual(await vault.findCredentials(['subject']), [expectedEntry]);
  assert.deepEqual(await vault.findCredentials(['missing-field']), []);
  await vault.deleteCredential(id);
  assert.equal(await vault.getCredential(id), null);
  assert.equal(await vault.countAll(), 0);

  await storage.close();
  return {
    result: {
      storageProfiles: true,
      storagePersistence: true,
      kmsEd25519: true,
      kmsP256: true,
      vaultCrud: true,
      nativeKeys: keys.length,
      nativeBinding: true,
    },
    assets: [],
  };
}
