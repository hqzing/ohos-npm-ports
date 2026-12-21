import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'fsrs-rs-nodejs';
const portPackage = '@ohos-npm-ports/fsrs-rs-nodejs';
const nativeBinary = 'fsrs-rs-nodejs.openharmony-arm64.node';

// Review histories from examples/optimize.js as [deltaT, rating] pairs.
const reviewHistories = [
  [[0, 3], [1, 4], [3, 3], [10, 4], [17, 3], [19, 4]],
  [[0, 2], [1, 3], [2, 4], [8, 3], [16, 4], [18, 3], [18, 4]],
  [[0, 4], [7, 4], [16, 3], [17, 4], [19, 3]],
  [[0, 1], [1, 1], [1, 3], [3, 4], [10, 4], [16, 3], [19, 4]],
  [[0, 3], [2, 3], [5, 2], [2, 4], [12, 3], [14, 4], [20, 3]],
  [[0, 4], [8, 3], [10, 4], [17, 3], [20, 4]],
  [[0, 2], [1, 3], [3, 4], [10, 3], [15, 4], [16, 3], [18, 4]],
  [[0, 3], [3, 4], [10, 4], [18, 3], [19, 4]],
  [[0, 1], [0, 3], [1, 1], [0, 3], [1, 3], [4, 3], [8, 4], [16, 3], [15, 4], [18, 3]],
  [[0, 4], [9, 3], [10, 4], [16, 4], [20, 3], [18, 4]],
  [[0, 1], [1, 2], [1, 3], [1, 4], [6, 3], [10, 4], [16, 3], [20, 4]],
  [[0, 3], [4, 4], [10, 3], [15, 4], [16, 3], [18, 4]],
  [[0, 2], [2, 3], [4, 4], [10, 3], [15, 4], [19, 3], [18, 4]],
  [[0, 4], [11, 3], [13, 4], [16, 3], [19, 4]],
];

function createTrainSet(api) {
  const items = [];
  for (let card = 0; card < 100; card += 1) {
    const reviews = [];
    for (const [deltaT, rating] of reviewHistories[card % reviewHistories.length]) {
      reviews.push(new api.FSRSReview(rating, deltaT));
      const item = new api.FSRSItem([...reviews]);
      if (item.longTermReviewCnt() > 0) items.push(item);
    }
  }
  return items;
}

function intervals(nextStates) {
  return [nextStates.again, nextStates.hard, nextStates.good, nextStates.easy].map((state) => state.interval);
}

function stabilities(nextStates) {
  return [nextStates.again, nextStates.hard, nextStates.good, nextStates.easy].map((state) => state.memory.stability);
}

export default async function test({ projectDir, requirePackage, importPackage, mode, version, revision }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, 'index.cjs');
  assert.equal(pkg.module, 'index.js');
  assert.equal(pkg.exports['.'].type, './index.d.ts');
  assert.equal(pkg.exports['.'].require, './index.cjs');
  assert.equal(pkg.exports['.'].import, './index.js');
  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length > 0, 'platform optionalDependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency: ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'build-only scripts must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    assert.equal(pkg.publishConfig?.registry, undefined);
    assert.equal(pkg.publishConfig?.provenance, undefined);
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(packageRoot, 'index.cjs'), 'utf8');
    assert.match(loader, /case 'openharmony':/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const cjs = requirePackage(upstream);
  const imported = await importPackage(upstream);
  const esm = await import(pathToFileURL(join(packageRoot, 'index.js')).href);
  const publicExports = [
    'FSRS',
    'DEFAULT_PARAMETERS',
    'FSRS7_DEFAULT_PARAMETERS',
    'FSRS6_DEFAULT_PARAMETERS',
    'FSRS5_DEFAULT_DECAY',
    'FSRS6_DEFAULT_DECAY',
    'ModelVersion',
    'FSRSReview',
    'FSRSItem',
    'MemoryState',
    'NextStates',
    'ItemState',
    'FilterOutlierResult',
    'defaultSimulatorConfig',
    'simulate',
    'computeParameters',
    'benchmark',
    'evaluateWithTimeSeriesSplits',
    'filterOutlier',
    'checkAndFillParameters',
  ];
  for (const api of [cjs, imported.default ?? imported, esm]) {
    for (const name of publicExports) {
      assert.ok(api[name] !== undefined, `missing public export ${name}`);
    }
    assert.equal(api.ModelVersion.Fsrs6, 'FSRS-6');
    assert.equal(api.ModelVersion.Fsrs7, 'FSRS-7');
  }

  const {
    DEFAULT_PARAMETERS,
    FSRS,
    FSRS6_DEFAULT_DECAY,
    FSRS6_DEFAULT_PARAMETERS,
    FSRS7_DEFAULT_PARAMETERS,
    FSRSItem,
    FSRSReview,
    MemoryState,
    ModelVersion,
    benchmark,
    checkAndFillParameters,
    computeParameters,
    defaultSimulatorConfig,
    evaluateWithTimeSeriesSplits,
    filterOutlier,
    simulate,
  } = cjs;

  assert.equal(DEFAULT_PARAMETERS.length, 34);
  assert.deepEqual(FSRS7_DEFAULT_PARAMETERS, DEFAULT_PARAMETERS);
  assert.equal(FSRS6_DEFAULT_PARAMETERS.length, 21);
  assert.equal(FSRS6_DEFAULT_PARAMETERS[20], FSRS6_DEFAULT_DECAY);
  assert.deepEqual(checkAndFillParameters([]), DEFAULT_PARAMETERS);
  assert.deepEqual(checkAndFillParameters(FSRS6_DEFAULT_PARAMETERS), FSRS6_DEFAULT_PARAMETERS);
  assert.equal(checkAndFillParameters(FSRS6_DEFAULT_PARAMETERS.slice(0, 19)).length, 21);
  assert.throws(() => checkAndFillParameters([1, 2]), /checkAndFillParameters failed/);

  assert.equal(new FSRS().version, ModelVersion.Fsrs7);
  assert.equal(new FSRS([]).version, 'FSRS-7');
  assert.equal(new FSRS(null).version, 'FSRS-7');
  assert.equal(new FSRS(DEFAULT_PARAMETERS).version, 'FSRS-7');
  assert.equal(new FSRS(FSRS6_DEFAULT_PARAMETERS).version, ModelVersion.Fsrs6);
  assert.equal(new FSRS(FSRS6_DEFAULT_PARAMETERS.slice(0, 19)).version, 'FSRS-6');
  assert.throws(() => new FSRS([1, 2]), /FSRS initialization failed/);
  assert.throws(() => new FSRS(DEFAULT_PARAMETERS.slice(0, 33)), /FSRS initialization failed/);

  const fsrs7 = new FSRS();
  const initial = fsrs7.nextStates(null, 0.9, 0);
  for (const rating of ['again', 'hard', 'good', 'easy']) {
    assert.ok(Number.isFinite(initial[rating].interval) && initial[rating].interval > 0);
    assert.ok(initial[rating].memory.stability > 0);
    assert.ok(initial[rating].memory.difficulty > 0);
  }
  assert.deepEqual(stabilities(initial), DEFAULT_PARAMETERS.slice(0, 4));
  assert.ok(Math.abs(initial.good.memory.stabilityFast - 0.8 * initial.good.memory.stability) < 1e-5);
  const fsrs6 = new FSRS(FSRS6_DEFAULT_PARAMETERS);
  assert.deepEqual(stabilities(fsrs6.nextStates(null, 0.9, 0)), FSRS6_DEFAULT_PARAMETERS.slice(0, 4));
  const fsrs6Good = fsrs6.nextStates(null, 0.9, 0).good.memory;
  assert.equal(fsrs6Good.stabilityFast, fsrs6Good.stability);

  const noFast = new MemoryState(10, 5);
  assert.equal(noFast.stability, 10);
  assert.equal(noFast.difficulty, 5);
  assert.equal(noFast.stabilityFast, 10);
  const withFast = new MemoryState(10, 5, 4);
  assert.equal(withFast.stabilityFast, 4);
  const memoryText = withFast.toJSON();
  assert.match(memoryText, /stability: 10(?:\.0)?/);
  assert.match(memoryText, /difficulty: 5(?:\.0)?/);
  assert.match(memoryText, /stability_fast: 4(?:\.0)?/);
  const review = new FSRSReview(3, 0.5);
  assert.equal(review.rating, 3);
  assert.equal(review.deltaT, 0.5);
  assert.match(review.toJSON(), /rating: 3/);
  assert.match(review.toJSON(), /delta_t: 0\.5/);

  const memory = new MemoryState(10, 5, 8);
  assert.notDeepEqual(intervals(fsrs7.nextStates(memory, 0.9, 5)), intervals(fsrs7.nextStates(noFast, 0.9, 5)));
  assert.deepEqual(intervals(fsrs6.nextStates(memory, 0.9, 5)), intervals(fsrs6.nextStates(noFast, 0.9, 5)));
  assert.deepEqual(intervals(fsrs6.nextStates(memory, 0.9, 3.7)), intervals(fsrs6.nextStates(memory, 0.9, 4)));
  assert.notDeepEqual(intervals(fsrs6.nextStates(memory, 0.9, 3.7)), intervals(fsrs6.nextStates(memory, 0.9, 3)));
  assert.notDeepEqual(intervals(fsrs7.nextStates(memory, 0.9, 3.7)), intervals(fsrs7.nextStates(memory, 0.9, 3)));

  const item = new FSRSItem([new FSRSReview(3, 0), new FSRSReview(4, 1)]);
  assert.equal(item.reviews.length, 2);
  assert.equal(item.reviews[0].rating, 3);
  assert.ok(item.longTermReviewCnt() > 0);
  assert.ok(fsrs7.nextInterval(null, 0.9, 3) > 0);
  const itemState = fsrs7.memoryState(item);
  assert.ok(itemState.stability > 0 && itemState.difficulty > 0 && itemState.stabilityFast > 0);
  const historical = fsrs7.historicalMemoryStates(item);
  assert.equal(historical.length, 2);
  assert.equal(historical[1].stability, itemState.stability);
  assert.equal(historical[1].stabilityFast, itemState.stabilityFast);
  assert.equal(fsrs7.memoryStateBatch([item]).length, 1);
  assert.deepEqual(fsrs7.historicalMemoryStateBatch([item], [null]).map((row) => row.length), [2]);
  const mutable = new FSRSItem([]);
  mutable.reviews = [new FSRSReview(3, 0)];
  assert.equal(mutable.reviews.length, 1);
  assert.equal(mutable.reviews[0].rating, 3);
  const sm2 = fsrs7.memoryStateFromSm2(2.5, 10, 0.9);
  assert.ok(sm2.stability > 0);
  assert.ok(Math.abs(sm2.stabilityFast - 0.8 * sm2.stability) < 1e-4);
  assert.ok(fsrs7.memoryState(new FSRSItem([new FSRSReview(3, 10)]), sm2).stability > 0);
  assert.throws(
    () => evaluateWithTimeSeriesSplits([], { trainingConfig: { batchSize: 0 } }),
    /batchSize/,
  );
  assert.throws(() => evaluateWithTimeSeriesSplits([]));

  const trainSet = createTrainSet(cjs);
  assert.ok(trainSet.length > 0);
  assert.equal(benchmark(trainSet, { modelVersion: ModelVersion.Fsrs6 }).length, 21);
  const benchmarked7 = benchmark(trainSet);
  assert.equal(benchmarked7.length, 34);
  assert.ok(benchmarked7.every(Number.isFinite));
  for (const [parameters, modelVersion] of [
    [FSRS6_DEFAULT_PARAMETERS, ModelVersion.Fsrs6],
    [DEFAULT_PARAMETERS, ModelVersion.Fsrs7],
  ]) {
    const evaluation = new FSRS(parameters).evaluate(trainSet);
    assert.ok(Number.isFinite(evaluation.logLoss));
    assert.ok(Number.isFinite(evaluation.rmseBins));
    const splitEvaluation = evaluateWithTimeSeriesSplits(trainSet, { modelVersion });
    assert.ok(Number.isFinite(splitEvaluation.logLoss));
    assert.ok(Number.isFinite(splitEvaluation.rmseBins));
  }

  const computed6 = await computeParameters(trainSet, { modelVersion: ModelVersion.Fsrs6 });
  assert.equal(computed6.length, 21);
  assert.ok(computed6.every(Number.isFinite));
  assert.equal(new FSRS(computed6).version, ModelVersion.Fsrs6);
  const progress = [];
  const computed7 = await computeParameters(trainSet, {
    progress: (err, value) => {
      if (!err) progress.push(value);
    },
    timeout: 10,
  });
  assert.equal(computed7.length, 34);
  assert.ok(computed7.every(Number.isFinite));
  assert.notDeepEqual(computed7, DEFAULT_PARAMETERS);
  assert.equal(new FSRS(computed7).version, ModelVersion.Fsrs7);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(progress.length > 0);
  assert.ok(progress.every((value) => value.current <= value.total));

  const simulatorConfig = defaultSimulatorConfig();
  simulatorConfig.deckSize = 20;
  simulatorConfig.learnSpan = 20;
  simulatorConfig.learnLimit = 2;
  simulatorConfig.reviewLimit = 50;
  for (const parameters of [DEFAULT_PARAMETERS, FSRS6_DEFAULT_PARAMETERS]) {
    const result = simulate(parameters, 0.9, simulatorConfig, 1);
    assert.equal(result.reviewCntPerDay.length, 20);
    assert.equal(result.learnCntPerDay.length, 20);
    assert.equal(result.introducedCntPerDay.length, 20);
    assert.ok(result.costPerDay.every((cost) => Number.isFinite(cost)));
    assert.equal(result.averageDesiredRetention, Math.fround(0.9));
  }
  simulatorConfig.learnLimit = 0;
  assert.equal(simulate(DEFAULT_PARAMETERS, 0.9, simulatorConfig, 1).averageDesiredRetention, undefined);

  const outlier = filterOutlier([item], [item]);
  assert.ok(Array.isArray(outlier.datasetForInitialization));
  assert.ok(Array.isArray(outlier.trainset));

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  assert.ok(loadedBindings.length > 0, 'a native binding must be loaded');
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = realpathSync(join(packageRoot, nativeBinary)).replaceAll('\\', '/');
    assert.ok(loadedBindings.includes(expected), `OpenHarmony loader did not load the packaged binding: ${loadedBindings.join(', ')}`);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      cjsRequire: true,
      esmImport: true,
      modelVersions: [cjs.ModelVersion.Fsrs6, cjs.ModelVersion.Fsrs7],
      parameters: {
        fsrs7: DEFAULT_PARAMETERS.length,
        fsrs6: FSRS6_DEFAULT_PARAMETERS.length,
        computed6: computed6.length,
        computed7: computed7.length,
      },
      simulationDays: simulatorConfig.learnSpan,
      filterOutlier: true,
    },
    assets: [],
  };
}
