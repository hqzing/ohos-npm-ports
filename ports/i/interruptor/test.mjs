// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes no prebuilt bindings; this port ships the source-built OpenHarmony AArch64 binding and loader branch, while desktop builds require a local node-gyp toolchain.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

const upstream = 'interruptor';
const portPackage = '@ohos-npm-ports/interruptor';

export default async function test({ requirePackage, resolvePackage, importPackage, mode, version, revision }) {
  const entry = resolvePackage(upstream);
  const packageDir = dirname(dirname(entry));
  const manifestPath = join(packageDir, 'package.json');
  const packageRequire = createRequire(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/index.js');
  assert.equal(pkg.exports.require, './lib/index.js');
  assert.equal(pkg.exports.import, './.esm-wrapper.mjs');

  const prebuild = join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`, 'interruptor.node');
  if (mode === 'overrides') {
    assert.ok(existsSync(prebuild), `missing packaged prebuild: ${prebuild}`);
    assert.ok(statSync(prebuild).size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(statSync(prebuild).mode & 0o111, 0, 'native addon must not be executable');
    assert.equal(existsSync(join(packageDir, 'build')), false, 'local build tree must not be published');
    assert.equal(existsSync(join(packageDir, 'binding.gyp')), false, 'binding.gyp must not be published');
    assert.ok(Array.isArray(pkg.files));
    assert.ok(pkg.files.includes('prebuilds'));
    assert.equal(pkg.scripts?.install, undefined);
    assert.equal(pkg.scripts?.prepack, undefined);
  }

  const { runInterruptible, interrupt } = requirePackage(upstream);
  assert.equal(typeof runInterruptible, 'function');
  assert.equal(typeof interrupt, 'function');
  assert.ok(
    Object.keys(packageRequire.cache).some((file) => resolve(file) === resolve(prebuild)),
    'loader must select prebuilds/openharmony-arm64/interruptor.node',
  );

  // Return values pass through when execution is not interrupted.
  assert.equal(runInterruptible(() => 42), 42);
  let handleValue;
  assert.equal(runInterruptible((handle) => {
    assert.equal(typeof handle.__id, 'bigint');
    handleValue = handle.__id;
    return 'completed';
  }), 'completed');
  assert.equal(typeof handleValue, 'bigint');

  // Self-interruption stops execution immediately inside the callback.
  let steps = 0;
  runInterruptible((handle) => {
    steps += 1;
    interrupt(handle);
    steps += 100;
  });
  assert.equal(steps, 1);

  // Interrupting a handle after its call has finished is a safe no-op.
  let savedHandle;
  assert.equal(runInterruptible((handle) => {
    savedHandle = handle;
    return 7;
  }), 7);
  assert.doesNotThrow(() => interrupt(savedHandle));

  // A worker thread can interrupt synchronous execution in the main thread.
  let workerDone;
  let workerStarted = false;
  runInterruptible((handle) => {
    workerStarted = true;
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads');
      require(workerData.entry).interrupt(workerData.handle);
    `, { eval: true, workerData: { entry, handle } });
    workerDone = new Promise((resolveDone, rejectDone) => {
      worker.once('error', rejectDone);
      worker.once('exit', (code) => {
        if (code === 0) resolveDone();
        else rejectDone(new Error(`interrupt worker exited with code ${code}`));
      });
    });
    while (true) {}
  });
  assert.equal(workerStarted, true);
  assert.ok(workerDone, 'worker interruption did not run');
  await workerDone;

  // The generated ESM wrapper exposes the same API as the CommonJS entry.
  const esm = await importPackage(join(packageDir, '.esm-wrapper.mjs'));
  assert.equal(esm.default.runInterruptible, esm.runInterruptible);
  assert.equal(esm.default.interrupt, esm.interrupt);
  assert.equal(esm.runInterruptible(() => 24), 24);
  let esmSteps = 0;
  esm.runInterruptible((handle) => {
    esmSteps += 1;
    esm.interrupt(handle);
    esmSteps += 100;
  });
  assert.equal(esmSteps, 1);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      prebuild: `prebuilds/${process.platform}-${process.arch}/interruptor.node`,
      returnValue: 42,
      selfInterrupt: steps,
      postCallNoop: true,
      workerInterrupt: true,
      esmWrapper: true,
    },
    assets: [],
  };
}
