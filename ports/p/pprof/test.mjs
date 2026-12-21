import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const upstream = 'pprof';
const portPackage = '@ohos-npm-ports/pprof';

function findNode(node, name) {
  if (node.name === name) return node;
  for (const child of node.children ?? []) {
    const match = findNode(child, name);
    if (match) return match;
  }
  return null;
}

function sumAllocations(node) {
  let total = 0;
  for (const allocation of node.allocations ?? []) {
    total += Number(allocation.sizeBytes ?? 0) * Number(allocation.count ?? 0);
  }
  for (const child of node.children ?? []) {
    total += sumAllocations(child);
  }
  return total;
}

function assertAarch64Elf(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony addon must be ELF64');
  assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
}

export default async function test({
  requirePackage,
  resolvePackage,
  projectDir,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'out/src/index.js');
    assert.equal(pkg.types, 'out/src/index.d.ts');
    assert.ok(Array.isArray(pkg.files), 'published package must declare files');
    for (const file of [
      'prebuilds/openharmony-arm64/pprof.node',
      'scripts/install.js',
      'binding.gyp',
      'proto',
    ]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts?.install, 'node scripts/install.js');
    assert.equal(pkg.scripts?.prepare, undefined, 'prepare must not run on install');
    assert.equal(pkg.publishConfig?.registry, undefined, 'upstream publish registry must be removed');
    assert.ok(pkg.dependencies?.bindings, 'bindings dependency missing');
    assert.ok(pkg.dependencies?.nan, 'nan dependency missing for desktop fallback builds');
  }

  const pprof = requirePackage(upstream);
  for (const name of ['encode', 'encodeSync', 'SourceMapper']) {
    assert.equal(typeof pprof[name], 'function', `missing pprof.${name}`);
  }
  for (const name of ['profile', 'start']) {
    assert.equal(typeof pprof.time[name], 'function', `missing pprof.time.${name}`);
  }
  for (const name of ['start', 'stop', 'profile', 'v8Profile']) {
    assert.equal(typeof pprof.heap[name], 'function', `missing pprof.heap.${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedNative = Object.keys(projectRequire.cache).filter(
    (file) => basename(file) === 'pprof.node',
  );
  assert.ok(loadedNative.length > 0, 'native pprof addon was not loaded');

  if (process.platform === 'openharmony') {
    const prebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'pprof.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 prebuilt addon');
    assert.ok(!existsSync(join(packageRoot, 'build')), 'OpenHarmony install must not leave a local build tree');
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'prebuilt addon must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'native addon must not be executable');
    assertAarch64Elf(prebuild);
    assert.ok(
      loadedNative.some((file) => resolve(file) === resolve(prebuild)),
      `loader did not select the OpenHarmony prebuild: ${loadedNative.join(', ')}`,
    );
  }

  const { perftools } = requirePackage(`${upstream}/proto/profile`);
  const { Profile } = perftools.profiles;

  function hotTimeTarget() {
    const started = Date.now();
    let value = 0;
    while (Date.now() - started < 160) {
      for (let index = 0; index < 2000; index++) {
        value += Math.sqrt(index * 1.5);
      }
    }
    return value;
  }

  const pending = pprof.time.profile({
    durationMillis: 180,
    intervalMicros: 250,
    name: 'ohos-pprof-time',
  });
  assert.ok(Number.isFinite(hotTimeTarget()));
  const timeProfile = await pending;
  assert.equal(timeProfile.sampleType.length, 2);
  assert.equal(timeProfile.period, 250);
  assert.ok(timeProfile.durationNanos > 0, 'time profile duration must be positive');
  assert.ok(timeProfile.sample.length > 0, 'time profile must contain samples');
  assert.ok(
    timeProfile.stringTable.includes('hotTimeTarget'),
    'time profile must include the hot function frame',
  );

  const stopManual = pprof.time.start(500, 'manual-run');
  assert.throws(() => pprof.time.start(500, 'duplicate'), /already profiling/);
  let lineValue = 0;
  for (let index = 0; index < 2000000; index++) lineValue += index % 7;
  assert.ok(lineValue > 0);
  const manualProfile = stopManual();
  assert.equal(manualProfile.period, 500);
  assert.equal(manualProfile.sampleType.length, 2);

  const stopLines = pprof.time.start(500, 'lines-run', undefined, true);
  let lineTotal = 0;
  for (let index = 0; index < 4000000; index++) lineTotal += Math.sqrt(index);
  assert.ok(lineTotal > 0);
  const lineProfile = stopLines();
  assert.equal(lineProfile.sampleType.length, 2);
  assert.ok(lineProfile.sample.length > 0, 'line-level profile must contain samples');

  assert.throws(() => pprof.heap.v8Profile(), /Heap profiler is not enabled/);
  pprof.heap.start(1024, 64);
  assert.throws(() => pprof.heap.start(1024, 64), /already started/);
  const retained = [];
  function hotHeapTarget() {
    for (let index = 0; index < 200; index++) {
      retained.push({
        marker: `ohos-pprof-${index}`,
        payload: Buffer.alloc(4096, index & 0xff),
      });
    }
  }
  hotHeapTarget();
  globalThis.__pprofPortRetained = retained;
  assert.equal(retained.length, 200);
  const v8Heap = pprof.heap.v8Profile();
  assert.equal(v8Heap.name, '(root)');
  const heapNode = findNode(v8Heap, 'hotHeapTarget');
  assert.ok(heapNode, 'v8 heap profile must include the allocation stack');
  assert.ok(sumAllocations(v8Heap) > 0, 'v8 heap profile must report allocated bytes');
  const heapProfile = await pprof.heap.profile();
  pprof.heap.stop();
  pprof.heap.stop();
  delete globalThis.__pprofPortRetained;
  assert.equal(heapProfile.sampleType.length, 2);
  assert.equal(
    heapProfile.stringTable[heapProfile.sampleType[0].type],
    'objects',
  );
  assert.equal(
    heapProfile.stringTable[heapProfile.sampleType[1].type],
    'space',
  );
  assert.ok(heapProfile.sample.length > 0, 'heap profile must contain samples');
  assert.ok(
    heapProfile.stringTable.includes('hotHeapTarget'),
    'heap profile must include the allocation stack',
  );
  assert.throws(() => pprof.heap.v8Profile(), /Heap profiler is not enabled/);

  const encodedTime = await pprof.encode(timeProfile);
  assert.ok(Buffer.isBuffer(encodedTime));
  assert.deepEqual([...encodedTime.subarray(0, 2)], [0x1f, 0x8b]);
  const decodedTime = Profile.decode(gunzipSync(encodedTime));
  assert.equal(decodedTime.sample.length, timeProfile.sample.length);
  assert.ok(Array.from(decodedTime.stringTable).includes('hotTimeTarget'));

  const encodedHeapSync = pprof.encodeSync(heapProfile);
  assert.ok(Buffer.isBuffer(encodedHeapSync));
  assert.deepEqual([...encodedHeapSync.subarray(0, 2)], [0x1f, 0x8b]);
  const decodedHeap = Profile.decode(gunzipSync(encodedHeapSync));
  assert.equal(decodedHeap.sample.length, heapProfile.sample.length);
  assert.ok(Array.from(decodedHeap.stringTable).includes('hotHeapTarget'));

  const preloadDir = join(projectDir, '.port-tests', 'pprof-preload');
  rmSync(preloadDir, { recursive: true, force: true });
  mkdirSync(preloadDir, { recursive: true });
  const preload = run(
    process.execPath,
    ['--require', upstream, '-e', 'process.stdout.write(String(process.pid))'],
    { cwd: preloadDir, capture: true },
  );
  assert.equal(preload.code, 0, preload.stderr);
  const pid = preload.stdout.trim();
  assert.match(pid, /^\d+$/);
  const preloadFile = join(preloadDir, `pprof-profile-${pid}.pb.gz`);
  assert.ok(
    existsSync(preloadFile),
    `preload profile missing; files: ${readdirSync(preloadDir).join(', ')}`,
  );
  const preloadBuffer = readFileSync(preloadFile);
  assert.deepEqual([...preloadBuffer.subarray(0, 2)], [0x1f, 0x8b]);
  const preloadProfile = Profile.decode(gunzipSync(preloadBuffer));
  assert.equal(preloadProfile.sampleType.length, 2);
  assert.equal(Number(preloadProfile.period), 1000);
  rmSync(preloadDir, { recursive: true, force: true });

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      timeProfile: true,
      hotTimeFunction: true,
      manualTimeProfile: true,
      lineTimeProfile: true,
      heapProfile: true,
      v8HeapProfile: true,
      heapAllocations: true,
      encoding: true,
      preloadProfile: true,
      errorChecks: true,
    },
    assets: [],
  };
}
