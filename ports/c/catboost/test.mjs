// @test-platforms: openharmony
// @test-platform-reason: This port builds libcatboostmodel and its N-API addon from source for OpenHarmony arm64; upstream desktop install scripts build their own platform bindings, so functional verification targets OpenHarmony.

import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = 'catboost';
const portPackage = '@ohos-npm-ports/catboost';
const adultModelPath = fileURLToPath(new URL('./fixtures/adult.cbm', import.meta.url));
const textModelPath = fileURLToPath(new URL('./fixtures/text_features.cbm', import.meta.url));

const adultFloatRows = [
  [40, 85019, 16, 0, 0, 45],
  [28, 85019, 13, 0, 0, 13],
];
const adultCatRows = [
  ['Private', 'Doctorate', 'Married-civ-spouce', 'Prof-specialty', 'Husband', 'Asian-Pac-Islander', 'Male', 'nan'],
  ['Self-emp-not-inc', 'Bachelors', 'Married-civ-spouce', 'Exec-managerial', 'Husband', 'White', 'Male', 'United-States'],
];

const textFloatRows = [
  [0.1, 0.13],
  [0.0, 0.2],
  [0.33, 0.65],
  [0.2, 0.1],
];
const textCatRows = [
  [-1291328762],
  [-2114564283],
  [-2114564283],
  [-1291328762],
];
const textRows = [
  ['question 1', 'simple answer'],
  ['question 2', 'strong answer'],
  ['question 3', 'weak answer'],
  ['question 1', 'complicated answer'],
];
const expectedTextPredictions = [
  0.37830508558041,
  -0.11873512511004,
  -0.25956996047037,
  -0.12726299984411,
  0.13483590199441,
  -0.00757290215030,
  -0.12726299984411,
  -0.00757290215030,
  0.13483590199441,
  0.41077099521589,
  -0.20538549760794,
  -0.20538549760794,
];

function assertClose(actual, expected, tolerance, label) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected}, got ${actual}`,
  );
}

function assertElfAarch64(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} is empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const addonPath = join(packageRoot, 'build', 'Release', 'catboost-node.node');
  const libraryPath = join(packageRoot, 'build', 'catboost', 'libs', 'model_interface', 'libcatboostmodel.so');

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(Object.keys(pkg.scripts ?? {}).length, 0, 'build and install scripts must be removed');
    assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0, 'runtime dependencies must not remain');
    assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0, 'build devDependencies must be removed');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('build/Release/catboost-node.node'));
    assert.ok(pkg.files.includes('build/catboost/libs/model_interface/libcatboostmodel.so'));
    assert.ok(pkg.files.includes('lib'));
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not be published');
    assert.equal(existsSync(join(packageRoot, 'build_scripts')), false, 'build scripts must not be published');
    assertElfAarch64(addonPath);
    assertElfAarch64(libraryPath);
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.Model, 'function');
  assert.match(Function.prototype.toString.call(api.Model), /\[native code\]/);
  assert.equal(typeof api.Model.prototype.predict, 'function');

  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.some((file) => file.endsWith('/build/Release/catboost-node.node')),
    'the CatBoost N-API addon must be loaded',
  );
  assert.ok(
    sharedObjects.some((file) => file.endsWith('/build/catboost/libs/model_interface/libcatboostmodel.so')),
    'the bundled libcatboostmodel must be loaded',
  );
  if (mode === 'overrides') {
    assert.ok(sharedObjects.includes(resolve(addonPath)), 'the installed addon path must load');
    assert.ok(sharedObjects.includes(resolve(libraryPath)), 'the installed model library path must load');
  }

  const empty = new api.Model();
  assert.throws(() => empty.predict([[1]]), /Trying to predict from the empty model/);
  assert.throws(() => empty.loadModel(join(packageRoot, 'missing.cbm')), /Model file doesn't exist/);
  assert.throws(() => new api.Model(join(packageRoot, 'missing.cbm')), /Model file doesn't exist/);

  const adult = new api.Model();
  adult.loadModel(adultModelPath);
  assert.equal(adult.getFloatFeaturesCount(), 6);
  assert.equal(adult.getCatFeaturesCount(), 8);
  assert.equal(adult.getTextFeaturesCount(), 0);
  assert.equal(adult.getEmbeddingFeaturesCount(), 0);
  assert.equal(adult.getTreeCount(), 100);
  assert.equal(adult.getDimensionsCount(), 1);
  assert.equal(adult.getPredictionDimensionsCount(), 1);

  const adultPredictions = adult.predict(adultFloatRows, adultCatRows);
  assert.equal(adultPredictions.length, 2);
  assertClose(adultPredictions[0], 1.5386456286966321, 1e-9, 'adult row 0 raw prediction');
  assertClose(adultPredictions[1], -1.173762622313972, 1e-9, 'adult row 1 raw prediction');

  const adultSingle = new api.Model(adultModelPath).predict([adultFloatRows[0]], [adultCatRows[0]]);
  assert.equal(adultSingle.length, 1);
  assertClose(adultSingle[0], adultPredictions[0], 1e-12, 'constructor-loaded model prediction');

  adult.setPredictionType('Probability');
  const adultProbability = adult.predict([adultFloatRows[0]], [adultCatRows[0]]);
  assertClose(
    adultProbability[0],
    1 / (1 + Math.exp(-adultSingle[0])),
    1e-9,
    'binary probability postprocessing',
  );
  adult.setPredictionType('Class');
  assert.deepEqual(adult.predict([adultFloatRows[0]], [adultCatRows[0]]), [1]);

  assert.throws(() => adult.predict([[1, 2, 3, 4, 5, 6]], [[{}]]), /Expected the second argument to be a matrix/);
  assert.throws(() => adult.predict([[1, 2, 3, 4, 5, 6]], [[1, 'a']]), /mixed strings and numbers/);
  assert.throws(
    () => adult.predict([[1, 2, 3]], [['a']]),
    /Expected the number of samples to be the same|insufficient float features vector size/,
  );
  assert.throws(
    () => adult.enableGPUEvaluation(0),
    /No implementation available for formulaEvaluatorType="GPU"/,
  );

  const text = new api.Model(textModelPath);
  assert.equal(text.getFloatFeaturesCount(), 2);
  assert.equal(text.getCatFeaturesCount(), 1);
  assert.equal(text.getTextFeaturesCount(), 2);
  assert.equal(text.getEmbeddingFeaturesCount(), 0);
  assert.equal(text.getTreeCount(), 5);
  assert.equal(text.getDimensionsCount(), 3);
  assert.equal(text.getPredictionDimensionsCount(), 3);

  const textPredictions = text.predict(textFloatRows, textCatRows, textRows);
  assert.equal(textPredictions.length, textFloatRows.length * 3);
  textPredictions.forEach((value, index) => {
    assertClose(value, expectedTextPredictions[index], 1e-5, `text model prediction ${index}`);
  });
  assert.deepEqual(text.predict([], [], []), []);

  text.setPredictionType('Class');
  const predictedClasses = text.predict(textFloatRows, textCatRows, textRows);
  const expectedClasses = [0, 1, 2, 0];
  assert.deepEqual(predictedClasses, expectedClasses);
  assert.equal(text.getPredictionDimensionsCount(), 1);

  text.setPredictionType('Probability');
  const probabilities = text.predict(textFloatRows, textCatRows, textRows);
  assert.equal(probabilities.length, textFloatRows.length * 3);
  for (let row = 0; row < textFloatRows.length; row += 1) {
    const rowProbabilities = probabilities.slice(row * 3, row * 3 + 3);
    const sum = rowProbabilities.reduce((acc, value) => acc + value, 0);
    assertClose(sum, 1, 1e-9, `multiclass probability row ${row} sum`);
  }

  return {
    result: {
      native: true,
      modelLoaded: true,
      adultPredictions: adultPredictions.map((value) => Number(value.toFixed(8))),
      binaryProbability: Number(adultProbability[0].toFixed(8)),
      binaryClass: 1,
      textPredictions: textPredictions.map((value) => Number(value.toFixed(5))),
      multiclassClasses: predictedClasses,
      gpuUnavailable: true,
      validation: true,
    },
    assets: [],
  };
}
