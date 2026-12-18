import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@node-rs/argon2';
const portPackage = '@ohos-npm-ports/node-rs-argon2';
const nativeBinary = 'argon2.openharmony-arm64.node';
const argon2Sync = typeof crypto.argon2Sync === 'function' ? crypto.argon2Sync : null;
const password = 'correct horse battery staple';
const salt = Buffer.from('0123456789abcdef');

const vectors = new Map([
  [0, {
    encoded: '$argon2d$v=19$m=4096,t=1,p=1$MDEyMzQ1Njc4OWFiY2RlZg$tA38XOH4EsiTMo91b5XIQEZUtfA9h7gBnO50xBoWPl8',
    raw: 'b40dfc5ce1f812c893328f756f95c8404654b5f03d87b8019cee74c41a163e5f',
    crypto: 'argon2d',
  }],
  [1, {
    encoded: '$argon2i$v=19$m=4096,t=1,p=1$MDEyMzQ1Njc4OWFiY2RlZg$YqFsAFbq4NpluUASyQ5Ks9W/nkcUTatKbnGYkVDPbbY',
    raw: '62a16c0056eae0da65b94012c90e4ab3d5bf9e47144dab4a6e71989150cf6db6',
    crypto: 'argon2i',
  }],
  [2, {
    encoded: '$argon2id$v=19$m=4096,t=1,p=1$MDEyMzQ1Njc4OWFiY2RlZg$mDBI7I83kOTBcQZVXUAHCRm9ZyNmqrIccUZP456pguY',
    raw: '983048ec8f3790e4c17106555d40070919bd672366aab21c71464fe39ea982e6',
    crypto: 'argon2id',
  }],
]);

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const api = requirePackage(upstream);
  assert.equal(api.Algorithm.Argon2d, 0);
  assert.equal(api.Algorithm.Argon2i, 1);
  assert.equal(api.Algorithm.Argon2id, 2);
  assert.equal(api.Version.V0x10, 0);
  assert.equal(api.Version.V0x13, 1);
  for (const name of ['hash', 'hashRaw', 'hashSync', 'hashRawSync', 'verify', 'verifySync', 'parseOptions']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loaded.some((file) => file.endsWith(`/${nativeBinary}`)), `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`);
  }

  const baseOptions = { memoryCost: 4096, timeCost: 1, parallelism: 1, outputLen: 32, salt };
  const encoded = {};
  const raw = {};
  for (const [algorithm, vector] of vectors) {
    const options = { ...baseOptions, algorithm };
    const syncEncoded = api.hashSync(password, options);
    assert.equal(syncEncoded, vector.encoded, `PHC mismatch for algorithm ${algorithm}`);
    const syncRaw = api.hashRawSync(password, options);
    assert.equal(syncRaw.toString('hex'), vector.raw, `raw mismatch for algorithm ${algorithm}`);
    assert.equal(await api.hash(password, options), vector.encoded, `async PHC mismatch for algorithm ${algorithm}`);
    const asyncRaw = await api.hashRaw(password, options);
    assert.equal(Buffer.from(asyncRaw).toString('hex'), vector.raw, `async raw mismatch for algorithm ${algorithm}`);
    assert.equal(api.verifySync(syncEncoded, password), true);
    assert.equal(api.verifySync(syncEncoded, 'wrong password'), false);
    assert.equal(await api.verify(syncEncoded, password), true);
    assert.equal(await api.verify(syncEncoded, 'wrong password'), false);
    if (argon2Sync) {
      const reference = Buffer.from(argon2Sync(vector.crypto, {
        message: Buffer.from(password),
        nonce: salt,
        parallelism: baseOptions.parallelism,
        tagLength: baseOptions.outputLen,
        memory: baseOptions.memoryCost,
        passes: baseOptions.timeCost,
      }));
      assert.deepEqual(syncRaw, reference, `node:crypto mismatch for algorithm ${algorithm}`);
    }
    encoded[algorithm] = syncEncoded;
    raw[algorithm] = syncRaw.toString('hex');
  }

  assert.equal(api.hashSync(Buffer.from(password), baseOptions), encoded[2]);
  assert.equal(api.hashRawSync(Buffer.from(password), baseOptions).toString('hex'), raw[2]);

  const secret = Buffer.from('0123456789abcdef0123456789abcdef');
  const keyed = api.hashSync(password, { ...baseOptions, secret });
  assert.equal(api.verifySync(keyed, password, { secret }), true);
  assert.equal(api.verifySync(keyed, password), false);

  const legacy = api.hashSync(password, { ...baseOptions, algorithm: api.Algorithm.Argon2d, version: api.Version.V0x10 });
  assert.match(legacy, /^\$argon2d\$v=16\$m=4096,t=1,p=1\$/);
  assert.equal(api.verifySync(legacy, password), true);
  assert.equal(api.parseOptions(legacy).version, api.Version.V0x10);
  assert.equal(api.parseOptions(legacy).algorithm, api.Algorithm.Argon2d);

  const randomHash = api.hashSync('random-salt-password');
  assert.match(randomHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(api.verifySync(randomHash, 'random-salt-password'), true);
  assert.equal(api.verifySync(randomHash, 'wrong-password'), false);
  const defaultOptions = api.parseOptions(randomHash);
  assert.deepEqual(defaultOptions, {
    algorithm: api.Algorithm.Argon2id,
    version: api.Version.V0x13,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
    saltLen: 16,
  });

  const custom = api.hashSync(password, {
    algorithm: api.Algorithm.Argon2id,
    version: api.Version.V0x13,
    memoryCost: 8192,
    timeCost: 3,
    parallelism: 2,
    outputLen: 64,
    salt,
  });
  assert.deepEqual(api.parseOptions(Buffer.from(custom)), {
    algorithm: api.Algorithm.Argon2id,
    version: api.Version.V0x13,
    memoryCost: 8192,
    timeCost: 3,
    parallelism: 2,
    outputLen: 64,
    saltLen: 16,
  });
  assert.equal(api.verifySync(custom, password), true);

  assert.throws(() => api.parseOptions('not-a-hash'));
  assert.throws(() => api.hashSync(password, { memoryCost: 1, timeCost: 2, parallelism: 1 }), /Memory cost is too small/);

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.hash, 'function');
  assert.equal(esm.hashSync(password, baseOptions), encoded[2]);

  return {
    result: {
      encoded,
      raw,
      defaultOptions,
      customSaltLen: 16,
      legacyVersion: 16,
      secret: true,
      bufferPassword: true,
      async: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
