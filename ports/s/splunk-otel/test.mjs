import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, sep } from 'node:path';

const upstream = '@splunk/otel';
const portPackage = '@ohos-npm-ports/splunk-otel';
const prebuildPrefix = '@splunk+otel';

const emptyCounter = () => ({ min: 0, max: 0, average: 0, sum: 0, count: 0 });
const emptyGcCounter = () => ({ collected: emptyCounter(), duration: emptyCounter() });
const emptyStats = () => ({
  eventLoopLag: emptyCounter(),
  gc: {
    all: emptyGcCounter(),
    scavenge: emptyGcCounter(),
    mark_sweep_compact: emptyGcCounter(),
    incremental_marking: emptyGcCounter(),
    process_weak_callbacks: emptyGcCounter(),
  },
});

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRoot = dirname(manifestPath);
  const packageRequire = createRequire(manifestPath);
  const resolvedBinding = packageRequire('node-gyp-build').resolve(packageRoot);
  assert.ok(existsSync(resolvedBinding), `missing native binding: ${resolvedBinding}`);
  const relativeBinding = relative(packageRoot, resolvedBinding).split(sep).join('/');
  const nodeAbi = process.versions.modules;

  if (process.platform === 'openharmony') {
    assert.equal(relativeBinding, `prebuilds/openharmony-arm64/${prebuildPrefix}.abi${nodeAbi}.node`);
    const stat = lstatSync(resolvedBinding);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    const header = readFileSync(resolvedBinding).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  } else {
    assert.ok(
      relativeBinding.startsWith(`prebuilds/${process.platform}-${process.arch}/`),
      `loader selected an unexpected prebuild: ${relativeBinding}`,
    );
  }

  const addon = requirePackage(`${upstream}/lib/native_ext`);
  assert.equal(requirePackage(resolvedBinding), addon, 'loader must select the resolved prebuild');
  assert.deepEqual(Object.keys(addon).sort(), ['metrics', 'profiling']);
  for (const name of ['start', 'collect', 'reset']) {
    assert.equal(typeof addon.metrics[name], 'function', `missing native metrics export: ${name}`);
  }
  for (const name of [
    'getOrCreateCpuProfiler',
    'startCpuProfiler',
    'addTraceIdFilter',
    'removeTraceIdFilter',
    'start',
    'stop',
    'collect',
    'enterContext',
    'exitContext',
    'startMemoryProfiling',
    'collectHeapProfile',
    'stopMemoryProfiling',
  ]) {
    assert.equal(typeof addon.profiling[name], 'function', `missing native profiling export: ${name}`);
  }
  assert.match(Function.prototype.toString.call(addon.metrics.collect), /\[native code\]/);

  addon.metrics.reset();
  assert.deepEqual(addon.metrics.collect(), emptyStats());
  addon.metrics.start();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const stats = addon.metrics.collect();
  assert.ok(stats.eventLoopLag.count > 0, 'native event loop counter did not advance');
  assert.ok(stats.eventLoopLag.max > 0, 'native event loop lag max must be positive');
  for (const key of Object.keys(emptyStats().gc)) {
    assert.equal(typeof stats.gc[key].collected.count, 'number');
    assert.equal(typeof stats.gc[key].duration.sum, 'number');
  }
  addon.metrics.reset();
  assert.deepEqual(addon.metrics.collect(), emptyStats());

  assert.equal(addon.profiling.stop(0), null);
  const profileHandle = addon.profiling.start({
    name: 'port-cpu-profile',
    samplingIntervalMicroseconds: 1000,
    recordDebugInfo: false,
  });
  assert.ok(Number.isInteger(profileHandle) && profileHandle >= 0);
  const spinUntil = Date.now() + 100;
  let spin = 0;
  while (Date.now() < spinUntil) spin = (spin + 1) % 1000003;
  const cpuProfile = addon.profiling.stop(profileHandle);
  assert.ok(cpuProfile, 'native CPU profile missing');
  assert.match(cpuProfile.startTimeNanos, /^\d+$/);
  assert.ok(Array.isArray(cpuProfile.stacktraces) && cpuProfile.stacktraces.length > 0);
  const sample = cpuProfile.stacktraces[0];
  assert.match(sample.timestamp, /^\d+$/);
  assert.ok(Array.isArray(sample.stacktrace) && sample.stacktrace.length > 0);
  const frame = sample.stacktrace[0];
  assert.ok(Array.isArray(frame) && frame.length >= 4);
  assert.equal(typeof frame[0], 'string');
  assert.equal(typeof frame[1], 'string');
  assert.equal(typeof frame[2], 'number');
  assert.equal(typeof frame[3], 'number');
  assert.equal(addon.profiling.stop(profileHandle), null);

  addon.profiling.startMemoryProfiling({ maxStackDepth: 8, sampleIntervalBytes: 1024 });
  try {
    const allocated = [];
    for (let index = 0; index < 20000; index += 1) {
      allocated.push({ index, payload: 'x'.repeat(64) });
    }
    assert.ok(allocated.length > 0);
    const heapProfile = addon.profiling.collectHeapProfile();
    assert.ok(heapProfile, 'native heap profile missing');
    assert.ok(Array.isArray(heapProfile.samples) && heapProfile.samples.length > 0);
    assert.ok(heapProfile.treeMap && Object.keys(heapProfile.treeMap).length > 0);
    assert.ok(Number.isFinite(heapProfile.timestamp));
  } finally {
    addon.profiling.stopMemoryProfiling();
  }

  const otel = requirePackage(upstream);
  for (const name of [
    'ConsoleMetricExporter',
    'start',
    'stop',
    'listEnvVars',
    'startMetrics',
    'startProfiling',
    'startTracing',
    'stopTracing',
  ]) {
    assert.equal(typeof otel[name], 'function', `missing package export: ${name}`);
  }
  const envVars = otel.listEnvVars();
  assert.ok(Array.isArray(envVars) && envVars.some((entry) => entry.name === 'SPLUNK_ACCESS_TOKEN'));

  const otelApi = packageRequire('@opentelemetry/api');
  const sdkMetrics = packageRequire('@opentelemetry/sdk-metrics');
  const exportedSpans = [];
  const spanExporter = {
    export(spans, resultCallback) {
      exportedSpans.push(...spans);
      resultCallback({ code: 0 });
    },
    shutdown() {
      return Promise.resolve();
    },
    forceFlush() {
      return Promise.resolve();
    },
  };
  const tracingOptions = {
    serviceName: 'ohos-splunk-otel-test',
    logLevel: 'none',
    metrics: false,
    profiling: false,
    logging: false,
    tracing: {
      instrumentations: [],
      spanExporterFactory: () => spanExporter,
    },
  };
  otel.start(tracingOptions);
  assert.throws(() => otel.start(tracingOptions), /Splunk APM already started/);
  const tracer = otelApi.trace.getTracer('splunk-otel-port-test');
  const span = tracer.startSpan('port-smoke');
  span.setAttribute('port.test', true);
  span.end();
  await otel.stop();
  assert.ok(
    exportedSpans.some((entry) => entry.name === 'port-smoke' && entry.attributes?.['port.test'] === true),
    'trace span was not exported',
  );

  class TestMetricReader extends sdkMetrics.MetricReader {
    selectAggregationTemporality() {
      return sdkMetrics.AggregationTemporality.CUMULATIVE;
    }
    async onForceFlush() {}
    async onShutdown() {}
  }
  const metricReader = new TestMetricReader();
  otel.start({
    serviceName: 'ohos-splunk-metrics-test',
    logLevel: 'none',
    tracing: false,
    profiling: false,
    logging: false,
    metrics: {
      serviceName: 'ohos-splunk-metrics-test',
      runtimeMetricsEnabled: true,
      runtimeMetricsCollectionIntervalMillis: 10,
      exportIntervalMillis: 60000,
      metricReaderFactory: () => [metricReader],
    },
  });
  const counter = otelApi.metrics.getMeter('port-test').createCounter('port.counter');
  counter.add(7);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const metricData = await metricReader.collect();
  await otel.stop();

  const scopes = metricData.resourceMetrics.scopeMetrics;
  const customScope = scopes.find((scope) => scope.scope.name === 'port-test');
  assert.ok(customScope?.metrics.some((metric) => metric.descriptor.name === 'port.counter'));
  const runtimeScope = scopes.find((scope) => scope.scope.name === 'splunk-otel-js-runtime-metrics');
  assert.ok(runtimeScope, 'runtime metrics scope missing');
  const runtimeNames = runtimeScope.metrics.map((metric) => metric.descriptor.name);
  for (const name of [
    'process.runtime.nodejs.memory.heap.used',
    'process.runtime.nodejs.event_loop.lag.max',
    'process.runtime.nodejs.memory.gc.size',
    'process.runtime.nodejs.memory.gc.pause',
    'process.runtime.nodejs.memory.gc.count',
  ]) {
    assert.ok(runtimeNames.includes(name), `missing runtime metric: ${name}`);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeLoader: relativeBinding,
      nativeMetrics: true,
      cpuProfile: true,
      heapProfile: true,
      tracing: true,
      metrics: true,
    },
    assets: [],
  };
}
