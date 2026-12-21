import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@jazzer.js/fuzzer';
const portPackage = '@ohos-npm-ports/jazzer.js-fuzzer';

const fuzzRunner = `
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const pkg = require(process.argv[2]);
const phase = process.argv[3];
const fuzzer = pkg.fuzzer;
const options = ['jazzerjs', '-runs=5', '-max_len=8', '-seed=1234'];
async function main() {
  if (phase === 'async' || phase === 'sync') {
    let calls = 0;
    const target = (data) => {
      assert.ok(Buffer.isBuffer(data));
      assert.ok(data.length <= 8);
      calls++;
    };
    if (phase === 'async') await fuzzer.startFuzzingAsync(target, options);
    else await fuzzer.startFuzzing(target, options, () => {});
    console.log(JSON.stringify({ calls }));
    return;
  }
  const message = 'fuzz-finding-' + phase;
  let caught;
  try {
    if (phase === 'error-async') {
      await fuzzer.startFuzzingAsync(() => { throw new Error(message); }, options);
    } else {
      await fuzzer.startFuzzing(() => { throw new Error(message); }, options, () => {});
    }
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, 'fuzz target error was not propagated');
  assert.match(caught.message, new RegExp(message));
  fuzzer.printAndDumpCrashingInput();
  const dumped = fs.readdirSync(process.cwd()).some((name) => name.startsWith('crash-'));
  assert.equal(dumped, true, 'crashing input was not dumped');
  console.log(JSON.stringify({ rejected: true, dumped }));
}
main().catch((error) => { console.error(error); process.exit(1); });
`;

export default function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const localRequire = createRequire(manifestPath);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/fuzzer.js');
  assert.equal(pkg.types, 'dist/fuzzer.d.ts');
  if (mode === 'overrides') assert.equal(pkg.scripts, undefined);

  const packageDir = dirname(manifestPath);
  const prebuilt = join(packageDir, 'prebuilds', `fuzzer-${process.platform}-${process.arch}.node`);
  assert.ok(existsSync(prebuilt), `missing installed native addon: ${prebuilt}`);

  const entry = requirePackage(upstream);
  assert.equal(typeof entry.fuzzer, 'object');
  const { fuzzer } = entry;
  for (const name of ['startFuzzing', 'startFuzzingAsync', 'printAndDumpCrashingInput', 'printReturnInfo']) {
    assert.equal(typeof fuzzer[name], 'function', `missing fuzzer.${name}`);
  }
  assert.equal(typeof fuzzer.coverageTracker.incrementCounter, 'function');
  assert.equal(typeof fuzzer.coverageTracker.createModuleCounters, 'function');
  assert.equal(typeof fuzzer.tracer.traceStrCmp, 'function');

  const addon = requirePackage(prebuilt);
  for (const name of [
    'printAndDumpCrashingInput',
    'printReturnInfo',
    'printVersion',
    'startFuzzing',
    'startFuzzingAsync',
    'registerCoverageMap',
    'registerNewCounters',
    'registerModuleCounters',
    'traceUnequalStrings',
    'traceStringContainment',
    'traceIntegerCompare',
    'tracePcIndir',
  ]) {
    assert.equal(typeof addon[name], 'function', `missing native addon export ${name}`);
    assert.match(Function.prototype.toString.call(addon[name]), /\[native code\]/);
  }
  assert.ok(
    Object.keys(localRequire.cache).some((file) => resolve(file) === resolve(prebuilt)),
    `loader did not select the installed native addon: ${prebuilt}`,
  );

  assert.equal(fuzzer.coverageTracker.readCounter(0), 0);
  fuzzer.coverageTracker.incrementCounter(0);
  assert.equal(fuzzer.coverageTracker.readCounter(0), 1);
  for (let i = 1; i < 255; i++) fuzzer.coverageTracker.incrementCounter(0);
  assert.equal(fuzzer.coverageTracker.readCounter(0), 255);
  fuzzer.coverageTracker.incrementCounter(0);
  assert.equal(fuzzer.coverageTracker.readCounter(0), 1);
  const moduleCounters = fuzzer.coverageTracker.createModuleCounters(32);
  assert.ok(Buffer.isBuffer(moduleCounters));
  assert.equal(moduleCounters.length, 32);

  assert.equal(fuzzer.tracer.traceStrCmp('left', 'right', '==', 0), false);
  assert.equal(fuzzer.tracer.traceStrCmp('left', 'right', '===', 1), false);
  assert.equal(fuzzer.tracer.traceStrCmp('left', 'right', '!=', 2), true);
  assert.equal(fuzzer.tracer.traceStrCmp('left', 'right', '!==', 3), true);
  assert.equal(fuzzer.tracer.traceStrCmp('same', 'same', '===', 4), true);
  assert.equal(fuzzer.tracer.traceStrCmp(() => 5, 'foo', '===', 5), false);
  assert.equal(fuzzer.tracer.traceNumberCmp(1, 2, '<', 6), true);
  assert.equal(fuzzer.tracer.traceNumberCmp(2, 2, '>=', 7), true);
  assert.equal(fuzzer.tracer.traceAndReturn('value', 'value', 8), 'value');
  addon.traceUnequalStrings(9, 'open', 'harmony');
  addon.traceStringContainment(10, 'harm', 'open harmony');
  addon.traceIntegerCompare(11, 10, 20);
  addon.tracePcIndir(12, 34);
  fuzzer.tracer.guideTowardsEquality('open', 'harmony', 13);
  fuzzer.tracer.guideTowardsContainment('harm', 'open', 14);
  fuzzer.tracer.guideTowardsEquality(null, 'harmony', 15);
  fuzzer.tracer.guideTowardsContainment(1, 'open', 16);
  fuzzer.printReturnInfo(true);
  fuzzer.printReturnInfo(false);

  const tempDir = mkdtempSync(join(tmpdir(), 'jazzer.js-fuzzer-test-'));
  try {
    const runner = join(tempDir, 'run-fuzzer.cjs');
    writeFileSync(runner, fuzzRunner);
    const runPhase = (phase) => {
      const result = run(process.execPath, [runner, packageDir, phase], {
        cwd: tempDir,
        capture: true,
        timeout: 60000,
      });
      const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
      assert.ok(lines.length > 0, `no result from fuzzer phase ${phase}`);
      return JSON.parse(lines.at(-1));
    };

    const asyncResult = runPhase('async');
    assert.ok(asyncResult.calls >= 1, 'async fuzzer did not invoke the fuzz target');
    const syncResult = runPhase('sync');
    assert.ok(syncResult.calls >= 1, 'sync fuzzer did not invoke the fuzz target');
    const asyncError = runPhase('error-async');
    assert.equal(asyncError.rejected, true);
    assert.equal(asyncError.dumped, true);
    const syncError = runPhase('error-sync');
    assert.equal(syncError.rejected, true);
    assert.equal(syncError.dumped, true);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeBinding: true,
        coverageTracker: true,
        compareHooks: true,
        asyncFuzzing: true,
        syncFuzzing: true,
        errorPropagation: true,
      },
      assets: [],
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
