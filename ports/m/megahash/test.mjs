import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'megahash';
const portPackage = '@ohos-npm-ports/megahash';

function requireNativeAddon(MegaHash) {
  assert.equal(typeof MegaHash, 'function');
  assert.match(Function.prototype.toString.call(MegaHash.prototype._set), /\[native code\]/);
  assert.match(Function.prototype.toString.call(MegaHash.prototype._get), /\[native code\]/);
}

function iterateKeys(hash) {
  const keys = [];
  let key = hash.nextKey();
  while (key !== undefined) {
    keys.push(key);
    key = hash.nextKey(key);
  }
  return keys;
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('megahash/package.json');
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const MegaHash = requirePackage('megahash');
  requireNativeAddon(MegaHash);

  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    assert.equal(pkg.dependencies?.bindings, undefined);
    if (process.platform === 'openharmony') {
      const prebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'megahash.node');
      assert.ok(existsSync(prebuild), 'missing OpenHarmony prebuild');
      const stat = lstatSync(prebuild);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'prebuild must be a regular file');
      assert.ok(stat.size > 0, 'prebuild must not be empty');
      assert.equal(stat.mode & 0o111, 0, 'prebuild must not be executable');
      assert.equal(requirePackage(prebuild).MegaHash, MegaHash,
        'loader must select the packaged OpenHarmony prebuild');
      assert.ok(!existsSync(join(packageRoot, 'build')),
        'OpenHarmony install must not compile another addon');
      const header = readFileSync(prebuild).subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(header[4], 2, 'prebuild must be a 64-bit ELF');
      assert.equal(header[5], 1, 'prebuild must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'prebuild must target AArch64');
    }
  }

  // Basic set/get semantics and return codes.
  const basic = new MegaHash();
  assert.equal(basic.stats().numKeys, 0);
  assert.equal(basic.length(), 0);
  assert.equal(basic.get('missing'), undefined);
  assert.equal(basic.has('missing'), false);
  assert.equal(basic.nextKey(), undefined);
  assert.equal(basic.set('hello', 'there'), 1);
  assert.equal(basic.set('hello', 'foobar'), 2);
  assert.equal(basic.get('hello'), 'foobar');
  assert.equal(basic.has('hello'), true);
  assert.equal(basic.length(), 1);
  assert.equal(basic.nextKey(), 'hello');
  assert.equal(basic.nextKey('hello'), undefined);
  assert.equal(basic.delete('hello'), true);
  assert.equal(basic.delete('hello'), false);
  assert.equal(basic.remove, basic.delete);

  // Value type fidelity.
  const types = new MegaHash();
  const objectValue = { nested: [1, 2, { ok: true }], text: 'OpenHarmony' };
  types.set('string', 'there');
  types.set('unicode-value', 'OpenHarmony 😃 你好');
  types.set('unicode-key-😃', 'there');
  types.set('empty-string', '');
  types.set('null', null);
  types.set('true', true);
  types.set('false', false);
  types.set('zero', 0);
  types.set('int', -42);
  types.set('float', 42.8);
  types.set('negative-float', -9999.55);
  types.set('bigint', 9007199254740993n);
  types.set('negative-bigint', -9007199254740992n);
  types.set('object', objectValue);
  const bufferValue = Buffer.from([0, 1, 2, 0xff, 0xfe]);
  types.set('buffer', bufferValue);
  types.set('empty-buffer', Buffer.alloc(0));
  const binaryKey = Buffer.from([0, 1, 2, 0, 255]);
  types.set(binaryKey, Buffer.from('binary-key-value'));
  types.set(4, 772);
  types.set(5, 9.99999999);
  assert.equal(types.get('string'), 'there');
  assert.equal(types.get('unicode-value'), 'OpenHarmony 😃 你好');
  assert.equal(types.get('unicode-key-😃'), 'there');
  assert.equal(types.get('empty-string'), '');
  assert.equal(types.get('null'), null);
  assert.equal(types.get('true'), true);
  assert.equal(types.get('false'), false);
  assert.equal(types.get('zero'), 0);
  assert.equal(types.get('int'), -42);
  assert.equal(types.get('float'), 42.8);
  assert.equal(types.get('negative-float'), -9999.55);
  assert.equal(types.get('bigint'), 9007199254740993n);
  assert.equal(types.get('negative-bigint'), -9007199254740992n);
  assert.deepEqual(types.get('object'), objectValue);
  assert.ok(Buffer.isBuffer(types.get('buffer')));
  assert.deepEqual(types.get('buffer'), bufferValue);
  assert.ok(Buffer.isBuffer(types.get('empty-buffer')));
  assert.equal(types.get('empty-buffer').length, 0);
  assert.equal(types.get(binaryKey).toString(), 'binary-key-value');
  assert.equal(types.get(4), 772);
  assert.equal(types.get(5), 9.99999999);
  assert.equal(types.stats().numKeys, 19);

  // Empty keys are rejected for every key-taking operation.
  for (const operation of [
    () => basic.set('', 'value'),
    () => basic.set(Buffer.alloc(0), 'value'),
    () => basic.get(''),
    () => basic.has(''),
    () => basic.remove(''),
  ]) {
    assert.throws(operation, /Key must have length/);
  }

  // Reindexing, large values, iteration, and removal.
  const large = new MegaHash();
  const total = 10000;
  for (let index = 0; index < total; index += 1) {
    assert.equal(large.set(`key${index}`, `value here ${index}`), 1);
  }
  assert.equal(large.length(), total);
  const largeStats = large.stats();
  assert.equal(largeStats.numKeys, total);
  assert.ok(largeStats.numIndexes > 1, 'expected reindexing to add nested indexes');
  for (let index = 0; index < total; index += 1) {
    assert.equal(large.get(`key${index}`), `value here ${index}`);
  }
  const allKeys = iterateKeys(large);
  assert.equal(allKeys.length, total);
  assert.equal(new Set(allKeys).size, total);
  for (let index = 0; index < total; index += 2) {
    assert.equal(large.remove(`key${index}`), true);
  }
  assert.equal(large.length(), total / 2);
  assert.equal(large.get('key0'), undefined);
  assert.equal(large.has('key1'), true);
  const remainingKeys = iterateKeys(large);
  assert.equal(remainingKeys.length, total / 2);
  assert.ok(remainingKeys.every((key) => /^key\d*[13579]$/.test(key)));
  assert.equal(large.nextKey('missing-key'), undefined);

  // Collision-heavy keys and replacements.
  const collisions = new MegaHash();
  for (let index = 0; index < 10000; index += 1) {
    collisions.set(`key${index}`, `value here ${index}`);
  }
  collisions.set('4723640122', 'value1');
  collisions.set('4723640123', 'value2');
  assert.equal(collisions.get('4723640122'), 'value1');
  assert.equal(collisions.get('4723640123'), 'value2');
  collisions.set('4723640122', 'value1_REPLACED');
  assert.equal(collisions.get('4723640122'), 'value1_REPLACED');
  assert.equal(collisions.get('4723640123'), 'value2');

  // Clear all, thick slices, and thin slices.
  const cleared = new MegaHash();
  for (let index = 0; index < 1000; index += 1) {
    cleared.set(`key${index}`, `value here ${index}`);
  }
  let previousCount = cleared.stats().numKeys;
  for (let slice = 0; slice < 256; slice += 1) {
    cleared.clear(slice);
    const count = cleared.stats().numKeys;
    assert.ok(count <= previousCount, 'clear(slice) must not add keys');
    previousCount = count;
  }
  let stats = cleared.stats();
  assert.equal(stats.numKeys, 0);
  assert.equal(stats.dataSize, 0);
  assert.equal(stats.metaSize, 0);
  assert.equal(stats.numIndexes, 1);
  for (let index = 0; index < 1000; index += 1) {
    cleared.set(`key${index}`, `value here ${index}`);
  }
  assert.equal(cleared.clear(0, 0), undefined);
  assert.ok(cleared.stats().numKeys <= 1000);
  cleared.clear();
  stats = cleared.stats();
  assert.equal(stats.numKeys, 0);
  assert.equal(stats.dataSize, 0);
  assert.equal(stats.metaSize, 0);
  assert.equal(stats.numIndexes, 1);

  return {
    result: {
      native: true,
      setReturnCodes: true,
      valueTypes: 19,
      emptyKeyChecks: true,
      reindexedKeys: total,
      iteration: true,
      removals: total / 2,
      collisionReplace: true,
      sliceClear: true,
    },
    assets: [],
  };
}
