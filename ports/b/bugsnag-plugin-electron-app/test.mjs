import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = "@bugsnag/plugin-electron-app";
const portPackage = "@ohos-npm-ports/bugsnag-plugin-electron-app";
const addonName = 'bugsnag_plugin_electron_app_bindings.node';
const prebuildRelative = `prebuilds/openharmony-arm64/${addonName}`;

function assertElfAarch64(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function createHarness(pluginFactory, options = {}) {
  const events = { setApp: [], lastRunInfo: [], errors: [], onError: [], onSession: [] };
  const windows = options.windows ?? [new EventEmitter()];
  const state = {
    focusedWindow: options.focusedWindow !== undefined ? options.focusedWindow : windows[0] ?? null,
  };
  const electronApp = new EventEmitter();
  electronApp.getName = () => ('electronName' in options ? options.electronName : 'Demo App');
  electronApp.getVersion = () => ('electronVersion' in options ? options.electronVersion : '1.4.0');
  const BrowserWindow = {
    getFocusedWindow: () => state.focusedWindow,
    getAllWindows: () => windows.slice(),
  };
  const NativeClient = {
    setApp(app) {
      events.setApp.push({ ...app });
      if (options.throwOnNative) throw new Error('native setApp failed');
    },
    setLastRunInfo(info) {
      events.lastRunInfo.push(JSON.parse(info));
      if (options.throwOnNative) throw new Error('native setLastRunInfo failed');
    },
  };
  const client = {
    _config: {
      autoDetectErrors: options.autoDetectErrors ?? true,
      enabledErrorTypes: { nativeCrashes: options.nativeCrashes ?? true },
      launchDurationMillis: options.launchDurationMillis ?? 0,
      releaseStage: options.releaseStage ?? 'staging',
      appType: options.appType,
      appVersion: options.appVersion ?? '3.4.5',
      codeBundleId: options.codeBundleId ?? 'bundle-code',
    },
    _logger: {
      debug() {},
      info() {},
      warn() {},
      error(error) {
        events.errors.push(error instanceof Error ? error.message : String(error));
      },
    },
    metadata: {},
    addMetadata(section, values) {
      this.metadata[section] = values;
    },
    addOnError(fn, flag) {
      events.onError.push({ fn, flag });
    },
    addOnSession(fn) {
      events.onSession.push(fn);
    },
  };
  let lastRunInfo = options.lastRunInfo ?? null;
  const filestore = {
    writes: [],
    getLastRunInfo: () => lastRunInfo,
    setLastRunInfo: (info) => {
      filestore.writes.push(info);
      lastRunInfo = info;
    },
  };
  const NativeApp = options.nativeApp ?? {
    getPackageVersion: () => options.packageVersion,
    getBundleVersion: () => options.bundleVersion,
  };
  const fakeProcess = {
    platform: options.platform ?? process.platform,
    mas: options.mas ?? false,
    windowsStore: options.windowsStore ?? false,
    getCreationTime: () => options.creationTime ?? Date.now(),
  };
  const plugin = pluginFactory(
    NativeClient,
    fakeProcess,
    electronApp,
    BrowserWindow,
    filestore,
    NativeApp
  );
  let registration;
  if (options.load !== false) registration = plugin.load(client);
  return {
    plugin,
    registration,
    client,
    events,
    filestore,
    electronApp,
    windows,
    state,
    NativeClient,
  };
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'app.js');

  let prebuiltPath;
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, true);
    assert.equal(pkg.scripts?.install, 'node install.js');
    assert.equal(pkg.dependencies?.bindings, '^1.5.0');
    assert.equal(pkg.peerDependencies?.['@bugsnag/core'], '^9.0.0');
    assert.ok(Array.isArray(pkg.files));
    for (const entry of [
      'app.js',
      'install.js',
      'binding.gyp',
      'src/api.c',
      'src/get_version.h',
      'src/get_version-linux.c',
      prebuildRelative,
    ]) {
      assert.ok(pkg.files.includes(entry), `published manifest is missing files entry: ${entry}`);
    }
    prebuiltPath = join(packageRoot, ...prebuildRelative.split('/'));
    assert.ok(existsSync(prebuiltPath), `missing packaged OpenHarmony addon: ${prebuiltPath}`);
    const stat = lstatSync(prebuiltPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    assertElfAarch64(prebuiltPath);
    if (process.platform === 'openharmony') {
      assert.ok(!existsSync(join(packageRoot, 'build')), 'OpenHarmony package must not contain local build output');
    }
  }

  const pluginFactory = requirePackage(upstream);
  assert.equal(typeof pluginFactory, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const addonKey = Object.keys(projectRequire.cache).find((file) => {
    const normalized = file.replaceAll('\\', '/');
    return normalized.endsWith(`/${addonName}`) || normalized.endsWith(addonName);
  });
  assert.ok(addonKey, 'the plugin did not load its native addon');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.equal(realpathSync(addonKey), realpathSync(prebuiltPath),
      'OpenHarmony must load the packaged prebuilt addon');
  }
  const nativeAddon = projectRequire(addonKey);
  assert.equal(typeof nativeAddon.getPackageVersion, 'function');
  assert.equal(typeof nativeAddon.getBundleVersion, 'function');
  const nativeExports = Reflect.ownKeys(nativeAddon)
    .filter((key) => typeof key === 'string' && key !== 'path')
    .sort();
  assert.deepEqual(nativeExports, ['getBundleVersion', 'getPackageVersion']);
  for (const value of [nativeAddon.getPackageVersion(), nativeAddon.getBundleVersion()]) {
    assert.ok(value === undefined || value === null || typeof value === 'string');
  }

  const platformTypes = new Map([
    ['darwin', 'macOS'],
    ['linux', 'Linux'],
    ['openharmony', 'OpenHarmony'],
    ['win32', 'Windows'],
  ]);
  const expectedType = platformTypes.get(process.platform);

  const harness = createHarness(pluginFactory, {
    lastRunInfo: { crashed: false, crashedDuringLaunch: false, consecutiveLaunchCrashes: 2 },
    packageVersion: '2.3.4-pkg',
    bundleVersion: 'bundle-7',
    electronName: 'Harmony App',
    electronVersion: '1.4.0',
    appVersion: '3.4.5',
    releaseStage: 'staging',
    codeBundleId: 'bundle-code',
    creationTime: Date.now() - 500,
  });
  assert.equal(harness.plugin.name, 'electronApp');
  assert.equal(typeof harness.registration?.markLaunchComplete, 'function');
  assert.deepEqual(harness.client.lastRunInfo, {
    crashed: false,
    crashedDuringLaunch: false,
    consecutiveLaunchCrashes: 2,
  });
  assert.deepEqual(harness.events.lastRunInfo[0], {
    crashed: true,
    crashedDuringLaunch: true,
    consecutiveLaunchCrashes: 3,
  });
  assert.equal(harness.events.setApp.length, 1);
  assert.equal(harness.events.setApp[0].type, expectedType);
  assert.equal(harness.events.setApp[0].version, '3.4.5');
  assert.equal(harness.events.setApp[0].releaseStage, 'staging');
  assert.equal(harness.events.setApp[0].codeBundleId, 'bundle-code');
  assert.equal(harness.events.setApp[0].isLaunching, true);
  assert.equal(harness.events.setApp[0].inForeground, true);
  assert.equal(harness.client._app.type, expectedType);
  assert.equal(harness.client.metadata.app.name, 'Harmony App');
  assert.equal(harness.client.metadata.app.CFBundleVersion, 'bundle-7');
  assert.equal(harness.client.metadata.app.installedFromStore, undefined);

  const configPlugin = createHarness(pluginFactory, { load: false }).plugin;
  assert.equal(harness.plugin.configSchema.appVersion.defaultValue(), '2.3.4-pkg');
  assert.equal(
    createHarness(pluginFactory, { load: false, electronVersion: '1.4.0' }).plugin.configSchema.appVersion.defaultValue(),
    '1.4.0'
  );
  assert.equal(
    createHarness(pluginFactory, { load: false, electronVersion: undefined }).plugin.configSchema.appVersion.defaultValue(),
    undefined
  );
  const launchDuration = configPlugin.configSchema.launchDurationMillis;
  assert.equal(launchDuration.defaultValue(), 5000);
  assert.equal(launchDuration.validate(0), true);
  assert.equal(launchDuration.validate(5000), true);
  assert.equal(launchDuration.validate(-1), false);
  assert.equal(launchDuration.validate(1.5), false);
  assert.equal(launchDuration.validate('5000'), false);

  assert.equal(
    createHarness(pluginFactory, { appType: 'CustomType' }).client._app.type,
    'CustomType'
  );

  for (const [mas, windowsStore, expectedStore] of [
    [true, false, 'mac'],
    [false, true, 'windows'],
    [false, false, undefined],
  ]) {
    const storeHarness = createHarness(pluginFactory, { mas, windowsStore });
    assert.equal(storeHarness.client.metadata.app.installedFromStore, expectedStore);
  }

  const windowHarness = createHarness(pluginFactory, {
    windows: [new EventEmitter(), new EventEmitter()],
  });
  assert.equal(windowHarness.client._app.inForeground, true);
  windowHarness.state.focusedWindow = null;
  windowHarness.electronApp.emit('browser-window-blur');
  assert.equal(windowHarness.client._app.inForeground, false);
  const setAppsAfterBlur = windowHarness.events.setApp.length;
  windowHarness.state.focusedWindow = windowHarness.windows[0];
  windowHarness.electronApp.emit('browser-window-focus');
  assert.equal(windowHarness.client._app.inForeground, true);
  assert.ok(windowHarness.events.setApp.length > setAppsAfterBlur);
  windowHarness.windows[0].emit('closed');
  assert.equal(windowHarness.client._app.inForeground, true);
  windowHarness.windows[1].emit('closed');
  assert.equal(windowHarness.client._app.inForeground, false);

  const createdHarness = createHarness(pluginFactory, { windows: [], focusedWindow: null });
  assert.equal(createdHarness.client._app.inForeground, false);
  const newWindow = new EventEmitter();
  createdHarness.electronApp.emit('browser-window-created', {}, newWindow);
  createdHarness.state.focusedWindow = newWindow;
  createdHarness.electronApp.emit('browser-window-focus');
  assert.equal(createdHarness.client._app.inForeground, true);
  newWindow.emit('closed');
  assert.equal(createdHarness.client._app.inForeground, false);

  const hookHarness = createHarness(pluginFactory, { lastRunInfo: null });
  assert.deepEqual(hookHarness.events.lastRunInfo[0], {
    crashed: true,
    crashedDuringLaunch: true,
    consecutiveLaunchCrashes: 1,
  });
  assert.equal(hookHarness.events.onError.length, 1);
  assert.equal(hookHarness.events.onError[0].flag, true);
  const errorEvent = { app: { kept: true } };
  hookHarness.events.onError[0].fn(errorEvent);
  assert.equal(errorEvent.app.kept, true);
  assert.equal(errorEvent.app.type, expectedType);
  assert.equal(errorEvent.app.version, '3.4.5');
  assert.equal(errorEvent.app.releaseStage, 'staging');
  assert.equal(errorEvent.app.codeBundleId, 'bundle-code');
  assert.equal(errorEvent.app.inForeground, true);
  assert.equal(errorEvent.app.isLaunching, true);
  assert.equal(typeof errorEvent.app.duration, 'number');
  assert.ok(errorEvent.app.duration >= 0);
  assert.equal(typeof errorEvent.app.durationInForeground, 'number');
  assert.ok(errorEvent.app.durationInForeground >= 0);

  assert.equal(hookHarness.events.onSession.length, 1);
  const session = { app: { kept: 'yes' } };
  hookHarness.events.onSession[0](session);
  assert.equal(session.app.kept, 'yes');
  assert.equal(session.app.type, expectedType);
  assert.equal(session.app.version, '3.4.5');
  assert.equal(session.app.inForeground, undefined);
  assert.equal(session.app.isLaunching, undefined);
  assert.equal(Object.hasOwn(session.app, 'duration'), false);

  assert.equal(hookHarness.filestore.writes.length, 0);
  hookHarness.registration.markLaunchComplete();
  assert.equal(hookHarness.client._app.isLaunching, false);
  assert.equal(hookHarness.filestore.writes.length, 1);
  assert.deepEqual(hookHarness.filestore.writes[0], {
    crashed: false,
    crashedDuringLaunch: false,
    consecutiveLaunchCrashes: 0,
  });
  assert.deepEqual(hookHarness.events.lastRunInfo.at(-1), {
    crashed: true,
    crashedDuringLaunch: false,
    consecutiveLaunchCrashes: 0,
  });
  const appUpdatesAfterLaunch = hookHarness.events.setApp.length;
  const runInfoUpdatesAfterLaunch = hookHarness.events.lastRunInfo.length;
  hookHarness.registration.markLaunchComplete();
  assert.equal(hookHarness.events.setApp.length, appUpdatesAfterLaunch);
  assert.equal(hookHarness.events.lastRunInfo.length, runInfoUpdatesAfterLaunch);

  for (const disabledOptions of [{ autoDetectErrors: false }, { nativeCrashes: false }]) {
    const disabledHarness = createHarness(pluginFactory, disabledOptions);
    assert.equal(disabledHarness.events.setApp.length, 0);
    assert.equal(disabledHarness.events.lastRunInfo.length, 0);
    assert.equal(disabledHarness.client._app.isLaunching, true);
    disabledHarness.registration.markLaunchComplete();
    assert.equal(disabledHarness.client._app.isLaunching, false);
    assert.equal(disabledHarness.filestore.writes.length, 1);
    assert.equal(disabledHarness.events.setApp.length, 0);
    assert.equal(disabledHarness.events.lastRunInfo.length, 0);
  }

  const errorHarness = createHarness(pluginFactory, { throwOnNative: true });
  assert.equal(errorHarness.events.setApp.length, 1);
  assert.equal(errorHarness.events.lastRunInfo.length, 1);
  assert.ok(errorHarness.events.errors.includes('native setApp failed'));
  assert.ok(errorHarness.events.errors.includes('native setLastRunInfo failed'));
  assert.equal(errorHarness.client._app.type, expectedType);

  const timerHarness = createHarness(pluginFactory, { launchDurationMillis: 5 });
  assert.equal(timerHarness.client._app.isLaunching, true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(timerHarness.client._app.isLaunching, false);
  assert.equal(timerHarness.filestore.writes.length, 1);

  if (mode === 'overrides') {
    const openHarmonyHarness = createHarness(pluginFactory, { platform: 'openharmony' });
    assert.equal(openHarmonyHarness.client._app.type, 'OpenHarmony');
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      pluginName: harness.plugin.name,
      appType: expectedType,
      nativeExports,
      nativeLoaded: true,
      metadata: {
        name: harness.client.metadata.app.name,
        bundleVersion: harness.client.metadata.app.CFBundleVersion,
      },
      configDefaults: {
        appVersion: harness.plugin.configSchema.appVersion.defaultValue(),
        launchDurationMillis: launchDuration.defaultValue(),
      },
      lifecycle: {
        foreground: true,
        windows: true,
        errorHook: true,
        sessionHook: true,
        launchComplete: true,
        disabledNative: true,
        errorLogging: true,
        timer: true,
      },
    },
    assets: [],
  };
}
