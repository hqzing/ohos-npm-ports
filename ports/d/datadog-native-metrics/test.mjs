import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function forceGc() {
  if (typeof globalThis.gc === 'function') {
    globalThis.gc();
    return;
  }
  let garbage;
  for (let i = 0; i < 200000; i++) {
    garbage = new Array(64).fill(i);
  }
  return garbage;
}

function verifyShape(stats) {
  assert.equal(typeof stats.cpu.user, 'number');
  assert.equal(typeof stats.cpu.system, 'number');
  assert.ok(stats.cpu.user >= 0);
  assert.ok(stats.cpu.system >= 0);
  assert.ok(Array.isArray(stats.heap.spaces));
  assert.ok(stats.heap.spaces.length > 0);
  for (const space of stats.heap.spaces) {
    assert.equal(typeof space.space_name, 'string');
    for (const key of ['space_size', 'space_used_size', 'space_available_size', 'physical_space_size']) {
      assert.equal(typeof space[key], 'number');
    }
  }
  for (const name of ['eventLoop']) {
    for (const key of ['min', 'max', 'sum', 'avg', 'count', 'median', 'p95']) {
      assert.equal(typeof stats[name][key], 'number', `${name}.${key}`);
    }
  }
  assert.equal(typeof stats.gc.all.count, 'number');
  for (const key of ['min', 'max', 'sum', 'avg', 'count', 'median', 'p95']) {
    assert.equal(typeof stats.gc.all[key], 'number', `gc.all.${key}`);
  }
}

async function verifyInWorker(entry) {
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    const metrics = require(workerData);
    metrics.start();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(16)), 0, 0, 20);
    setImmediate(() => {
      try {
        const stats = metrics.stats();
        metrics.stop();
        parentPort.postMessage({
          eventLoopCount: stats.eventLoop.count,
          heapSpaces: stats.heap.spaces.length,
          hasGc: typeof stats.gc.all.count === 'number',
        });
      } catch (error) {
        parentPort.postMessage({ error: error && error.stack ? error.stack : String(error) });
      }
    });
  `;
  const worker = new Worker(source, { eval: true, workerData: entry });
  try {
    const result = await new Promise((resolve, reject) => {
      let message;
      worker.once('message', (value) => { message = value; });
      worker.once('error', reject);
      worker.once('exit', (code) => {
        if (code !== 0) reject(new Error(`worker exited with code ${code}`));
        else if (!message) reject(new Error('worker did not report metrics'));
        else resolve(message);
      });
    });
    assert.equal(result.error, undefined, result.error);
    assert.ok(result.eventLoopCount > 0);
    assert.ok(result.heapSpaces > 0);
    assert.equal(result.hasGc, true);
  } finally {
    await worker.terminate();
  }
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const metrics = requirePackage('@datadog/native-metrics');
  const pkg = requirePackage('@datadog/native-metrics/package.json');
  assert.equal(pkg.name, mode === 'overrides' ? '@ohos-npm-ports/datadog-native-metrics' : '@datadog/native-metrics');
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(typeof metrics.start, 'function');
  assert.equal(typeof metrics.stop, 'function');
  assert.equal(typeof metrics.stats, 'function');

  metrics.stop();
  verifyShape(metrics.stats());

  // All watchers: CPU, heap, event loop latency, and GC collections.
  metrics.start();
  forceGc();
  const sab = new SharedArrayBuffer(16);
  Atomics.wait(new Int32Array(sab), 0, 0, 50);
  await nextTurn();
  const allStats = metrics.stats();
  verifyShape(allStats);
  assert.ok(allStats.eventLoop.count > 0, 'event loop watcher did not collect samples');
  assert.ok(allStats.eventLoop.sum > 0, 'event loop latency sum was zero');
  assert.ok(allStats.gc.all.count > 0, 'GC watcher did not collect collections');
  metrics.stop();

  // Event loop watcher only.
  metrics.start('loop');
  await pause(20);
  await nextTurn();
  const loopStats = metrics.stats();
  verifyShape(loopStats);
  assert.ok(loopStats.eventLoop.count > 0, 'loop-only watcher did not collect samples');
  assert.equal(loopStats.gc.all.count, 0, 'loop-only watcher collected GC stats');
  metrics.stop();

  // GC watcher only.
  metrics.start('gc');
  forceGc();
  const gcStats = metrics.stats();
  verifyShape(gcStats);
  assert.ok(gcStats.gc.all.count > 0, 'gc-only watcher did not collect collections');
  assert.equal(gcStats.eventLoop.count, 0, 'gc-only watcher collected event loop stats');
  metrics.stop();

  // Multiple watchers selected explicitly.
  metrics.start('loop', 'gc');
  forceGc();
  await nextTurn();
  const bothStats = metrics.stats();
  assert.ok(bothStats.eventLoop.count > 0, 'combined loop watcher did not collect samples');
  assert.ok(bothStats.gc.all.count > 0, 'combined gc watcher did not collect collections');
  metrics.stop();

  // Disabled collection must not accumulate samples.
  metrics.stats();
  await pause(20);
  await nextTurn();
  const stoppedStats = metrics.stats();
  assert.equal(stoppedStats.eventLoop.count, 0, 'stopped watcher collected samples');

  await verifyInWorker(resolvePackage('@datadog/native-metrics'));

  return {
    result: {
      cpu: true,
      heap: true,
      gc: true,
      eventLoop: true,
      watchers: true,
      workerThreads: true,
    },
    assets: [],
  };
}
