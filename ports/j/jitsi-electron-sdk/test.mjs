import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@jitsi/electron-sdk';
const portPackage = '@ohos-npm-ports/jitsi-electron-sdk';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function withModuleMocks(mocks, callback) {
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (Object.hasOwn(mocks, request)) {
      const mock = mocks[request];
      if (mock instanceof Error) {
        throw mock;
      }
      return mock;
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return await callback();
  } finally {
    Module._load = originalLoad;
  }
}

function clearPackageCache(projectRequire, packageRoot) {
  const prefix = `${packageRoot}${sep}`;
  for (const file of Object.keys(projectRequire.cache)) {
    if (file.startsWith(prefix)) {
      delete projectRequire.cache[file];
    }
  }
}

let nextWebContentsId = 1;

function createFakeWebContents() {
  const webContents = new EventEmitter();
  webContents.id = nextWebContentsId++;
  webContents.destroyed = false;
  webContents.sent = [];
  webContents.isDestroyed = () => webContents.destroyed;
  webContents.send = (channel, payload) => {
    webContents.sent.push({ channel, payload });
  };
  webContents.mainFrame = {
    name: '',
    frames: [],
    webContents
  };
  webContents.session = {
    displayMediaHandler: null,
    setDisplayMediaRequestHandler(handler, options) {
      this.displayMediaHandler = handler;
      this.displayMediaOptions = options;
    }
  };
  webContents.setWindowOpenHandler = (handler) => {
    webContents.windowOpenHandler = handler;
  };
  webContents.on('destroyed', () => {
    webContents.destroyed = true;
  });
  return webContents;
}

function createFakeWindow() {
  const window = new EventEmitter();
  window.webContents = createFakeWebContents();
  window.destroyed = false;
  window.isDestroyed = () => window.destroyed;
  window.destroy = () => {
    window.destroyed = true;
    window.webContents.destroyed = true;
    window.emit('closed');
  };
  return window;
}

function createFakeElectron(options = {}) {
  const windows = [];
  const dialogs = [];

  class FakeBrowserWindow extends EventEmitter {
    constructor(windowOptions) {
      super();
      this.options = windowOptions;
      this.webContents = createFakeWebContents();
      this.destroyed = false;
      this.shownInactive = false;
      this.contentProtection = undefined;
      this.loadedURL = undefined;
      this.minimized = false;
      windows.push(this);
    }

    isDestroyed() {
      return this.destroyed;
    }

    showInactive() {
      this.shownInactive = true;
    }

    minimize() {
      this.minimized = true;
    }

    loadURL(url) {
      this.loadedURL = url;
      return Promise.resolve();
    }

    setContentProtection(value) {
      this.contentProtection = value;
    }

    close() {
      if (!this.destroyed) {
        this.destroyed = true;
        this.sentClose = true;
        this.emit('closed');
      }
    }
  }

  const ipcMain = new EventEmitter();
  ipcMain.invokeHandlers = new Map();
  ipcMain.handle = (channel, handler) => {
    ipcMain.invokeHandlers.set(channel, handler);
  };
  ipcMain.removeHandler = (channel) => {
    ipcMain.invokeHandlers.delete(channel);
  };
  ipcMain.invoke = (channel, sender, ...args) => {
    const handler = ipcMain.invokeHandlers.get(channel);
    if (!handler) {
      throw new Error(`No invoke handler registered for ${channel}`);
    }
    return handler({ sender }, ...args);
  };
  ipcMain.send = (channel, sender, ...args) => {
    ipcMain.emit(channel, { sender }, ...args);
  };

  const ipcRenderer = new EventEmitter();
  ipcRenderer.sent = [];
  ipcRenderer.invoked = [];
  ipcRenderer.send = (channel, payload) => {
    ipcRenderer.sent.push({ channel, payload });
  };
  ipcRenderer.invoke = (channel, payload) => {
    ipcRenderer.invoked.push({ channel, payload });
    if (options.ipcRendererInvoke) {
      return options.ipcRendererInvoke(channel, payload);
    }
    return Promise.resolve(undefined);
  };

  const powerMonitor = new EventEmitter();
  if (!options.missingPowerMonitorMethods) {
    powerMonitor.getSystemIdleState = (threshold) => {
      powerMonitor.lastIdleThreshold = threshold;
      return options.idleState ?? 'active';
    };
    powerMonitor.getSystemIdleTime = () => options.idleTime ?? 7;
  }

  const screen = new EventEmitter();
  screen.displays = options.displays ?? [{
    id: 101,
    bounds: { x: 10, y: 20, width: 100, height: 200 },
    workArea: { x: 10, y: 20, width: 100, height: 200 },
    scaleFactor: 1
  }];
  screen.getPrimaryDisplay = () => screen.displays[0];
  screen.getAllDisplays = () => screen.displays;
  screen.getDisplayNearestPoint = (point) => {
    if (options.nearestDisplay) {
      return options.nearestDisplay(point);
    }
    return screen.displays[0];
  };

  return {
    app: { whenReady: () => Promise.resolve() },
    BrowserWindow: FakeBrowserWindow,
    desktopCapturer: {
      getSources: async () => options.sources ?? []
    },
    dialog: {
      showMessageBox: async (...args) => {
        dialogs.push(args);
        return { response: options.dialogResponse ?? 0 };
      }
    },
    dialogs,
    ipcMain,
    ipcRenderer,
    powerMonitor,
    screen,
    contextBridge: {
      exposed: {},
      exposeInMainWorld(key, value) {
        this.exposed[key] = value;
      }
    },
    systemPreferences: {
      getMediaAccessStatus: () => 'granted'
    },
    webContents: {
      fromFrame: (frame) => frame && frame.webContents
    },
    windows
  };
}

function createFakeRobot(calls) {
  const record = (name) => (...args) => {
    calls.push([name, ...args]);
  };
  return {
    dragMouse: record('dragMouse'),
    keyToggle: record('keyToggle'),
    mouseClick: record('mouseClick'),
    mouseToggle: record('mouseToggle'),
    moveMouse: record('moveMouse'),
    scrollMouse: record('scrollMouse')
  };
}

async function testMainEntries({ projectRequire, packageRoot, mode }) {
  const electron = createFakeElectron({
    idleState: 'active',
    idleTime: 7,
    sources: [{ id: 'screen:202', name: 'Screen 2' }]
  });
  const robotCalls = [];
  const fakeRobot = createFakeRobot(robotCalls);

  await withModuleMocks({ electron, '@jitsi/robotjs': fakeRobot }, async () => {
    clearPackageCache(projectRequire, packageRoot);
    const main = projectRequire(`${upstream}/main`);

    for (const name of [
      'cleanupPowerMonitorMain',
      'getPopupTarget',
      'initPopupsConfigurationMain',
      'setupPictureInPictureMain',
      'setupPowerMonitorMain',
      'setupRemoteControlMain',
      'setupScreenSharingMain'
    ]) {
      assert.equal(typeof main[name], 'function', `missing main export: ${name}`);
    }
    assert.equal(typeof main.popupsConfigRegistry, 'object');

    const popupWindow = createFakeWindow(electron);
    let externalHandlerCalls = 0;
    main.initPopupsConfigurationMain(popupWindow, ({ url }) => {
      externalHandlerCalls += 1;
      return { action: 'allow', externalUrl: url };
    });
    const openHandler = popupWindow.webContents.windowOpenHandler;
    assert.equal(typeof openHandler, 'function');
    assert.equal(main.getPopupTarget('https://accounts.google.com/o/oauth2/auth'), 'electron');
    assert.equal(main.getPopupTarget('https://www.dropbox.com/oauth2/authorize'), 'electron');
    assert.equal(main.getPopupTarget('https://example.com/'), undefined);
    const googleWindow = openHandler({ url: 'https://accounts.google.com/o/oauth2/auth', frameName: '' });
    assert.equal(googleWindow.action, 'allow');
    assert.equal(googleWindow.overrideBrowserWindowOptions.webPreferences.nodeIntegration, false);
    const dropboxWindow = openHandler({ url: 'https://www.dropbox.com/oauth2/authorize', frameName: '' });
    assert.equal(dropboxWindow.action, 'allow');
    assert.equal(dropboxWindow.overrideBrowserWindowOptions.webPreferences.nodeIntegration, false);
    const externalWindow = openHandler({ url: 'https://example.com/', frameName: '' });
    assert.deepEqual(externalWindow, { action: 'allow', externalUrl: 'https://example.com/' });
    assert.equal(externalHandlerCalls, 1);
    const denyWindow = createFakeWindow(electron);
    main.initPopupsConfigurationMain(denyWindow);
    assert.deepEqual(denyWindow.webContents.windowOpenHandler({ url: 'https://example.com/', frameName: '' }), { action: 'deny' });

    const pipWindow = createFakeWindow(electron);
    const pipFrame = {
      name: 'jitsi-frame',
      executed: [],
      executeJavaScript(script, userGesture) {
        this.executed.push({ script, userGesture });
        return Promise.resolve();
      }
    };
    pipWindow.webContents.mainFrame.frames = [pipFrame];
    const pipHook = main.setupPictureInPictureMain(pipWindow, []);
    electron.ipcMain.send('jitsi-pip-channel', pipWindow.webContents, 'jitsi-frame');
    await flush();
    assert.equal(pipFrame.executed.length, 1);
    assert.equal(pipFrame.executed[0].userGesture, true);
    assert.match(pipFrame.executed[0].script, /requestPictureInPicture/);
    pipHook.cleanup();
    electron.ipcMain.send('jitsi-pip-channel', pipWindow.webContents, 'jitsi-frame');
    await flush();
    assert.equal(pipFrame.executed.length, 1);

    const powerWindow = createFakeWindow(electron);
    const powerHook = main.setupPowerMonitorMain(powerWindow);
    await flush();
    const idleState = await electron.ipcMain.invoke('jitsi-power-monitor-queries', powerWindow.webContents, {
      id: 1,
      data: { type: 'query-system-idle-state', idleThreshold: 15 }
    });
    assert.deepEqual(idleState, { id: 1, result: 'active', type: 'response' });
    assert.equal(electron.powerMonitor.lastIdleThreshold, 15);
    const idleTime = await electron.ipcMain.invoke('jitsi-power-monitor-queries', powerWindow.webContents, {
      id: 2,
      data: { type: 'query-system-idle-time' }
    });
    assert.deepEqual(idleTime, { id: 2, result: 7, type: 'response' });
    const unknownQuery = await electron.ipcMain.invoke('jitsi-power-monitor-queries', powerWindow.webContents, {
      id: 3,
      data: { type: 'unknown' }
    });
    assert.equal(unknownQuery.id, 3);
    assert.equal(unknownQuery.type, 'response');
    assert.match(unknownQuery.error, /Unknown event type/);
    assert.throws(
      () => electron.ipcMain.invoke('jitsi-power-monitor-queries', {}, { id: 4, data: { type: 'query-system-idle-time' } }),
      /Rejected IPC/
    );
    electron.powerMonitor.emit('lock-screen');
    assert.ok(powerWindow.webContents.sent.some(({ channel, payload }) =>
      channel === 'jitsi-power-monitor-events' && payload.event === 'lock-screen'));
    powerHook.cleanup();
    assert.equal(electron.ipcMain.invokeHandlers.has('jitsi-power-monitor-queries'), false);
    assert.equal(electron.powerMonitor.listenerCount('lock-screen'), 0);

    const primaryDisplay = {
      id: 101,
      bounds: { x: 10, y: 20, width: 100, height: 200 },
      workArea: { x: 10, y: 20, width: 100, height: 200 },
      scaleFactor: 1
    };
    const secondaryDisplay = {
      id: 202,
      bounds: { x: 300, y: 400, width: 200, height: 100 },
      workArea: { x: 300, y: 400, width: 200, height: 100 },
      scaleFactor: 1
    };
    electron.screen.displays = [primaryDisplay];

    const remoteWindow = createFakeWindow(electron);
    const remoteHook = main.setupRemoteControlMain(remoteWindow, { requestConsent: () => true });
    await flush();
    assert.deepEqual(
      await electron.ipcMain.invoke('jitsi-remotecontrol-start', remoteWindow.webContents, 'screen:101:0'),
      { result: true }
    );
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousemove', x: 0.5, y: 0.25 });
    assert.deepEqual(robotCalls.at(-1), ['moveMouse', 60, 70]);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousedown', button: 3 });
    assert.deepEqual(robotCalls.at(-1), ['mouseToggle', 'down', 'right']);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousemove', x: 0.1, y: 0.2 });
    assert.deepEqual(robotCalls.at(-1), ['dragMouse', 20, 60]);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mouseup', button: 3 });
    assert.deepEqual(robotCalls.at(-1), ['mouseToggle', 'up', 'right']);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousedblclick', button: 1 });
    assert.deepEqual(robotCalls.at(-1), ['mouseClick', 'left', true]);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousescroll', x: 2, y: -3 });
    assert.deepEqual(robotCalls.at(-1), ['scrollMouse', 2, -3]);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'keydown', key: 'a', modifiers: ['control'] });
    assert.deepEqual(robotCalls.at(-1), ['keyToggle', 'a', 'down', ['control']]);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'keydown', key: 'caps_lock' });
    assert.deepEqual(robotCalls.at(-1), ['keyToggle', 'capslock', 'down', undefined]);
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'keyup', key: 'a' });
    assert.deepEqual(robotCalls.at(-1), ['keyToggle', 'a', 'up', undefined]);
    electron.ipcMain.send('jitsi-remotecontrol-stop', remoteWindow.webContents);
    const callsAfterStop = robotCalls.length;
    electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousemove', x: 0.5, y: 0.5 });
    assert.equal(robotCalls.length, callsAfterStop);

    if (process.platform === 'openharmony' && mode === 'overrides') {
      electron.screen.displays = [primaryDisplay, secondaryDisplay];
      assert.deepEqual(
        await electron.ipcMain.invoke('jitsi-remotecontrol-start', remoteWindow.webContents, 'screen:202:0'),
        { result: true }
      );
      electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousemove', x: 0.5, y: 0.5 });
      assert.deepEqual(robotCalls.at(-1), ['moveMouse', 400, 450]);
      electron.ipcMain.send('jitsi-remotecontrol-stop', remoteWindow.webContents);
      assert.deepEqual(
        await electron.ipcMain.invoke('jitsi-remotecontrol-start', remoteWindow.webContents, 'screen:1:0'),
        { result: true }
      );
      electron.ipcMain.send('jitsi-remotecontrol-event', remoteWindow.webContents, { type: 'mousemove', x: 0.5, y: 0.5 });
      assert.deepEqual(robotCalls.at(-1), ['moveMouse', 400, 450]);
      electron.ipcMain.send('jitsi-remotecontrol-stop', remoteWindow.webContents);
      assert.deepEqual(
        await electron.ipcMain.invoke('jitsi-remotecontrol-start', remoteWindow.webContents, 'screen:999:0'),
        { error: 'Error: Can\'t detect the display that is currently shared' }
      );
    }

    const deniedWindow = createFakeWindow(electron);
    const deniedHook = main.setupRemoteControlMain(deniedWindow, { requestConsent: async () => false });
    const denied = await electron.ipcMain.invoke('jitsi-remotecontrol-start', deniedWindow.webContents, 'screen:101:0');
    assert.match(denied.error, /denied by the user/);
    deniedHook.cleanup();
    remoteHook.cleanup();
    assert.equal(electron.ipcMain.invokeHandlers.has('jitsi-remotecontrol-start'), false);

    const shareWindow = createFakeWindow(electron);
    const shareHook = main.setupScreenSharingMain(shareWindow, 'Harmony');
    const displayMediaHandler = shareWindow.webContents.session.displayMediaHandler;
    assert.equal(typeof displayMediaHandler, 'function');
    assert.equal(shareWindow.webContents.session.displayMediaOptions.useSystemPicker, false);
    let gdmCalled = false;
    let gdmResult;
    displayMediaHandler(
      { frame: shareWindow.webContents.mainFrame, securityOrigin: 'https://meet.example' },
      (result) => {
        gdmCalled = true;
        gdmResult = result;
      }
    );
    assert.equal(gdmCalled, false);
    const openPicker = shareWindow.webContents.sent.at(-1);
    assert.equal(openPicker.channel, 'jitsi-screen-sharing-marker');
    assert.equal(openPicker.payload.data.name, 'open-picker');
    const requestId = openPicker.payload.data.requestId;
    const sources = await electron.ipcMain.invoke('jitsi-screen-sharing-get-sources', shareWindow.webContents, {
      types: ['screen']
    });
    assert.deepEqual(sources, [{ id: 'screen:202', name: 'Screen 2' }]);
    electron.ipcMain.send('jitsi-screen-sharing-marker', shareWindow.webContents, {
      data: {
        name: 'do-gdm',
        requestId,
        source: { id: 'screen:202' },
        screenShareAudio: true
      }
    });
    assert.deepEqual(gdmResult, {
      video: { id: 'screen:202' },
      audio: 'loopback'
    });
    await assert.rejects(
      () => electron.ipcMain.invoke('jitsi-screen-sharing-get-sources', shareWindow.webContents, { types: ['screen'] }),
      /No screen sharing request in progress/
    );

    electron.ipcMain.send('jitsi-screen-sharing-marker', shareWindow.webContents, {
      data: { name: 'open-tracker-window' }
    });
    const tracker = electron.windows.at(-1);
    assert.ok(tracker, 'screen sharing tracker must be created');
    assert.equal(tracker.options.alwaysOnTop, true);
    assert.equal(tracker.options.webPreferences.contextIsolation, true);
    assert.equal(tracker.options.webPreferences.nodeIntegration, false);
    assert.ok(tracker.options.webPreferences.preload.endsWith('preload.js'));
    assert.match(tracker.loadedURL, /screenSharingTracker\.html\?sharingIdentity=Harmony$/);
    if (process.platform !== 'win32') {
      assert.equal(tracker.contentProtection, true);
    }
    tracker.emit('ready-to-show');
    assert.equal(tracker.shownInactive, true);
    electron.ipcMain.send('jitsi-screen-sharing-marker', shareWindow.webContents, {
      data: { name: 'hide-tracker-window' }
    });
    assert.equal(tracker.minimized, true);
    electron.ipcMain.send('jitsi-screen-sharing-marker', shareWindow.webContents, {
      data: { name: 'stop-screen-share' }
    });
    assert.equal(shareWindow.webContents.sent.at(-1).payload.data.name, 'stop-screen-share');
    electron.ipcMain.send('jitsi-screen-sharing-marker', shareWindow.webContents, {
      data: { name: 'close-tracker-window' }
    });
    assert.equal(tracker.destroyed, true);
    shareHook.cleanup();
    assert.equal(electron.ipcMain.invokeHandlers.has('jitsi-screen-sharing-get-sources'), false);
  });

  if (mode === 'overrides') {
    const missingElectron = createFakeElectron();
    const missingWindow = createFakeWindow(missingElectron);
    let consentRequested = false;
    await withModuleMocks({
      electron: missingElectron,
      '@jitsi/robotjs': new Error('Cannot find module @jitsi/robotjs')
    }, async () => {
      clearPackageCache(projectRequire, packageRoot);
      const main = projectRequire(`${upstream}/main`);
      const missingHook = main.setupRemoteControlMain(missingWindow, {
        requestConsent: () => {
          consentRequested = true;
          return true;
        }
      });
      const start = await missingElectron.ipcMain.invoke(
        'jitsi-remotecontrol-start',
        missingWindow.webContents,
        'screen:101:0'
      );
      assert.equal(start.error, `Error: remote control is not available on ${process.platform}`);
      assert.equal(consentRequested, false);
      missingElectron.ipcMain.send('jitsi-remotecontrol-event', missingWindow.webContents, {
        type: 'mousemove',
        x: 1,
        y: 2
      });
      missingHook.cleanup();
    });

    const missingPowerElectron = createFakeElectron({ missingPowerMonitorMethods: true });
    const missingPowerWindow = createFakeWindow(missingPowerElectron);
    await withModuleMocks({ electron: missingPowerElectron }, async () => {
      clearPackageCache(projectRequire, packageRoot);
      const main = projectRequire(`${upstream}/main`);
      const powerHook = main.setupPowerMonitorMain(missingPowerWindow);
      await flush();
      const idleState = await missingPowerElectron.ipcMain.invoke(
        'jitsi-power-monitor-queries',
        missingPowerWindow.webContents,
        { id: 11, data: { type: 'query-system-idle-state', idleThreshold: 1 } }
      );
      assert.deepEqual(idleState, {
        id: 11,
        error: 'Power monitor idle state is not supported',
        type: 'response'
      });
      const idleTime = await missingPowerElectron.ipcMain.invoke(
        'jitsi-power-monitor-queries',
        missingPowerWindow.webContents,
        { id: 12, data: { type: 'query-system-idle-time' } }
      );
      assert.deepEqual(idleTime, {
        id: 12,
        error: 'Power monitor idle time is not supported',
        type: 'response'
      });
      powerHook.cleanup();
    });
  }
}

async function testPreload({ projectRequire, packageRoot }) {
  const electron = createFakeElectron({
    ipcRendererInvoke: (channel, payload) => {
      if (channel === 'jitsi-power-monitor-queries') {
        return Promise.resolve({ id: payload.id, result: 'active', type: 'response' });
      }
      if (channel === 'jitsi-screen-sharing-get-sources') {
        return Promise.resolve([{
          id: 'screen:1',
          name: 'Screen 1',
          display_id: '1',
          thumbnail: { toDataURL: () => 'data:image/png;base64,THUMB' },
          appIcon: { toDataURL: () => 'data:image/png;base64,ICON' }
        }]);
      }
      if (channel === 'jitsi-remotecontrol-start') {
        return Promise.resolve({ result: true });
      }
      return Promise.resolve(undefined);
    }
  });

  await withModuleMocks({ electron }, async () => {
    clearPackageCache(projectRequire, packageRoot);
    const preload = projectRequire(`${upstream}/preload`);
    assert.equal(typeof preload.install, 'function');
    preload.install();
    const bridge = electron.contextBridge.exposed.jitsiElectronSDK;
    assert.ok(bridge, 'preload must expose the SDK bridge');
    for (const name of ['pip', 'powerMonitor', 'remoteControl', 'screenSharing']) {
      assert.ok(bridge[name], `missing bridge fragment: ${name}`);
    }

    bridge.pip.request('frame-1');
    assert.deepEqual(electron.ipcRenderer.sent.at(-1), {
      channel: 'jitsi-pip-channel',
      payload: 'frame-1'
    });
    const sentBeforeInvalidPip = electron.ipcRenderer.sent.length;
    bridge.pip.request(42);
    assert.equal(electron.ipcRenderer.sent.length, sentBeforeInvalidPip);

    const invalidQuery = await bridge.powerMonitor.query(null);
    assert.equal(invalidQuery.type, 'response');
    assert.ok(invalidQuery.error);
    const queryResponse = await bridge.powerMonitor.query({
      id: 4,
      data: { type: 'query-system-idle-time', idleThreshold: 3 },
      extra: 'drop'
    });
    assert.deepEqual(queryResponse, { id: 4, result: 'active', type: 'response' });
    assert.deepEqual(electron.ipcRenderer.invoked.at(-1), {
      channel: 'jitsi-power-monitor-queries',
      payload: { id: 4, data: { type: 'query-system-idle-time', idleThreshold: 3 } }
    });
    const powerEvents = [];
    const unsubscribePower = bridge.powerMonitor.onEvent((payload) => powerEvents.push(payload));
    electron.ipcRenderer.emit('jitsi-power-monitor-events', {}, { event: 'resume' });
    assert.deepEqual(powerEvents, [{ event: 'resume' }]);
    unsubscribePower();
    electron.ipcRenderer.emit('jitsi-power-monitor-events', {}, { event: 'suspend' });
    assert.equal(powerEvents.length, 1);

    assert.match((await bridge.remoteControl.start(7)).error, /invalid sourceId/);
    assert.deepEqual(await bridge.remoteControl.start('screen:1'), { result: true });
    bridge.remoteControl.stop();
    assert.deepEqual(electron.ipcRenderer.sent.at(-1), {
      channel: 'jitsi-remotecontrol-stop',
      payload: undefined
    });
    bridge.remoteControl.sendEvent({ type: 'mousemove', x: 1, y: 2 });
    assert.deepEqual(electron.ipcRenderer.sent.at(-1), {
      channel: 'jitsi-remotecontrol-event',
      payload: { type: 'mousemove', x: 1, y: 2 }
    });
    const sentBeforeInvalidEvents = electron.ipcRenderer.sent.length;
    bridge.remoteControl.sendEvent({ type: 'mounted', x: 1, y: 2 });
    bridge.remoteControl.sendEvent({ type: 'mousemove', x: Number.NaN, y: 2 });
    bridge.remoteControl.sendEvent({ type: 'keydown', key: 'a', modifiers: ['bogus'] });
    assert.equal(electron.ipcRenderer.sent.length, sentBeforeInvalidEvents);

    const sources = await bridge.screenSharing.getDesktopSources({
      types: ['screen', 5],
      thumbnailSize: { width: 999, height: -1 },
      fetchWindowIcons: true,
      extra: 'drop'
    });
    assert.deepEqual(electron.ipcRenderer.invoked.at(-1), {
      channel: 'jitsi-screen-sharing-get-sources',
      payload: {
        types: ['screen'],
        thumbnailSize: { height: 0, width: 320 },
        fetchWindowIcons: true
      }
    });
    assert.deepEqual(sources, [{
      id: 'screen:1',
      name: 'Screen 1',
      display_id: '1',
      thumbnail: { dataUrl: 'data:image/png;base64,THUMB' },
      appIcon: { dataUrl: 'data:image/png;base64,ICON' }
    }]);
    const screenEvents = [];
    const unsubscribeScreen = bridge.screenSharing.onEvent((payload) => screenEvents.push(payload));
    bridge.screenSharing.sendEvent({ name: 'open-tracker-window', extra: 'drop' });
    assert.deepEqual(electron.ipcRenderer.sent.at(-1), {
      channel: 'jitsi-screen-sharing-marker',
      payload: { data: { name: 'open-tracker-window' } }
    });
    const sentBeforeUnknownScreen = electron.ipcRenderer.sent.length;
    bridge.screenSharing.sendEvent({ name: 'unknown' });
    bridge.screenSharing.sendEvent(null);
    assert.equal(electron.ipcRenderer.sent.length, sentBeforeUnknownScreen);
    bridge.screenSharing.sendEvent({
      name: 'do-gdm',
      requestId: 3,
      source: { id: 'screen:2', name: 'Screen 2', bad: true },
      screenShareAudio: 1
    });
    assert.deepEqual(electron.ipcRenderer.sent.at(-1), {
      channel: 'jitsi-screen-sharing-marker',
      payload: {
        data: {
          name: 'do-gdm',
          requestId: 3,
          source: { id: 'screen:2', name: 'Screen 2' },
          screenShareAudio: true
        }
      }
    });
    electron.ipcRenderer.emit('jitsi-screen-sharing-marker', {}, {
      data: { name: 'open-picker', requestId: 3 }
    });
    assert.deepEqual(screenEvents, [{ data: { name: 'open-picker', requestId: 3 } }]);
    unsubscribeScreen();
  });
}

async function testRenderer({ projectRequire, packageRoot }) {
  const postisChannels = [];
  const postis = (options) => {
    const channel = new EventEmitter();
    channel.options = options;
    channel.sent = [];
    channel.destroyed = false;
    channel.listenersByEvent = new Map();
    channel.ready = (callback) => {
      callback();
    };
    channel.listen = (event, callback) => {
      channel.listenersByEvent.set(event, callback);
    };
    channel.send = (message) => {
      channel.sent.push(message);
    };
    channel.destroy = () => {
      channel.destroyed = true;
    };
    channel.emitMessage = (message) => {
      const listener = channel.listenersByEvent.get('message');
      if (listener) {
        listener(message);
      }
    };
    postisChannels.push(channel);
    return channel;
  };
  const originalWindow = global.window;

  try {
    await withModuleMocks({ postis }, async () => {
      clearPackageCache(projectRequire, packageRoot);
      const esmRenderer = await import(pathToFileURL(join(packageRoot, 'renderer', 'index.mjs')).href);
      const renderer = projectRequire(`${upstream}/renderer`);
      for (const name of [
        'initPopupsConfigurationRender',
        'setupPictureInPictureRender',
        'setupPowerMonitorRender',
        'setupRemoteControlRender',
        'setupScreenSharingRender'
      ]) {
        assert.equal(typeof renderer[name], 'function', `missing renderer export: ${name}`);
        assert.equal(typeof esmRenderer[name], 'function', `missing ESM renderer export: ${name}`);
      }
      assert.equal(renderer.initPopupsConfigurationRender({}), undefined);

      const pipRequests = [];
      global.window = { jitsiElectronSDK: { pip: { request: (frameName) => pipRequests.push(frameName) } } };
      const pipApi = new EventEmitter();
      pipApi.getIFrame = () => ({ name: 'frame-pip' });
      renderer.setupPictureInPictureRender(pipApi, []);
      pipApi.emit('_pipRequested');
      assert.deepEqual(pipRequests, ['frame-pip']);
      pipApi.emit('_willDispose');
      assert.equal(pipApi.listenerCount('_pipRequested'), 0);

      const sentScreenEvents = [];
      let screenEventCallback;
      let screenUnsubscribed = false;
      const desktopSources = [{ id: 'screen:9', name: 'Screen 9' }];
      global.window = {
        jitsiElectronSDK: {
          screenSharing: {
            getDesktopSources: async () => desktopSources,
            onEvent: (callback) => {
              screenEventCallback = callback;
              return () => {
                screenUnsubscribed = true;
                screenEventCallback = undefined;
              };
            },
            sendEvent: (data) => sentScreenEvents.push(data)
          }
        }
      };
      const shareApi = new EventEmitter();
      shareApi.commands = [];
      shareApi.executeCommand = (command) => shareApi.commands.push(command);
      shareApi._openDesktopPicker = () => Promise.resolve({ source: { id: 'screen:9' } });
      renderer.setupScreenSharingRender(shareApi, []);
      shareApi.emit('screenSharingStatusChanged', { on: true });
      assert.deepEqual(sentScreenEvents.at(-1), { name: 'open-tracker-window' });
      screenEventCallback({ data: { name: 'open-picker', requestId: 77 } });
      await flush();
      assert.deepEqual(sentScreenEvents.at(-1), {
        name: 'do-gdm',
        requestId: 77,
        source: { id: 'screen:9' }
      });
      const sourcesRequest = { called: false, result: undefined };
      shareApi.emit('_requestDesktopSources', { options: { types: ['screen'] } }, (result) => {
        sourcesRequest.called = true;
        sourcesRequest.result = result;
      });
      await flush();
      assert.deepEqual(sourcesRequest, { called: true, result: { sources: desktopSources } });
      shareApi.emit('screenSharingStatusChanged', { on: false });
      assert.deepEqual(sentScreenEvents.at(-1), { name: 'close-tracker-window' });
      shareApi.emit('screenSharingStatusChanged', { on: true });
      screenEventCallback({ data: { name: 'stop-screen-share' } });
      assert.deepEqual(shareApi.commands, ['toggleShareScreen']);
      shareApi.emit('_willDispose');
      assert.equal(screenUnsubscribed, true);
      assert.deepEqual(sentScreenEvents.at(-1), { name: 'close-tracker-window' });

      const remoteBridgeCalls = { start: [], stop: 0, events: [] };
      global.window = {
        jitsiElectronSDK: {
          remoteControl: {
            start: async (sourceId) => {
              remoteBridgeCalls.start.push(sourceId);
              return { result: true };
            },
            stop: () => {
              remoteBridgeCalls.stop += 1;
            },
            sendEvent: (event) => remoteBridgeCalls.events.push(event)
          }
        }
      };
      const remoteIframe = new EventEmitter();
      remoteIframe.name = 'jitsi-frame';
      remoteIframe.contentWindow = {};
      remoteIframe.addEventListener = (event, callback) => remoteIframe.on(event, callback);
      const remoteApi = new EventEmitter();
      remoteApi.getIFrame = () => remoteIframe;
      const remoteHook = renderer.setupRemoteControlRender(remoteApi);
      remoteIframe.emit('load');
      const remoteChannel = postisChannels.at(-1);
      assert.equal(remoteChannel.options.scope, 'jitsi-remote-control');
      assert.deepEqual(remoteChannel.sent.at(-1), {
        method: 'message',
        params: { data: { name: 'remote-control', type: 'supported' } }
      });
      remoteChannel.emitMessage({ id: 1, data: { name: 'remote-control', type: 'mousemove', x: 1, y: 2 } });
      assert.equal(remoteBridgeCalls.events.length, 0);
      remoteChannel.emitMessage({ id: 2, data: { name: 'remote-control', type: 'start', sourceId: 'screen:1' } });
      await flush();
      assert.deepEqual(remoteBridgeCalls.start, ['screen:1']);
      assert.deepEqual(remoteChannel.sent.at(-1), {
        method: 'message',
        params: { id: 2, type: 'response', result: true }
      });
      remoteChannel.emitMessage({ id: 3, data: { name: 'remote-control', type: 'mousemove', x: 1, y: 2 } });
      assert.deepEqual(remoteBridgeCalls.events.at(-1), {
        name: 'remote-control',
        type: 'mousemove',
        x: 1,
        y: 2
      });
      remoteChannel.emitMessage({ id: 4, data: { name: 'remote-control', type: 'stop' } });
      assert.equal(remoteBridgeCalls.stop, 1);
      remoteChannel.emitMessage({ id: 5, data: { name: 'remote-control', type: 'mousemove', x: 3, y: 4 } });
      assert.equal(remoteBridgeCalls.events.length, 1);
      remoteHook.dispose();
      assert.equal(remoteChannel.destroyed, true);
      assert.equal(remoteBridgeCalls.stop, 2);

      const powerQueryCalls = [];
      let powerEventsCallback;
      let powerUnsubscribed = false;
      global.window = {
        jitsiElectronSDK: {
          powerMonitor: {
            onEvent: (callback) => {
              powerEventsCallback = callback;
              return () => {
                powerUnsubscribed = true;
                powerEventsCallback = undefined;
              };
            },
            query: async (message) => {
              powerQueryCalls.push(message);
              return { id: message.id, result: 5, type: 'response' };
            }
          }
        }
      };
      const powerIframe = new EventEmitter();
      powerIframe.contentWindow = {};
      powerIframe.addEventListener = (event, callback) => powerIframe.on(event, callback);
      const powerApi = new EventEmitter();
      powerApi.getIFrame = () => powerIframe;
      renderer.setupPowerMonitorRender(powerApi);
      powerIframe.emit('load');
      const powerChannel = postisChannels.at(-1);
      assert.equal(powerChannel.options.scope, 'jitsi-power-monitor');
      assert.equal(typeof powerEventsCallback, 'function');
      powerEventsCallback({ event: 'resume' });
      assert.deepEqual(powerChannel.sent.at(-1), {
        method: 'message',
        params: { data: { name: 'power-monitor', event: 'resume' } }
      });
      powerChannel.emitMessage({
        id: 9,
        data: { name: 'power-monitor', data: { type: 'query-system-idle-time' } }
      });
      await flush();
      assert.equal(powerQueryCalls.length, 1);
      assert.deepEqual(powerChannel.sent.at(-1), {
        method: 'message',
        params: { id: 9, result: 5, type: 'response' }
      });
      powerApi.emit('_willDispose');
      assert.equal(powerUnsubscribed, true);
      assert.equal(powerChannel.destroyed, true);
    });
  } finally {
    if (originalWindow === undefined) {
      delete global.window;
    } else {
      global.window = originalWindow;
    }
  }
}

export default async function test({ projectDir, mode, version, revision, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.exports?.['./main'], './main/index.js');
  assert.equal(pkg.exports?.['./preload'], './preload/index.js');
  assert.equal(pkg.exports?.['./renderer']?.require, './renderer/index.js');
  assert.equal(pkg.exports?.['./renderer']?.import, './renderer/index.mjs');
  assert.equal(pkg.exports?.['./package.json'], './package.json');
  assert.equal(Object.hasOwn(pkg.exports ?? {}, '.'), false, 'the removed default entry must stay removed');

  for (const file of [
    'main/index.js',
    'preload/index.js',
    'renderer/index.js',
    'renderer/index.mjs',
    'install.js',
    'screensharing/screenSharingTracker.html',
    'prebuilds/win32-x64/@jitsi+electron-sdk.node',
    'prebuilds/win32-arm64/@jitsi+electron-sdk.node',
    'node_addons/sourceId2Coordinates/src/index.cc'
  ]) {
    assert.ok(existsSync(join(packageRoot, ...file.split('/'))), `missing installed file: ${file}`);
  }

  if (mode === 'overrides') {
    assert.equal(Object.hasOwn(pkg.dependencies ?? {}, '@jitsi/robotjs'), false);
    assert.equal(pkg.optionalDependencies?.['@jitsi/robotjs'], '^0.6.15');
    const remoteSource = readFileSync(join(packageRoot, 'remotecontrol', 'main.js'), 'utf8');
    assert.match(remoteSource, /this\._robot = undefined;/);
    assert.match(remoteSource, /_getRobot\(\)/);
    assert.match(remoteSource, /process\.platform === 'openharmony'/);
    assert.match(remoteSource, /remote control is not available on/);
    const powerSource = readFileSync(join(packageRoot, 'powermonitor', 'main.js'), 'utf8');
    assert.match(powerSource, /Power monitor idle state is not supported/);
    assert.match(powerSource, /Power monitor idle time is not supported/);
  } else {
    assert.equal(pkg.dependencies?.['@jitsi/robotjs'], '^0.6.15');
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  await testMainEntries({ projectRequire, packageRoot, mode });
  await testPreload({ projectRequire, packageRoot });
  await testRenderer({ projectRequire, packageRoot });

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: ['main', 'preload', 'renderer'],
      mainApi: true,
      preloadBridge: true,
      rendererHooks: true,
      popups: true,
      pictureInPicture: true,
      powerMonitor: true,
      remoteControl: true,
      screenSharing: true,
      openHarmonyAdaptations: process.platform === 'openharmony' ? true : null
    },
    assets: []
  };
}
