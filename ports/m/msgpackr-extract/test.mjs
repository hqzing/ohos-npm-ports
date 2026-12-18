import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const fixstr = (value) => {
  const bytes = Buffer.from(value);
  assert.ok(bytes.length <= 31, 'fixstr test value is too long');
  return Buffer.concat([Buffer.from([0xa0 | bytes.length]), bytes]);
};

const extract = (extractStrings, source) =>
  extractStrings(0, source.length, new Uint8Array(source).buffer);

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = requirePackage('msgpackr-extract/package.json');
  assert.equal(pkg.name, mode === 'overrides' ? '@ohos-npm-ports/msgpackr-extract' : 'msgpackr-extract');
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const { extractStrings } = requirePackage('msgpackr-extract');
  assert.equal(typeof extractStrings, 'function');

  // Latin-1 fixstr and UTF-8 strings, including upstream's multi-string split.
  assert.deepEqual(
    extract(extractStrings, Buffer.concat([fixstr('abc'), fixstr('é!')])),
    ['abc', 'é!'],
  );
  assert.deepEqual(
    extract(extractStrings, Buffer.concat([fixstr('abc'), Buffer.alloc(41, 0x01), fixstr('def')])),
    ['abc', 'def'],
  );
  assert.equal(extract(extractStrings, fixstr('OpenHarmony 你好')), 'OpenHarmony 你好');

  // str8, str16, and str32 string formats.
  assert.equal(
    extract(extractStrings, Buffer.concat([Buffer.from([0xd9, 11]), Buffer.from('OpenHarmony')])),
    'OpenHarmony',
  );
  assert.equal(
    extract(extractStrings, Buffer.concat([Buffer.from([0xda, 0x01, 0x00]), Buffer.alloc(256, 0x62)])),
    'b'.repeat(256),
  );
  assert.equal(
    extract(extractStrings, Buffer.concat([Buffer.from([0xdb, 0x00, 0x00, 0x00, 0x06]), Buffer.from('native')])),
    'native',
  );

  // Skip non-string tokens (bin 8) and parse strings nested in a map/array.
  const bin = Buffer.from([0xc4, 0x03, 0x01, 0x02, 0x03]);
  assert.equal(extract(extractStrings, Buffer.concat([bin, fixstr('after-bin')])), 'after-bin');
  const nestedMap = Buffer.concat([
    Buffer.from([0x82]),
    fixstr('name'), fixstr('OpenHarmony'),
    fixstr('nested'), Buffer.from([0x93]), fixstr('hello'), Buffer.from([0x2a]), fixstr('世界'),
  ]);
  const nested = extract(extractStrings, nestedMap);
  assert.ok(Array.isArray(nested) && nested.length === 2);
  assert.ok(nested[0].includes('OpenHarmony'));
  assert.ok(nested[0].includes('hello'));
  assert.equal(nested[1], '世界');

  // Argument and buffer range validation from the native addon.
  const oneByte = new Uint8Array([0xbf]).buffer;
  assert.throws(() => extractStrings(0, 32, oneByte), RangeError);
  assert.throws(() => extractStrings(1, 0, oneByte), RangeError);
  assert.throws(() => extractStrings(0, 1), TypeError);
  assert.throws(() => extractStrings('a', 1, oneByte), TypeError);

  if (mode === 'overrides') {
    const packageRoot = dirname(resolvePackage('msgpackr-extract/package.json'));
    assert.ok(!existsSync(join(packageRoot, 'build')), 'the port must not compile another addon during installation');
    if (process.platform === 'openharmony') {
      const prebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'node.napi.glibc.node');
      assert.ok(existsSync(prebuild), 'OpenHarmony N-API prebuild is missing from the port package');
      assert.ok(statSync(prebuild).size > 0, 'OpenHarmony N-API prebuild is empty');
      assert.equal(statSync(prebuild).mode & 0o111, 0, 'the native addon must not be executable');
    } else {
      const platformPackage = `@ohos-npm-ports/msgpackr-extract-${process.platform}-${process.arch}`;
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        loaded.some((file) => file.includes(`/node_modules/${platformPackage}/`)),
        `the desktop platform package was not loaded: ${loaded.join(', ')}`,
      );
    }
  }

  return {
    result: {
      extractStrings: true,
      latin1AndUtf8: true,
      stringFormats: true,
      nestedMap: true,
      rangeChecks: true,
    },
    assets: [],
  };
}
