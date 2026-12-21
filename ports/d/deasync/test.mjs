import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'deasync';
const portPackage = '@ohos-npm-ports/deasync';

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const deasync = requirePackage(upstream);
  assert.equal(typeof deasync, 'function');
  assert.equal(typeof deasync.sleep, 'function');
  assert.equal(typeof deasync.loopWhile, 'function');
  assert.equal(typeof deasync.runLoopOnce, 'function');

  const packageDir = dirname(manifestPath);
  const nodeMajor = process.versions.node.split('.')[0];
  const prebuilt = join(
    packageDir,
    'bin',
    `${process.platform}-${process.arch}-node-${nodeMajor}`,
    'deasync.node',
  );
  assert.ok(existsSync(prebuilt), `missing installed native addon: ${prebuilt}`);
  const binding = requirePackage(prebuilt);
  assert.equal(typeof binding.run, 'function');
  assert.match(Function.prototype.toString.call(binding.run), /\[native code\]/);
  if (process.platform === 'openharmony') {
    assert.match(prebuilt, /[\\/]bin[\\/]openharmony-arm64-node-\d+[\\/]deasync\.node$/);
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/bin/openharmony-arm64-node-${nodeMajor}/deasync.node`)),
      `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const wrapped = deasync(function (value, done) {
    setTimeout(() => done(null, `wrapped:${value}`), 20);
  });
  assert.equal(wrapped('OpenHarmony'), 'wrapped:OpenHarmony');

  const failing = deasync(function (done) {
    setTimeout(() => done(new Error('deasync-test-error')), 20);
  });
  assert.throws(failing, /deasync-test-error/);

  const receiver = {
    prefix: 'this:',
    read: deasync(function (suffix, done) {
      setTimeout(() => done(null, `${this.prefix}${suffix}`), 10);
    }),
  };
  assert.equal(receiver.read('value'), 'this:value');

  let loopDone = false;
  let loopValue;
  setTimeout(() => {
    loopValue = 'loopWhile-complete';
    loopDone = true;
  }, 25);
  deasync.loopWhile(() => !loopDone);
  assert.equal(loopValue, 'loopWhile-complete');

  let timerFired = false;
  setTimeout(() => { timerFired = true; }, 10);
  const started = Date.now();
  deasync.sleep(100);
  assert.equal(timerFired, true, 'deasync.sleep did not allow pending timers to run');
  assert.ok(Date.now() - started >= 70, 'deasync.sleep returned before its timeout elapsed');

  let loopOnceTicked = false;
  setTimeout(() => { loopOnceTicked = true; }, 5);
  const deadline = Date.now() + 1500;
  while (!loopOnceTicked && Date.now() < deadline) {
    deasync.runLoopOnce();
  }
  assert.equal(loopOnceTicked, true, 'deasync.runLoopOnce did not run the event loop');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      wrappedCall: true,
      errorPropagation: true,
      thisBinding: true,
      loopWhile: true,
      sleep: true,
      runLoopOnce: true,
    },
    assets: [],
  };
}
