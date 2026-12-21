import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';

const upstream = 'xxhash-addon';
const portPackage = '@ohos-npm-ports/xxhash-addon';

const PRIME32 = 2654435761;
const PRIME32_BIG = 2654435761n;
const PRIME64_BIG = 11400714785074694797n;
const U64_MASK = 0xffffffffffffffffn;

function fillSanityBuffer(length) {
  const buffer = Buffer.allocUnsafe(length);
  let generator = PRIME32_BIG;
  for (let index = 0; index < length; index += 1) {
    buffer[index] = Number((generator >> 56n) & 0xffn);
    generator = (generator * PRIME64_BIG) & U64_MASK;
  }
  return buffer;
}

const sanityBuffer = fillSanityBuffer(2367);
const secret = sanityBuffer.subarray(7, 7 + 136 + 11);
const seed32Buffer = Buffer.from([0x9e, 0x37, 0x79, 0xb1]);
const seed64Buffer = Buffer.from([0x9e, 0x37, 0x79, 0xb1, 0x85, 0xeb, 0xca, 0x8d]);

const hex64 = (value) => (BigInt(value) & U64_MASK).toString(16).padStart(16, '0');
const hex128 = (low, high) => hex64(high) + hex64(low);

function assertDigestFormats(label, Cls, width, input) {
  const digest = Cls.hash(input);
  const intValue = Cls.hashInt(input);
  const hexValue = Cls.hashHex(input);
  assert.ok(Buffer.isBuffer(digest), `${label}: hash() must return a Buffer`);
  assert.equal(digest.length, width, `${label}: digest width`);
  assert.equal(hexValue.length, width * 2, `${label}: hex width`);
  assert.equal(hexValue, hexValue.toLowerCase(), `${label}: hex must be lowercase`);
  assert.equal(digest.toString('hex'), hexValue, `${label}: hash() and hashHex() disagree`);
  assert.equal(intValue.toString(16).padStart(width * 2, '0'), hexValue, `${label}: hashInt() mismatch`);
  return hexValue;
}

function assertVector(Cls, input, seed, expectedHex, expectedInt, ctorArg = seed) {
  const data = sanityBuffer.subarray(0, input);
  assertDigestFormats(`${Cls.name}[${input}]`, Cls, Cls.byteLength, data);
  if (seed === 0 || seed === 0n) {
    assert.equal(Cls.hashHex(data), expectedHex);
    assert.equal(Cls.hashInt(data), expectedInt);
  }
  const bound = Cls.withSeed(seed);
  assert.equal(bound.hashHex(data), expectedHex);
  assert.equal(bound.hashInt(data), expectedInt);
  assert.equal(bound.hash(data).toString('hex'), expectedHex);
  assert.equal(bound.createHasher().update(data).digestHex(), expectedHex);
  const hasher = new Cls(ctorArg).update(data.subarray(0, input >> 1)).update(data.subarray(input >> 1));
  assert.equal(hasher.digestHex(), expectedHex);
  hasher.reset().update(data);
  assert.equal(hasher.digestHex(), expectedHex);
}

export default async function test({ requirePackage, resolvePackage, importPackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const { XXHash32, XXHash64, XXHash3, XXHash128 } = requirePackage(upstream);
  for (const [name, Cls, width] of [
    ['XXHash32', XXHash32, 4],
    ['XXHash64', XXHash64, 8],
    ['XXHash3', XXHash3, 8],
    ['XXHash128', XXHash128, 16],
  ]) {
    assert.equal(typeof Cls, 'function', `${name} export is missing`);
    assert.equal(Cls.byteLength, width, `${name}.byteLength`);
    assert.equal(new Cls().byteLength, width, `${name} instance byteLength`);
  }

  if (mode === 'overrides') {
    const packageDir = dirname(manifestPath);
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'addon.napi.node');
    assert.ok(existsSync(prebuild), 'OpenHarmony arm64 prebuild is missing from the port package');
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');

    if (process.platform === 'openharmony') {
      const packageRequire = createRequire(manifestPath);
      const resolved = packageRequire('node-gyp-build').path(packageDir);
      assert.equal(resolve(resolved), prebuild, 'loader must select the OpenHarmony prebuild');
      const native = requirePackage(prebuild);
      assert.equal(typeof native.xxh3HashHex, 'function');
      assert.match(Function.prototype.toString.call(native.xxh3HashHex), /\[native code\]/,
        'the native OpenHarmony addon must be loaded');
      const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        sharedObjects.some((file) => file.endsWith('/prebuilds/openharmony-arm64/addon.napi.node')),
        `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
      );
    }
  }

  // Official upstream xxHash sanity vectors across all four algorithms.
  const vectors32 = [
    [0, 0, 0x02cc5d05],
    [1, 0, 0xcf65b03e],
    [14, PRIME32, 0x6af1d1fe],
    [222, 0, 0x5bd11dbd],
  ];
  for (const [length, seed, expected] of vectors32) {
    assertVector(XXHash32, length, seed, expected.toString(16).padStart(8, '0'), expected >>> 0,
      seed === PRIME32 ? seed32Buffer : seed);
  }

  const vectors64 = [
    [0, 0n, 0xef46db3751d8e999n],
    [1, 0n, 0xe934a84adb052768n],
    [14, PRIME32_BIG, 0xc3bd6bf63deb6df0n],
    [222, PRIME32_BIG, 0x20cb8ab7ae10c14an],
  ];
  for (const [length, seed, expected] of vectors64) {
    assertVector(XXHash64, length, seed, hex64(expected), expected, seed === PRIME32_BIG ? seed32Buffer : seed);
  }

  const vectors3 = [
    [0, 0n, 0x2d06800538d394c2n],
    [1, 0n, 0xc44bdff4074eecdbn],
    [195, PRIME64_BIG, 0xba68003d370cb3d9n],
    [403, 0n, 0xcdeb804d65c6dea4n],
    [2367, PRIME64_BIG, 0xd2db3415b942b42an],
  ];
  for (const [length, seed, expected] of vectors3) {
    assertVector(XXHash3, length, seed, hex64(expected), expected, seed === PRIME64_BIG ? seed64Buffer : seed);
  }

  const vectors128 = [
    [0, 0n, 0x6001c324468d497fn, 0x99aa06d3014798d8n],
    [1, PRIME32_BIG, 0xb53d5557e7f76f8dn, 0x89b99554ba22467cn],
    [403, PRIME64_BIG, 0x6259f6ecfd6443fdn, 0xbed311971e0be8f2n],
    [2367, 0n, 0xcb37aeb9e5d361edn, 0xe89c0f6ff369b427n],
  ];
  for (const [length, seed, low, high] of vectors128) {
    assertVector(
      XXHash128,
      length,
      seed,
      hex128(low, high),
      (high << 64n) | low,
      seed === PRIME64_BIG ? seed64Buffer : seed === PRIME32_BIG ? seed32Buffer : seed,
    );
  }

  // Custom-secret vectors and mutability guarantees.
  const xxh3Secret = XXHash3.withSecret(secret);
  assert.equal(xxh3Secret.hashHex(sanityBuffer.subarray(0, 0)), '3559d64878c5c66c');
  assert.equal(xxh3Secret.hashHex(sanityBuffer.subarray(0, 2048)), 'd32e975821d6519f');
  const xxh128Secret = XXHash128.withSecret(secret);
  assert.equal(xxh128Secret.hashHex(sanityBuffer.subarray(0, 0)), '5f70f4ea232f1d38005923cceecbe8ae');
  const mutableSecret = Buffer.from(secret);
  const stableSecret = XXHash3.withSecret(mutableSecret);
  const beforeMutation = stableSecret.hashHex(sanityBuffer.subarray(0, 2048));
  mutableSecret.fill(0);
  assert.equal(stableSecret.hashHex(sanityBuffer.subarray(0, 2048)), beforeMutation);
  assert.equal(
    XXHash3.withSecretAndSeed(secret, 0n).hashHex(sanityBuffer.subarray(0, 240)),
    XXHash3.withSeed(0n).hashHex(sanityBuffer.subarray(0, 240)),
  );
  assert.equal(
    XXHash3.withSecretAndSeed(secret, 0n).hashHex(sanityBuffer.subarray(0, 241)),
    xxh3Secret.hashHex(sanityBuffer.subarray(0, 241)),
  );

  // Input forms, clone/reset, and one-argument map safety.
  const payload = 'OpenHarmony 你好 xxHash 🚀';
  const payloadBytes = Buffer.from(payload, 'utf8');
  for (const Cls of [XXHash32, XXHash64, XXHash3, XXHash128]) {
    const expected = Cls.hashHex(payloadBytes);
    assert.equal(Cls.hashHex(payload), expected);
    assert.equal(Cls.hashHex(new Uint8Array(payloadBytes)), expected);
    assert.equal(Cls.hashHex(new DataView(payloadBytes.buffer, payloadBytes.byteOffset, payloadBytes.byteLength)), expected);
    assert.equal(Cls.hashHex(payloadBytes.buffer.slice(payloadBytes.byteOffset, payloadBytes.byteOffset + payloadBytes.byteLength)), expected);
    assert.deepEqual(['a', 'b', 'c'].map(Cls.hashHex), ['a', 'b', 'c'].map((value) => Cls.hashHex(value)));
    const original = new Cls().update('prefix-').update(payloadBytes);
    const clone = original.clone();
    assert.equal(original.digestHex(), clone.digestHex());
    original.update('branch-a');
    clone.update('branch-b');
    assert.notEqual(original.digestHex(), clone.digestHex());
    assert.equal(original.reset(), original);
    assert.equal(original.update(payloadBytes).digestHex(), expected);
  }

  // Streams, async iteration, and error validation.
  const joined = Buffer.concat([Buffer.from('stream-'), payloadBytes, Buffer.from('-tail')]);
  const nodeStream = Readable.from([Buffer.from('stream-'), payloadBytes, Buffer.from('-tail')]);
  assert.equal(await XXHash3.hashStreamHex(nodeStream), XXHash3.hashHex(joined));
  async function* asyncChunks() {
    for (const chunk of [Buffer.from('stream-'), payloadBytes, Buffer.from('-tail')]) {
      await Promise.resolve();
      yield chunk;
    }
  }
  assert.equal(await XXHash128.hashStreamHex(asyncChunks()), XXHash128.hashHex(joined));
  assert.equal(await XXHash64.hashStreamInt([Buffer.from('stream-'), payloadBytes, Buffer.from('-tail')]), XXHash64.hashInt(joined));
  assert.equal(XXHash32.withSeed(PRIME32).hashHex('seed'), XXHash32.withSeed(seed32Buffer).hashHex('seed'));
  assert.equal(XXHash64.withSeed(PRIME64_BIG).hashHex('seed'), XXHash64.withSeed(seed64Buffer).hashHex('seed'));

  assert.throws(() => XXHash3.hash(42), TypeError);
  assert.throws(() => XXHash32.withSeed(-1), RangeError);
  assert.throws(() => XXHash64.withSeed(1n << 64n), RangeError);
  assert.throws(() => XXHash3.withSecret(Buffer.alloc(135)), RangeError);
  await assert.rejects(() => XXHash3.hashStream('not-a-stream'), TypeError);

  const esm = await importPackage(upstream);
  assert.equal(esm.XXHash32, XXHash32);
  assert.equal(esm.XXHash128, XXHash128);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      vectors: vectors32.length + vectors64.length + vectors3.length + vectors128.length,
      native: true,
      secretSupport: true,
      streaming: true,
      inputTypes: true,
      errorChecks: true,
      esmInterop: true,
    },
    assets: [],
  };
}
