// @test-platforms: openharmony
// @test-platform-reason: Upstream is a macOS-only ScreenCaptureKit/AVFoundation Objective-C++ addon; this port routes OpenHarmony to a portable compatibility backend and an optional OpenHarmony media bridge, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = 'node-mac-recorder';
const portPackage = '@ohos-npm-ports/node-mac-recorder';
const backendFile = 'openharmony-backend.js';
const mediaAddon = 'openharmony-media.node';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function pngDimensions(dataUrl) {
  assert.ok(dataUrl.startsWith('data:image/png;base64,'), 'thumbnail must be a PNG data URL');
  const buffer = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
  assert.deepEqual([...buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(buffer.subarray(12, 16).toString('ascii'), 'IHDR');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), buffer };
}

function waitForEvent(emitter, event, timeoutMs = 3000) {
  return new Promise((resolveEvent, rejectEvent) => {
    const timer = setTimeout(() => {
      emitter.off(event, onEvent);
      rejectEvent(new Error(`timeout waiting for ${event}`));
    }, timeoutMs);
    function onEvent(...args) {
      clearTimeout(timer);
      emitter.off(event, onEvent);
      resolveEvent(args);
    }
    emitter.once(event, onEvent);
  });
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
  run,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.license, 'MIT');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'), 'package must declare OpenHarmony');
    assert.ok(pkg.os.includes('darwin'), 'package must preserve macOS support');
    assert.equal(pkg.gypfile, true, 'macOS gypfile metadata must be preserved');
    assert.equal(typeof pkg.dependencies?.['node-addon-api'], 'string', 'macOS dependency metadata must be kept');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'install.js', 'window-selector.js', 'recorder-worker.js', backendFile, mediaAddon]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    const backendPath = join(packageRoot, backendFile);
    const backendStat = lstatSync(backendPath);
    assert.ok(backendStat.isFile() && !backendStat.isSymbolicLink() && backendStat.size > 0);
    assertAarch64Elf(join(packageRoot, mediaAddon));
    const addonBytes = readFileSync(join(packageRoot, mediaAddon));
    for (const marker of [
      'libnative_display_manager.so',
      'libohaudio.so',
      'libnative_avscreen_capture.so',
      'OH_NativeDisplayManager_GetDefaultDisplayWidth',
      'OH_AudioRoutingManager_GetDevices',
      'OH_AVScreenCapture_StartScreenRecording',
    ]) {
      assert.ok(addonBytes.includes(Buffer.from(marker)), `media bridge is missing ${marker}`);
    }
    for (const [file, pattern] of [
      ['index.js', /process\.platform === ["']openharmony["']/],
      ['index.js', /require\(["']\.\/openharmony-backend\.js["']\)/],
      ['index.js', /process\.platform === ["']darwin["']|require\(["']\.\/build\/Release\/mac_recorder\.node["']\)/],
      ['window-selector.js', /process\.platform === ["']openharmony["']/],
      ['recorder-worker.js', /process\.platform === ["']openharmony["']/],
      ['electron-safe-index.js', /process\.platform === ["']openharmony["']/],
      ['install.js', /process\.platform === ["']openharmony["']/],
      ['install.js', /process\.platform !== ["']darwin["']/],
    ]) {
      assert.match(readFileSync(join(packageRoot, file), 'utf8'), pattern, `${file} has wrong platform wiring`);
    }
    const installResult = run(process.execPath, [join(packageRoot, 'install.js')], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
    });
    assert.match(`${installResult.stdout}${installResult.stderr}`, /OpenHarmony/i);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const MacRecorder = requirePackage(upstream);
  assert.equal(typeof MacRecorder, 'function');
  assert.equal(typeof MacRecorder.WindowSelector, 'function');
  assert.ok(
    Object.keys(projectRequire.cache).some((file) => resolve(file) === resolve(packageRoot, backendFile)),
    'loader did not select the OpenHarmony backend',
  );
  assert.ok(
    !Object.keys(projectRequire.cache).some((file) => file.endsWith('mac_recorder.node')),
    'macOS native addon must not be loaded on OpenHarmony',
  );

  const backend = requirePackage(join(packageRoot, backendFile));
  assert.equal(backend.getBackendInfo().platform, 'openharmony');
  assert.equal(backend.getBackendInfo().backend, 'openharmony');
  const bridge = requirePackage(join(packageRoot, mediaAddon));
  for (const name of [
    'capabilities', 'getDisplays', 'getAudioDevices',
    'startScreenRecording', 'stopScreenRecording', 'isScreenRecording',
  ]) {
    assert.equal(typeof bridge[name], 'function', `missing media bridge export ${name}`);
  }
  const capabilities = bridge.capabilities();
  assert.equal(typeof capabilities.displayManager, 'boolean');
  assert.equal(typeof capabilities.audio, 'boolean');
  assert.equal(typeof capabilities.screenCapture, 'boolean');
  assert.ok(Array.isArray(bridge.getDisplays()));
  assert.ok(Array.isArray(bridge.getAudioDevices()));

  // Explicit opt-in headless fixture mode keeps consumer verification
  // deterministic on hosts without the OpenHarmony media service.
  process.env.OHOS_RECORDER_HEADLESS_CAPTURE = '1';

  const recorder = new MacRecorder();
  const moduleInfo = recorder.getModuleInfo();
  assert.equal(moduleInfo.platform, process.platform);
  assert.equal(moduleInfo.version, expectedVersion);
  assert.equal(moduleInfo.nativeModule, 'mac_recorder.node');

  const displays = await recorder.getDisplays();
  assert.ok(displays.length > 0, 'at least one display must be reported');
  for (const display of displays) {
    assert.equal(typeof display.id, 'number');
    assert.equal(typeof display.name, 'string');
    assert.ok(display.width > 0 && display.height > 0);
    assert.equal(display.resolution, `${display.width}x${display.height}`);
    assert.equal(typeof display.isPrimary, 'boolean');
  }
  const windows = await recorder.getWindows();
  assert.ok(windows.length >= 2, 'desktop and console windows must be reported');
  for (const window of windows) {
    assert.equal(typeof window.id, 'number');
    assert.equal(typeof window.name, 'string');
    assert.equal(typeof window.appName, 'string');
    assert.ok(window.width > 0 && window.height > 0);
  }
  assert.ok(Array.isArray(await recorder.getAudioDevices()));
  assert.ok(Array.isArray(await recorder.getCameraDevices()));
  assert.equal(typeof (await recorder.getCameraDevices())[0], 'undefined');
  assert.deepEqual(await recorder.getIOSCaptureDevices(), []);
  const rotation = recorder.getCameraRotation({ id: 'missing' });
  assert.equal(rotation.found, false);
  assert.equal(rotation.isContinuityCamera, false);
  assert.equal(rotation.angle, 0);
  assert.equal(rotation.rawAngle, undefined);
  assert.equal(recorder.startIOSDevicePreview('missing'), false);
  assert.equal(recorder.stopIOSDevicePreview(), false);
  assert.equal(recorder.getIOSDevicePreviewFrame(0), null);
  assert.deepEqual(recorder.checkPermissions ? await recorder.checkPermissions() : null, {
    screenRecording: true,
    accessibility: true,
    microphone: true,
  });
  assert.equal(recorder.prewarmScreenCapture(), true);
  assert.equal(backend.setMicFilters(''), false);
  assert.equal(backend.setMicFilters(JSON.stringify({ gate: true })), true);
  assert.equal(backend.setMicFilters('not json'), false);
  assert.equal(recorder.activateWindowOwnerApp(windows[0].id), true);
  assert.equal(recorder.activateWindowOwnerApp(-1), false);

  const initialCursor = recorder.getCursorPosition();
  assert.equal(typeof initialCursor.x, 'number');
  assert.equal(typeof initialCursor.y, 'number');
  assert.equal(typeof initialCursor.cursorType, 'string');
  assert.equal(typeof initialCursor.eventType, 'string');
  assert.equal(typeof initialCursor.seed, 'number');
  backend.__setCursor(displays[0].x + 40, displays[0].y + 30, 'move', 'pointer');
  const movedCursor = recorder.getCursorPosition();
  assert.equal(movedCursor.x, displays[0].x + 40);
  assert.equal(movedCursor.y, displays[0].y + 30);
  assert.equal(movedCursor.cursorType, 'pointer');
  assert.ok(movedCursor.seed > initialCursor.seed);

  const windowThumbnail = await recorder.getWindowThumbnail(windows[0].id, { maxWidth: 80, maxHeight: 60 });
  const windowPng = pngDimensions(windowThumbnail);
  assert.ok(windowPng.width > 0 && windowPng.width <= 80);
  assert.ok(windowPng.height > 0 && windowPng.height <= 60);
  await assert.rejects(
    () => recorder.getWindowThumbnail(999999, { maxWidth: 40, maxHeight: 40 }),
    /Failed to capture window thumbnail/,
  );
  const displayThumbnail = await recorder.getDisplayThumbnail(displays[0].id, { maxWidth: 96, maxHeight: 72 });
  const displayPng = pngDimensions(displayThumbnail);
  assert.ok(displayPng.width > 0 && displayPng.width <= 96);
  assert.ok(displayPng.height > 0 && displayPng.height <= 72);
  await assert.rejects(
    () => recorder.getDisplayThumbnail(999999, { maxWidth: 40, maxHeight: 40 }),
    /Display with ID 999999 not found/,
  );
  const windowsWithThumbnails = await recorder.getWindowsWithThumbnails({ maxWidth: 32, maxHeight: 24 });
  assert.ok(windowsWithThumbnails.every((entry) => typeof entry.thumbnail === 'string'));
  const displaysWithThumbnails = await recorder.getDisplaysWithThumbnails({ maxWidth: 32, maxHeight: 24 });
  assert.ok(displaysWithThumbnails.every((entry) => typeof entry.thumbnail === 'string'));

  // Window selector events, previews and screen selection.
  const selector = new MacRecorder.WindowSelector();
  const selectedPromise = waitForEvent(selector, 'windowSelected');
  assert.equal(await selector.startSelection(), true);
  assert.equal(selector.getStatus().isSelecting, true);
  assert.equal(selector.getStatus().nativeStatus.windowCount, windows.length);
  assert.equal(backend.__selectWindow(windows[1].id), true);
  const [selectedWindow] = await selectedPromise;
  assert.equal(selectedWindow.id, windows[1].id);
  assert.equal(selectedWindow.title, windows[1].name);
  assert.equal(selectedWindow.appName, windows[1].appName);
  assert.equal(selectedWindow.screenId, displays[0].id);
  assert.equal(selector.getSelectedWindow().id, windows[1].id);
  await assert.rejects(
    () => selector.bringWindowToFront(999999).then((value) => { if (!value) throw new Error('invalid window'); }),
    /invalid window/,
  );
  assert.equal(await selector.bringWindowToFront(windows[1].id), true);
  assert.doesNotThrow(() => selector.setBringToFrontEnabled(false));
  const secondSelect = waitForEvent(selector, 'windowSelected');
  const selectPromise = selector.selectWindow();
  await sleep(40);
  assert.equal(backend.__selectWindow({ x: windows[1].x + 2, y: windows[1].y + 2 }), true);
  assert.equal((await selectPromise).id, windows[1].id);
  await secondSelect;
  assert.equal(await selector.showRecordingPreview(windows[0]), true);
  assert.equal(await selector.hideRecordingPreview(), true);
  assert.equal(await selector.startScreenSelection(), true);
  assert.equal(await selector.stopScreenSelection(), true);
  assert.equal(selector.getSelectedScreen(), null);
  assert.equal(await selector.startScreenSelection(), true);
  assert.equal(backend.__selectScreen(displays[0].id), true);
  const selectedScreen = selector.getSelectedScreen();
  assert.equal(selectedScreen.id, displays[0].id);
  assert.equal(selectedScreen.resolution, displays[0].resolution);
  await selector.cleanup();

  const workDir = mkdtempSync(join(tmpdir(), 'node-mac-recorder-port-'));
  try {
    // Cursor, scroll and text-input capture write valid JSON timelines.
    const cursorFile = join(workDir, 'cursor.json');
    await recorder.startCursorCapture(cursorFile);
    assert.equal(recorder.getCursorCaptureStatus().isCapturing, true);
    await sleep(35);
    backend.__pushScrollEvent({ x: 120, y: 90, deltaY: -120, deltaX: 4, continuous: false, phase: 2, momentumPhase: 1 });
    backend.__pushTextInputEvent({ x: 130, y: 95, keys: 2, textTarget: true, caret: { x: 140, y: 96, width: 1, height: 14 }, field: { x: 100, y: 80, width: 200, height: 30 } });
    backend.__setCursor(displays[0].x + 70, displays[0].y + 50, 'move', 'text');
    await sleep(90);
    assert.equal(await recorder.stopCursorCapture(), true);
    const cursorEvents = JSON.parse(readFileSync(cursorFile, 'utf8'));
    assert.ok(Array.isArray(cursorEvents) && cursorEvents.length >= 3, 'cursor timeline must contain events');
    assert.ok(cursorEvents.some((entry) => entry.type === 'scroll' && entry.deltaY === -120));
    const textEvent = cursorEvents.find((entry) => entry.type === 'textinput');
    assert.ok(textEvent && textEvent.keys === 2);
    assert.equal(textEvent.caretX, 140);
    assert.equal(textEvent.inputFrame.width, 200);
    assert.ok(cursorEvents.some((entry) => entry.type === 'move' && entry.cursorType === 'text'));

    // Keyboard shortcut capture writes filtered JSON events.
    const keyboardFile = join(workDir, 'keyboard.json');
    const keyboardStarted = Date.now() - 5;
    assert.equal(await recorder.startKeyboardCapture(keyboardFile, { startTimestamp: keyboardStarted }), true);
    assert.equal(backend.__pressShortcut({
      key: 'S', chars: 's', keyCode: 1,
      modifiers: { meta: true, control: false, alt: false, shift: false, fn: false },
    }), true);
    await sleep(10);
    assert.equal(await recorder.stopKeyboardCapture(), true);
    const keyboardEvents = JSON.parse(readFileSync(keyboardFile, 'utf8'));
    assert.equal(keyboardEvents.length, 1);
    assert.equal(keyboardEvents[0].type, 'keydown');
    assert.equal(keyboardEvents[0].key, 'S');
    assert.equal(keyboardEvents[0].modifiers.meta, true);
    assert.ok(keyboardEvents[0].timestamp >= 0);

    // Full recording lifecycle with headless fixture output and companion files.
    const outputPath = join(workDir, 'screen.mov');
    const events = [];
    for (const eventName of [
      'started', 'recordingStarted', 'paused', 'resumed', 'stopped', 'completed',
      'cursorCaptureStarted', 'cursorCaptureStopped',
      'keyboardCaptureStarted', 'keyboardCaptureStopped',
      'cameraCaptureStarted', 'cameraCaptureStopped',
      'audioCaptureStarted', 'audioCaptureStopped', 'timeUpdate',
    ]) {
      recorder.on(eventName, (payload) => events.push({ name: eventName, payload }));
    }
    const completedPromise = waitForEvent(recorder, 'completed', 2500);
    const startedPath = await recorder.startRecording(outputPath, {
      frameRate: 30,
      quality: 'high',
      captureCamera: true,
      includeMicrophone: true,
    });
    assert.ok(startedPath.endsWith('.mov'));
    const status = recorder.getStatus();
    assert.equal(status.isRecording, true);
    assert.equal(status.isPaused, false);
    assert.equal(status.outputPath, startedPath);
    assert.equal(status.cameraCapturing, true);
    assert.equal(status.audioCapturing, true);
    assert.equal(typeof status.sessionTimestamp, 'number');
    assert.equal(typeof status.recordingTime, 'number');
    assert.equal(recorder.getAudioCaptureStatus().isCapturing, true);
    assert.equal(recorder.getCameraCaptureStatus().isCapturing, true);
    assert.ok(recorder.getCursorCaptureStatus().isCapturing);
    assert.equal(backend.getRecordingStatus(), true);
    assert.equal(backend.getRecordingLifecycleStatus().isRecording, true);
    assert.equal(backend.getCaptureFrameStats().targetFps, 30);
    assert.ok(backend.getVideoStartTimestamp() > 0);
    await sleep(50);
    const paused = await recorder.pauseRecording();
    assert.equal(paused.isPaused, true);
    assert.equal((await recorder.pauseRecording()).isPaused, true);
    await sleep(20);
    const resumed = await recorder.resumeRecording();
    assert.equal(resumed.isPaused, false);
    assert.equal((await recorder.resumeRecording()).isPaused, false);
    assert.equal(backend.pauseRecording(), true);
    assert.equal(backend.pauseRecording(), true);
    assert.equal(backend.resumeRecording(), true);
    assert.equal(backend.resumeRecording(), true);
    await sleep(50);
    const stopResult = await recorder.stopRecording();
    assert.equal(stopResult.code, 0);
    assert.equal(stopResult.outputPath, startedPath);
    assert.equal(stopResult.cameraOutputPath !== null, true);
    assert.equal(stopResult.audioOutputPath !== null, true);
    assert.equal(stopResult.interrupted, false);
    assert.equal(typeof stopResult.sessionTimestamp, 'number');
    for (const file of [stopResult.outputPath, stopResult.cameraOutputPath, stopResult.audioOutputPath]) {
      assert.ok(existsSync(file), `${file} must exist after stop`);
      const bytes = readFileSync(file);
      assert.equal(bytes.subarray(4, 8).toString('ascii'), 'ftyp', `${file} must be a QuickTime movie`);
      assert.equal(bytes.subarray(8, 12).toString('ascii'), 'qt  ');
      assert.ok(bytes.includes(Buffer.from('moov')), `${file} must contain a movie header`);
      assert.ok(bytes.includes(Buffer.from('mdat')), `${file} must contain media data`);
    }
    assert.equal(recorder.getStatus().isRecording, false);
    await completedPromise;
    const names = events.map((entry) => entry.name);
    for (const expected of [
      'started', 'recordingStarted', 'paused', 'resumed', 'stopped', 'completed',
      'cursorCaptureStarted', 'cursorCaptureStopped',
      'keyboardCaptureStarted', 'keyboardCaptureStopped',
      'cameraCaptureStarted', 'cameraCaptureStopped',
      'audioCaptureStarted', 'audioCaptureStopped',
    ]) {
      assert.ok(names.includes(expected), `missing recorder event ${expected}`);
    }
    const finalStats = recorder.getCaptureFrameStats();
    assert.ok(finalStats.appendedFrames >= 1);
    assert.equal(finalStats.droppedFrames, 0);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  // Electron-safe loader branch uses the same OpenHarmony backend.
  const ElectronSafeMacRecorder = requirePackage(`${upstream}/electron-safe-index.js`);
  const electronSafe = new ElectronSafeMacRecorder();
  assert.ok((await electronSafe.getDisplays()).length > 0);
  assert.ok((await electronSafe.getWindows()).length > 0);
  assert.deepEqual(await electronSafe.checkPermissions(), {
    screenRecording: true,
    accessibility: true,
    microphone: true,
    electronSafe: true,
  });

  // Multi-process worker loader branch uses the OpenHarmony backend too.
  const MultiProcessRecorder = requirePackage(`${upstream}/index-multiprocess.js`);
  const workerRecorder = new MultiProcessRecorder();
  try {
    for (let attempt = 0; attempt < 30 && !workerRecorder.ready; attempt += 1) await sleep(50);
    assert.equal(workerRecorder.ready, true, 'worker did not become ready');
    const workerDisplays = await workerRecorder.getDisplays();
    assert.ok(workerDisplays.length > 0);
    const workerWindows = await workerRecorder.getWindows();
    assert.ok(workerWindows.length >= 2);
    const workerStatus = await workerRecorder.getStatus();
    assert.equal(workerStatus.isRecording, false);
  } finally {
    workerRecorder.destroy();
  }

  // MultiWindowRecorder keeps upstream validation and shares the backend.
  const MultiWindowRecorder = requirePackage(`${upstream}/MultiWindowRecorder.js`);
  const multiWindow = new MultiWindowRecorder();
  assert.equal(multiWindow.getWindowCount(), 0);
  await assert.rejects(() => multiWindow.startRecording(tmpdir()), /No windows added/);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      backend: 'openharmony',
      mediaBridge: backend.getBackendInfo().mediaBridge,
      capabilities,
      displays: displays.length,
      windows: windows.length,
      pngThumbnails: true,
      windowSelection: true,
      screenSelection: true,
      cursorCapture: true,
      keyboardCapture: true,
      scrollTracking: true,
      textInputTracking: true,
      recordingLifecycle: true,
      companionFiles: true,
      electronSafeLoader: true,
      workerLoader: true,
      macAddonLoaded: false,
    },
    assets: [],
  };
}
