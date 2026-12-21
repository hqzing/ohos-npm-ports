// @test-platforms: openharmony
// @test-platform-reason: This port adds an OpenHarmony Input Kit backend for process.platform=openharmony; desktop platforms keep upstream's unchanged prebuilds and are covered by generic installation checks.
import assert from 'node:assert/strict';
import {
  closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = 'uiohook-napi';
const portPackage = '@ohos-npm-ports/uiohook-napi';
const shimSource = fileURLToPath(new URL('./test-libohinput.c', import.meta.url));

function assertElfAarch64(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function writeChildScripts(directory) {
  const eventsScript = join(directory, 'events.cjs');
  writeFileSync(eventsScript, `
const assert = require('node:assert/strict');
const { writeFileSync } = require('node:fs');
const packageDir = process.env.UIOHOOK_PACKAGE_DIR;
const { uIOhook, UiohookKey, EventType, WheelDirection } = require(packageDir);

const specific = [];
const inputCount = { value: 0 };
uIOhook.on('input', () => { inputCount.value += 1; });
for (const channel of ['keydown', 'keyup', 'mousedown', 'mouseup', 'mousemove', 'click', 'wheel']) {
  uIOhook.on(channel, (event) => specific.push({ channel, event }));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  uIOhook.start();
  const deadline = Date.now() + 10000;
  while ((specific.length < 14 || inputCount.value < 14) && Date.now() < deadline) {
    await sleep(25);
  }
  await sleep(100);
  assert.equal(inputCount.value, 14, 'unexpected input event count: ' + inputCount.value);
  assert.equal(specific.length, 14, 'unexpected specific event count: ' + specific.length);

  const expected = [
    ['keydown', { type: EventType.EVENT_KEY_PRESSED, keycode: UiohookKey.Shift, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }],
    ['keydown', { type: EventType.EVENT_KEY_PRESSED, keycode: UiohookKey.A, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }],
    ['keyup', { type: EventType.EVENT_KEY_RELEASED, keycode: UiohookKey.A, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }],
    ['keyup', { type: EventType.EVENT_KEY_RELEASED, keycode: UiohookKey.Shift, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['mousemove', { type: EventType.EVENT_MOUSE_MOVED, x: 123, y: 456, button: 0, clicks: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['mousedown', { type: EventType.EVENT_MOUSE_PRESSED, x: 200, y: 300, button: 1, clicks: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['mousemove', { type: EventType.EVENT_MOUSE_MOVED, x: 210, y: 310, button: 0, clicks: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['mouseup', { type: EventType.EVENT_MOUSE_RELEASED, x: 210, y: 310, button: 1, clicks: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['mousemove', { type: EventType.EVENT_MOUSE_MOVED, x: 211, y: 311, button: 0, clicks: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['mousedown', { type: EventType.EVENT_MOUSE_PRESSED, x: 220, y: 320, button: 1, clicks: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['mouseup', { type: EventType.EVENT_MOUSE_RELEASED, x: 220, y: 320, button: 1, clicks: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['click', { type: EventType.EVENT_MOUSE_CLICKED, x: 220, y: 320, button: 1, clicks: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['wheel', { type: EventType.EVENT_MOUSE_WHEEL, x: 400, y: 500, clicks: 1, amount: 3, direction: WheelDirection.VERTICAL, rotation: -1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
    ['wheel', { type: EventType.EVENT_MOUSE_WHEEL, x: 10, y: 20, clicks: 1, amount: 3, direction: WheelDirection.HORIZONTAL, rotation: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }],
  ];
  for (let index = 0; index < expected.length; index += 1) {
    const [{ channel, event }, [expectedChannel, fields]] = [specific[index], expected[index]];
    assert.equal(channel, expectedChannel, 'event ' + index + ' channel');
    for (const [field, value] of Object.entries(fields)) {
      assert.equal(event[field], value, 'event ' + index + ' field ' + field + ': ' + String(event[field]));
    }
    assert.ok(typeof event.time === 'number' && event.time > 0, 'event ' + index + ' time');
  }

  uIOhook.keyTap(UiohookKey.A, [UiohookKey.Ctrl, UiohookKey.Shift]);
  uIOhook.keyToggle(UiohookKey.Enter, 'down');
  uIOhook.keyToggle(UiohookKey.Enter, 'up');
  uIOhook.keyTap(UiohookKey.ArrowUp);
  uIOhook.keyTap(UiohookKey.NumpadDecimal);
  uIOhook.stop();
  writeFileSync(process.env.UIOHOOK_TEST_RESULT, JSON.stringify({ events: specific.length, inputEvents: inputCount.value }));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`);

  const permissionScript = join(directory, 'permission.cjs');
  writeFileSync(permissionScript, `
const assert = require('node:assert/strict');
const { uIOhook } = require(process.env.UIOHOOK_PACKAGE_DIR);
assert.throws(
  () => uIOhook.start(),
  (error) => error && error.code === 'UIOHOOK_ERROR_OPENHARMONY_PERMISSION_DENIED',
  'start() must report denied OpenHarmony Input Kit permission',
);
console.log('PERMISSION_CHECK_OK');
`);
  return { eventsScript, permissionScript };
}

export default function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');
  assert.equal(pkg.gypfile, true);
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'));

  const addonPath = join(packageDir, 'prebuilds', 'openharmony-arm64', 'uiohook-napi.node');
  assert.ok(existsSync(addonPath), `missing OpenHarmony addon: ${addonPath}`);
  const stat = lstatSync(addonPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
  assertElfAarch64(addonPath);
  for (const desktop of [
    'darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-loong64', 'linux-x64', 'win32-arm64', 'win32-x64',
  ]) {
    assert.ok(
      existsSync(join(packageDir, 'prebuilds', desktop, 'uiohook-napi.node')),
      `upstream desktop prebuild ${desktop} must remain published`,
    );
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.uIOhook.on, 'function');
  assert.equal(typeof api.uIOhook.once, 'function');
  assert.equal(typeof api.uIOhook.start, 'function');
  assert.equal(typeof api.uIOhook.stop, 'function');
  assert.equal(typeof api.uIOhook.keyTap, 'function');
  assert.equal(typeof api.uIOhook.keyToggle, 'function');
  assert.equal(api.EventType.EVENT_KEY_PRESSED, 4);
  assert.equal(api.EventType.EVENT_KEY_RELEASED, 5);
  assert.equal(api.EventType.EVENT_MOUSE_CLICKED, 6);
  assert.equal(api.EventType.EVENT_MOUSE_PRESSED, 7);
  assert.equal(api.EventType.EVENT_MOUSE_RELEASED, 8);
  assert.equal(api.EventType.EVENT_MOUSE_MOVED, 9);
  assert.equal(api.EventType.EVENT_MOUSE_WHEEL, 11);
  assert.equal(api.WheelDirection.VERTICAL, 3);
  assert.equal(api.WheelDirection.HORIZONTAL, 4);
  assert.equal(api.UiohookKey.Backspace, 0x000E);
  assert.equal(api.UiohookKey.Enter, 0x001C);
  assert.equal(api.UiohookKey.Escape, 0x0001);
  assert.equal(api.UiohookKey.A, 0x001E);
  assert.equal(api.UiohookKey.Z, 0x002C);
  assert.equal(api.UiohookKey.Shift, 0x002A);
  assert.equal(api.UiohookKey.Ctrl, 0x001D);
  assert.equal(api.UiohookKey.ArrowUp, 0xE048);
  assert.equal(api.UiohookKey.NumpadDecimal, 0x0053);

  const sharedObjects = process.report.getReport().sharedObjects.map((file) => {
    try { return realpathSync(file); } catch { return resolve(file); }
  });
  assert.ok(
    sharedObjects.includes(realpathSync(addonPath)),
    `installed package did not load the OpenHarmony addon: ${sharedObjects.join(', ')}`,
  );
  const addon = requirePackage(addonPath);
  for (const name of ['start', 'stop', 'keyTap']) {
    assert.equal(typeof addon[name], 'function', `missing native export ${name}`);
    assert.match(Function.prototype.toString.call(addon[name]), /\[native code\]/);
  }

  if (mode !== 'overrides') {
    return { result: { name: pkg.name, version: pkg.version, nativeAddonLoaded: true }, assets: [] };
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'uiohook-ohos-test-'));
  try {
    const shimLibrary = join(tempDir, 'libohinput.so');
    const compile = run(
      'clang',
      ['-std=c99', '-shared', '-fPIC', '-pthread', shimSource, '-o', shimLibrary],
      { cwd: tempDir, capture: true, timeout: 60000 },
    );
    assert.equal(compile.code, 0);
    assert.ok(existsSync(shimLibrary), 'test Input Kit shim was not built');

    const { eventsScript, permissionScript } = writeChildScripts(tempDir);
    const libraryPath = `${tempDir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`;
    const logPath = join(tempDir, 'shim.log');
    const resultPath = join(tempDir, 'result.json');
    run(process.execPath, [eventsScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        LD_LIBRARY_PATH: libraryPath,
        UIOHOOK_PACKAGE_DIR: packageDir,
        UIOHOOK_TEST_SHIM_LOG: logPath,
        UIOHOOK_TEST_SHIM_FAIL: undefined,
        UIOHOOK_TEST_RESULT: resultPath,
      },
    });
    assert.ok(existsSync(resultPath), 'event integration test did not complete');
    const result = JSON.parse(readFileSync(resultPath, 'utf8'));
    assert.equal(result.events, 14);
    assert.equal(result.inputEvents, 14);

    const logLines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.deepEqual(logLines, [
      'add-key',
      'add-mouse',
      'add-axis',
      'inject-key 1 2072',
      'inject-key 1 2047',
      'inject-key 1 2017',
      'inject-key 2 2017',
      'inject-key 2 2047',
      'inject-key 2 2072',
      'inject-key 1 2054',
      'inject-key 2 2054',
      'inject-key 1 2012',
      'inject-key 2 2012',
      'inject-key 1 2117',
      'inject-key 2 2117',
      'remove-key',
      'remove-mouse',
      'remove-axis',
    ]);

    const permissionLog = join(tempDir, 'permission.log');
    const permission = run(process.execPath, [permissionScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        LD_LIBRARY_PATH: libraryPath,
        UIOHOOK_PACKAGE_DIR: packageDir,
        UIOHOOK_TEST_SHIM_LOG: permissionLog,
        UIOHOOK_TEST_SHIM_FAIL: 'permission',
      },
    });
    assert.match(permission.stdout, /PERMISSION_CHECK_OK/);
    assert.deepEqual(readFileSync(permissionLog, 'utf8').trim().split('\n'), ['add-key-denied']);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddonLoaded: true,
        keyEvents: 4,
        mouseEvents: 8,
        wheelEvents: 2,
        keyInjection: true,
        permissionError: true,
      },
      assets: [],
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
