import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'cbor-extract';
const portPackage = '@ohos-npm-ports/cbor-extract';

const fixstr = (value) => {
  const bytes = Buffer.from(value);
  assert.ok(bytes.length <= 31, 'fixstr test value is too long');
  return Buffer.concat([Buffer.from([0x60 | bytes.length]), bytes]);
};

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('cbor-extract/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const addon = requirePackage('cbor-extract');
  assert.equal(typeof addon.extractStrings, 'function');
  assert.match(Function.prototype.toString.call(addon.extractStrings), /\[native code\]/,
    'the native addon must be loaded');
  const { extractStrings } = addon;

  let source = Buffer.concat([fixstr('abc'), fixstr('é!')]);
  assert.deepEqual(extractStrings(1, source.length, 3, source), ['abc', 'é!']);

  source = Buffer.concat([fixstr('abc'), Buffer.alloc(41, 0x01), fixstr('def')]);
  assert.deepEqual(extractStrings(1, source.length, 3, source), ['abc', 'def']);

  source = fixstr('你好');
  assert.equal(extractStrings(1, source.length, 6, source), '你好');

  source = Buffer.concat([Buffer.from([0xd9, 11]), Buffer.from('OpenHarmony')]);
  assert.equal(extractStrings(2, source.length, 11, source), 'OpenHarmony');

  source = Buffer.concat([Buffer.from([0xda, 0x01, 0x00]), Buffer.alloc(256, 0x62)]);
  assert.equal(extractStrings(3, source.length, 256, source), 'b'.repeat(256));

  source = Buffer.concat([Buffer.from([0xdb, 0x00, 0x00, 0x00, 0x06]), Buffer.from('native')]);
  assert.equal(extractStrings(5, source.length, 6, source), 'native');

  const bin = Buffer.from([0xc4, 0x03, 0x01, 0x02, 0x03]);
  source = Buffer.concat([fixstr('abc'), bin, fixstr('世界')]);
  assert.deepEqual(extractStrings(1, source.length, 3, source), ['abc', '世界']);

  const nestedMap = Buffer.concat([
    Buffer.from([0x82]),
    fixstr('name'), fixstr('OpenHarmony'),
    fixstr('nested'), Buffer.from([0x93]), fixstr('hello'), Buffer.from([0x2a]), fixstr('世界'),
  ]);
  const nested = extractStrings(2, nestedMap.length, 4, nestedMap);
  assert.ok(Array.isArray(nested) && nested.length === 2);
  assert.ok(nested[0].includes('OpenHarmony'));
  assert.ok(nested[0].includes('hello'));
  assert.equal(nested[1], '世界');

  // A declared binary length that reaches the end must not wrap the scan position.
  const prefix = Buffer.from([0x79, 0x01, 0x00]);
  for (const binaryHeader of [[0x5a, 0xff, 0xff, 0xff, 0xfb], [0x5a, 0xff, 0xff, 0xff, 0xff], [0x59, 0xff, 0xff]]) {
    const scanSource = Buffer.concat([prefix, Buffer.alloc(256, 0x61), Buffer.from(binaryHeader), Buffer.from([0x01])]);
    assert.equal(extractStrings(prefix.length, scanSource.length, 256, scanSource), 'a'.repeat(256));
  }

  const twoBytes = Buffer.from('ab');
  assert.throws(() => extractStrings(0, 2, 3, twoBytes),
    (error) => error instanceof TypeError && /Unexpected end of buffer reading string/.test(error.message));
  assert.throws(() => extractStrings(4, 3, 0, Buffer.from('abc')),
    (error) => error instanceof TypeError && /Unexpected end of buffer reading string/.test(error.message));
  assert.throws(() => extractStrings(0, 1, 0),
    (error) => error instanceof TypeError && /Unexpected buffer type, expected a Buffer/.test(error.message));

  if (mode === 'overrides') {
    const packageRoot = dirname(manifestPath);
    assert.ok(!existsSync(join(packageRoot, 'build')), 'the port must not compile another addon during installation');
    if (process.platform === 'openharmony') {
      const prebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'node.napi.glibc.node');
      assert.ok(existsSync(prebuild), 'OpenHarmony N-API prebuild is missing from the port package');
      const stat = lstatSync(prebuild);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'the prebuild must be a regular file');
      assert.ok(stat.size > 0, 'OpenHarmony N-API prebuild is empty');
      assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
      assert.equal(requirePackage(prebuild), addon, 'loader must select the OpenHarmony prebuild');
    } else {
      const platformPackage = `@ohos-npm-ports/cbor-extract-${process.platform}-${process.arch}`;
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        loaded.some((file) => file.includes(`/node_modules/${platformPackage}/`)),
        `the desktop platform package was not loaded: ${loaded.join(', ')}`,
      );
    }
  }

  return {
    result: {
      native: true,
      latin1AndUtf8: true,
      stringFormats: true,
      binarySkipping: true,
      nestedMap: true,
      scanBounds: true,
      errorChecks: true,
    },
    assets: [],
  };
}
