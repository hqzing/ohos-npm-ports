import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@harperfast/hnsw';
const portPackage = '@ohos-npm-ports/harperfast-hnsw';
const slotPackage = '@ohos-npm-ports/harperfast-hnsw-openharmony-arm64';

function decodeKeys(hits) {
  const keys = [];
  let start = 0;
  for (const end of hits.keyEnds) {
    keys.push(hits.keys.subarray(start, end).toString('utf8'));
    start = end;
  }
  return keys;
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  const openHarmony = process.platform === 'openharmony';
  if (mode === 'overrides') {
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'install'), false, 'install lifecycle script must not be published');
    assert.equal(pkg.optionalDependencies?.[slotPackage], expectedVersion);
  }

  if (openHarmony) {
    assert.equal(mode, 'overrides');
    const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, 'hnsw-plane.node');
    assert.ok(slotManifest.files.includes('hnsw-plane.node'));
    const addonPath = join(dirname(slotManifestPath), 'hnsw-plane.node');
    assert.ok(existsSync(addonPath), 'installed OpenHarmony slot is missing hnsw-plane.node');
    const stat = lstatSync(addonPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon is empty');
    const header = readFileSync(addonPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
    const slotAddon = requirePackage(slotPackage);
    for (const name of ['Plane', 'invalidatePlane', 'invalidatePlaneAsync', 'stalePathFor']) {
      assert.equal(typeof slotAddon[name], 'function', `slot addon is missing export ${name}`);
    }
    const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/hnsw-plane.node')),
      `the OpenHarmony slot addon was not loaded: ${loaded.join(', ')}`,
    );
  }

  const api = requirePackage(upstream);
  const { Plane, invalidatePlane, invalidatePlaneAsync, stalePathFor } = api;
  for (const name of ['Plane', 'invalidatePlane', 'invalidatePlaneAsync', 'stalePathFor']) {
    assert.equal(typeof api[name], 'function', `missing native export ${name}`);
  }

  const root = await mkdtemp(join(tmpdir(), 'harperfast-hnsw-port-'));
  try {
    const path = join(root, 'vectors.hnsw');
    const plane = Plane.create(path, 4, 16, 128, 16);
    assert.equal(plane.dims, 4);
    assert.equal(plane.layer0Cap, 16);
    assert.equal(plane.keyCap, 16);
    assert.equal(plane.precision, 'int8');

    const id0 = plane.insert(new Float32Array([1, 0, 0, 0]), Buffer.from('alpha'));
    const id1 = plane.insert(new Float32Array([0, 1, 0, 0]), Buffer.from('beta'));
    const id2 = plane.insert(new Float32Array([1, 0.1, 0, 0]), Buffer.from('gamma'));
    assert.deepEqual([id0, id1, id2], [0, 1, 2]);

    const syncHits = plane.searchSync(new Float32Array([1, 0, 0, 0]), 2, 32);
    assert.equal(syncHits.ids[0], id0);
    assert.deepEqual(decodeKeys(syncHits), ['alpha', 'gamma']);
    assert.ok(syncHits.distances[0] <= syncHits.distances[1]);

    const asyncHits = await plane.search(new Float32Array([1, 0, 0, 0]), 2, 32);
    assert.deepEqual(Array.from(asyncHits.ids), Array.from(syncHits.ids));
    assert.deepEqual(decodeKeys(asyncHits), decodeKeys(syncHits));

    const allowed = new Uint8Array(Math.ceil(plane.idHighWater() / 8));
    allowed[id1 >> 3] |= 1 << (id1 & 7);
    const filtered = await plane.search(new Float32Array([0, 1, 0, 0]), 3, 32, allowed);
    assert.deepEqual(Array.from(filtered.ids), [id1]);
    assert.deepEqual(decodeKeys(filtered), ['beta']);

    const predicated = await plane.searchWithPredicate(
      new Float32Array([0, 1, 0, 0]),
      3,
      32,
      (ids) => Uint8Array.from(ids, (id) => (id === id2 ? 1 : 0)),
    );
    assert.deepEqual(Array.from(predicated.ids), [id2]);
    assert.deepEqual(decodeKeys(predicated), ['gamma']);

    const batch = await plane.insertBatch(
      new Float32Array([0, 0, 1, 0, 0, 0, 0, 1]),
      Buffer.from('deltaepsilon'),
      new Uint32Array([5, 12]),
      2,
    );
    assert.deepEqual(Array.from(batch.ids), [3, 4]);
    assert.deepEqual(batch.rejected, []);
    assert.equal(plane.idHighWater(), 5);

    plane.flush(42);
    assert.equal(plane.getWatermark(), 42);
    const reopened = Plane.open(path);
    assert.equal(reopened.getWatermark(), 42);
    assert.equal(reopened.openedClean(), true);
    const persisted = reopened.searchSync(new Float32Array([0, 0, 1, 0]), 1, 32);
    assert.deepEqual(Array.from(persisted.ids), [3]);
    assert.deepEqual(decodeKeys(persisted), ['delta']);

    assert.throws(() => reopened.insert(new Float32Array([1, 0, 0])), /dimension|length|dims/i);

    const path16 = join(root, 'vectors-int16.hnsw');
    const int16 = Plane.create(path16, 4, 8, 32, 8, undefined, 'int16');
    assert.equal(int16.precision, 'int16');
    int16.insert(new Float32Array([0, 2, 0, 0]), Buffer.from('int16-key'));
    const int16Hits = await int16.search(new Float32Array([0, 2, 0, 0]), 1, 16);
    assert.deepEqual(decodeKeys(int16Hits), ['int16-key']);
    assert.equal(stalePathFor(path16), `${path16}.stale`);
    const invalidated = await invalidatePlaneAsync(path16);
    assert.equal(invalidated.inBand, true);
    assert.equal(invalidated.sidecar, true);
    assert.throws(() => Plane.open(path16), /invalidated/);

    assert.equal(typeof invalidatePlane, 'function');
    return {
      result: {
        api: true,
        searchSync: true,
        searchAsync: true,
        filteredSearch: true,
        predicateSearch: true,
        batchInsert: true,
        persistence: true,
        int16Precision: true,
        invalidation: true,
        dimensionValidation: true,
        openHarmonySlot: openHarmony,
      },
      assets: [],
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
