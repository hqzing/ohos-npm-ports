// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 2.3.1 ships prebuilds only for Linux and macOS and its unpatched sources rely on POSIX-only headers, so the Windows baseline cannot compile; Windows installation of the port's MSVC source-build patch is covered by the generic install matrix.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'kuzzle-espresso-logic-minimizer';
const portPackage = '@ohos-npm-ports/kuzzle-espresso-logic-minimizer';
const prebuildName = `${upstream}.glibc.node`;

const table = [
  [[0, 0, 0, 0], [0]], [[0, 0, 0, 1], [1]], [[0, 0, 1, 0], [0]], [[0, 0, 1, 1], [1]],
  [[0, 1, 0, 0], [0]], [[0, 1, 0, 1], [1]], [[0, 1, 1, 0], [0]], [[0, 1, 1, 1], [1]],
  [[1, 0, 0, 0], [0]], [[1, 0, 0, 1], [1]], [[1, 0, 1, 0], [0]], [[1, 0, 1, 1], [1]],
  [[1, 1, 0, 0], [0]], [[1, 1, 0, 1], [0]], [[1, 1, 1, 0], [0]], [[1, 1, 1, 1], [1]],
];
const expectedTerms = ['--11 1', '0--1 1', '-0-1 1'];
const multiRows = [
  [[0, 0, 0], [1, 0]], [[0, 0, 1], [1, 1]], [[0, 1, 0], [0, 1]], [[0, 1, 1], [1, 0]],
  [[1, 0, 0], [0, 1]], [[1, 0, 1], [1, 1]], [[1, 1, 0], [0, 1]], [[1, 1, 1], [1, 0]],
];

function assertSemantics(terms, rows, inputSize, outputSize) {
  for (const [input, expected] of rows) {
    const actual = Array(outputSize).fill(0);
    for (const term of terms) {
      const parts = term.trim().split(/\s+/);
      assert.equal(parts.length, 2, `unexpected minimized term: ${term}`);
      const [condition, outputs] = parts;
      assert.equal(condition.length, inputSize, `wrong condition width: ${term}`);
      assert.equal(outputs.length, outputSize, `wrong output width: ${term}`);
      let matches = true;
      for (let index = 0; index < inputSize; index += 1) {
        const symbol = condition[index];
        if (symbol === '-') continue;
        assert.ok(symbol === '0' || symbol === '1', `unexpected condition symbol: ${term}`);
        if (Number(symbol) !== input[index]) {
          matches = false;
          break;
        }
      }
      if (!matches) continue;
      for (let index = 0; index < outputSize; index += 1) {
        const symbol = outputs[index];
        assert.ok(symbol === '0' || symbol === '1', `unexpected output symbol: ${term}`);
        actual[index] |= Number(symbol);
      }
    }
    assert.deepEqual(
      actual,
      expected,
      `minimized terms do not reproduce row ${input.join('')} -> ${expected.join('')}`,
    );
  }
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');

  const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.ok(existsSync(openharmonyPrebuild), 'missing OpenHarmony arm64 prebuild');
    const header = readFileSync(openharmonyPrebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony prebuild must be ELF');
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be 64-bit');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
  }

  const espresso = requirePackage(upstream);
  assert.equal(typeof espresso.minimize, 'function');
  assert.equal(typeof espresso.Espresso, 'function');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(!existsSync(join(packageRoot, 'build')), 'install must not compile a local addon');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/prebuilds/openharmony-arm64/${prebuildName}`)),
      `loader did not select packaged OpenHarmony prebuild: ${sharedObjects.join(', ')}`,
    );
  }

  assert.deepEqual(espresso.minimize([]), []);
  assert.throws(() => espresso.minimize('nope'), /expected an array/);
  assert.throws(() => espresso.minimize([1]), /Only strings are supported/);

  const pla = ['.i 4', '.o 1', ...table.map(([input, output]) => `${input.join('')} ${output.join('')}`), '.e'];
  const minimized = espresso.minimize(pla);
  assert.deepEqual([...minimized].sort(), [...expectedTerms].sort());
  assertSemantics(minimized, table, 4, 1);

  const progressive = new espresso.Espresso(4, 1);
  for (const [input, output] of table) {
    assert.equal(progressive.push(input, output), undefined);
  }
  const progressiveResult = progressive.minimize();
  assert.deepEqual([...progressiveResult].sort(), [...expectedTerms].sort());
  assert.equal(progressive.minimize(), progressiveResult, 'subsequent minimize calls must return the cached result');
  assert.equal(progressive.push([0, 0, 0, 0], [0]), progressiveResult, 'push after minimize must return the cached result');

  const multiPla = ['.i 3', '.o 2', ...multiRows.map(([input, output]) => `${input.join('')} ${output.join('')}`), '.e'];
  const multiResult = espresso.minimize(multiPla);
  assert.ok(multiResult.length > 0, 'multi-output minimization returned no terms');
  assertSemantics(multiResult, multiRows, 3, 2);

  return {
    result: {
      minimizedTerms: minimized.length,
      progressiveCached: true,
      multiOutputTerms: multiResult.length,
      inputValidation: true,
      semanticsVerified: true,
    },
    assets: [],
  };
}
