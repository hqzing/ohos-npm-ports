// @test-platforms: openharmony
// @test-platform-reason: CoreSimulator.framework is an Apple macOS-only Objective-C framework with no OpenHarmony native backend; this port preserves the JavaScript/type API surface and provides an explicit typed platform error on OpenHarmony without loading a native addon, so functional verification targets OpenHarmony while the generic install matrix validates desktop installations.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const upstream = '@appium/coresim';
const portPackage = '@ohos-npm-ports/appium-coresim';
const expectedExports = [
  'DeviceOrientation',
  'JpegStream',
  'NativeSimDispatchError',
  'NativeSimDisplayResolutionError',
  'NativeSimError',
  'NativeSimOperationError',
  'NativeSimUnavailableError',
  'NativeSimctl',
  'SimBootStatus',
  'SimDeviceState',
  'SpawnedProcess',
  'VideoStream',
];
const expectedMethods = [
  'addCertificate',
  'addMedia',
  'addPhoto',
  'addRootCertificate',
  'addVideo',
  'appInfo',
  'bootDevice',
  'clearLocation',
  'createDevice',
  'deleteDevice',
  'enrollBiometric',
  'eraseDevice',
  'getAppContainer',
  'getAppearance',
  'getBootStatus',
  'getContentSize',
  'getDarwinNotificationState',
  'getDevices',
  'getDisplays',
  'getEnv',
  'getIncreaseContrast',
  'getOrientation',
  'getPasteboard',
  'getPermission',
  'getRuntimeRootPath',
  'getScreenshot',
  'getSupportedDeviceTypes',
  'getSupportedRuntimes',
  'getWebInspectorSocket',
  'grantPermission',
  'installApp',
  'installedApps',
  'isAppInstalled',
  'isBiometricEnrolled',
  'isDuo',
  'isVideoRecording',
  'launchApp',
  'listProcesses',
  'openUrl',
  'postDarwinNotification',
  'pressHidButton',
  'pushNotification',
  'removeApp',
  'renameDevice',
  'resetKeychain',
  'resetPermission',
  'revokePermission',
  'sendBiometricMatch',
  'setAppearance',
  'setContentSize',
  'setDarwinNotificationState',
  'setHidOrientation',
  'setIncreaseContrast',
  'setLocation',
  'setOrientation',
  'setPasteboard',
  'setSimulatedHingeAngle',
  'shake',
  'shutdownAllDevices',
  'shutdownDevice',
  'spawnProcess',
  'startJpegStream',
  'startVideoRecording',
  'startVideoStream',
  'stopVideoRecording',
  'terminateApp',
  'waitForBoot',
];

function captureThrow(action) {
  let error;
  assert.throws(action, (caught) => {
    error = caught;
    return true;
  });
  return error;
}

export default async function test({ projectDir, mode, version, revision, importPackage, resolvePackage }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  const packageRoot = manifestPath.slice(0, Math.max(manifestPath.lastIndexOf('/'), manifestPath.lastIndexOf('\\')));

  if (mode === 'overrides') {
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.main, 'lib/src/index.js');
    assert.equal(pkg.types, 'lib/src/index.d.ts');
    assert.equal(pkg.gypfile, false, 'OpenHarmony consumers must not trigger implicit node-gyp rebuilds');
    assert.equal(pkg.scripts, undefined, 'upstream macOS build scripts must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const entry of ['src', 'lib/src', 'prebuilds', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    assert.ok(!pkg.files.some((entry) => entry.includes('scripts/install.mjs')), 'install script must not be published');
    assert.equal(existsSync(join(packageRoot, 'scripts', 'install.mjs')), false, 'install script must not be installed');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not trigger implicit node-gyp rebuilds');
    assert.ok(existsSync(join(packageRoot, 'prebuilds', 'darwin-arm64', '@appium+coresim.node')), 'verified upstream macOS prebuild must remain');
    for (const dependency of ['@appium/support', 'asyncbox', 'lru-cache', 'node-addon-api', 'node-gyp-build']) {
      assert.ok(pkg.dependencies?.[dependency], `missing upstream runtime dependency ${dependency}`);
    }
    const jsLoader = readFileSync(join(packageRoot, 'lib', 'src', 'native-simctl.js'), 'utf8');
    const tsLoader = readFileSync(join(packageRoot, 'src', 'native-simctl.ts'), 'utf8');
    for (const source of [jsLoader, tsLoader]) {
      assert.match(source, /process\.platform === 'openharmony'/);
      assert.match(source, /unavailable on OpenHarmony/);
      assert.match(source, /CoreSimulator\.framework/);
    }
  }

  const api = await importPackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), expectedExports);
  assert.equal(api.SimDeviceState.Creating, 0);
  assert.equal(api.SimDeviceState.Shutdown, 1);
  assert.equal(api.SimDeviceState.Booting, 2);
  assert.equal(api.SimDeviceState.Booted, 3);
  assert.equal(api.SimDeviceState.ShuttingDown, 4);
  assert.equal(api.DeviceOrientation.Portrait, 1);
  assert.equal(api.DeviceOrientation.PortraitUpsideDown, 2);
  assert.equal(api.DeviceOrientation.LandscapeRight, 3);
  assert.equal(api.DeviceOrientation.LandscapeLeft, 4);
  assert.equal(api.SimBootStatus.Booting, 0);
  assert.equal(api.SimBootStatus.WaitingOnDataMigration, 2);
  assert.equal(api.SimBootStatus.WaitingOnSystemApp, 4);
  assert.equal(api.SimBootStatus.Finished, 4294967295);

  const unavailable = new api.NativeSimUnavailableError('bridge unavailable', 'class', 'SimServiceContext', '1171.6');
  assert.ok(unavailable instanceof api.NativeSimUnavailableError);
  assert.ok(unavailable instanceof api.NativeSimError);
  assert.equal(unavailable.name, 'NativeSimUnavailableError');
  assert.equal(unavailable.kind, 'class');
  assert.equal(unavailable.missing, 'SimServiceContext');
  assert.equal(unavailable.frameworkVersion, '1171.6');
  const dispatch = new api.NativeSimDispatchError('dispatch failed', 'NSException', 'boom');
  assert.ok(dispatch instanceof api.NativeSimError);
  assert.equal(dispatch.name, 'NativeSimDispatchError');
  assert.equal(dispatch.exceptionName, 'NSException');
  assert.equal(dispatch.reason, 'boom');
  const operation = new api.NativeSimOperationError('operation failed', 'SimError', 7);
  assert.ok(operation instanceof api.NativeSimError);
  assert.equal(operation.name, 'NativeSimOperationError');
  assert.equal(operation.domain, 'SimError');
  assert.equal(operation.code, 7);
  const displayError = new api.NativeSimDisplayResolutionError('display missing', 'SimDisplay', 9);
  assert.ok(displayError instanceof api.NativeSimOperationError);
  assert.equal(displayError.name, 'NativeSimDisplayResolutionError');
  assert.equal(displayError.domain, 'SimDisplay');
  assert.equal(displayError.code, 9);

  const errors = await importPackage(`${upstream}/lib/src/errors.js`);
  const wrappedUnavailable = captureThrow(() => errors.wrapNativeError({
    name: 'NativeSimUnavailableError',
    message: 'native bridge unavailable',
    kind: 'selector',
    missing: 42,
    frameworkVersion: undefined,
  }));
  assert.ok(wrappedUnavailable instanceof api.NativeSimUnavailableError);
  assert.equal(wrappedUnavailable.message, 'native bridge unavailable');
  assert.equal(wrappedUnavailable.kind, 'selector');
  assert.equal(wrappedUnavailable.missing, '42');
  assert.equal(wrappedUnavailable.frameworkVersion, '');
  const wrappedDispatch = captureThrow(() => errors.wrapNativeError({
    name: 'NativeSimDispatchError',
    message: 'bad selector',
    exceptionName: 'NSInvalidArgumentException',
    reason: 7,
  }));
  assert.ok(wrappedDispatch instanceof api.NativeSimDispatchError);
  assert.equal(wrappedDispatch.exceptionName, 'NSInvalidArgumentException');
  assert.equal(wrappedDispatch.reason, '7');
  const wrappedDisplay = captureThrow(() => errors.wrapNativeError({
    name: 'NativeSimDisplayResolutionError',
    message: 'no display',
    domain: 'SimDisplay',
    code: '12',
  }));
  assert.ok(wrappedDisplay instanceof api.NativeSimDisplayResolutionError);
  assert.equal(wrappedDisplay.code, 12);
  const wrappedOperation = captureThrow(() => errors.wrapNativeError({
    name: 'NativeSimOperationError',
    message: 'operation failed',
    domain: 'SimOperation',
    code: 3,
  }));
  assert.ok(wrappedOperation instanceof api.NativeSimOperationError);
  assert.equal(wrappedOperation.domain, 'SimOperation');
  assert.equal(wrappedOperation.code, 3);
  const wrappedUnknown = captureThrow(() => errors.wrapNativeError({ name: 'OtherError', message: 'plain failure' }));
  assert.equal(wrappedUnknown.constructor, api.NativeSimError);
  assert.equal(wrappedUnknown.name, 'NativeSimError');
  assert.equal(wrappedUnknown.message, 'plain failure');
  assert.equal(captureThrow(() => errors.wrapNativeError(operation)), operation);

  const utils = await importPackage(`${upstream}/lib/src/utils/index.js`);
  assert.equal(await utils.runCatchingAsync(async () => 42), 42);
  await assert.rejects(
    utils.runCatchingAsync(async () => {
      throw { name: 'NativeSimOperationError', message: 'mapped failure', domain: 'Async', code: 5 };
    }),
    (error) => error instanceof api.NativeSimOperationError && error.domain === 'Async' && error.code === 5,
  );
  const typed = utils.toTypedError({ name: 'NativeSimDispatchError', message: 'typed', exceptionName: 'E', reason: 'R' });
  assert.ok(typed instanceof api.NativeSimDispatchError);
  assert.equal(utils.toTypedError(typed), typed);

  assert.doesNotThrow(() => utils.validateDisplayId());
  assert.doesNotThrow(() => utils.validateDisplayId('port-uuid'));
  assert.doesNotThrow(() => utils.validateDisplayId(0));
  assert.doesNotThrow(() => utils.validateDisplayId(0xffffffff));
  assert.throws(() => utils.validateDisplayId(null), TypeError);
  assert.throws(() => utils.validateDisplayId({}), TypeError);
  assert.throws(() => utils.validateDisplayId(-1), RangeError);
  assert.throws(() => utils.validateDisplayId(1.5), RangeError);
  assert.throws(() => utils.validateDisplayId(0x100000000), RangeError);

  let displayQueries = 0;
  assert.equal(
    await utils.resolveDisplayPortId({ getDisplays: async () => { displayQueries++; return []; } }, 'port-uuid'),
    'port-uuid',
  );
  assert.equal(displayQueries, 0, 'string display UUIDs must not enumerate displays');
  const displays = [
    { id: 'port-main', screenId: 1, displayClass: 0, isMain: true },
    { id: 'port-ext', screenId: 2, displayClass: 1, isMain: false },
  ];
  const deviceWithDisplays = (list) => ({ getDisplays: async () => list });
  assert.equal(await utils.resolveDisplayPortId(deviceWithDisplays(displays), 2), 'port-ext');
  assert.equal(await utils.resolveDisplayPortId(deviceWithDisplays(displays)), 'port-main');
  assert.equal(await utils.resolveDisplayPortId(deviceWithDisplays([displays[1]])), undefined);
  await assert.rejects(
    utils.resolveDisplayPortId(deviceWithDisplays([
      { id: 'a', screenId: 5, displayClass: 0, isMain: false },
      { id: 'b', screenId: 5, displayClass: 0, isMain: false },
    ]), 5),
    /Cannot uniquely resolve guest screen ID 5/,
  );
  await assert.rejects(
    utils.resolveDisplayPortId(deviceWithDisplays([{ id: '', screenId: 5, displayClass: 0, isMain: false }]), 5),
    /Cannot uniquely resolve guest screen ID 5/,
  );
  await assert.rejects(
    utils.resolveDisplayPortId(deviceWithDisplays([
      { id: 'a', screenId: 1, displayClass: 0, isMain: true },
      { id: 'b', screenId: 2, displayClass: 0, isMain: true },
    ])),
    /Multiple default display ports are available; specify displayId/,
  );

  const fixtureRoot = mkdtempSync(join(projectDir, '.port-tests-coresim-'));
  try {
    const dataPath = join(fixtureRoot, 'device');
    const store = new utils.BulletinBoardStore(dataPath, [2, 3]);
    assert.equal(await store.setNotificationsStatus('com.example.empty', 'unset'), false);
    assert.equal(existsSync(store.path), false);
    assert.equal(await store.setNotificationsStatus('com.example.granted', 'granted'), true);
    assert.equal(await store.withLock(async () => 42), 42);
    await Promise.all([
      store.withLock(() => store.setNotificationsStatus('com.example.denied', 'denied')),
      store.withLock(() => store.setNotificationsStatus('com.example.notify', 'critical')),
    ]);
    const plist = readFileSync(store.path, 'utf8');
    assert.match(plist, /<key>sectionInfoVersionNumber<\/key>\s*<integer>2<\/integer>/);
    for (const bundleId of ['com.example.granted', 'com.example.denied', 'com.example.notify']) {
      assert.ok(plist.includes(bundleId), `BulletinBoard store missing ${bundleId}`);
    }
    await store.setImmutable(true);
    await store.setImmutable(false);
    assert.equal(await store.setNotificationsStatus('com.example.denied', 'unset'), true);
    assert.ok(!readFileSync(store.path, 'utf8').includes('com.example.denied'));
    assert.throws(() => new utils.BulletinBoardStore(dataPath, [1]), /Unknown BulletinBoard store version 1/);
    const unsupported = readFileSync(store.path, 'utf8').replace(
      /<key>sectionInfoVersionNumber<\/key>\s*<integer>2<\/integer>/,
      '<key>sectionInfoVersionNumber</key>\n\t<integer>99</integer>',
    );
    writeFileSync(store.path, unsupported);
    await assert.rejects(
      store.setNotificationsStatus('com.example.after', 'granted'),
      /sectionInfoVersionNumber is 99/,
    );
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }

  const defaultSim = new api.NativeSimctl();
  assert.equal(defaultSim._options.developerDir, undefined);
  assert.equal(defaultSim._options.deviceSetPath, undefined);
  const configuredSim = new api.NativeSimctl({
    developerDir: '/opt/Xcode.app/Contents/Developer',
    deviceSetPath: '/tmp/coresim-device-set',
    bulletinBoardVersions: [2, 3],
  });
  assert.equal(configuredSim._options.developerDir, '/opt/Xcode.app/Contents/Developer');
  assert.equal(configuredSim._options.deviceSetPath, '/tmp/coresim-device-set');
  assert.deepEqual(configuredSim._options.bulletinBoardVersions, [2, 3]);
  const legacySim = new api.NativeSimctl('/opt/Xcode.app/Contents/Developer', '/tmp/legacy-device-set');
  assert.deepEqual(legacySim._options, {
    developerDir: '/opt/Xcode.app/Contents/Developer',
    deviceSetPath: '/tmp/legacy-device-set',
  });

  for (const method of expectedMethods) {
    assert.equal(typeof defaultSim[method], 'function', `missing NativeSimctl method ${method}`);
  }

  async function expectUnavailable(action) {
    let error;
    await assert.rejects(Promise.resolve().then(action), (caught) => {
      error = caught;
      return true;
    });
    assert.ok(error instanceof api.NativeSimUnavailableError, `expected NativeSimUnavailableError, got ${error?.name}: ${error?.message}`);
    assert.ok(error instanceof api.NativeSimError);
    assert.equal(error.name, 'NativeSimUnavailableError');
    assert.equal(error.kind, 'platform');
    assert.equal(error.missing, 'openharmony');
    assert.equal(error.frameworkVersion, 'n/a');
    assert.match(error.message, /CoreSimulator\.framework/);
    assert.match(error.message, /OpenHarmony/);
    assert.match(error.message, /macOS/);
    return error;
  }

  await expectUnavailable(() => api.NativeSimctl.frameworkVersion());
  const sim = new api.NativeSimctl({ developerDir: '/nonexistent/Xcode.app/Contents/Developer' });
  const udid = '00000000-0000-0000-0000-000000000000';
  await expectUnavailable(() => sim.getDevices());
  await expectUnavailable(() => sim.getDevices());
  await expectUnavailable(() => sim.getSupportedDeviceTypes());
  await expectUnavailable(() => sim.getSupportedRuntimes());
  await expectUnavailable(() => sim.createDevice('Port Device', 'com.apple.CoreSimulator.SimDeviceType.iPhone-15', 'com.apple.CoreSimulator.SimRuntime.iOS-17-4'));
  await expectUnavailable(() => sim.deleteDevice(udid));
  await expectUnavailable(() => sim.bootDevice(udid));
  await expectUnavailable(() => sim.getBootStatus(udid));
  await expectUnavailable(() => sim.waitForBoot(udid));
  await expectUnavailable(() => sim.shutdownDevice(udid));
  await expectUnavailable(() => sim.shutdownAllDevices());
  await expectUnavailable(() => sim.eraseDevice(udid));
  await expectUnavailable(() => sim.renameDevice(udid, 'Renamed'));
  await expectUnavailable(() => sim.installApp(udid, '/tmp/Example.app'));
  await expectUnavailable(() => sim.removeApp(udid, 'com.example.app'));
  await expectUnavailable(() => sim.launchApp(udid, 'com.example.app'));
  await expectUnavailable(() => sim.terminateApp(udid, 'com.example.app'));
  await expectUnavailable(() => sim.isAppInstalled(udid, 'com.example.app'));
  await expectUnavailable(() => sim.appInfo(udid, 'com.example.app'));
  await expectUnavailable(() => sim.installedApps(udid));
  await expectUnavailable(() => sim.getAppContainer(udid, 'com.example.app'));
  await expectUnavailable(() => sim.addMedia(udid, ['/tmp/photo.jpg']));
  await expectUnavailable(() => sim.addPhoto(udid, '/tmp/photo.jpg'));
  await expectUnavailable(() => sim.addVideo(udid, '/tmp/video.mp4'));
  await expectUnavailable(() => sim.isBiometricEnrolled(udid));
  await expectUnavailable(() => sim.enrollBiometric(udid));
  await expectUnavailable(() => sim.sendBiometricMatch(udid));
  await expectUnavailable(() => sim.shake(udid));
  await expectUnavailable(() => sim.getEnv(udid, 'HOME'));
  await expectUnavailable(() => sim.openUrl(udid, 'https://example.com'));
  await expectUnavailable(() => sim.setLocation(udid, 1, 2, 3));
  await expectUnavailable(() => sim.clearLocation(udid));
  await expectUnavailable(() => sim.pushNotification(udid, 'com.example.app', { aps: { alert: 'hello' } }));
  await expectUnavailable(() => sim.addCertificate(udid, '/tmp/cert.pem'));
  await expectUnavailable(() => sim.addRootCertificate(udid, Buffer.from('cert')));
  await expectUnavailable(() => sim.resetKeychain(udid));
  await expectUnavailable(() => sim.getAppearance(udid));
  await expectUnavailable(() => sim.setAppearance(udid, 1));
  await expectUnavailable(() => sim.getIncreaseContrast(udid));
  await expectUnavailable(() => sim.setIncreaseContrast(udid, true));
  await expectUnavailable(() => sim.getContentSize(udid));
  await expectUnavailable(() => sim.setContentSize(udid, 'UICTContentSizeCategoryL'));
  await expectUnavailable(() => sim.setOrientation(udid, 1));
  await expectUnavailable(() => sim.getOrientation(udid));
  await expectUnavailable(() => sim.grantPermission(udid, 'camera', 'com.example.app'));
  await expectUnavailable(() => sim.revokePermission(udid, 'camera', 'com.example.app'));
  await expectUnavailable(() => sim.resetPermission(udid, 'camera', 'com.example.app'));
  await expectUnavailable(() => sim.getPermission(udid, 'camera', 'com.example.app'));
  await expectUnavailable(() => sim.listProcesses(udid));
  await expectUnavailable(() => sim.getRuntimeRootPath(udid));
  await expectUnavailable(() => sim.getDarwinNotificationState(udid, 'com.example.notification'));
  await expectUnavailable(() => sim.setDarwinNotificationState(udid, 'com.example.notification', 1n));
  await expectUnavailable(() => sim.postDarwinNotification(udid, 'com.example.notification'));
  await expectUnavailable(() => sim.getPasteboard(udid));
  await expectUnavailable(() => sim.setPasteboard(udid, 'clipboard'));
  await expectUnavailable(() => sim.getScreenshot(udid));
  await expectUnavailable(() => sim.getDisplays(udid));
  await expectUnavailable(() => sim.startVideoRecording(udid, join(projectDir, 'port-recording.mp4')));
  assert.equal(await sim.isVideoRecording(udid), false);
  await assert.rejects(sim.stopVideoRecording(udid), /No video recording is in progress/);
  await expectUnavailable(() => sim.startVideoStream(udid));
  await expectUnavailable(() => sim.startJpegStream(udid));
  await expectUnavailable(() => sim.getWebInspectorSocket(udid));
  await expectUnavailable(() => sim.spawnProcess(udid, '/bin/sh'));
  await expectUnavailable(() => sim.isDuo(udid));
  await expectUnavailable(() => sim.setSimulatedHingeAngle(udid, 90));
  await expectUnavailable(() => sim.setHidOrientation(udid, 1, true));
  await expectUnavailable(() => sim.pressHidButton(udid, 1, 1));

  await assert.rejects(sim.getScreenshot(udid, { quality: 101 }), RangeError);
  await assert.rejects(sim.getScreenshot(udid, { quality: Number.NaN }), RangeError);
  await assert.rejects(sim.getScreenshot(udid, { displayId: -1 }), RangeError);
  await assert.rejects(sim.getScreenshot(udid, { displayId: 1.5 }), RangeError);
  await assert.rejects(sim.getScreenshot(udid, { cacheDisplayId: 'yes' }), TypeError);
  await assert.rejects(sim.startVideoRecording(udid, join(projectDir, 'port-recording.mp4'), { fps: 0 }), RangeError);
  await assert.rejects(sim.startVideoRecording(udid, join(projectDir, 'port-recording.mp4'), { bitrate: 0 }), RangeError);
  await assert.rejects(sim.startVideoStream(udid, { fps: 0 }), RangeError);
  await assert.rejects(sim.startVideoStream(udid, { bitrate: 0 }), RangeError);
  await assert.rejects(sim.startJpegStream(udid, { fps: 0 }), RangeError);
  await assert.rejects(sim.startJpegStream(udid, { quality: 101 }), RangeError);
  await assert.rejects(sim.startJpegStream(udid, { scale: 0 }), RangeError);
  await assert.rejects(
    sim.grantPermission(udid, 'camera', 'com.example.app', 'limited'),
    (error) => error instanceof api.NativeSimError
      && error.name === 'NativeSimError'
      && /only a valid status for the 'photos' service/.test(error.message),
  );
  await assert.rejects(
    sim.getPermission(udid, 'notifications', 'com.example.app'),
    (error) => error instanceof api.NativeSimError
      && error.name === 'NativeSimError'
      && /cannot be read/.test(error.message),
  );

  const video = new api.VideoStream('h264');
  assert.equal(video.codec, 'h264');
  video._handleAccessUnit({ track: 'video', data: Buffer.from([1]), isKeyFrame: true, sequence: 0, timestampMicros: 0 });
  video._handleAccessUnit({ track: 'video', data: Buffer.from([2]), isKeyFrame: false, sequence: 1, timestampMicros: 10 });
  const videoAbort = new AbortController();
  const units = [];
  for await (const unit of video.accessUnits(videoAbort.signal)) {
    units.push(unit);
    if (units.length === 2) {
      videoAbort.abort();
    }
  }
  assert.deepEqual(units.map((unit) => unit.sequence), [0, 1]);
  assert.equal(video.activeConsumers, 0);
  await video.stop();
  await video.stop();
  const failedVideo = new api.VideoStream('hevc');
  const failedVideoIterator = failedVideo.accessUnits();
  const failedVideoNext = failedVideoIterator.next();
  failedVideo._handleError({ name: 'NativeSimDispatchError', message: 'dispatch failed', exceptionName: 'NSException', reason: 'boom' });
  await assert.rejects(
    failedVideoNext,
    (error) => error instanceof api.NativeSimDispatchError && error.exceptionName === 'NSException' && error.reason === 'boom',
  );

  const jpeg = new api.JpegStream();
  jpeg._handleFrame({ data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), sequence: 0, timestampMicros: 25 });
  const jpegAbort = new AbortController();
  const frames = [];
  for await (const frame of jpeg.frames(jpegAbort.signal)) {
    frames.push(frame);
    jpegAbort.abort();
  }
  assert.equal(frames.length, 1);
  assert.deepEqual([...frames[0].data], [0xff, 0xd8, 0xff, 0xd9]);
  assert.equal(frames[0].sequence, 0);
  assert.equal(frames[0].timestampMicros, 25);
  assert.equal(jpeg.activeConsumers, 0);
  await jpeg.stop();
  await jpeg.stop();
  const failedJpeg = new api.JpegStream();
  const failedJpegIterator = failedJpeg.frames();
  const failedJpegNext = failedJpegIterator.next();
  failedJpeg._handleError({ name: 'NativeSimOperationError', message: 'capture failed', domain: 'SimCapture', code: 3 });
  await assert.rejects(
    failedJpegNext,
    (error) => error instanceof api.NativeSimOperationError && error.domain === 'SimCapture' && error.code === 3,
  );

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedAddons = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.deepEqual(loadedAddons, [], `OpenHarmony must not load any native addon: ${loadedAddons.join(', ')}`);
  const sharedObjects = process.report?.getReport?.().sharedObjects ?? [];
  assert.ok(
    !sharedObjects.some((file) => file.endsWith('@appium+coresim.node')),
    'macOS prebuild must never be loaded on OpenHarmony',
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      platform: process.platform,
      exports: expectedExports.length,
      methods: expectedMethods.length,
      platformGuard: 'NativeSimUnavailableError',
      displayResolution: true,
      bulletinBoardStore: true,
      errorMapping: true,
      videoStream: true,
      jpegStream: true,
      nativeAddonLoaded: false,
    },
    assets: [],
  };
}
