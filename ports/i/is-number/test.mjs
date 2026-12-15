import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';

const upstream = "is-number";
const portPackage = "@ohos-npm-ports/is-number";

export default async function test({ requirePackage, resolvePackage, importPackage, run, projectDir, mode, version, revision }) {
  const isNumber = requirePackage(upstream);
  assert.equal(typeof isNumber, 'function');

  const imported = await importPackage(upstream);
  assert.equal(typeof imported.default, 'function');
  assert.equal(imported.default('42'), true);
  assert.equal(imported.default('nope'), false);

  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.files, ['index.js']);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  assert.equal(pkg.os, undefined);
  assert.equal(pkg.cpu, undefined);

  const root = dirname(resolvePackage(`${upstream}/package.json`));
  const files = readdirSync(root).sort();
  assert.deepEqual(files, ['LICENSE', 'README.md', 'index.js', 'package.json']);

  const numbers = [
    0, -0, 1, -1, 1.1, 10.1, 100, 5e3, 0xff,
    Number.MAX_VALUE, Number.MIN_VALUE,
    '0', '1', '-1.1', '012', '0xff', '1.1', '10.10', '5e3',
    ' 42 ', '+3', '0b101', '0o10',
  ];
  for (const value of numbers) {
    assert.equal(isNumber(value), true, `expected true for ${String(value)}`);
  }
  const notNumbers = [
    NaN, Infinity, -Infinity, '', '   ', '\t\n', 'foo', 'Infinity', 'NaN', '1px',
    null, undefined, true, false, [], [1], {}, () => 1, 10n, Symbol('1'),
    new Number(1), new String('1'), Object(1),
  ];
  for (const value of notNumbers) {
    assert.equal(isNumber(value), false, `expected false for ${String(value)}`);
  }

  const child = run(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const isNumber = require('is-number');
    assert.equal(isNumber('42'), true);
    assert.equal(isNumber('42px'), false);
    process.stdout.write('ok');
  `], { cwd: projectDir, capture: true });
  assert.equal(child.stdout.trim(), 'ok');

  return {
    result: {
      require: true,
      import: true,
      manifest: true,
      platformIndependent: true,
      isolatedProcess: true,
    },
    assets: [],
  };
}
