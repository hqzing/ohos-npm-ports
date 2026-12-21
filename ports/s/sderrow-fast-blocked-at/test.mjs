import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "@sderrow/fast-blocked-at";
const portPackage = "@ohos-npm-ports/sderrow-fast-blocked-at";

export default async function test({ requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const packageDir = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const blockedAt = requirePackage(upstream);
  assert.equal(typeof blockedAt, 'function');
  const imported = await importPackage(upstream);
  assert.equal(typeof imported.default, 'function');

  assert.throws(
    () => blockedAt('not a function', { interval: 10, threshold: 25 }),
    (error) => error instanceof TypeError && /callback must be a function/.test(error.message),
  );
  assert.throws(
    () => blockedAt(() => {}, { interval: 0, threshold: 25 }),
    /invalid value for interval/,
  );
  assert.throws(
    () => blockedAt(() => {}, { interval: Number.MAX_SAFE_INTEGER + 1, threshold: 25 }),
    /invalid value for interval/,
  );
  assert.throws(
    () => blockedAt(() => {}, { interval: 10, threshold: 0 }),
    /invalid value for threshold/,
  );
  assert.throws(
    () => blockedAt(() => {}, { interval: 10, threshold: Number.MAX_SAFE_INTEGER + 1 }),
    /invalid value for threshold/,
  );

  const nativeFile = join(
    packageDir,
    'prebuilds',
    'openharmony-arm64',
    `@sderrow+fast-blocked-at.abi${process.versions.modules}.node`,
  );
  if (process.platform === 'openharmony') {
    assert.ok(existsSync(nativeFile), `missing OpenHarmony arm64 prebuild: ${nativeFile}`);
    const stat = lstatSync(nativeFile);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
    const addon = requirePackage(nativeFile);
    assert.equal(typeof addon.heartbeat, 'function');
    assert.equal(typeof addon.startWatchdog, 'function');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/prebuilds/openharmony-arm64/@sderrow+fast-blocked-at.abi${process.versions.modules}.node`)),
      `the packaged OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const startedAtNs = process.hrtime.bigint();
  let callbackCount = 0;
  const blockage = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for blockage callback')), 5000);
    blockedAt((durationMs, stack, sample) => {
      callbackCount += 1;
      if (callbackCount === 1) {
        clearTimeout(timer);
        resolve({ durationMs, stack, sample });
      }
    }, { interval: 10, threshold: 25 });
  });

  assert.throws(
    () => blockedAt(() => {}, { interval: 10, threshold: 25 }),
    /attempted to start addon twice/,
  );

  const blockingEndsAt = Date.now() + 150;
  while (Date.now() < blockingEndsAt) {}

  const { durationMs, stack, sample } = await blockage;
  assert.ok(durationMs > 25, `expected blockage duration above threshold, got ${durationMs}`);
  assert.equal(typeof stack, 'string');
  assert.ok(stack.split('\n').some((line) => /^\s+at /.test(line)), `unexpected stack trace: ${stack}`);
  assert.ok(sample && typeof sample === 'object');
  assert.ok(sample.executionAsyncId === null || typeof sample.executionAsyncId === 'number');
  assert.equal(typeof sample.capturedAtNs, 'bigint');
  assert.ok(sample.capturedAtNs >= startedAtNs, 'capturedAtNs must use the process.hrtime.bigint clock');
  assert.ok(sample.capturedAtNs <= process.hrtime.bigint(), 'capturedAtNs must not be in the future');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');

  return {
    result: {
      callable: true,
      esmInterop: true,
      validation: true,
      startOnce: true,
      blockageReported: true,
      stackCaptured: true,
      sampleCaptured: true,
      openharmonyPrebuild: process.platform === 'openharmony',
    },
    assets: [],
  };
}
