// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream publishes prebuilt native packages only for Linux and macOS; Windows has no upstream binding, while this port builds and ships the OpenHarmony arm64 addon.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@shift-labs/ferrosearch';
const portPackage = '@ohos-npm-ports/shift-labs-ferrosearch';
const nativeBinary = 'ferrosearch.openharmony-arm64.node';

const documents = [
  { id: 1, title: 'Moby Dick', text: 'Call me Ishmael. Some years ago...', category: 'fiction' },
  { id: 2, title: 'Zen and the Art of Motorcycle Maintenance', text: 'I can see by my watch...', category: 'fiction' },
  { id: 3, title: 'Neuromancer', text: 'The sky above the port was...', category: 'fiction' },
  { id: 4, title: 'Zen and the Art of Archery', text: 'At first sight it must seem...', category: 'non-fiction' },
];

const options = { fields: ['title', 'text'], storeFields: ['title', 'category'] };

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(manifest.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(manifest.main, 'ferrosearch.js');
    assert.equal(manifest.types, 'ferrosearch.d.ts');
    assert.equal(manifest.packageManager, undefined, 'published manifest must not pin packageManager');
    assert.equal(Object.hasOwn(manifest.scripts ?? {}, 'prepublishOnly'), false, 'prepublishOnly script must be removed');
    assert.ok(Array.isArray(manifest.files) && manifest.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    for (const [name, range] of Object.entries(manifest.optionalDependencies ?? {})) {
      if (name.startsWith('@shift-labs/ferrosearch-')) {
        assert.equal(range, version, `${name} must track upstream version ${version}`);
      }
    }
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /case 'openharmony':/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must select the packaged OpenHarmony binding');
    assert.match(loader, /Unsupported architecture on OpenHarmony/);
  }

  const sdk = requirePackage(upstream);
  assert.equal(typeof sdk.FerroSearch, 'function');
  assert.equal(typeof sdk.MiniSearch, 'function');
  assert.equal(sdk.MiniSearch, sdk.FerroSearch);
  assert.equal(typeof sdk.FerroSearch.wildcard, 'symbol');
  const imported = await importPackage(upstream);
  const esmSdk = imported.default ?? imported;
  assert.equal(esmSdk.FerroSearch, sdk.FerroSearch);

  const loadedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    loadedObjects.some((file) => file.endsWith(`/${nativeBinary}`) || /\/ferrosearch\.[^/]+\.node$/.test(file)),
    `the native ferrosearch addon was not loaded: ${loadedObjects.join(', ')}`,
  );
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedModules = Object.keys(projectRequire.cache).map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loadedModules.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loadedModules.join(', ')}`,
    );
    assert.ok(
      loadedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `the OpenHarmony binding was not loaded: ${loadedObjects.join(', ')}`,
    );
  }

  const { FerroSearch, MiniSearch } = sdk;
  const index = new FerroSearch(options);
  index.addAll(documents);
  assert.equal(index.documentCount, 4);
  assert.ok(index.termCount > 0);
  assert.equal(index.dirtCount, 0);
  assert.equal(index.dirtFactor, 0);

  const basic = index.search('zen art motorcycle');
  assert.deepEqual(basic.map((result) => result.id), [2, 4]);
  assert.ok(basic[0].score > basic[1].score);
  assert.equal(basic[0].title, 'Zen and the Art of Motorcycle Maintenance');
  assert.equal(basic[0].category, 'fiction');
  assert.deepEqual(basic[0].terms, ['zen', 'art', 'motorcycle']);
  assert.deepEqual(basic[0].queryTerms, ['zen', 'art', 'motorcycle']);
  assert.deepEqual(basic[0].match.zen, ['title']);
  assert.equal(basic[1].category, 'non-fiction');
  assert.deepEqual(index.search('moto', { prefix: true }).map((result) => result.id), [2]);
  assert.deepEqual(index.search('ismael', { fuzzy: 0.2 }).map((result) => result.id), [1]);
  assert.deepEqual(
    index.search('zen art', { combineWith: 'AND' }).map((result) => result.id).sort((a, b) => a - b),
    [2, 4],
  );
  assert.equal(index.search('zen', { fields: ['text'] }).length, 0);
  const boosted = index.search('zen art', { boost: { title: 2 } });
  assert.deepEqual(boosted.map((result) => result.id).sort((a, b) => a - b), [2, 4]);
  assert.ok(boosted[0].score > 0);

  const tree = index.search({
    combineWith: 'AND',
    queries: ['zen', { combineWith: 'OR', queries: ['motorcycle', 'archery'] }],
  });
  assert.deepEqual(tree.map((result) => result.id).sort((a, b) => a - b), [2, 4]);
  assert.deepEqual(
    index.search(FerroSearch.wildcard).map((result) => result.id).sort((a, b) => a - b),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    index.wildcardSearch().map((result) => result.id).sort((a, b) => a - b),
    [1, 2, 3, 4],
  );
  assert.deepEqual(JSON.parse(index.searchJson('zen art motorcycle')), basic);

  const bulk = new FerroSearch({ ...options, cache: false });
  bulk.addAllJson(JSON.stringify(documents));
  assert.equal(bulk.documentCount, 4);
  assert.deepEqual(JSON.parse(bulk.searchJson('zen art motorcycle')), basic);
  assert.deepEqual(bulk.search('zen art').map((result) => result.id).sort((a, b) => a - b), [2, 4]);

  const suggestions = index.autoSuggest('zen ar');
  assert.ok(suggestions.length >= 2);
  assert.equal(suggestions[0].suggestion, 'zen archery art');
  assert.deepEqual(suggestions[0].terms, ['zen', 'archery', 'art']);
  assert.equal(suggestions[1].suggestion, 'zen art');
  const fuzzySuggestions = index.autoSuggest('neromancer', { fuzzy: 0.2 });
  assert.equal(fuzzySuggestions[0].suggestion, 'neuromancer');
  assert.deepEqual(fuzzySuggestions[0].terms, ['neuromancer']);

  assert.equal(index.has(1), true);
  assert.equal(index.has('1'), false);
  assert.deepEqual(index.getStoredFields(1), { title: 'Moby Dick', category: 'fiction' });
  assert.equal(index.getStoredFields(999), null);

  const serialized = index.toJsonString();
  assert.equal(typeof serialized, 'string');
  assert.ok(serialized.length > 0);
  assert.deepEqual(JSON.parse(serialized), index.toJson());
  const restored = FerroSearch.loadJson(serialized, options);
  assert.equal(restored.documentCount, 4);
  assert.deepEqual(restored.search('zen art motorcycle'), basic);
  const restoredAlias = MiniSearch.loadJSON(serialized, options);
  assert.deepEqual(restoredAlias.search('zen art motorcycle'), basic);

  const cacheIndex = new FerroSearch(options);
  cacheIndex.addAll(documents);
  const cached = cacheIndex.search('zen');
  assert.deepEqual(cacheIndex.search('zen'), cached);
  cacheIndex.add({ id: 5, title: 'Zen Garden', text: 'Cache invalidation check', category: 'non-fiction' });
  assert.deepEqual(
    cacheIndex.search('zen').map((result) => result.id).sort((a, b) => a - b),
    [2, 4, 5],
  );

  const lifecycle = new FerroSearch(options);
  lifecycle.addAll(documents);
  lifecycle.discard(2);
  assert.equal(lifecycle.documentCount, 3);
  assert.equal(lifecycle.has(2), false);
  assert.equal(lifecycle.dirtCount, 1);
  assert.ok(lifecycle.dirtFactor > 0 && lifecycle.dirtFactor < 1);
  assert.deepEqual(lifecycle.search('zen art').map((result) => result.id), [4]);
  lifecycle.vacuum();
  assert.equal(lifecycle.dirtCount, 0);
  assert.equal(lifecycle.dirtFactor, 0);
  lifecycle.replace({
    id: 3,
    title: 'Neuromancer (2nd ed.)',
    text: 'The sky above the port was...',
    category: 'fiction',
  });
  assert.equal(lifecycle.documentCount, 3);
  assert.equal(lifecycle.getStoredFields(3).title, 'Neuromancer (2nd ed.)');
  assert.deepEqual(lifecycle.search('2nd').map((result) => result.id), [3]);
  lifecycle.remove({
    id: 3,
    title: 'Neuromancer (2nd ed.)',
    text: 'The sky above the port was...',
    category: 'fiction',
  });
  assert.equal(lifecycle.has(3), false);
  assert.equal(lifecycle.documentCount, 2);
  lifecycle.removeAll([documents[0]]);
  assert.equal(lifecycle.documentCount, 1);
  assert.equal(lifecycle.has(1), false);
  lifecycle.removeAll();
  assert.equal(lifecycle.documentCount, 0);
  assert.equal(lifecycle.termCount, 0);

  assert.throws(() => new FerroSearch({}), /option "fields" must be provided/);
  assert.throws(() => index.add(documents[0]), /duplicate ID 1/);
  assert.throws(() => index.add({ title: 'No ID' }), /document does not have ID field "id"/);
  assert.throws(() => index.search('zen', { combineWith: 'NOPE' }), /Invalid combination operator: NOPE/);
  assert.throws(() => bulk.addAllJson('not json'), /invalid JSON documents/);

  return {
    result: {
      name: manifest.name,
      version: manifest.version,
      exports: true,
      esmInterop: true,
      nativeLoaded: true,
      search: true,
      searchOptions: true,
      queryTree: true,
      wildcard: true,
      jsonFastPaths: true,
      autoSuggest: true,
      storedFields: true,
      serialization: true,
      cache: true,
      lifecycle: true,
      errors: true,
      documentCount: index.documentCount,
      termCount: index.termCount,
    },
    assets: [],
  };
}
