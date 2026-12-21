// @test-setup: true
// @test-platforms: openharmony
// @test-platform-reason: This port adds a source-built OpenHarmony arm64 WindowManager/DisplayManager addon and verifies its packaged prebuild and event loop on OpenHarmony; desktop consumers keep upstream prebuilds.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'electron-overlay-window';
const portPackage = '@ohos-npm-ports/electron-overlay-window';
const prebuildRelative = 'prebuilds/openharmony-arm64/electron-overlay-window.node';
const desktopPrebuilds = [
  'prebuilds/darwin-arm64/electron-overlay-window.node',
  'prebuilds/darwin-x64/electron-overlay-window.node',
  'prebuilds/linux-x64/electron-overlay-window.node',
  'prebuilds/win32-x64/electron-overlay-window.node',
];
const openHarmonySymbols = [
  'OH_WindowManager_GetAllMainWindowInfo',
  'OH_WindowManager_ReleaseAllMainWindowInfo',
  'OH_WindowManager_GetWindowProperties',
  'OH_WindowManager_GetAllWindowLayoutInfoList',
  'OH_WindowManager_ReleaseAllWindowLayoutInfoList',
  'OH_WindowManager_ShowWindow',
  'OH_WindowManager_SetWindowFocusable',
  'OH_WindowManager_SetWindowTouchable',
  'OH_NativeDisplayManager_GetDefaultDisplayId',
  'OHOS_WINDOW_MANAGER_LIBRARY',
  'OHOS_DISPLAY_MANAGER_LIBRARY',
  '_ohosRaiseOverlay',
];

export function setup() {
  writeFileSync('.npmrc', 'legacy-peer-deps=true\n');
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function lastJsonLine(stdout) {
  const lines = stdout.trim().split('\n').filter(Boolean);
  return JSON.parse(lines.at(-1));
}

const apiScript = `
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

const projectDir = process.argv[2];
const stateFile = process.argv[3];
const logFile = process.argv[4];
process.env.OW_TEST_STATE = stateFile;
process.env.OW_TEST_LOG = logFile;
const projectRequire = createRequire(path.join(projectDir, 'package.json'));
const events = [];
let overlayWindow = null;

class FakeBrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.visible = false;
    this.ignoreMouse = null;
    this.alwaysOnTop = [];
    this.bounds = null;
    this.focused = false;
    this.showCount = 0;
    this.hideCount = 0;
    this.focusCount = 0;
    this.boundsCalls = 0;
  }
  getNativeWindowHandle() {
    const handle = Buffer.alloc(4);
    handle.writeInt32LE(77, 0);
    return handle;
  }
  setIgnoreMouseEvents(value) { this.ignoreMouse = value; }
  showInactive() { this.visible = true; this.showCount += 1; }
  hide() { this.visible = false; this.hideCount += 1; }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  focus() { this.focused = true; this.focusCount += 1; }
  setAlwaysOnTop(value, level) { this.alwaysOnTop.push([value, level]); }
  setBounds(bounds) {
    this.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    this.boundsCalls += 1;
  }
  setVisibleOnAllWorkspaces() {}
  getSize() { return [400, 300]; }
  getContentSize() { return [400, 300]; }
  close() {}
}

const electron = {
  BrowserWindow: FakeBrowserWindow,
  screen: {
    getPrimaryDisplay() { return { bounds: { x: 0, y: 0, width: 1000, height: 800 } }; },
    screenToDipPoint(point) { return { x: Math.round(point.x / 2), y: Math.round(point.y / 2) }; },
    screenToDipRect(window, rect) { return rect; },
  },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electron;
  return originalLoad.call(this, request, parent, isMain);
};

function readLog() {
  try { return fs.readFileSync(logFile, 'utf8'); } catch { return ''; }
}

function writeState(targetShowing, bounds, fullscreen, includeTarget) {
  const lines = ['display 7'];
  if (includeTarget) {
    lines.push(
      'window 42 ' + (targetShowing ? '1' : '0') + ' ' +
      bounds.x + ' ' + bounds.y + ' ' + bounds.width + ' ' + bounds.height + ' ' +
      (fullscreen ? '1' : '0') + ' Target Window'
    );
  }
  lines.push('window 43 0 0 0 800 600 0 Other Window');
  const temporary = stateFile + '.tmp';
  fs.writeFileSync(temporary, lines.join('\\n') + '\\n');
  fs.renameSync(temporary, stateFile);
}

function waitFor(predicate, label, timeoutMs) {
  const limit = timeoutMs || 5000;
  const started = Date.now();
  return new Promise(function(resolve, reject) {
    const timer = setInterval(function() {
      try {
        const value = predicate();
        if (value) {
          clearInterval(timer);
          resolve(value);
          return;
        }
        if (Date.now() - started > limit) {
          clearInterval(timer);
          reject(new Error(
            'Timed out waiting for ' + label +
            '; events=' + JSON.stringify(events) +
            '; bounds=' + JSON.stringify(overlayWindow.bounds) +
            '; log=' + readLog()
          ));
        }
      } catch (error) {
        clearInterval(timer);
        reject(error);
      }
    }, 10);
  });
}

async function main() {
  writeState(true, { x: 100, y: 120, width: 400, height: 300 }, false, true);
  const pkgRoot = path.dirname(projectRequire.resolve('electron-overlay-window/package.json'));
  const prebuilt = path.join(pkgRoot, 'prebuilds', 'openharmony-arm64', 'electron-overlay-window.node');
  const api = projectRequire('electron-overlay-window');
  assert.deepEqual(api.OVERLAY_WINDOW_OPTS, {
    fullscreenable: true,
    skipTaskbar: true,
    frame: false,
    show: false,
    transparent: true,
    resizable: true,
    hasShadow: true,
    alwaysOnTop: false,
  });
  const native = projectRequire(prebuilt);
  for (const name of ['start', 'activateOverlay', 'focusTarget', 'screenshot', '_ohosRaiseOverlay']) {
    assert.equal(typeof native[name], 'function', 'missing native export ' + name);
  }
  assert.equal(Object.hasOwn(native, '_x11RaiseOverlay'), false, 'OpenHarmony addon must not export the X11 helper');
  assert.ok(Object.keys(projectRequire.cache).some(function(file) {
    return path.resolve(file) === path.resolve(prebuilt);
  }), 'node-gyp-build must load the packaged OpenHarmony prebuild');

  const controller = api.OverlayController;
  assert.equal(controller.targetHasFocus, false);
  assert.equal(controller.targetBounds.x, 0);
  for (const name of ['attach', 'focus', 'blur', 'fullscreen', 'moveresize', 'detach']) {
    controller.events.on(name, function(event) {
      events.push(Object.assign({ name: name }, event));
    });
  }

  overlayWindow = new FakeBrowserWindow({ show: false });
  controller.attachByTitle(overlayWindow, 'Target Window');
  await waitFor(function() {
    return events.some(function(e) { return e.name === 'attach'; }) &&
      events.some(function(e) { return e.name === 'focus'; });
  }, 'attach and focus');
  const attachIndex = events.findIndex(function(e) { return e.name === 'attach'; });
  const focusIndex = events.findIndex(function(e) { return e.name === 'focus'; });
  assert.ok(attachIndex >= 0 && focusIndex > attachIndex, 'attach must precede focus');
  const attach = events[attachIndex];
  assert.equal(attach.hasAccess, undefined);
  assert.equal(attach.isFullscreen, undefined);
  assert.equal(attach.x, 100);
  assert.equal(attach.y, 120);
  assert.equal(attach.width, 400);
  assert.equal(attach.height, 300);
  assert.equal(controller.targetHasFocus, true);
  assert.equal(controller.targetBounds.x, 100);
  assert.equal(controller.targetBounds.y, 120);
  assert.equal(controller.targetBounds.width, 400);
  assert.equal(controller.targetBounds.height, 300);
  assert.deepEqual(overlayWindow.bounds, { x: 50, y: 60, width: 200, height: 150 });
  assert.equal(overlayWindow.ignoreMouse, true);
  assert.ok(overlayWindow.alwaysOnTop.some(function(entry) {
    return entry[0] === true && entry[1] === 'screen-saver';
  }));
  assert.ok(overlayWindow.showCount >= 1);
  await waitFor(function() { return readLog().includes('show:77'); }, 'OpenHarmony raise overlay call');
  await waitFor(function() {
    return readLog().includes('layout:7') && readLog().includes('display');
  }, 'WindowManager and DisplayManager calls');

  const focusCountBeforeActivate = overlayWindow.focusCount;
  controller.activateOverlay();
  assert.equal(overlayWindow.focusCount, focusCountBeforeActivate + 1);
  assert.equal(overlayWindow.ignoreMouse, false);
  assert.ok(readLog().includes('focusable:77:1'));
  assert.ok(readLog().includes('touchable:77:1'));

  controller.focusTarget();
  assert.equal(overlayWindow.ignoreMouse, true);
  await waitFor(function() { return readLog().includes('show:42'); }, 'focus target show call');

  writeState(true, { x: 150, y: 160, width: 500, height: 350 }, true, true);
  await waitFor(function() {
    return events.some(function(e) { return e.name === 'moveresize'; }) &&
      events.some(function(e) { return e.name === 'fullscreen'; });
  }, 'moveresize and fullscreen');
  const move = events.find(function(e) { return e.name === 'moveresize'; });
  assert.equal(move.x, 150);
  assert.equal(move.y, 160);
  assert.equal(move.width, 500);
  assert.equal(move.height, 350);
  const fullscreen = events.find(function(e) { return e.name === 'fullscreen'; });
  assert.equal(fullscreen.isFullscreen, true);
  await waitFor(function() {
    return overlayWindow.bounds &&
      overlayWindow.bounds.x === 75 && overlayWindow.bounds.y === 80 &&
      overlayWindow.bounds.width === 250 && overlayWindow.bounds.height === 175;
  }, 'converted overlay bounds');

  overlayWindow.focused = false;
  writeState(false, { x: 150, y: 160, width: 500, height: 350 }, true, true);
  await waitFor(function() { return events.some(function(e) { return e.name === 'blur'; }); }, 'blur');
  assert.equal(controller.targetHasFocus, false);
  await waitFor(function() {
    return overlayWindow.hideCount >= 1 && overlayWindow.visible === false;
  }, 'blur hides overlay');

  writeState(true, { x: 150, y: 160, width: 500, height: 350 }, true, true);
  await waitFor(function() {
    return events.filter(function(e) { return e.name === 'focus'; }).length >= 2;
  }, 'refocus');
  assert.equal(controller.targetHasFocus, true);
  assert.equal(overlayWindow.visible, true);

  const hidesBeforeDetach = overlayWindow.hideCount;
  writeState(false, { x: 0, y: 0, width: 0, height: 0 }, false, false);
  await waitFor(function() { return events.some(function(e) { return e.name === 'detach'; }); }, 'detach');
  assert.equal(events.filter(function(e) { return e.name === 'detach'; }).length, 1);
  await waitFor(function() {
    return overlayWindow.hideCount > hidesBeforeDetach;
  }, 'detach hides overlay');
  assert.equal(controller.targetHasFocus, false);

  assert.throws(function() { controller.screenshot(); }, /Not implemented on your platform/);
  assert.throws(function() {
    controller.attachByTitle(overlayWindow, 'Target Window');
  }, /Library can be initialized only once/);
  fs.writeSync(1, JSON.stringify({
    exports: Object.keys(api).sort(),
    attach: true,
    focus: true,
    moveresize: true,
    fullscreen: true,
    blur: true,
    detach: true,
    dipBounds: true,
    raiseOverlay: true,
    focusTarget: true,
  }) + '\\n');
  process.exit(0);
}

main().catch(function(error) {
  console.error(error);
  process.exit(1);
});
`;

const trackingScript = `
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { createRequire } = require('node:module');

const projectDir = process.argv[2];
const stateFile = process.argv[3];
const logFile = process.argv[4];
process.env.OW_TEST_STATE = stateFile;
process.env.OW_TEST_LOG = logFile;
const projectRequire = createRequire(path.join(projectDir, 'package.json'));
const events = [];

const electron = {
  BrowserWindow: class FakeBrowserWindow {},
  screen: {
    getPrimaryDisplay() { return { bounds: { x: 0, y: 0, width: 1000, height: 800 } }; },
    screenToDipPoint(point) { return { x: Math.round(point.x / 2), y: Math.round(point.y / 2) }; },
    screenToDipRect(window, rect) { return rect; },
  },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electron;
  return originalLoad.call(this, request, parent, isMain);
};

function readLog() {
  try { return fs.readFileSync(logFile, 'utf8'); } catch { return ''; }
}

function waitFor(predicate, label, timeoutMs) {
  const limit = timeoutMs || 5000;
  const started = Date.now();
  return new Promise(function(resolve, reject) {
    const timer = setInterval(function() {
      try {
        const value = predicate();
        if (value) {
          clearInterval(timer);
          resolve(value);
          return;
        }
        if (Date.now() - started > limit) {
          clearInterval(timer);
          reject(new Error('Timed out waiting for ' + label + '; events=' + JSON.stringify(events)));
        }
      } catch (error) {
        clearInterval(timer);
        reject(error);
      }
    }, 10);
  });
}

async function main() {
  fs.writeFileSync(stateFile, 'display 7\\nwindow 10 1 20 30 220 180 0 Tracking Target\\n');
  const pkgRoot = path.dirname(projectRequire.resolve('electron-overlay-window/package.json'));
  const prebuilt = path.join(pkgRoot, 'prebuilds', 'openharmony-arm64', 'electron-overlay-window.node');
  const api = projectRequire('electron-overlay-window');
  const controller = api.OverlayController;
  for (const name of ['attach', 'focus']) {
    controller.events.on(name, function(event) {
      events.push(Object.assign({ name: name }, event));
    });
  }
  controller.attachByTitle(undefined, 'Tracking Target');
  await waitFor(function() {
    return events.some(function(e) { return e.name === 'attach'; }) &&
      events.some(function(e) { return e.name === 'focus'; });
  }, 'tracking attach and focus');
  assert.equal(controller.targetBounds.x, 20);
  assert.equal(controller.targetBounds.y, 30);
  assert.equal(controller.targetBounds.width, 220);
  assert.equal(controller.targetBounds.height, 180);
  assert.equal(controller.targetHasFocus, true);
  assert.throws(function() { controller.activateOverlay(); }, /tracking mode/);
  controller.focusTarget();
  await waitFor(function() { return readLog().includes('show:10'); }, 'tracking focus target');
  const native = projectRequire(prebuilt);
  assert.throws(function() {
    native.start(Buffer.alloc(4), 123, function() {});
  }, Error);
  assert.doesNotThrow(function() { native._ohosRaiseOverlay(); });
  fs.writeSync(1, JSON.stringify({ tracking: true, focusTarget: true, validation: true }) + '\\n');
  process.exit(0);
}

main().catch(function(error) {
  console.error(error);
  process.exit(1);
});
`;

const fallbackScript = `
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

const projectDir = process.argv[2];
const stateFile = process.argv[3];
process.env.OW_TEST_STATE = stateFile;
const projectRequire = createRequire(path.join(projectDir, 'package.json'));
const events = [];

class FakeBrowserWindow extends EventEmitter {
  constructor() {
    super();
    this.focusCount = 0;
    this.ignoreMouse = null;
  }
  getNativeWindowHandle() {
    const handle = Buffer.alloc(4);
    handle.writeInt32LE(91, 0);
    return handle;
  }
  setIgnoreMouseEvents(value) { this.ignoreMouse = value; }
  showInactive() {}
  hide() {}
  isVisible() { return false; }
  isFocused() { return false; }
  focus() { this.focusCount += 1; }
  setAlwaysOnTop() {}
  setBounds() {}
  setVisibleOnAllWorkspaces() {}
  getSize() { return [400, 300]; }
  getContentSize() { return [400, 300]; }
  close() {}
}

const electron = {
  BrowserWindow: FakeBrowserWindow,
  screen: {
    getPrimaryDisplay() { return { bounds: { x: 0, y: 0, width: 1000, height: 800 } }; },
    screenToDipPoint(point) { return point; },
    screenToDipRect(window, rect) { return rect; },
  },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electron;
  return originalLoad.call(this, request, parent, isMain);
};

async function main() {
  fs.writeFileSync(stateFile, 'display 7\\nwindow 55 1 10 20 300 200 0 Missing Library Target\\n');
  const api = projectRequire('electron-overlay-window');
  const controller = api.OverlayController;
  for (const name of ['attach', 'focus', 'detach']) {
    controller.events.on(name, function(event) {
      events.push(Object.assign({ name: name }, event));
    });
  }
  const overlayWindow = new FakeBrowserWindow();
  controller.attachByTitle(overlayWindow, 'Missing Library Target');
  await new Promise(function(resolve) { setTimeout(resolve, 250); });
  assert.equal(events.length, 0, 'missing WindowManager library must not emit fabricated events');
  assert.equal(controller.targetHasFocus, false);
  controller.activateOverlay();
  assert.equal(overlayWindow.focusCount, 1);
  assert.doesNotThrow(function() { controller.focusTarget(); });
  assert.throws(function() { controller.screenshot(); }, /Not implemented on your platform/);
  fs.writeSync(1, JSON.stringify({ fallback: true, focus: true, validation: true }) + '\\n');
  process.exit(0);
}

main().catch(function(error) {
  console.error(error);
  process.exit(1);
});
`;

export default async function test({ projectDir, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');
  assert.equal(pkg.scripts?.install, 'node install.js');
  assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
  for (const hook of ['preinstall', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts?.[hook], undefined, `unexpected lifecycle script ${hook}`);
  }
  assert.equal(pkg.dependencies?.['node-gyp-build'], '^4.8.4');
  assert.equal(pkg.dependencies?.['throttle-debounce'], '^5.0.2');
  assert.equal(pkg.peerDependencies?.electron, '>= 35');
  assert.equal(pkg.peerDependenciesMeta?.electron?.optional, true);
  assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
  for (const entry of ['dist/index.d.ts', 'dist/index.js', 'install.js', 'binding.gyp', 'src/lib', 'prebuilds']) {
    assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
  }

  for (const file of [
    'install.js',
    'binding.gyp',
    'src/lib/addon.c',
    'src/lib/napi_helpers.c',
    'src/lib/napi_helpers.h',
    'src/lib/ohos.c',
    'src/lib/overlay_window.h',
  ]) {
    const path = join(packageRoot, ...file.split('/'));
    const stat = lstatSync(path);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${file} must be packaged`);
  }

  const prebuiltPath = join(packageRoot, ...prebuildRelative.split('/'));
  assert.ok(existsSync(prebuiltPath), `missing packaged OpenHarmony addon: ${prebuiltPath}`);
  assertAarch64Elf(prebuiltPath);
  const binary = readFileSync(prebuiltPath);
  for (const symbol of openHarmonySymbols) {
    assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain ${symbol}`);
  }
  assert.ok(!binary.includes(Buffer.from('libxcb.so')), 'OpenHarmony addon must not depend on X11 xcb');

  for (const prebuild of desktopPrebuilds) {
    const file = join(packageRoot, ...prebuild.split('/'));
    const stat = lstatSync(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${prebuild} must stay a regular file`);
    assert.ok(stat.size > 0, `${prebuild} must stay packaged`);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'electron-overlay-window-test-'));
  try {
    const fakeLibrary = join(workDir, 'libtest_window_manager.so');
    const fakeSource = join(import.meta.dirname, 'test-window-manager.c');
    run(process.env.CC ?? 'clang', [
      '-std=c99', '-O2', '-fPIC', '-shared', '-o', fakeLibrary, fakeSource,
    ], { cwd: workDir, capture: true, timeout: 60000 });
    assert.ok(existsSync(fakeLibrary), 'test WindowManager library was not built');

    const apiScriptPath = join(workDir, 'overlay-api.cjs');
    const trackingScriptPath = join(workDir, 'overlay-tracking.cjs');
    const fallbackScriptPath = join(workDir, 'overlay-fallback.cjs');
    writeFileSync(apiScriptPath, apiScript);
    writeFileSync(trackingScriptPath, trackingScript);
    writeFileSync(fallbackScriptPath, fallbackScript);

    const apiState = join(workDir, 'api-state.txt');
    const apiLog = join(workDir, 'api.log');
    const apiResult = lastJsonLine(run(process.execPath, [
      apiScriptPath, projectDir, apiState, apiLog,
    ], {
      cwd: projectDir,
      capture: true,
      timeout: 60000,
      env: {
        OW_TEST_LIB: fakeLibrary,
        OHOS_WINDOW_MANAGER_LIBRARY: fakeLibrary,
        OHOS_DISPLAY_MANAGER_LIBRARY: fakeLibrary,
      },
    }).stdout);
    assert.deepEqual(apiResult, {
      exports: ['OVERLAY_WINDOW_OPTS', 'OverlayController'],
      attach: true,
      focus: true,
      moveresize: true,
      fullscreen: true,
      blur: true,
      detach: true,
      dipBounds: true,
      raiseOverlay: true,
      focusTarget: true,
    });

    const trackingState = join(workDir, 'tracking-state.txt');
    const trackingLog = join(workDir, 'tracking.log');
    const trackingResult = lastJsonLine(run(process.execPath, [
      trackingScriptPath, projectDir, trackingState, trackingLog,
    ], {
      cwd: projectDir,
      capture: true,
      timeout: 60000,
      env: {
        OW_TEST_LIB: fakeLibrary,
        OHOS_WINDOW_MANAGER_LIBRARY: fakeLibrary,
        OHOS_DISPLAY_MANAGER_LIBRARY: fakeLibrary,
      },
    }).stdout);
    assert.deepEqual(trackingResult, { tracking: true, focusTarget: true, validation: true });

    const fallbackState = join(workDir, 'fallback-state.txt');
    const fallbackResult = lastJsonLine(run(process.execPath, [
      fallbackScriptPath, projectDir, fallbackState,
    ], {
      cwd: projectDir,
      capture: true,
      timeout: 60000,
      env: {
        OHOS_WINDOW_MANAGER_LIBRARY: join(workDir, 'missing-window-manager.so'),
        OHOS_DISPLAY_MANAGER_LIBRARY: join(workDir, 'missing-display-manager.so'),
      },
    }).stdout);
    assert.deepEqual(fallbackResult, { fallback: true, focus: true, validation: true });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      prebuild: prebuildRelative,
      nativeExports: ['start', 'activateOverlay', 'focusTarget', 'screenshot', '_ohosRaiseOverlay'],
      events: ['attach', 'focus', 'blur', 'fullscreen', 'moveresize', 'detach'],
      dipBounds: true,
      trackingMode: true,
      missingLibraryFallback: true,
    },
    assets: [],
  };
}
