import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'is-number';
const portPackage = '@ohos-npm-ports/is-number';

export default async function test({ requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.license, 'MIT');
  assert.equal(existsSync(join(root, 'index.js')), true);
  assert.equal(existsSync(join(root, 'binding.gyp')), false);
  assert.equal(existsSync(join(root, 'prebuilds')), false);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts?.[script], undefined, script);
  }

  const isNumber = requirePackage(upstream);
  assert.equal(typeof isNumber, 'function');

  const trueValues = [
    0, -0, 1, -1.1, 5e3, 0xff, 10, 10.1, 100,
    Number.MAX_VALUE, Number.MIN_VALUE,
    '-1.1', '0', '012', '0xff', '1', '1.1', '10', '10.10', '100', '5e3',
    ' 42 ', '+1', '.5', '0b101', '0o77', '-0',
    parseInt('012', 10), parseFloat('012'),
  ];
  for (const value of trueValues) {
    assert.equal(isNumber(value), true, `expected true for ${String(value)}`);
  }

  const falseValues = [
    NaN, Infinity, -Infinity,
    null, undefined, true, false,
    '', '   ', '\t\n', 'foo', 'NaN', 'Infinity', '-Infinity', '1e309', '1e',
    [], [1], {}, () => {}, 1n, Symbol('1'),
    new Number(1), new String('1'),
  ];
  for (const value of falseValues) {
    assert.equal(isNumber(value), false, `expected false for ${String(value)}`);
  }

  const imported = await importPackage(upstream);
  assert.equal(typeof imported.default, 'function');
  for (const value of [...trueValues, ...falseValues]) {
    assert.equal(imported.default(value), isNumber(value), `ESM interop mismatch for ${String(value)}`);
  }

  const parsedInput = [5e3, '42', 'Infinity', '', null, '0x10'];
  assert.deepEqual(parsedInput.filter(isNumber), [5e3, '42', '0x10']);

  return {
    result: { pureJavaScript: true, requireExport: true, esmInterop: true, edgeCases: true },
    assets: [],
  };
}
