// @test-platforms: openharmony
// @test-platform-reason: The port ships a source-built OpenHarmony arm64 NAN addon at the upstream fixed loader path and removes install-time compilation; desktop consumers keep their own upstream source builds, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'talib';
const portPackage = '@ohos-npm-ports/talib';

function assertAarch64Elf(file, label) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label}: not an ELF file`);
  assert.equal(header[4], 2, `${label}: must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${label}: must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${label}: must target AArch64`);
}

function assertClose(actual, expected, label) {
  assert.ok(Number.isFinite(actual), `${label}: not a finite number`);
  assert.ok(
    Math.abs(actual - expected) <= 1e-9,
    `${label}: expected ${actual} to be within 1e-9 of ${expected}`,
  );
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRoot = dirname(resolvePackage(upstream));
  assert.equal(packageRoot, dirname(manifestPath));
  const addonPath = join(packageRoot, 'build', 'Release', 'talib.node');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'), 'published package must allow OpenHarmony');
    assert.equal(pkg.gypfile, false, 'gypfile must be disabled');
    assert.equal(pkg.scripts?.install, undefined, 'install script must be removed');
    assert.equal(pkg.scripts?.postinstall, undefined, 'postinstall script must be removed');
    assert.equal(pkg.dependencies?.nan, undefined, 'build-only nan dependency must not be published');
    assert.ok(Array.isArray(pkg.files), 'package.json files must be an array');
    for (const entry of ['index.js', 'index.mjs', 'index.d.ts', 'build/Release/talib.node']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    const stat = lstatSync(addonPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    assertAarch64Elf(addonPath, 'OpenHarmony addon');
  }

  const talib = requirePackage(upstream);
  assert.ok(talib && typeof talib === 'object');
  assert.equal(talib.version, '1.1.6');
  for (const name of ['version', 'functions', 'functionUnstIds', 'explain', 'execute', 'setUnstablePeriod']) {
    assert.ok(name in talib, `missing export: ${name}`);
  }
  assert.equal(typeof talib.explain, 'function');
  assert.equal(typeof talib.execute, 'function');
  assert.equal(typeof talib.setUnstablePeriod, 'function');
  assert.match(Function.prototype.toString.call(talib.execute), /\[native code\]/);

  const functions = talib.functions;
  assert.ok(Array.isArray(functions), 'functions must be an array');
  assert.equal(functions.length, 161);
  const names = new Set(functions.map((entry) => entry.name));
  assert.equal(names.size, functions.length, 'function names must be unique');
  for (const name of ['SMA', 'EMA', 'RSI', 'MACD', 'ADX', 'ATR', 'BBANDS', 'STOCH', 'CDLHAMMER']) {
    assert.ok(names.has(name), `missing indicator: ${name}`);
  }
  for (const entry of functions) {
    assert.equal(typeof entry.name, 'string');
    assert.equal(typeof entry.group, 'string');
    assert.equal(typeof entry.hint, 'string');
    assert.ok(Array.isArray(entry.inputs), `${entry.name}.inputs must be an array`);
    assert.ok(Array.isArray(entry.optInputs), `${entry.name}.optInputs must be an array`);
    assert.ok(Array.isArray(entry.outputs), `${entry.name}.outputs must be an array`);
  }

  const unst = talib.functionUnstIds;
  assert.equal(unst.TA_FUNC_UNST_EMA, 5);
  assert.equal(unst.TA_FUNC_UNST_RSI, 21);
  assert.equal(unst.TA_FUNC_UNST_ALL, 24);
  assert.equal(unst.TA_FUNC_UNST_NONE, -1);

  const smaInfo = talib.explain('SMA');
  assert.equal(smaInfo.name, 'SMA');
  assert.equal(smaInfo.group, 'Overlap Studies');
  assert.equal(smaInfo.hint, 'Simple Moving Average');
  assert.deepEqual(smaInfo.inputs, [{ name: 'inReal', type: 'real' }]);
  assert.equal(smaInfo.optInputs.length, 1);
  assert.equal(smaInfo.optInputs[0].name, 'optInTimePeriod');
  assert.equal(smaInfo.optInputs[0].displayName, 'Time Period');
  assert.equal(smaInfo.optInputs[0].defaultValue, 30);
  assert.equal(smaInfo.optInputs[0].type, 'integer_range');
  assert.equal(smaInfo.outputs.length, 1);
  assert.equal(smaInfo.outputs[0].name, 'outReal');
  assert.equal(smaInfo.outputs[0].type, 'real');

  const macdInfo = talib.explain('MACD');
  assert.equal(macdInfo.group, 'Momentum Indicators');
  assert.deepEqual(
    macdInfo.optInputs.map((entry) => entry.name),
    ['optInFastPeriod', 'optInSlowPeriod', 'optInSignalPeriod'],
  );
  assert.deepEqual([12, 26, 9], macdInfo.optInputs.map((entry) => entry.defaultValue));
  assert.deepEqual(
    macdInfo.outputs.map((entry) => entry.name),
    ['outMACD', 'outMACDSignal', 'outMACDHist'],
  );

  assert.throws(() => talib.explain(), TypeError);
  assert.throws(() => talib.explain(1), TypeError);
  assert.throws(() => talib.setUnstablePeriod('RSI', 1), TypeError);
  assert.throws(() => talib.setUnstablePeriod(unst.TA_FUNC_UNST_RSI, '1'), TypeError);

  const sma = talib.execute({
    name: 'SMA',
    startIdx: 0,
    endIdx: 4,
    inReal: [1, 2, 3, 4, 5],
    optInTimePeriod: 3,
  });
  assert.deepEqual(sma, {
    begIndex: 2,
    nbElement: 3,
    result: { outReal: [2, 3, 4] },
  });

  const smaSubset = talib.execute({
    name: 'SMA',
    startIdx: 2,
    endIdx: 3,
    inReal: [1, 2, 3, 4, 5],
    optInTimePeriod: 3,
  });
  assert.equal(smaSubset.begIndex, 2);
  assert.equal(smaSubset.nbElement, 2);
  assert.deepEqual(smaSubset.result.outReal, [2, 3]);

  const length = 80;
  const close = Array.from({ length }, (_, i) => Number((100 + Math.sin(i / 5) * 5 + i * 0.1).toFixed(4)));
  const high = close.map((value, i) => Number((value + 1 + (i % 3) * 0.2).toFixed(4)));
  const low = close.map((value, i) => Number((value - 1 - (i % 2) * 0.2).toFixed(4)));
  const open = close.map((value, i) => Number((value + (high[i] - value) * 0.4).toFixed(4)));
  const volume = close.map((_, i) => 1000 + i * 10);
  assert.equal(volume.length, length);

  const seriesSma = talib.execute({
    name: 'SMA',
    startIdx: 0,
    endIdx: length - 1,
    inReal: close,
    optInTimePeriod: 5,
  });
  assert.equal(seriesSma.begIndex, 4);
  assert.equal(seriesSma.nbElement, 76);
  assertClose(seriesSma.result.outReal.at(-1), 109.15565999999998, 'SMA last value');

  const ema = talib.execute({
    name: 'EMA',
    startIdx: 0,
    endIdx: length - 1,
    inReal: close,
    optInTimePeriod: 5,
  });
  assert.equal(ema.begIndex, 4);
  assert.equal(ema.nbElement, 76);
  assertClose(ema.result.outReal.at(-1), 108.91082503313399, 'EMA last value');

  const rsi = talib.execute({
    name: 'RSI',
    startIdx: 0,
    endIdx: length - 1,
    inReal: close,
    optInTimePeriod: 14,
  });
  assert.equal(rsi.begIndex, 14);
  assert.equal(rsi.nbElement, 66);
  assertClose(rsi.result.outReal.at(-1), 46.22571643947945, 'RSI last value');

  const macd = talib.execute({
    name: 'MACD',
    startIdx: 0,
    endIdx: length - 1,
    inReal: close,
    optInFastPeriod: 12,
    optInSlowPeriod: 26,
    optInSignalPeriod: 9,
  });
  assert.equal(macd.begIndex, 33);
  assert.equal(macd.nbElement, 47);
  assertClose(macd.result.outMACD.at(-1), 1.1786163252485977, 'MACD last value');
  assertClose(macd.result.outMACDSignal.at(-1), 1.64028296783181, 'MACD signal last value');
  assertClose(macd.result.outMACDHist.at(-1), -0.4616666425832123, 'MACD histogram last value');
  assert.equal(macd.result.outMACD.length, macd.nbElement);

  const bbands = talib.execute({
    name: 'BBANDS',
    startIdx: 0,
    endIdx: length - 1,
    inReal: close,
    optInTimePeriod: 5,
    optInNbDevUp: 2,
    optInNbDevDn: 2,
    optInMAType: 0,
  });
  assert.equal(bbands.begIndex, 4);
  assert.equal(bbands.nbElement, 76);
  assertClose(bbands.result.outRealUpperBand.at(-1), 111.50971774474905, 'BBANDS upper last value');
  assertClose(bbands.result.outRealMiddleBand.at(-1), 109.15565999999998, 'BBANDS middle last value');
  assertClose(bbands.result.outRealLowerBand.at(-1), 106.80160225525091, 'BBANDS lower last value');

  const adx = talib.execute({
    name: 'ADX',
    startIdx: 0,
    endIdx: length - 1,
    high,
    low,
    close,
    optInTimePeriod: 14,
  });
  assert.equal(adx.begIndex, 27);
  assert.equal(adx.nbElement, 53);
  assertClose(adx.result.outReal.at(-1), 35.85617681006874, 'ADX last value');

  const atr = talib.execute({
    name: 'ATR',
    startIdx: 0,
    endIdx: length - 1,
    high,
    low,
    close,
    optInTimePeriod: 14,
  });
  assert.equal(atr.begIndex, 14);
  assert.equal(atr.nbElement, 66);
  assertClose(atr.result.outReal.at(-1), 2.3027240383960534, 'ATR last value');

  const stoch = talib.execute({
    name: 'STOCH',
    startIdx: 0,
    endIdx: length - 1,
    high,
    low,
    close,
    optInFastK_Period: 5,
    optInSlowK_Period: 3,
    optInSlowK_MAType: 0,
    optInSlowD_Period: 3,
    optInSlowD_MAType: 0,
  });
  assert.equal(stoch.begIndex, 8);
  assert.equal(stoch.nbElement, 72);
  assertClose(stoch.result.outSlowK.at(-1), 21.495444015322033, 'STOCH slow K last value');
  assertClose(stoch.result.outSlowD.at(-1), 23.545798871149703, 'STOCH slow D last value');

  const hammer = talib.execute({
    name: 'CDLHAMMER',
    startIdx: 0,
    endIdx: length - 1,
    open,
    high,
    low,
    close,
  });
  assert.equal(hammer.begIndex, 11);
  assert.equal(hammer.nbElement, 69);
  assert.equal(hammer.result.outInteger.length, hammer.nbElement);
  for (const value of hammer.result.outInteger) {
    assert.ok(Number.isInteger(value), 'CDLHAMMER must return integer pattern values');
  }

  const asyncSma = await new Promise((resolve, reject) => {
    talib.execute(
      {
        name: 'SMA',
        startIdx: 0,
        endIdx: 4,
        inReal: [1, 2, 3, 4, 5],
        optInTimePeriod: 3,
      },
      (error, result) => {
        if (error) reject(new Error(error.error ?? String(error)));
        else resolve(result);
      },
    );
  });
  assert.deepEqual(asyncSma, sma);

  const unknown = await new Promise((resolve) => {
    let calls = 0;
    talib.execute(
      { name: 'NO_SUCH_FUNCTION', startIdx: 0, endIdx: 0, inReal: [1] },
      (error, result) => {
        calls += 1;
        resolve({ error, result, calls });
      },
    );
  });
  assert.equal(unknown.calls, 1);
  assert.deepEqual(unknown.error, { error: 'TA_FUNC_NOT_FOUND' });
  assert.equal(unknown.result, undefined);

  try {
    assert.equal(talib.setUnstablePeriod(unst.TA_FUNC_UNST_RSI, 5), true);
  } finally {
    assert.equal(talib.setUnstablePeriod(unst.TA_FUNC_UNST_RSI, 0), true);
  }

  const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    loaded.includes(addonPath.replaceAll('\\', '/')),
    `OpenHarmony addon was not loaded: ${JSON.stringify(loaded)}`,
  );

  const esm = await import(pathToFileURL(join(packageRoot, 'index.mjs')).href);
  assert.equal(esm.default, talib);
  assert.equal(esm.version, talib.version);
  assert.equal(esm.explain, talib.explain);
  assert.equal(esm.execute, talib.execute);
  assert.equal(esm.setUnstablePeriod, talib.setUnstablePeriod);
  assert.deepEqual(esm.functionUnstIds, talib.functionUnstIds);
  assert.equal(esm.functions.length, functions.length);
  const esmSma = esm.execute({
    name: 'SMA',
    startIdx: 0,
    endIdx: 4,
    inReal: [1, 2, 3, 4, 5],
    optInTimePeriod: 3,
  });
  assert.deepEqual(esmSma, sma);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      libraryVersion: talib.version,
      functionCount: functions.length,
      sma: sma.result.outReal.at(-1),
      smaLast: Number(seriesSma.result.outReal.at(-1).toFixed(8)),
      rsiLast: Number(rsi.result.outReal.at(-1).toFixed(8)),
      macdLast: Number(macd.result.outMACD.at(-1).toFixed(8)),
      macdSignalLast: Number(macd.result.outMACDSignal.at(-1).toFixed(8)),
      bbandsUpperLast: Number(bbands.result.outRealUpperBand.at(-1).toFixed(8)),
      adxLast: Number(adx.result.outReal.at(-1).toFixed(8)),
      atrLast: Number(atr.result.outReal.at(-1).toFixed(8)),
      stochKLast: Number(stoch.result.outSlowK.at(-1).toFixed(8)),
      asyncNative: true,
      esmNative: true,
      errorHandling: true,
    },
    assets: [],
  };
}
