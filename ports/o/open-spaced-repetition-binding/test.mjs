import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@open-spaced-repetition/binding';
const portPackage = '@ohos-npm-ports/open-spaced-repetition-binding';
const nativeBinary = 'dist/fsrs-binding.openharmony-arm64.node';
const header = 'card_id,review_time,review_rating,review_state,review_duration';

function closeTo(actual, expected, tolerance, message) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: expected ${expected}, got ${actual}`);
}

function buildSyntheticCsv() {
  const rows = [header];
  const start = Date.parse('2024-01-01T00:00:00Z');
  for (let card = 0; card < 30; card += 1) {
    let time = start + card * 3600000;
    rows.push(`${card},${time},3,0,1000`);
    let day = 1;
    for (let review = 0; review < 5; review += 1) {
      const rating = [3, 4, 2, 3, 4][(card + review) % 5];
      time += day * 86400000;
      rows.push(`${card},${time},${rating},2,1000`);
      day = [1, 2, 4, 8, 16][(card + review) % 5];
    }
  }
  return Buffer.from(rows.join('\n'));
}

export default async function test({ projectDir, requirePackage, importPackage, mode, version, revision }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.ok(pkg.files.includes('dist'), 'published files must include dist');

  const binaryPath = join(packageDir, nativeBinary);
  const loaderSource = readFileSync(join(packageDir, 'dist/index.js'), 'utf8');
  assert.match(loaderSource, /process\.platform === 'openharmony'/);
  assert.ok(loaderSource.includes("require('./fsrs-binding.openharmony-arm64.node')"));
  if (mode === 'overrides') {
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const api = await importPackage(upstream);
  assert.equal(api.__napiBindingTarget, 'native');
  assert.equal(api.ModelVersion.Fsrs6, 'FSRS-6');
  assert.equal(api.ModelVersion.Fsrs7, 'FSRS-7');
  for (const name of [
    'BindingItemState',
    'BindingMemoryState',
    'BindingNextStates',
    'FSRSBinding',
    'FSRSBindingItem',
    'FSRSBindingReview',
    'computeOptimalSteps',
    'computeParameters',
    'convertCsvToFsrsItems',
    'convertCsvToFsrsItemsWithCardIds',
    'evaluateWithTimeSeriesSplits',
  ]) {
    assert.ok(api[name] !== undefined, `missing public export ${name}`);
  }
  const requiredCjs = requirePackage(upstream);
  assert.equal(typeof requiredCjs.FSRSBinding, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loaded.some((file) => file.endsWith(nativeBinary)), `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`);
  }

  const model = new api.FSRSBinding();
  const initial = model.nextStates(null, 0.9, 0);
  for (const rating of ['again', 'hard', 'good', 'easy']) {
    assert.ok(initial[rating] instanceof api.BindingItemState, `missing next state for ${rating}`);
    assert.ok(Number.isFinite(initial[rating].interval));
  }
  assert.ok(initial.good.interval > 0);
  closeTo(initial.good.memory.stabilityFast, initial.good.memory.stability * 0.8, 1e-5, 'FSRS-7 fast stability');
  assert.equal(initial.good.memory.constructor, api.BindingMemoryState);

  const memory = new api.BindingMemoryState(10, 5, 2);
  assert.equal(memory.stability, 10);
  assert.equal(memory.difficulty, 5);
  assert.equal(memory.stabilityFast, 2);
  assert.deepEqual(JSON.parse(memory.toString()), { stability: 10, difficulty: 5, stability_fast: 2 });
  assert.equal(new api.BindingMemoryState(10, 5).stabilityFast, 10);

  const fractional = model.nextStates(memory, 0.9, 1.25);
  const floored = model.nextStates(memory, 0.9, 1);
  assert.notEqual(fractional.good.memory.stabilityFast, floored.good.memory.stabilityFast);
  assert.notEqual(fractional.good.interval, floored.good.interval);
  assert.ok(Number.isFinite(fractional.good.interval));

  for (const invalidDays of [-1, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => model.nextStates(memory, 0.9, invalidDays));
  }
  for (const invalidRetention of [0, 1, -0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, 0.99999999]) {
    assert.throws(() => model.nextStates(memory, invalidRetention, 1), /desired_retention/);
  }

  assert.equal(new api.FSRSBindingReview(3, 0.25).deltaT, 0.25);
  const sameDay = new api.FSRSBindingItem([
    new api.FSRSBindingReview(3, 0),
    new api.FSRSBindingReview(4, 0.25),
  ]);
  assert.equal(sameDay.longTermReviewCnt(), 0);
  assert.equal(sameDay.includeLongTermReviews(), false);
  const interday = new api.FSRSBindingItem([
    new api.FSRSBindingReview(3, 0),
    new api.FSRSBindingReview(4, 1.25),
  ]);
  assert.equal(interday.longTermReviewCnt(), 1);
  assert.equal(interday.includeLongTermReviews(), true);
  for (const rating of [0, 5, 4294967295]) {
    assert.throws(
      () => new api.FSRSBindingItem([new api.FSRSBindingReview(rating, 0)]),
      /rating must be between 1 and 4/,
    );
  }

  const fsrs6Parameters = await api.computeParameters([], {
    enableShortTerm: true,
    modelVersion: 'FSRS-6',
    timeout: 5,
  });
  assert.equal(fsrs6Parameters.length, 21);
  const model6 = new api.FSRSBinding(fsrs6Parameters);
  const sm2 = model6.memoryStateFromSM2(2.5, 10, 0.9);
  assert.ok(sm2 instanceof api.BindingMemoryState);
  closeTo(sm2.stability, 10, 1e-3, 'SM2 stability');
  closeTo(sm2.difficulty, 6.9140563, 1e-3, 'SM2 difficulty');
  const rounded37 = model6.nextStates(new api.BindingMemoryState(10, 5, 10), 0.9, 3.7);
  const rounded4 = model6.nextStates(new api.BindingMemoryState(10, 5, 10), 0.9, 4);
  assert.equal(rounded37.good.memory.toString(), rounded4.good.memory.toString());
  assert.equal(rounded37.good.interval, rounded4.good.interval);

  const csv = Buffer.from([
    header,
    '1,1704067200000,3,0,1000',
    '1,1704240000000,4,2,1000',
  ].join('\n'));
  const csvItems = api.convertCsvToFsrsItems(csv, 4, 480);
  assert.equal(csvItems.length, 1);
  assert.deepEqual(csvItems[0].reviews.map((review) => review.rating), [3, 4]);
  const withInvalidRating = Buffer.from([
    header,
    '1,1704067200000,3,0,1000',
    '1,1704153600000,5,0,1000',
    '1,1704240000000,4,2,1000',
  ].join('\n'));
  assert.deepEqual(
    api.convertCsvToFsrsItems(withInvalidRating, 4, 480).map((item) => item.toString()),
    csvItems.map((item) => item.toString()),
  );
  assert.throws(() => api.convertCsvToFsrsItems(csv, -1, 480), /nextDayStartsAt must be between 0 and 23/);
  assert.throws(() => api.convertCsvToFsrsItems(csv, 4, 'Not/A_Zone'), /Unsupported timezone/);

  const base = Date.parse('2024-03-11T06:30:00Z');
  const dstCsv = Buffer.from([
    header,
    `one,${base},3,0,1000`,
    `one,${base + 3600000},3,2,1000`,
    `one,${base + 23 * 3600000},4,2,1000`,
  ].join('\n'));
  const legacy = api.convertCsvToFsrsItems(dstCsv, 4, 'America/New_York', 'FSRS-6');
  assert.equal(legacy.length, 1);
  assert.deepEqual(legacy[0].reviews.map((review) => review.deltaT), [0, 0, 1]);
  for (const timezone of ['America/New_York', 'UTC', 540]) {
    const items = api.convertCsvToFsrsItems(dstCsv, 4, timezone, 'FSRS-7');
    assert.equal(items.length, 2);
    const deltas = items[1].reviews.map((review) => review.deltaT);
    assert.equal(deltas[0], 0);
    closeTo(deltas[1], 1 / 24, 1e-7, 'same-day fraction');
    closeTo(deltas[2], 22 / 24, 1e-7, 'next-day fraction');
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(dstCsv);
        controller.close();
      },
    });
    const streamed = await api.convertCsvToFsrsItems(stream, 4, timezone, 'FSRS-7');
    assert.deepEqual(
      streamed.map((item) => item.toString()),
      items.map((item) => item.toString()),
    );
    assert.equal(stream.locked, false);
  }

  const stepCsv = Buffer.from([
    header,
    ...Array.from({ length: 100 }, (_, index) => [
      `${index},0,1,0,0`,
      `${index},60000,3,1,0`,
    ]).flat(),
  ].join('\n'));
  const stepStats = api.computeOptimalSteps(stepCsv, 0.9, 0.5);
  assert.equal(stepStats.again.count, 100);
  closeTo(stepStats.again.retention, 1, 1e-9, 'step retention');
  assert.deepEqual(stepStats.recommendedLearningSteps, []);
  assert.deepEqual(stepStats.recommendedRelearningSteps, []);
  assert.throws(() => api.computeOptimalSteps(stepCsv, 0.9, 0), /between 0.1 and 1/);
  assert.throws(() => api.computeOptimalSteps(stepCsv, 0, 0.5), /desired_retention/);

  const dataset = buildSyntheticCsv();
  const trainingResults = {};
  for (const [modelVersion, expectedLength] of [['FSRS-6', 21], ['FSRS-7', 34]]) {
    const items = api.convertCsvToFsrsItems(dataset, 4, 0, modelVersion);
    assert.ok(items.length > 100);
    const options = {
      enableShortTerm: true,
      modelVersion,
      timeout: 5,
      trainingConfig: {
        numEpochs: 1,
        batchSize: 16,
        seed: 2023,
        maxSeqLen: 32,
        learningRate: 0.04,
        gamma: 1,
      },
    };
    const parameters = await api.computeParameters(items, options);
    assert.equal(parameters.length, expectedLength);
    assert.ok(parameters.every(Number.isFinite));
    const evaluation = await api.evaluateWithTimeSeriesSplits(items, options);
    assert.ok(Number.isFinite(evaluation.logLoss));
    assert.ok(evaluation.logLoss >= 0);
    assert.ok(Number.isFinite(evaluation.rmseBins));
    assert.ok(evaluation.rmseBins >= 0);
    trainingResults[modelVersion] = {
      parameters: parameters.length,
      logLoss: Number(evaluation.logLoss.toFixed(6)),
      rmseBins: Number(evaluation.rmseBins.toFixed(6)),
    };
  }
  const fsrs7Items = api.convertCsvToFsrsItems(dataset, 4, 0, 'FSRS-7');
  const fsrs7Config = {
    modelVersion: 'FSRS-7',
    timeout: 5,
    trainingConfig: {
      numEpochs: 1,
      batchSize: 16,
      seed: 2023,
      maxSeqLen: 32,
      learningRate: 0.04,
      gamma: 1,
    },
  };
  const forcedShortTerm = await api.computeParameters(fsrs7Items, { ...fsrs7Config, enableShortTerm: true });
  const ignoredShortTerm = await api.computeParameters(fsrs7Items, { ...fsrs7Config, enableShortTerm: false });
  assert.deepEqual(
    ignoredShortTerm.map((value) => Number(value.toFixed(6))),
    forcedShortTerm.map((value) => Number(value.toFixed(6))),
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      cjsRequire: true,
      nextStates: Object.fromEntries(['again', 'hard', 'good', 'easy'].map((rating) => [rating, typeof initial[rating].interval])),
      fractionalElapsedDays: true,
      inputValidation: true,
      reviewValidation: true,
      memoryState: true,
      sm2Inverse: true,
      fsrs6Rounding: true,
      csvBytes: true,
      csvStream: true,
      timezoneDeltas: true,
      stepStats: { count: stepStats.again.count, retention: Number(stepStats.again.retention.toFixed(6)) },
      training: trainingResults,
      fsrs7AlwaysShortTerm: true,
    },
    assets: [],
  };
}
