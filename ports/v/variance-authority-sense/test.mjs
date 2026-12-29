import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = '@variance-authority/sense';
const portPackage = '@ohos-npm-ports/variance-authority-sense';
const slotAlias = '@variance-authority/sense-openharmony-arm64';
const slotPackage = '@ohos-npm-ports/variance-authority-sense-openharmony-arm64';

const moduleSource = [
  "import { tax } from './tax';",
  '',
  'export function total(x: number) {',
  '  if (enabled) {',
  '    return x + tax(x);',
  '  }',
  '  return x;',
  '}',
  'const enabled = true;',
  '',
].join('\n');

export default async function test({ projectDir, requirePackage, resolvePackage, importPackage, mode, version, revision }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.exports['.'], undefined);
  assert.equal(pkg.exports['./read'], './dist/read.js');
  assert.equal(pkg.exports['./names'], './dist/entries/names.js');
  assert.equal(pkg.exports['./checkout'], './dist/entries/checkout.js');

  if (mode === 'overrides') {
    assert.equal(
      pkg.optionalDependencies?.[slotAlias],
      `npm:${slotPackage}@${version}-${revision}`,
      'the main package must alias the OpenHarmony platform scanner',
    );
    assert.equal(
      pkg.optionalDependencies?.['@variance-authority/sense-linux-arm64-gnu'],
      version,
      'desktop platform packages must stay on the upstream version',
    );
    if (process.platform === 'openharmony') {
      const slotManifest = JSON.parse(readFileSync(
        resolvePackage(`${slotAlias}/package.json`),
        'utf8',
      ));
      assert.equal(slotManifest.name, slotPackage);
      assert.equal(slotManifest.version, `${version}-${revision}`);
      assert.deepEqual(slotManifest.os, ['openharmony']);
      assert.deepEqual(slotManifest.cpu, ['arm64']);
      const binary = resolvePackage(slotAlias);
      const header = readFileSync(binary).subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(header[4], 2);
      assert.equal(header[5], 1);
      assert.equal(header.readUInt16LE(18), 183);
      const addon = requirePackage(slotAlias);
      assert.equal(typeof addon.readSource, 'function');
      const python = JSON.parse(addon.readLanguage('python', 'def total(x):\n    return x + 1\n'));
      assert.ok(python.symbols.some((symbol) => symbol.name === 'total'));
    }
  }

  const { readModule, dialectOf } = await importPackage(`${upstream}/read`);
  const read = readModule('src/cart.ts', moduleSource);
  assert.ok(read.requests.some((request) => request.value === './tax'), 'native module reader must report ./tax');
  assert.ok(read.symbols.some((symbol) => symbol.name === 'total'), 'native module reader must report total');
  assert.equal(read.unknown ?? null, null);
  assert.equal(dialectOf('src/cart.ts').lang, 'ts');

  const namesApi = await importPackage(`${upstream}/names`);
  const definitions = namesApi.conditionDefinitions('src/cart.ts', moduleSource, 3, 8);
  assert.ok(definitions.definitions.some((entry) => entry.name === 'enabled' && entry.line === 9));
  assert.equal(definitions.unread ?? null, null);

  const checkoutApi = await importPackage(`${upstream}/checkout`);
  writeFileSync(join(projectDir, 'port-fixture.txt'), 'sense fixture\n');
  assert.deepEqual(checkoutApi.readTexts(['port-fixture.txt'], projectDir), [{ text: 'sense fixture\n' }]);
  assert.deepEqual(checkoutApi.readTexts(['port-missing.txt'], projectDir), [undefined]);

  const instrumentApi = await importPackage(`${upstream}/instrument`);
  const recipe = instrumentApi.probeRecipe('presence');
  assert.match(recipe, /^sense:instrument\/presence-/);
  const instrumented = instrumentApi.instrument(moduleSource, 'src/cart.ts', 'port-test-module');
  assert.ok(instrumented, 'instrument() must return an instrumented module');
  assert.equal(instrumented.code.split('\n').length, moduleSource.split('\n').length);
  assert.equal(instrumented.blocks[0].kind, 'module');
  assert.ok(instrumented.blocks.some((block) => block.kind === 'function'));
  assert.ok(instrumented.code.includes('__va'));
  assert.match(instrumentApi.probeRuntime('port-test-module', 3), /\S/);

  const rarity = await importPackage(`${upstream}/rarity`);
  const rare = rarity.rarityNative(100, 5);
  const saturated = rarity.saturationNative(2, 10, 100, 1000);
  assert.equal(Number.isInteger(rare) && rare >= 0 && rare <= 1000, true);
  assert.equal(Number.isInteger(saturated) && saturated >= 0 && saturated <= 1000, true);

  return {
    result: {
      moduleRead: true,
      conditionDefinitions: definitions.definitions.length,
      textsRead: true,
      instrumentation: instrumented.blocks.length,
      probeRecipe: recipe,
      rarity: rare,
      saturation: saturated,
      platformSlot: process.platform === 'openharmony' && mode === 'overrides',
    },
    assets: [],
  };
}
