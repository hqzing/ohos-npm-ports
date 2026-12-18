import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

const upstream = '@newrelic/native-metrics';
const portPackage = '@ohos-npm-ports/newrelic-native-metrics';

const gcTypeNames = {
  1: 'Scavenge',
  2: 'MinorMarkCompact',
  4: 'MarkSweepCompact',
  8: 'IncrementalMarking',
  16: 'ProcessWeakCallbacks',
  31: 'All',
};

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function forceGc() {
  if (typeof globalThis.gc === 'function') {
    globalThis.gc();
    return;
  }
  let allocated = 0;
  for (let round = 0; round < 50; round++) {
    const batch = new Array(4096);
    for (let index = 0; index < batch.length; index++) {
      batch[index] = { round, index, values: [index, index + 1, index + 2, index + 3] };
    }
    allocated += batch.length;
  }
  return allocated;
}

function assertMetric(metric, requireSamples) {
  for (const key of ['total', 'min', 'max', 'sumOfSquares', 'count']) {
    assert.equal(typeof metric[key], 'number', `metric.${key} must be a number`);
    assert.ok(Number.isFinite(metric[key]), `metric.${key} must be finite`);
  }
  assert.ok(metric.total >= 0, 'total must not be negative');
  assert.ok(metric.min >= 0, 'min must not be negative');
  assert.ok(metric.max >= metric.min, 'max must be at least min');
  assert.ok(metric.sumOfSquares >= 0, 'sumOfSquares must not be negative');
  assert.ok(Number.isInteger(metric.count) && metric.count >= 0, 'count must be a non-negative integer');
  if (requireSamples) assert.ok(metric.count > 0, 'expected at least one sample');
}

function assertGcMetrics(metrics, requireSamples) {
  for (const [name, entry] of Object.entries(metrics)) {
    assert.equal(entry.type, name);
    assert.equal(gcTypeNames[entry.typeId], entry.type);
    assertMetric(entry.metrics, requireSamples);
  }
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const normalizePath = (file) => file.startsWith('\\\\?\\') ? file.slice(4) : file;
  const packageRoot = normalizePath(realpathSync(dirname(resolvePackage(`${upstream}/package.json`))));

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.equal(pkg.scripts?.prepare, undefined);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/**/*'));
    assert.ok(pkg.dependencies?.['node-gyp-build'], 'node-gyp-build dependency is missing');
    assert.ok(!existsSync(join(packageRoot, 'build')), 'port package must not contain a local build directory');
  }

  const getMetricEmitter = requirePackage(upstream);
  assert.equal(typeof getMetricEmitter, 'function');
  const emitter = getMetricEmitter();
  assert.ok(emitter instanceof EventEmitter);
  assert.equal(getMetricEmitter(), emitter, 'getter must return the singleton emitter');
  assert.equal(emitter.gcEnabled, true);
  assert.equal(emitter.loopEnabled, true);
  assert.equal(emitter.bound, true);
  assert.equal(typeof emitter.getGCMetrics, 'function');
  assert.equal(typeof emitter.getLoopMetrics, 'function');

  const sharedObjects = process.report?.getReport?.().sharedObjects ?? [];
  const loaded = sharedObjects.map((file) => {
    try { return normalizePath(realpathSync(file)); }
    catch { return normalizePath(file); }
  });
  const nativePath = loaded.find((file) => file.startsWith(packageRoot + sep) && file.endsWith('.node'));
  assert.ok(nativePath, `native addon must load from the installed package at ${packageRoot}; loaded: ${loaded.join(', ')}`);
  assert.ok(nativePath.startsWith(join(packageRoot, 'prebuilds') + sep), `native addon must load from prebuilds: ${nativePath}`);

  if (process.platform === 'openharmony') {
    const openharmonyDir = join(packageRoot, 'prebuilds', 'openharmony-arm64');
    assert.ok(nativePath.startsWith(openharmonyDir + sep), `loader selected a non-OHOS prebuild: ${nativePath}`);
    if (mode === 'overrides') {
      const prebuild = join(openharmonyDir, `@newrelic+native-metrics.abi${process.versions.modules}.uv1.armv8.glibc.node`);
      assert.ok(existsSync(prebuild), `missing OpenHarmony prebuild: ${prebuild}`);
      const stat = statSync(prebuild);
      assert.ok(stat.isFile() && stat.size > 0, 'OpenHarmony prebuild must be a non-empty regular file');
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    }
  }

  const natives = requirePackage(nativePath);
  assert.equal(typeof natives.GCBinder, 'function');
  assert.equal(typeof natives.LoopChecker, 'function');

  // Loop metrics reset synchronously after a read.
  assertMetric(emitter.getLoopMetrics().usage, false);
  assert.deepEqual(
    emitter.getLoopMetrics().usage,
    { total: 0, min: 0, max: 0, sumOfSquares: 0, count: 0 },
    'loop metrics must reset after read',
  );

  const spinStart = Date.now();
  while (Date.now() - spinStart < 150) {
    Math.sqrt(spinStart + 1);
  }
  await pause(20);
  const loopStats = emitter.getLoopMetrics();
  assertMetric(loopStats.usage, true);
  assert.ok(loopStats.usage.total > 0, 'loop CPU usage total must be positive');

  // GC metrics are collected from V8 hooks and reset after a read.
  forceGc();
  const gcStats = emitter.getGCMetrics();
  assert.ok(Object.keys(gcStats).length > 0, 'expected at least one GC metric type');
  assertGcMetrics(gcStats, true);
  assert.equal(Object.keys(emitter.getGCMetrics()).length, 0, 'GC metrics must reset after read');

  // Unbinding removes both native hooks; binding resumes sampling.
  await pause(20);
  emitter.getLoopMetrics();
  emitter.getGCMetrics();
  emitter.unbind();
  assert.equal(emitter.bound, false);
  forceGc();
  assert.equal(Object.keys(emitter.getGCMetrics()).length, 0, 'GC hooks must stop after unbind');
  await pause(20);
  assert.equal(emitter.getLoopMetrics().usage.count, 0, 'loop sampling must stop after unbind');

  emitter.bind();
  assert.equal(emitter.bound, true);
  await pause(20);
  assertMetric(emitter.getLoopMetrics().usage, true);
  forceGc();
  assert.ok(Object.keys(emitter.getGCMetrics()).length > 0, 'GC hooks must resume after bind');
  emitter.unbind();

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeLoaded: true,
      singleton: true,
      loopMetrics: true,
      gcMetrics: true,
      reset: true,
      unbindRebind: true,
    },
    assets: [],
  };
}
