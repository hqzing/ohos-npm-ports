import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { endianness } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';

const upstream = 'murmurhash-native';
const portPackage = '@ohos-npm-ports/murmurhash-native';

const callbackResult = (fn, ...args) => new Promise((resolve, reject) => {
  fn(...args, (error, result) => error ? reject(error) : resolve(result));
});

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const murmur = requirePackage(upstream);
  const incremental = requirePackage(`${upstream}/incremental`);
  const stream = requirePackage(`${upstream}/stream`);
  const promisify = requirePackage(`${upstream}/promisify`);
  const hashNames = [
    'murmurHash',
    'murmurHash32',
    'murmurHash64',
    'murmurHash64x64',
    'murmurHash64x86',
    'murmurHash128',
    'murmurHash128x64',
    'murmurHash128x86',
  ];

  for (const name of hashNames) {
    assert.equal(typeof murmur[name], 'function', `missing ${name}`);
    assert.match(Function.prototype.toString.call(murmur[name]), /\[native code\]/,
      `${name} must come from the native addon`);
    for (const namespace of ['BE', 'LE', 'platform']) {
      assert.equal(typeof murmur[namespace][name], 'function', `missing ${namespace}.${name}`);
    }
  }
  assert.match(Function.prototype.toString.call(incremental.MurmurHash), /\[native code\]/,
    'incremental constructors must come from the native addon');

  assert.equal(murmur.murmurHash('hash me!'), 2061152078);
  assert.equal(murmur.murmurHash32('hash me!'), 2061152078);
  assert.equal(murmur.murmurHash('hash me!', 0x12345789), 1908692277);
  assert.equal(murmur.murmurHash(Buffer.from('hash me!'), 0x12345789), 1908692277);
  assert.equal(murmur.murmurHash('hash me!', 'utf8', 0x12345789), 1908692277);
  assert.equal(murmur.murmurHash('hash me!', 0x12345789, 'hex'), '71c45535');
  assert.equal(murmur.murmurHash('hash me!', 0x12345789, 'base64'),
    Buffer.from('71c45535', 'hex').toString('base64'));
  assert.equal(murmur.murmurHash('hash me!', 0x12345789, 'binary'),
    Buffer.from('71c45535', 'hex').toString('binary'));
  assert.deepEqual(murmur.murmurHash('hash me!', 0x12345789, 'buffer'),
    Buffer.from('71c45535', 'hex'));
  assert.equal(murmur.LE.murmurHash('hash me!', 0x12345789, 'hex'), '3555c471');
  assert.equal(murmur.BE.murmurHash('hash me!', 0x12345789, 'hex'), '71c45535');
  assert.equal(
    murmur.platform.murmurHash('hash me!', 0x12345789, 'hex'),
    murmur[endianness()].murmurHash('hash me!', 0x12345789, 'hex'),
    'platform namespace must match os.endianness()',
  );

  assert.equal(murmur.murmurHash64x64('hash me!'), '0f1d332959a7aa86');
  assert.equal(murmur.murmurHash64x86('hash me!'), '5d5eab229c13f8c8');
  assert.equal(murmur.murmurHash128x64('hash me!'), 'c43668294e89db0ba5772846e5804467');
  assert.equal(murmur.murmurHash128x86('hash me!'), 'c7009299985a5627a9280372a9280372');
  assert.equal(murmur.murmurHash128x64('hash me!', 0x12345789), '02c95106efc00f80e956a214c177a136');
  assert.equal(murmur.murmurHash128x86('hash me!', 0x12345789), '4c4b43cf432f88536918c98b6918c98b');

  const output = Buffer.alloc(12, 0xaa);
  const returned = murmur.murmurHash('hash me!', 0x12345789, output, 2, 2);
  assert.equal(returned, output);
  assert.equal(output.toString('hex'), 'aaaa71c4aaaaaaaaaaaaaaaa');

  const negative = Buffer.alloc(12, 0xaa);
  murmur.murmurHash('hash me!', 0x12345789, negative, -2, -2);
  assert.equal(negative.toString('hex'), 'aaaaaaaaaaaaaaaaaaaa5535');

  for (const [text, encoding] of [
    ['2042f37c6b6f', 'hex'],
    ['IELzfGtv', 'base64'],
    ['hash me!', 'ascii'],
    ['hash me!', 'utf8'],
  ]) {
    assert.equal(
      murmur.murmurHash(text, encoding, 0x12345789),
      murmur.murmurHash(Buffer.from(text, encoding), 0x12345789),
      `encoding mismatch for ${encoding}`,
    );
  }

  assert.throws(() => murmur.murmurHash(), /string or Buffer is required/);
  assert.throws(() => murmur.murmurHash({}), /string or Buffer is required/);
  assert.throws(() => murmur.murmurHash('', 0, 'invalid'), /Unknown output type/);
  assert.throws(() => murmur.murmurHash('', 'invalid-encoding'), /valid string encoding/);

  assert.equal(await callbackResult(murmur.murmurHash, 'hash me!', 0x12345789), 1908692277);
  assert.equal(await callbackResult(murmur.murmurHash128x64, 'hash me!'), 'c43668294e89db0ba5772846e5804467');
  const asyncOutput = Buffer.alloc(4);
  assert.equal(await callbackResult(murmur.murmurHash, 'hash me!', 0x12345789, asyncOutput), asyncOutput);
  assert.equal(asyncOutput.toString('hex'), '71c45535');

  const promised = promisify();
  assert.equal(await promised.murmurHashAsync('hash me!', 0x12345789), 1908692277);
  assert.equal(await promised.murmurHash128x64Async('hash me!'), 'c43668294e89db0ba5772846e5804467');
  assert.equal(await promised.LE.murmurHashAsync('hash me!', 0x12345789, 'hex'), '3555c471');

  const hasher = new incremental.MurmurHash128x64();
  assert.equal(hasher.total, 0);
  assert.equal(hasher.endianness, 'BE');
  assert.equal(hasher.isBusy, false);
  assert.equal(typeof hasher.SERIAL_BYTE_LENGTH, 'number');
  assert.ok(hasher.SERIAL_BYTE_LENGTH > 0);
  hasher.update('hash');
  assert.equal(hasher.total, 4);
  assert.equal(hasher.digest('hex'), '4ab2e1e022f63e2e9add75dfcea2dede');
  const serialized = hasher.serialize();
  assert.equal(typeof serialized, 'string');
  const restored = new incremental.MurmurHash128x64(serialized);
  assert.equal(restored.update(' me!').digest('hex'), 'c43668294e89db0ba5772846e5804467');
  const copy = new incremental.MurmurHash128x64();
  hasher.copy(copy);
  assert.equal(copy.update(' me!').digest('hex'), 'c43668294e89db0ba5772846e5804467');
  assert.equal(hasher.update(' me!').digest('hex'), 'c43668294e89db0ba5772846e5804467');
  const inc32 = new incremental.MurmurHash();
  assert.equal(inc32.update('hash').update(' me!').digest('hex'), '7adaaf4e');
  assert.equal(
    new incremental.MurmurHash128x86(0x12345789, 'LE').update('hash me!').digest('hex'),
    murmur.LE.murmurHash128x86('hash me!', 0x12345789, 'hex'),
  );
  assert.throws(
    () => new incremental.MurmurHash128x86(new incremental.MurmurHash128x64().serialize()),
    TypeError,
  );

  const asyncHasher = new incremental.MurmurHash128x86();
  await new Promise((resolve, reject) => {
    asyncHasher.update('hash', (error) => error ? reject(error) : resolve());
  });
  await new Promise((resolve, reject) => {
    asyncHasher.update(' me!', 'utf8', (error) => error ? reject(error) : resolve());
  });
  assert.equal(asyncHasher.digest('hex'), 'c7009299985a5627a9280372a9280372');

  assert.ok(Array.isArray(stream.getHashes()));
  for (const algorithm of ['murmurhash', 'murmurhash128x64', 'murmurhash128x86']) {
    assert.ok(stream.getHashes().includes(algorithm), `missing stream algorithm ${algorithm}`);
  }
  assert.equal(typeof stream.createHash('murmurhash32'), 'object');
  assert.throws(() => stream.createHash('unknown-algorithm'), /Algorithm not supported/);
  const streamHasher = stream.createHash('murmurhash128x64');
  assert.equal(streamHasher.update('hash').digest('hex'), '4ab2e1e022f63e2e9add75dfcea2dede');
  streamHasher.update(' me!');
  assert.equal(streamHasher.digest('hex'), 'c43668294e89db0ba5772846e5804467');

  const streamed = stream.createHash('murmurhash32');
  const chunks = [];
  await new Promise((resolve, reject) => {
    const input = Readable.from([Buffer.from('hash'), Buffer.from(' me!')]);
    input.on('error', reject);
    streamed.on('error', reject);
    streamed.on('data', (chunk) => chunks.push(chunk));
    streamed.on('end', resolve);
    input.pipe(streamed);
  });
  assert.deepEqual(Buffer.concat(chunks), murmur.murmurHash('hash me!', 0, 'buffer'));

  if (process.platform === 'openharmony') {
    const abi = process.versions.modules;
    const ohosFiles = [
      join(packageDir, 'prebuilds', 'openharmony-arm64', `murmurhash.abi${abi}.node`),
      join(packageDir, 'prebuilds', 'openharmony-arm64', `murmurhashincremental.abi${abi}.node`),
    ];
    for (const file of ohosFiles) {
      assert.ok(existsSync(file), `missing OpenHarmony addon: ${file}`);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `OpenHarmony addon must be a regular file: ${file}`);
      const header = readFileSync(file).subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
      assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
    }
    assert.ok(!existsSync(join(packageDir, 'build')), 'OHOS package must not keep a build directory');
    assert.ok(!existsSync(join(packageDir, 'lib')), 'OHOS package must not keep a lib directory');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    for (const base of ['murmurhash', 'murmurhashincremental']) {
      assert.ok(
        loaded.some((file) => file.endsWith(`/prebuilds/openharmony-arm64/${base}.abi${abi}.node`)),
        `OpenHarmony addon was not loaded: ${base}`,
      );
    }
  }

  if (mode === 'overrides' && process.platform !== 'openharmony') {
    const abi = process.versions.modules;
    const platformKey = `${process.platform}-${process.arch}`;
    const bundled = ['darwin-arm64', 'linux-x64'].includes(platformKey)
      && ['115', '127', '137', '141', '147'].includes(abi);
    if (bundled) {
      assert.ok(
        existsSync(join(packageDir, 'prebuilds', platformKey, `murmurhash.abi${abi}.node`)),
        'bundled desktop prebuild is missing',
      );
    } else {
      assert.ok(
        existsSync(join(packageDir, 'lib', 'Release', 'murmurhash.node')),
        'fallback native addon was not built during installation',
      );
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      hash32: 1908692277,
      hash128x64: 'c43668294e89db0ba5772846e5804467',
      hash128x86: 'c7009299985a5627a9280372a9280372',
      vectors: 6,
      outputTypes: true,
      providedBuffers: true,
      encodings: true,
      async: true,
      promise: true,
      incremental: true,
      incrementalAsync: true,
      stream: true,
      errors: true,
    },
    assets: [],
  };
}
