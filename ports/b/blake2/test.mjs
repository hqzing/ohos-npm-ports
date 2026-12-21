import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'blake2';
const portPackage = '@ohos-npm-ports/blake2';

const BLAKE2B_EMPTY = '786a02f742015903c6c6fd852552d272912f4740e15847618a86e217f71f5419d25e1031afee585313896444934eb04b903a685b1448b755d56f701afe9be2ce';
const BLAKE2S_EMPTY = '69217a3079908094e11121d042354a7c1f55b6482ca1a51e1b250dfd1ed0eef9';
const BLAKE2B_TEST_16 = '44a8995dd50b6657a037a7839304535b';
const BLAKE2BP_TEST_16 = 'b05d873b25b38f2a87544dc6c7fad04d';
const BLAKE2S_TEST_16 = 'e9ddd9926b9dcb382e09be39ba403d2c';
const BLAKE2SP_TEST_16 = 'ef8ec7f654a5c35898b7b0e4ab13c174';

const unkeyedVectors = {
  blake2b: ['72', 'fafa573a4caaa6d0367f122a3f40d74a61513cfa7bad05259ffe674eb7c10ae38b5e4271287c74b72d88f79019004acf95316d4142294db0b32cb69d1139f376'],
  blake2bp: ['72', '4845cb101d0b7928ea5f8eb28ba835a33cfcea47d4cb25f4e22d2185829c11510e891199e5aa20647646de3ba3935841b60f6e68276bd372539d44814b34e1c0'],
  blake2s: ['72', '449f3b2973d6be27a153cee82638d58ed6be0c358dca9af3d73e5a5e17a9849f'],
  blake2sp: ['72', 'db4ab5f0d3bc4b535b0c1297d49d1283e4ae393a6ce1e09336d78f9e5f3e72c3'],
};

const keyedVectors = {
  blake2b: ['', '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f', '10ebb67700b1868efb4417987acf4690ae9d972fb7a590c2f02871799aaa4786b5e996e8f0f4eb981fc214b005f42d2ff4233499391653df7aefcbc13fc51568'],
  blake2bp: ['', '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f', '9d9461073e4eb640a255357b839f394b838c6ff57c9b686a3f76107c1066728f3c9956bd785cbc3bf79dc2ab578c5a0c063b9d9c405848de1dbe821cd05c940a'],
  blake2s: ['', '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', '48a8997da407876b3d79c0d92325ad3b89cbb754d86ab71aee047ad345fd2c49'],
  blake2sp: ['', '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', '715cb13895aeb678f6124160bff21465b30f4f6874193fc851b4621043f09cc6'],
};

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision, projectDir }) {
  const manifestPath = resolvePackage('blake2/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const blake2 = requirePackage('blake2');
  assert.equal(typeof blake2.Hash, 'function');
  assert.equal(typeof blake2.createHash, 'function');
  assert.equal(typeof blake2.KeyedHash, 'function');
  assert.equal(typeof blake2.createKeyedHash, 'function');

  if (mode === 'overrides') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'blake2.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 prebuild');
    assert.ok(!pkg.files.includes('build'), 'local build outputs must not be published');
  }

  if (process.platform === 'openharmony') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'blake2.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 prebuild');
    assert.ok(!existsSync(join(packageDir, 'build')), 'OpenHarmony package must not carry local build outputs');
    const binding = requirePackage(prebuild);
    assert.equal(typeof binding.Hash, 'function');
    assert.match(Function.prototype.toString.call(binding.Hash), /\[native code\]/);
    assert.throws(() => binding.Hash('blake2b'), /must be called with new/);
    const maps = readFileSync('/proc/self/maps', 'utf8');
    assert.ok(maps.includes(prebuild), 'loader did not dlopen the packaged OpenHarmony prebuild');
  } else if (mode === 'overrides') {
    assert.ok(existsSync(join(packageDir, 'build', 'Release', 'blake2.node')),
      'desktop source build must provide build/Release/blake2.node');
  }

  assert.equal(blake2.createHash('blake2b').digest('hex'), BLAKE2B_EMPTY);
  assert.equal(blake2.createHash('blake2s').digest('hex'), BLAKE2S_EMPTY);
  assert.deepEqual(blake2.createHash('blake2b').digest(), Buffer.from(BLAKE2B_EMPTY, 'hex'));

  const customLengths = [
    ['blake2b', BLAKE2B_TEST_16],
    ['blake2bp', BLAKE2BP_TEST_16],
    ['blake2s', BLAKE2S_TEST_16],
    ['blake2sp', BLAKE2SP_TEST_16],
  ];
  for (const [algorithm, expected] of customLengths) {
    const hash = blake2.createHash(algorithm, { digestLength: 16 });
    hash.update(Buffer.from('test'));
    assert.equal(hash.digest('hex'), expected, `custom length mismatch for ${algorithm}`);
  }

  for (const [algorithm, [inputHex, expected]] of Object.entries(unkeyedVectors)) {
    const hash = blake2.createHash(algorithm);
    hash.update(Buffer.from(inputHex, 'hex'));
    assert.equal(hash.digest('hex'), expected, `unkeyed vector mismatch for ${algorithm}`);
  }
  for (const [algorithm, [inputHex, keyHex, expected]] of Object.entries(keyedVectors)) {
    const hash = blake2.createKeyedHash(algorithm, Buffer.from(keyHex, 'hex'));
    hash.update(Buffer.from(inputHex, 'hex'));
    assert.equal(hash.digest('hex'), expected, `keyed vector mismatch for ${algorithm}`);
  }

  const original = blake2.createHash('blake2b');
  original.update(Buffer.from('test'));
  const copy = original.copy();
  copy.update(Buffer.from('more'));
  const originalAgain = original.copy();
  assert.equal(original.digest('hex'), 'a71079d42853dea26e453004338670a53814b78137ffbed07603a41d76a483aa9bc33b582f77d30a65e6f29a896c0411f38312e1d66e0bf16386c86a89bea572');
  assert.notEqual(copy.digest('hex'), originalAgain.digest('hex'));

  assert.throws(() => blake2.createHash('unknown'), /must be/);
  assert.throws(() => blake2.createKeyedHash('blake2b', Buffer.alloc(65)), /64 bytes or smaller/);
  assert.throws(() => blake2.createHash('blake2s', { digestLength: 33 }), /between 1 and 32/);
  const spent = blake2.createHash('blake2b');
  spent.digest();
  assert.throws(() => spent.digest(), /Not initialized/);

  const streamed = blake2.createHash('blake2b');
  streamed.setEncoding('hex');
  const resultPromise = new Promise((resolve, reject) => {
    streamed.on('data', resolve);
    streamed.on('error', reject);
  });
  streamed.write(Buffer.from('te'));
  streamed.end(Buffer.from('st'));
  const streamedDigest = await resultPromise;
  assert.equal(streamedDigest, 'a71079d42853dea26e453004338670a53814b78137ffbed07603a41d76a483aa9bc33b582f77d30a65e6f29a896c0411f38312e1d66e0bf16386c86a89bea572');

  const cli = run(process.execPath, [join(packageDir, 'b2sum.js'), 'blake2b'], {
    cwd: projectDir,
    input: 'test',
    capture: true,
  });
  assert.equal(cli.stdout.trim(), 'a71079d42853dea26e453004338670a53814b78137ffbed07603a41d76a483aa9bc33b582f77d30a65e6f29a896c0411f38312e1d66e0bf16386c86a89bea572');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      variants: Object.keys(unkeyedVectors).length,
      keyedVariants: Object.keys(keyedVectors).length,
      customDigestLength: customLengths.length,
      copyIndependent: true,
      streamDigest: true,
      cliDigest: true,
    },
    assets: [],
  };
}
