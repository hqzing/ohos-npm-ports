import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "utf-8-validate";
const portPackage = '@ohos-npm-ports/utf-8-validate';

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('utf-8-validate/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const validate = requirePackage('utf-8-validate');
  assert.equal(typeof validate, 'function');
  assert.match(Function.prototype.toString.call(validate), /\[native code\]/,
    'the native addon must be loaded instead of fallback.js');

  const packageDir = dirname(manifestPath);
  if (process.platform === 'openharmony') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'utf-8-validate.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 prebuild');
    assert.equal(validate, requirePackage(prebuild),
      'loader must select prebuilds/openharmony-arm64/utf-8-validate.node');
  }

  const fallback = requirePackage(join(packageDir, 'fallback.js'));
  const cases = [
    [Buffer.from(''), true],
    [Buffer.from('Hello, OpenHarmony 你好 😀'), true],
    [Buffer.from([0xc2, 0x80]), true],
    [Buffer.from([0xdf, 0xbf]), true],
    [Buffer.from([0xe0, 0xa0, 0x80]), true],
    [Buffer.from([0xef, 0xbf, 0xbf]), true],
    [Buffer.from([0xf0, 0x90, 0x80, 0x80]), true],
    [Buffer.from([0xf4, 0x8f, 0xbf, 0xbf]), true],
    [Buffer.from(`${'a'.repeat(63)}é`), true],
    [Buffer.from(`😀${'b'.repeat(64)}`), true],
    [Buffer.from([0x80]), false],
    [Buffer.from([0xc0, 0xaf]), false],
    [Buffer.from([0xe0, 0x80, 0xaf]), false],
    [Buffer.from([0xed, 0xa0, 0x80]), false],
    [Buffer.from([0xf0, 0x80, 0x80, 0x80]), false],
    [Buffer.from([0xf4, 0x90, 0x80, 0x80]), false],
    [Buffer.from([0xf5, 0x80, 0x80, 0x80]), false],
    [Buffer.from([0xc2]), false],
    [Buffer.from([0xe2, 0x82]), false],
    [Buffer.from([0xf0, 0x9f, 0x98]), false],
    [Buffer.from([...Buffer.from('a'.repeat(64)), 0xc0, 0xaf]), false],
    [Buffer.from([...Buffer.from('a'.repeat(63)), 0xe2, 0x82, 0xac]), true],
  ];

  let valid = 0;
  let invalid = 0;
  for (const [buffer, expected] of cases) {
    assert.equal(validate(buffer), expected,
      `native result mismatch for ${buffer.toString('hex')}`);
    assert.equal(fallback(buffer), expected,
      `fallback result mismatch for ${buffer.toString('hex')}`);
    if (expected) valid += 1;
    else invalid += 1;
  }

  return { result: { native: true, cases: cases.length, valid, invalid }, assets: [] };
}
