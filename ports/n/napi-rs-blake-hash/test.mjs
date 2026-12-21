import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = "@napi-rs/blake-hash";
const portPackage = "@ohos-npm-ports/napi-rs-blake-hash";
const nativeBinary = 'blake.openharmony-arm64.node';

const vectors = {
  blake2b: 'e4cfa39a3d37be31c59609e807970799caa68a19bfaa15135f165085e01d41a65ba1e1b146aeb6bd0092b49eac214c103ccfa3a365954bbbe52f74a2b3620c94',
  blake2bp: '3d9b524855d3675f3ccbe8e189b3f00a2712ba7301f9b88a7e31aad4916777459953a70f9c98869bc39872591c30e6dfa5b5decbfcf977c909db9f9f7e4441d1',
  blake2s: '19213bacc58dee6dbde3ceb9a47cbb330b3d86f8cca8997eb00be456f140ca25',
  blake2sp: '223dfe42565ddf97210b34a384860b603717d5c63c1872c9fc99f1b15de6631b',
  blake3HelloWorld: 'd74981efa70a0c880b8d8c1985d075dbcbf679b99a5f9914e5aaf96b831a9e24',
  blake3Hello: 'ea8f163db38682925e4491c5e58d4bb3506ef8c14eb78a86e908c5624a67200f',
  blake3Keyed: 'e654a33cb9b9573b8cf9f4a3c5c8bc19dbfeb6362584ee55b1545e98492650f0',
  blake3Derived: 'e186adf36b0c4e421b2baa881e158a4b3b074626882a6e1dfb231aebb7e149ee',
  blake2bParams: 'b387fbefa75ec7eac6604fd66f8039ccc16707dc3dbf3e4b7b063ffb297654c5',
  blake2bParamsBase64: 's4f776dex+rGYE/Wb4A5zMFnB9w9vz5LewY/+yl2VMU=',
  blake2bParamsBase64Url: 's4f776dex-rGYE_Wb4A5zMFnB9w9vz5LewY_-yl2VMU=',
  blake2bParamsMixed: 'c76e4d94a04f92cdf58ae75c40340cc465d5a39ed888dc719927e533e7d862fc',
  blake2sParams: 'fbe2c478bd2d644d9a7479de956f8380',
};

function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });
}

function bytesOf(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

function paddedUrlSafeBase64(hex) {
  return Buffer.from(hex, 'hex')
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}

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

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.packageManager, undefined, 'published manifest must not require Yarn');
    assert.ok(
      readFileSync(join(packageDir, nativeBinary)).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const api = requirePackage(upstream);
  for (const name of [
    'Blake2BHasher',
    'Blake2BParam',
    'Blake2BpHasher',
    'Blake2BpParam',
    'Blake2SHasher',
    'Blake2SParam',
    'Blake2SpHasher',
    'Blake2SpParam',
    'Blake3Hasher',
    'blake2b',
    'blake2bp',
    'blake2s',
    'blake2sp',
    'blake3',
    'blake3UrlSafeBase64',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const oneShot = {
    blake2b: api.blake2b('hello').toString('hex'),
    blake2bp: api.blake2bp('hello').toString('hex'),
    blake2s: api.blake2s('hello').toString('hex'),
    blake2sp: api.blake2sp('hello').toString('hex'),
    blake3HelloWorld: api.blake3('hello world').toString('hex'),
    blake3Hello: api.blake3('hello').toString('hex'),
  };
  for (const key of ['blake2b', 'blake2bp', 'blake2s', 'blake2sp']) {
    assert.equal(oneShot[key], vectors[key], `${key} vector mismatch`);
    const viaBuffer = api[key](Buffer.from('hello')).toString('hex');
    assert.equal(viaBuffer, vectors[key], `${key} Buffer input mismatch`);
  }
  assert.equal(oneShot.blake3HelloWorld, vectors.blake3HelloWorld);
  assert.equal(oneShot.blake3Hello, vectors.blake3Hello);
  assert.equal(Buffer.from(api.blake3('hello world')).toString('hex'), vectors.blake3HelloWorld);
  assert.equal(
    api.blake3UrlSafeBase64('hello world'),
    paddedUrlSafeBase64(vectors.blake3HelloWorld),
  );

  const hasher2b = new api.Blake2BHasher();
  hasher2b.update('hello');
  assert.equal(hasher2b.digestBuffer().toString('hex'), vectors.blake2b);
  assert.equal(new api.Blake2BHasher().update('hello').digest('hex'), vectors.blake2b);
  assert.equal(
    new api.Blake2BHasher().update('hello').digest('base64'),
    Buffer.from(vectors.blake2b, 'hex').toString('base64'),
  );
  assert.equal(
    new api.Blake2BHasher().update('hello').digest('base64-url-safe'),
    paddedUrlSafeBase64(vectors.blake2b),
  );
  assert.throws(() => new api.Blake2BHasher().update('hello').digest('bogus'), /Invalid format/);

  for (const [Hasher, expected] of [
    [api.Blake2BpHasher, vectors.blake2bp],
    [api.Blake2SHasher, vectors.blake2s],
    [api.Blake2SpHasher, vectors.blake2sp],
  ]) {
    const hasher = new Hasher();
    hasher.update('hello');
    assert.equal(hasher.digest('hex'), expected);
  }
  const chunkedHasher = new api.Blake2BHasher();
  chunkedHasher.update(Buffer.from('he')).update('l').update(Buffer.from('lo'));
  assert.equal(chunkedHasher.digestBuffer().toString('hex'), vectors.blake2b);

  const params = new api.Blake2BParam();
  params.key(Buffer.from('secret-key'));
  params.salt(Buffer.from('0123456789abcdef'));
  params.personal(Buffer.from('ohos-port-test'));
  params.hashLength(32);
  const paramsHasher = api.Blake2BHasher.withParams(params);
  paramsHasher.update('blake2b-params');
  assert.equal(paramsHasher.digestBuffer().toString('hex'), vectors.blake2bParams);
  assert.equal(
    api.Blake2BHasher.withParams(params).update('blake2b-params').digest('base64'),
    vectors.blake2bParamsBase64,
  );
  assert.equal(
    api.Blake2BHasher.withParams(params).update('blake2b-params').digest('base64-url-safe'),
    vectors.blake2bParamsBase64Url,
  );
  const mixed = api.Blake2BHasher.withParams(params);
  mixed.update('prefix:').update(123.5);
  assert.equal(mixed.digest('hex'), vectors.blake2bParamsMixed);

  const params2s = new api.Blake2SParam();
  params2s.key(Buffer.from('key'));
  params2s.salt(Buffer.from('salt1234'));
  params2s.personal(Buffer.from('person'));
  params2s.hashLength(16);
  assert.equal(
    api.Blake2SHasher.withParams(params2s).update('blake2s-params').digest('hex'),
    vectors.blake2sParams,
  );
  const params2bp = new api.Blake2BpParam();
  params2bp.key(Buffer.from('secret-key'));
  params2bp.hashLength(32);
  const bpKeyed = api.Blake2BpHasher.withParams(params2bp).update('hello').digest('hex');
  assert.equal(bpKeyed.length, 64);
  const params2sp = new api.Blake2SpParam();
  params2sp.key(Buffer.from('key'));
  params2sp.hashLength(16);
  assert.equal(api.Blake2SpHasher.withParams(params2sp).update('hello').digest('hex').length, 32);

  const derivedKey = api.Blake3Hasher.deriveKey('secret', Buffer.from('salt'));
  assert.equal(
    api.Blake3Hasher.newKeyed(derivedKey).update('hello world').digest('hex'),
    vectors.blake3Keyed,
  );
  const deriveHasher = api.Blake3Hasher.newDeriveKey('BLAKE3 2021-11-10 12:13:59 example context');
  deriveHasher.update('hello');
  assert.equal(deriveHasher.digest('hex'), vectors.blake3Derived);
  assert.equal(deriveHasher.digest('base64'), Buffer.from(vectors.blake3Derived, 'hex').toString('base64'));
  const resetHasher = new api.Blake3Hasher();
  resetHasher.update('stale');
  resetHasher.reset();
  resetHasher.update('hello');
  assert.equal(resetHasher.digest('hex'), vectors.blake3Hello);
  const keyed = api.Blake3Hasher.newKeyed(Buffer.alloc(32, 7));
  keyed.update('hello');
  assert.equal(keyed.digestBuffer().length, 32);

  const streamChunks = [];
  for (let i = 0; i < 64; i += 1) {
    streamChunks.push(Buffer.from([i & 0xff, (i * 7) & 0xff, (i * 13) & 0xff]));
  }
  const streamBuffer = Buffer.concat(streamChunks);
  assert.equal(
    await new api.Blake2BHasher().digestStream(streamOf(streamChunks)),
    api.blake2b(streamBuffer).toString('hex'),
  );
  assert.deepEqual(
    bytesOf(await new api.Blake2BHasher().digestStreamBuffer(streamOf(streamChunks))),
    bytesOf(api.blake2b(streamBuffer)),
  );
  const streamingHasher = new api.Blake2BHasher();
  streamingHasher.update('prefix');
  const streamed = await streamingHasher.digestStream(streamOf([Buffer.from('tail')]));
  assert.equal(
    streamed,
    new api.Blake2BHasher().update('prefix').update('tail').digest('hex'),
  );
  assert.equal(streamingHasher.digest('hex'), new api.Blake2BHasher().update('prefix').digest('hex'));
  await assert.rejects(
    () => new api.Blake2BHasher().digestStream(streamOf([Buffer.from('x')]), 'bogus'),
    /Invalid format/,
  );
  await assert.rejects(() =>
    new api.Blake2BHasher().digestStream(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.error(new Error('boom'));
        },
      }),
    ),
  );
  assert.equal(
    await new api.Blake3Hasher().digestStream(streamOf(streamChunks)),
    api.blake3(streamBuffer).toString('hex'),
  );
  const blake3Stream = new api.Blake3Hasher();
  blake3Stream.update('prefix');
  const expectedComposed = new api.Blake3Hasher().update('prefix').update('tail').digest('hex');
  assert.equal(await blake3Stream.digestStream(streamOf([Buffer.from('tail')])), expectedComposed);
  assert.equal(await blake3Stream.digestStream(streamOf([Buffer.from('tail')])), expectedComposed);
  assert.equal(blake3Stream.digest('hex'), new api.Blake3Hasher().update('prefix').digest('hex'));
  assert.deepEqual(
    bytesOf(await new api.Blake3Hasher().digestStreamBuffer(streamOf(streamChunks))),
    bytesOf(api.blake3(streamBuffer)),
  );
  await assert.rejects(
    () => new api.Blake3Hasher().digestStream(streamOf([Buffer.from('x')]), 'bogus'),
    /Invalid format/,
  );

  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  assert.equal(typeof esmApi.blake2b, 'function');
  assert.equal(esmApi.blake3('hello world').toString('hex'), vectors.blake3HelloWorld);

  return {
    result: {
      oneShot,
      params: {
        blake2b: vectors.blake2bParams,
        blake2s: vectors.blake2sParams,
        blake2bpKeyed: bpKeyed,
      },
      blake3: {
        keyed: vectors.blake3Keyed,
        derived: vectors.blake3Derived,
        reset: true,
      },
      streams: true,
      esm: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
