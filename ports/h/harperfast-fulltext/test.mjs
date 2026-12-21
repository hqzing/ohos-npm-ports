import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = "@harperfast/fulltext";
const portPackage = "@ohos-npm-ports/harperfast-fulltext";
const slotPackage = "@ohos-npm-ports/harperfast-fulltext-openharmony-arm64";

function installedRoot(projectDir, name) {
  for (const base of [join(projectDir, 'node_modules'), join(projectDir, 'node_modules', 'consumer-deps', 'node_modules')]) {
    const candidate = join(base, ...name.split('/'));
    if (existsSync(join(candidate, 'package.json'))) return candidate;
  }
  throw new Error(`Cannot locate installed package ${name}`);
}

export default async function test({ requirePackage, projectDir, mode, version, revision, run }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = installedRoot(projectDir, upstream);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  for (const lifecycle of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts?.[lifecycle], undefined, `unexpected install lifecycle script: ${lifecycle}`);
  }

  const openHarmony = process.platform === 'openharmony';
  if (openHarmony) {
    assert.equal(mode, 'overrides');
    assert.equal(pkg.optionalDependencies?.[slotPackage], expectedVersion);
    const slotManifestPath = join(installedRoot(projectDir, slotPackage), 'package.json');
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    const addonPath = join(dirname(slotManifestPath), 'fulltext.openharmony-arm64.node');
    assert.ok(statSync(addonPath).size > 0);
    const addon = requirePackage(slotPackage);
    assert.equal(typeof addon.runtimeInfo, 'function');
    assert.equal(addon.runtimeInfo().nativeAbiVersion, 17);
    assert.equal(typeof addon.__nativeOpen, 'function');
  }

  const native = await import(pathToFileURL(join(packageRoot, 'dist', 'native.js')).href);
  assert.equal(typeof native.openNativeFullTextIndex, 'function');
  assert.equal(typeof native.openNativeFullTextReader, 'function');
  assert.equal(typeof native.inspectNativeFullTextIndex, 'function');
  assert.equal(typeof native.resetNativeFullTextIndex, 'function');
  assert.equal(typeof native.reclaimRetiredNativeFullTextIndexes, 'function');
  assert.equal(typeof native.encodeMutationBatch, 'function');
  assert.equal(typeof native.FulltextError, 'function');

  const info = await native.runtimeInfo();
  assert.equal(info.packageVersion, version);
  assert.equal(info.tantivyVersion, '0.27.0');
  assert.equal(info.nativeAbiVersion, 17);
  assert.equal(info.queryApiVersion, 10);
  assert.equal(info.telemetryApiVersion, 1);
  assert.deepEqual(info.storageBackends, ['native']);
  const probe = run(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      "const m = await import('@harperfast/fulltext/native'); const i = await m.runtimeInfo(); console.log(JSON.stringify({ packageVersion: i.packageVersion, abi: i.nativeAbiVersion }));",
    ],
    { cwd: projectDir, capture: true },
  );
  assert.equal(probe.code, 0);
  assert.deepEqual(JSON.parse(probe.stdout.trim()), { packageVersion: version, abi: 17 });

  const root = await mkdtemp(join(tmpdir(), 'harperfast-fulltext-port-'));
  const indexPath = join(root, 'products');
  const options = {
    path: indexPath,
    indexId: 'products',
    generation: 'v1',
    fields: [{ name: 'title', weight: 3 }, { name: 'description' }],
    filterFields: [
      { name: 'category', type: 'string' },
      { name: 'price', type: 'number' },
      { name: 'active', type: 'boolean' },
    ],
    analyzer: 'english@2',
    positions: true,
    surfaceTerms: true,
    limits: {
      indexingThreads: 1,
      searchThreads: 2,
      writerMemoryBytes: 15_000_000,
      maxQueuedCommands: 32,
      maxQueuedBytes: 4 * 1024 * 1024,
      maxBatchBytes: 1024 * 1024,
    },
  };
  let index;
  let reader;
  try {
    index = await native.openNativeFullTextIndex(options);
    const applied = await index.applyMutationBatch({
      upserts: [
        {
          id: 'shoe-1',
          version: '42',
          fields: { title: 'Waterproof trail running shoe', description: 'Lightweight trail shoe' },
          filters: { category: 'outdoor', price: 89.99, active: true },
        },
        {
          id: 'boot-1',
          version: '7',
          fields: { title: 'Insulated hiking boot', description: 'Waterproof winter boot' },
          filters: { category: 'outdoor', price: 129.5, active: true },
        },
        {
          id: 'sandal-1',
          version: '3',
          fields: { title: 'Summer sandal', description: 'Breathable open footwear' },
          filters: { category: 'summer', price: 35, active: false },
        },
      ],
    });
    assert.equal(applied.processed, 3);
    assert.deepEqual(applied.rejected, []);
    const opstamp = await index.commit();
    assert.equal(typeof opstamp, 'bigint');
    await index.reload();

    const result = await index.search({ text: 'waterproof running shoes', limit: 10, exactTotal: true });
    assert.equal(result.total, 2);
    assert.equal(result.totalRelation, 'exact');
    assert.equal(result.hits[0]?.id, 'shoe-1');
    assert.equal(result.hits[0]?.version, '42');

    const phrase = await index.search({ text: 'trail running', mode: 'phrase', fields: ['title'], limit: 10 });
    assert.deepEqual(phrase.hits.map((hit) => hit.id), ['shoe-1']);
    const prefix = await index.search({ text: 'waterpr', mode: 'prefix', limit: 10, exactTotal: true });
    assert.deepEqual(prefix.hits.map((hit) => hit.id).sort(), ['boot-1', 'shoe-1']);
    const fuzzy = await index.search({ text: 'waterprof', mode: 'fuzzy', limit: 10, exactTotal: true });
    assert.deepEqual(fuzzy.hits.map((hit) => hit.id).sort(), ['boot-1', 'shoe-1']);

    const catalog = await index.search({
      text: 'waterproof',
      filter: { field: 'active', comparator: 'equals', value: true },
      sort: { field: 'price', direction: 'asc', missing: 'last' },
      aggregations: [
        { name: 'categories', type: 'terms', field: 'category', size: 10 },
        { name: 'prices', type: 'stats', field: 'price' },
      ],
      limit: 10,
      exactTotal: true,
    });
    assert.deepEqual(catalog.hits.map((hit) => hit.id), ['shoe-1', 'boot-1']);
    assert.equal(catalog.total, 2);
    const categories = catalog.aggregations.find((entry) => entry.name === 'categories');
    assert.equal(categories.type, 'terms');
    assert.deepEqual(categories.buckets.map((bucket) => [bucket.key, bucket.count]), [['outdoor', 2]]);
    const prices = catalog.aggregations.find((entry) => entry.name === 'prices');
    assert.equal(prices.type, 'stats');
    assert.equal(prices.count, 2);
    assert.ok(Math.abs(prices.min - 89.99) < 1e-6);
    assert.ok(Math.abs(prices.max - 129.5) < 1e-6);
    assert.ok(Math.abs(prices.avg - (89.99 + 129.5) / 2) < 1e-6);

    const scored = await index.search({
      query: {
        operator: 'optional',
        required: { text: 'waterproof', mode: 'all' },
        optional: [
          {
            operator: 'boost',
            boost: 3,
            clause: { text: 'trail running', mode: 'phrase', fields: ['title'] },
          },
        ],
      },
      limit: 10,
      exactTotal: true,
    });
    assert.equal(scored.total, 2);
    assert.equal(scored.hits[0]?.id, 'shoe-1');
    assert.ok(scored.hits[0].score > scored.hits.find((hit) => hit.id === 'boot-1').score);

    const traced = await index.traceMatches(
      { text: 'trail running', mode: 'phrase' },
      [{ id: 'shoe-1', fields: { title: 'Waterproof trail running shoe' } }],
      { snippets: true },
    );
    assert.equal(traced.complete, true);
    assert.equal(traced.records.length, 1);
    assert.equal(traced.records[0].id, 'shoe-1');
    const match = traced.records[0].values[0];
    assert.equal(match.field, 'title');
    assert.ok(match.spans.length > 0);
    assert.ok(match.fragments.length > 0);
    assert.ok(match.fragments[0].text.includes('trail running'));

    const status = index.status();
    assert.equal(status.state, 'open');
    assert.equal(status.uncommittedMutations, 0n);

    reader = await native.openNativeFullTextReader(options);
    const firstPage = await reader.searchPage({ text: 'waterproof', limit: 1, exactTotal: true });
    assert.equal(firstPage.hits.length, 1);
    assert.equal(firstPage.total, 2);
    assert.equal(typeof firstPage.continuation, 'string');
    const secondPage = await reader.searchPage({
      text: 'waterproof',
      limit: 1,
      exactTotal: true,
      continuation: firstPage.continuation,
    });
    assert.equal(secondPage.hits.length, 1);
    assert.notEqual(secondPage.hits[0].id, firstPage.hits[0].id);
    assert.equal(secondPage.continuation, undefined);
    await reader.close();
    reader = undefined;

    const closeResult = await index.close();
    assert.deepEqual(closeResult, {});
    index = undefined;

    const reopened = await native.openNativeFullTextIndex(options);
    index = reopened;
    const persisted = await reopened.search({ text: 'waterproof', limit: 10, exactTotal: true });
    assert.equal(persisted.total, 2);
    assert.deepEqual(persisted.hits.map((hit) => hit.id).sort(), ['boot-1', 'shoe-1']);
    await reopened.close();
    index = undefined;

    const reset = await native.resetNativeFullTextIndex({ path: indexPath, indexId: 'products' });
    assert.equal(reset.state, 'reset');
    assert.equal(typeof reset.retiredPath, 'string');
    const reclaimed = await native.reclaimRetiredNativeFullTextIndexes({
      path: indexPath,
      retiredPath: reset.retiredPath,
    });
    assert.deepEqual(reclaimed, { removed: 1, failed: 0 });

    return {
      result: {
        api: true,
        queryModes: true,
        filtersAndAggregations: true,
        scoring: true,
        tracing: true,
        pagination: true,
        persistence: true,
        reset: true,
        openHarmonySlot: openHarmony,
      },
      assets: [],
    };
  } finally {
    if (reader) await reader.close().catch(() => undefined);
    if (index) await index.close({ mode: 'rollback' }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}
