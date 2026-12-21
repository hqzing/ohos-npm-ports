import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@codspeed/core';
const portPackage = '@ohos-npm-ports/codspeed-core';
const hasNativePrebuild = (process.platform === 'openharmony' || process.platform === 'linux')
  ? process.arch === 'arm64' || (process.platform === 'linux' && process.arch === 'x64')
  : process.platform === 'darwin' && process.arch === 'arm64';

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const core = requirePackage(upstream);
  assert.equal(typeof core.isBound, 'boolean');
  assert.equal(typeof core.InstrumentHooks, 'object');
  assert.equal(typeof core.InstrumentHooks.isInstrumented, 'function');
  assert.equal(typeof core.setupCore, 'function');
  assert.equal(typeof core.teardownCore, 'function');
  assert.equal(typeof core.writeWalltimeResults, 'function');
  assert.equal(typeof core.calculateQuantiles, 'function');
  assert.deepEqual(core.SUPPORTED_NODE_MAJORS, [22, 24, 26]);
  assert.equal(core.getUnsupportedNodeVersionWarning('26.15.0'), null);
  assert.match(core.getUnsupportedNodeVersionWarning('20.0.0'), /Node\.js v20\.0\.0 is not supported/);

  const folder = mkdtempSync(join(tmpdir(), 'codspeed-core-test-'));
  const previousProfile = process.env.CODSPEED_PROFILE_FOLDER;
  process.env.CODSPEED_PROFILE_FOLDER = folder;
  let perfMap;
  try {
    const result = { walltime: true, quantiles: true, rootFrame: true };
    if (hasNativePrebuild) {
      assert.equal(core.isBound, true, 'the native core addon must be bound');
      assert.deepEqual(
        [
          core.MARKER_TYPE_SAMPLE_START,
          core.MARKER_TYPE_SAMPLE_END,
          core.MARKER_TYPE_BENCHMARK_START,
          core.MARKER_TYPE_BENCHMARK_END,
        ],
        [0, 1, 2, 3],
      );
      const hooks = core.InstrumentHooks;
      assert.equal(typeof hooks.isInstrumented(), 'boolean');
      assert.equal(hooks.startBenchmark(), 0);
      assert.equal(hooks.stopBenchmark(), 0);
      assert.equal(hooks.setExecutedBenchmark(process.pid, 'test/bench.js::case'), 0);
      assert.equal(hooks.setIntegration('codspeed-node', version), 0);
      assert.equal(hooks.setEnvironment('nodejs', 'version', process.versions.node), 0);
      const timestamp = hooks.currentTimestamp();
      assert.equal(typeof timestamp, 'bigint');
      assert.ok(timestamp > 0n);
      assert.equal(hooks.addMarker(process.pid, hooks.MARKER_TYPE_BENCHMARK_START, timestamp), 0);
      assert.equal(hooks.callgrindAddObjSkip(process.execPath), 0);
      assert.equal(hooks.__codspeed_root_frame__(() => 42), 42);
      assert.equal(hooks.writeEnvironment(process.pid), 0);
      const environmentPath = join(folder, `environment-${process.pid}.json`);
      assert.ok(existsSync(environmentPath), 'environment metadata file was not written');
      const environment = JSON.parse(readFileSync(environmentPath, 'utf8'));
      assert.equal(environment.integration_environment.nodejs.version, process.versions.node);
      if (process.platform === 'openharmony' || process.platform === 'linux') {
        assert.ok(Object.keys(environment.linked_libraries).length > 0);
      }
      if (process.platform === 'openharmony') {
        const prebuild = join(dirname(manifestPath), 'prebuilds', 'openharmony-arm64', 'node.napi.node');
        assert.ok(existsSync(prebuild), 'OpenHarmony prebuild is missing from the package');
        assert.equal(readFileSync(prebuild).subarray(0, 4).toString('hex'), '7f454c46');
      }
      perfMap = `/tmp/perf-${process.pid}.map`;
      core.setupCore();
      core.teardownCore();
      assert.ok(existsSync(perfMap), 'setupCore did not enable V8 perf map output');
      assert.ok(readFileSync(perfMap, 'utf8').split('\n').filter(Boolean).length > 0);
      assert.equal(JSON.parse(readFileSync(environmentPath, 'utf8')).integration_environment.nodejs.version, process.versions.node);
      Object.assign(result, { native: true, environment: true, markers: true, setupCore: true });
    } else {
      assert.equal(core.isBound, false, 'unexpected native binding on an unsupported platform');
      assert.throws(() => core.setupCore(), /Native core module is not bound/);
      const hooks = core.InstrumentHooks;
      assert.equal(hooks.isInstrumented(), false);
      assert.equal(hooks.startBenchmark(), 0);
      assert.equal(hooks.stopBenchmark(), 0);
      assert.equal(hooks.setExecutedBenchmark(process.pid, 'test/bench.js::case'), 0);
      assert.equal(hooks.setIntegration('codspeed-node', version), 0);
      assert.equal(hooks.setEnvironment('nodejs', 'version', process.versions.node), 0);
      assert.equal(hooks.writeEnvironment(process.pid), 0);
      assert.equal(hooks.currentTimestamp(), 0n);
      assert.equal(hooks.addMarker(process.pid, 0, 0n), 0);
      assert.equal(hooks.callgrindAddObjSkip(process.execPath), 0);
      assert.equal(hooks.__codspeed_root_frame__(() => 42), 42);
      Object.assign(result, { native: false, fallback: true });
    }

    assert.equal(core.wrapWithRootFrameSync(() => 7)(), 7);
    assert.equal(core.wrapWithRootFrameSync(() => 7).name, '__codspeed_root_frame__');

    const benchmark = {
      name: 'sample',
      uri: 'bench.js::sample',
      config: { warmup_time_ns: null, min_round_time_ns: null },
      stats: {
        min_ns: 1,
        max_ns: 2,
        mean_ns: 1.5,
        stdev_ns: 0.5,
        q1_ns: 1,
        median_ns: 1.5,
        q3_ns: 2,
        rounds: 1,
        total_time: 2,
        iqr_outlier_rounds: 0,
        stdev_outlier_rounds: 0,
        iter_per_round: 1,
        warmup_iters: 0,
      },
    };
    core.writeWalltimeResults([benchmark]);
    core.writeWalltimeResults([{ ...benchmark, name: 'second', uri: 'bench.js::second' }]);
    const walltimePath = join(folder, 'results', `${process.pid}.json`);
    const walltime = JSON.parse(readFileSync(walltimePath, 'utf8'));
    assert.equal(walltime.creator.name, 'codspeed-node');
    assert.equal(walltime.creator.version, version);
    assert.equal(walltime.creator.pid, process.pid);
    assert.equal(walltime.instrument.type, 'walltime');
    assert.deepEqual(walltime.benchmarks.map((entry) => entry.name), ['sample', 'second']);

    const quantiles = core.calculateQuantiles({ sortedTimesNs: [1, 2, 3, 4, 100], stdevNs: 10, meanNs: 22 });
    assert.equal(quantiles.median_ns, 3);
    assert.equal(quantiles.iqr_outlier_rounds, 1);
    assert.equal(core.msToNs(2), 2000000);
    assert.equal(core.nsToMs(2000000), 2);

    return { result, assets: [] };
  } finally {
    if (perfMap && existsSync(perfMap)) unlinkSync(perfMap);
    if (previousProfile === undefined) delete process.env.CODSPEED_PROFILE_FOLDER;
    else process.env.CODSPEED_PROFILE_FOLDER = previousProfile;
    rmSync(folder, { recursive: true, force: true });
  }
}
