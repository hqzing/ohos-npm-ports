import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@vitiate/engine';
const portPackage = '@ohos-npm-ports/vitiate-engine';
const nativeBinary = 'vitiate-engine.openharmony-arm64.node';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'baseline' ? upstream : portPackage);
  assert.equal(pkg.version, mode === 'baseline' ? version : `${version}-${revision}`);

  const packageRoot = dirname(resolvePackage(`${upstream}/package.json`));
  const api = requirePackage(upstream);
  assert.equal(typeof api.Fuzzer, 'function');
  assert.equal(typeof api.ShmemHandle, 'function');
  assert.equal(typeof api.Watchdog, 'function');
  assert.equal(typeof api.createCoverageMap, 'function');
  assert.equal(typeof api.cmplogGetSlotBuffer, 'function');
  assert.equal(typeof api.cmplogGetWritePointer, 'function');
  assert.equal(typeof api.installExceptionHandler, 'function');
  assert.equal(typeof api.v8ShimAvailable, 'function');
  assert.equal(typeof api.version, 'function');
  assert.equal(typeof api.watchdogExitCode, 'function');
  assert.equal(api.version(), version);
  assert.equal(api.watchdogExitCode(), 77);

  if (mode !== 'baseline') {
    assert.ok(pkg.files.includes(nativeBinary));
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath));
    const binary = readFileSync(binaryPath);
    assert.deepEqual([...binary.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`./${nativeBinary}`));
    if (process.platform === 'openharmony' && process.arch === 'arm64') {
      const direct = requirePackage(binaryPath);
      assert.equal(typeof direct.version, 'function');
      assert.equal(direct.version(), version);
    }
  }

  const mapSize = 65536;
  const coverageMap = api.createCoverageMap(mapSize);
  assert.ok(Buffer.isBuffer(coverageMap));
  assert.equal(coverageMap.length, mapSize);
  assert.ok(coverageMap.every((byte) => byte === 0));

  const fuzzer = new api.Fuzzer(coverageMap, { maxInputLen: 1024, seed: 1 });
  assert.deepEqual(fuzzer.stats, {
    totalExecs: 0,
    calibrationExecs: 0,
    corpusSize: 0,
    solutionCount: 0,
    coverageEdges: 0,
    coverageFeatures: 0,
    execsPerSec: 0,
  });
  fuzzer.addSeed(Buffer.from('hello'));
  assert.equal(fuzzer.stats.corpusSize, 0);

  const iterations = 1000;
  let interesting = 0;
  for (let i = 0; i < iterations; i += 1) {
    const input = fuzzer.getNextInput();
    assert.ok(Buffer.isBuffer(input));
    for (let j = 0; j < Math.min(input.length, 256); j += 1) {
      const edge = (input[j] * 251 + j * 7) % mapSize;
      coverageMap[edge] = Math.min(coverageMap[edge] + 1, 255);
    }
    if (input.length > 0) coverageMap[input[0]] = 1;
    if (input.length > 1) coverageMap[256 + input[1]] = 1;
    if (fuzzer.reportResult(api.ExitKind.Ok, 1000) === api.IterationResult.Interesting) {
      interesting += 1;
    }
  }
  assert.equal(api.ExitKind.Ok, 0);
  assert.equal(api.ExitKind.Crash, 1);
  assert.equal(api.ExitKind.Timeout, 2);
  assert.equal(api.IterationResult.None, 0);
  assert.equal(api.IterationResult.Interesting, 1);
  assert.equal(api.IterationResult.Solution, 2);
  assert.equal(fuzzer.stats.totalExecs, iterations);
  assert.ok(fuzzer.stats.corpusSize > 1);
  assert.ok(fuzzer.stats.coverageEdges > 0);
  assert.ok(fuzzer.stats.coverageFeatures > 0);
  assert.ok(fuzzer.stats.execsPerSec > 0);
  assert.ok(interesting > 0);
  assert.ok(coverageMap.every((byte) => byte === 0));

  fuzzer.getNextInput();
  coverageMap[0] = 1;
  assert.equal(fuzzer.reportResult(api.ExitKind.Crash, 1000), api.IterationResult.Solution);
  assert.equal(fuzzer.stats.solutionCount, 1);
  assert.ok(coverageMap.every((byte) => byte === 0));

  fuzzer.getNextInput();
  coverageMap[1] = 1;
  assert.equal(fuzzer.reportResult(api.ExitKind.Timeout, 1000), api.IterationResult.Solution);
  assert.equal(fuzzer.stats.solutionCount, 2);
  assert.ok(coverageMap.every((byte) => byte === 0));
  assert.equal(fuzzer.stats.totalExecs, iterations + 2);
  fuzzer.shutdown();

  const slotBuffer = api.cmplogGetSlotBuffer();
  const writePointer = api.cmplogGetWritePointer();
  assert.ok(Buffer.isBuffer(slotBuffer));
  assert.ok(Buffer.isBuffer(writePointer));
  assert.equal(slotBuffer.length, 256 * 1024);
  assert.equal(writePointer.length, 4);

  const slotBytes = new Uint8Array(
    slotBuffer.buffer,
    slotBuffer.byteOffset,
    slotBuffer.byteLength,
  );
  const slotView = new DataView(
    slotBuffer.buffer,
    slotBuffer.byteOffset,
    slotBuffer.byteLength,
  );
  const writePointerView = new Uint32Array(
    writePointer.buffer,
    writePointer.byteOffset,
    1,
  );
  const cmpMap = api.createCoverageMap(mapSize);
  const cmpFuzzer = new api.Fuzzer(cmpMap, { maxInputLen: 256, seed: 2 });
  cmpFuzzer.addSeed(Buffer.from('test'));
  assert.equal(cmpFuzzer.cmpLogEntryCount, 0);

  cmpFuzzer.getNextInput();
  {
    const offset = 0;
    slotView.setUint32(offset, 1, true);
    slotBytes[offset + 4] = 0;
    slotBytes[offset + 5] = 2;
    slotBytes[offset + 6] = 2;
    const encoder = new TextEncoder();
    const leftLength = encoder.encodeInto('foo', slotBytes.subarray(offset + 8, offset + 40)).written;
    slotBytes[offset + 7] = leftLength;
    const rightLength = encoder.encodeInto('bar', slotBytes.subarray(offset + 41, offset + 73)).written;
    slotBytes[offset + 40] = rightLength;
  }
  {
    const offset = 80;
    slotView.setUint32(offset, 2, true);
    slotBytes[offset + 4] = 0;
    slotBytes[offset + 5] = 1;
    slotBytes[offset + 6] = 1;
    slotView.setFloat64(offset + 8, 42, true);
    slotView.setFloat64(offset + 41, 100, true);
  }
  writePointerView[0] = 2;
  cmpMap[0] = 1;
  cmpFuzzer.reportResult(api.ExitKind.Ok, 1000);
  assert.equal(cmpFuzzer.cmpLogEntryCount, 3);

  cmpFuzzer.getNextInput();
  writePointerView[0] = 0;
  cmpMap[1] = 1;
  cmpFuzzer.reportResult(api.ExitKind.Ok, 1000);
  assert.equal(cmpFuzzer.cmpLogEntryCount, 0);
  cmpFuzzer.shutdown();

  const previousShmem = process.env.VITIATE_SHMEM;
  try {
    const shmem = api.ShmemHandle.allocate(8);
    assert.equal(typeof process.env.VITIATE_SHMEM, 'string');
    assert.equal(shmem.readStashedInput().length, 0);
    shmem.stashInput(Buffer.from('seed'));
    assert.deepEqual(shmem.readStashedInput(), Buffer.from('seed'));
    shmem.stashInput(Buffer.from('0123456789'));
    assert.deepEqual(shmem.readStashedInput(), Buffer.from('01234567'));
    const attached = api.ShmemHandle.attach();
    assert.deepEqual(attached.readStashedInput(), Buffer.from('01234567'));
    shmem.resetGeneration();
    assert.equal(shmem.readStashedInput().length, 0);
  } finally {
    if (previousShmem === undefined) delete process.env.VITIATE_SHMEM;
    else process.env.VITIATE_SHMEM = previousShmem;
  }

  const temporary = mkdtempSync(join(tmpdir(), 'vitiate-engine-test-'));
  try {
    const watchdog = new api.Watchdog(temporary);
    assert.equal(watchdog.didFire, false);
    watchdog.arm(60000);
    watchdog.disarm();
    assert.equal(watchdog.didFire, false);
    watchdog.shutdown();
    watchdog.shutdown();

    const syncWatchdog = new api.Watchdog(temporary);
    const okResult = syncWatchdog.runTarget(() => {}, Buffer.from('hello'), 5000);
    assert.equal(okResult.exitKind, 0);
    assert.equal(okResult.error, undefined);
    syncWatchdog.shutdown();

    const crashWatchdog = new api.Watchdog(temporary);
    const crashResult = crashWatchdog.runTarget(() => {
      throw new Error('test crash');
    }, Buffer.from('crash'), 5000);
    assert.equal(crashResult.exitKind, 1);
    assert.ok(crashResult.error instanceof Error);
    assert.equal(crashResult.error.message, 'test crash');
    crashWatchdog.shutdown();

    const asyncWatchdog = new api.Watchdog(temporary);
    const asyncResult = asyncWatchdog.runTarget(async () => {
      await Promise.resolve();
    }, Buffer.from('async'), 5000);
    assert.equal(asyncResult.exitKind, 0);
    assert.ok(asyncResult.result instanceof Promise);
    await asyncResult.result;
    asyncWatchdog.shutdown();

    const v8Available = api.v8ShimAvailable();
    assert.equal(typeof v8Available, 'boolean');
    if (process.platform === 'openharmony') assert.equal(v8Available, true);
    if (v8Available) {
      const timeoutWatchdog = new api.Watchdog(temporary);
      const timeoutResult = timeoutWatchdog.runTarget(() => {
        for (;;) {
          // Intentionally spin until the watchdog terminates execution.
        }
      }, Buffer.from('timeout'), 200);
      assert.equal(timeoutResult.exitKind, 2);
      assert.ok(timeoutResult.error instanceof Error);
      assert.match(timeoutResult.error.message, /timed out/);
      timeoutWatchdog.shutdown();
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  return {
    result: {
      loaded: true,
      version: api.version(),
      watchdogExitCode: api.watchdogExitCode(),
      fuzzer: {
        totalExecs: iterations + 2,
        corpusGrew: fuzzer.stats.corpusSize > 1,
        solutions: fuzzer.stats.solutionCount,
        foundInteresting: interesting > 0,
      },
      cmplog: { slotBuffer: slotBuffer.length, writePointer: writePointer.length },
      shmem: true,
      watchdog: true,
    },
    assets: [],
  };
}
