// @test-platforms: openharmony
// @test-platform-reason: Upstream ships desktop prebuilds and builds the Linux binding against X11/XTest; this port adds a source-built OpenHarmony arm64 binding backed by Input Kit, Display Manager, and PixelMap NDK APIs, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const upstream = '@jitsi/robotjs';
const portPackage = '@ohos-npm-ports/jitsi-robotjs';
const nativeBinary = join('prebuilds', 'openharmony-arm64', '@jitsi+robotjs.node');
const desktopPrebuilds = [
  'prebuilds/darwin-x64+arm64/@jitsi+robotjs.node',
  'prebuilds/linux-arm64/@jitsi+robotjs.node',
  'prebuilds/linux-x64/@jitsi+robotjs.node',
  'prebuilds/win32-arm64/@jitsi+robotjs.node',
  'prebuilds/win32-ia32/@jitsi+robotjs.node',
  'prebuilds/win32-x64/@jitsi+robotjs.node',
];
const expectedExports = [
  'dragMouse',
  'updateScreenMetrics',
  'moveMouse',
  'moveMouseSmooth',
  'getMousePos',
  'mouseClick',
  'mouseToggle',
  'scrollMouse',
  'setMouseDelay',
  'keyTap',
  'keyToggle',
  'unicodeTap',
  'typeString',
  'typeStringDelayed',
  'setKeyboardDelay',
  'getPixelColor',
  'getScreenSize',
  'captureScreen',
  'getColor',
  'getXDisplayName',
  'setXDisplayName',
];
const openHarmonySymbols = [
  'OH_Input_InjectKeyEvent',
  'OH_Input_InjectMouseEvent',
  'OH_Input_GetPointerLocation',
  'OH_NativeDisplayManager_GetDefaultDisplayWidth',
  'OH_NativeDisplayManager_CaptureScreenPixelmap',
  'OH_PixelmapNative_GetImageInfo',
  'OH_PixelmapNative_ReadPixels',
  'libohinput.so',
  'libnative_display_manager.so',
  'libpixelmap.so',
];
const shimsDir = join(dirname(fileURLToPath(import.meta.url)), 'test-shims');

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function compileShim(run, workDir, source, output) {
  run(
    'clang',
    ['-std=c11', '-shared', '-fPIC', '-O2', '-I', shimsDir, join(shimsDir, source), '-o', join(workDir, output)],
    { cwd: workDir, capture: true, timeout: 60000 },
  );
  assert.ok(existsSync(join(workDir, output)), `failed to build test shim ${output}`);
}

function runChild(run, projectDir, workDir, name, script, env, childIndex) {
  const scriptPath = join(workDir, `child-${name}.cjs`);
  const resultPath = join(workDir, `result-${name}.json`);
  const logPath = join(workDir, `log-${name}.txt`);
  writeFileSync(scriptPath, `${script}\n`);
  writeFileSync(logPath, '');
  const libraryPath = `${workDir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`;
  run(process.execPath, [scriptPath], {
    cwd: projectDir,
    capture: true,
    timeout: 60000,
    env: {
      ROBOTJS_PROJECT_DIR: projectDir,
      ROBOTJS_RESULT: resultPath,
      ROBOTJS_TEST_LOG: logPath,
      LD_LIBRARY_PATH: libraryPath,
      ...env,
    },
  });
  assert.ok(existsSync(resultPath), `child ${childIndex + 1} (${name}) did not write its result`);
  return {
    result: JSON.parse(readFileSync(resultPath, 'utf8')),
    log: readFileSync(logPath, 'utf8'),
  };
}

const mainChildScript = `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const api = createRequire(path.join(process.env.ROBOTJS_PROJECT_DIR, 'package.json'))('@jitsi/robotjs');
const logPath = process.env.ROBOTJS_TEST_LOG;

function colorFor(x, y) {
  return [(x * 17 + 1) & 255, (y * 29 + 2) & 255, ((x + y) * 13 + 3) & 255];
}
function hexFor(x, y) {
  const color = colorFor(x, y);
  return color.map((value) => value.toString(16).padStart(2, '0')).join('');
}
function assertBitmap(bitmap, originX, originY, width, height) {
  assert.equal(bitmap.width, width);
  assert.equal(bitmap.height, height);
  assert.equal(bitmap.byteWidth, width * 4);
  assert.equal(bitmap.bitsPerPixel, 32);
  assert.equal(bitmap.bytesPerPixel, 4);
  assert.equal(bitmap.image.length, width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      assert.equal(bitmap.colorAt(x, y), hexFor(originX + x, originY + y), 'pixel ' + x + ',' + y);
    }
  }
}

assert.deepEqual(api.getScreenSize(), { width: 4, height: 3 });
const full = api.screen.capture();
assertBitmap(full, 0, 0, 4, 3);
assert.equal(api.getPixelColor(0, 0), hexFor(0, 0));
assert.equal(api.getPixelColor(2, 1), hexFor(2, 1));
assert.equal(api.getPixelColor(3, 2), hexFor(3, 2));
assert.equal(api.getColor(full, 1, 2), hexFor(1, 2));
const cropped = api.screen.capture(1, 1, 2, 2);
assertBitmap(cropped, 1, 1, 2, 2);
assert.throws(() => full.colorAt(4, 0), /outside the bitmap/);
assert.throws(() => full.colorAt(0, -1), /outside the bitmap/);
assert.throws(() => full.colorAt('0', 0), /Invalid number/);
assert.throws(() => api.getPixelColor(4, 0), /outside the main screen/);
assert.throws(() => api.getPixelColor(-1, 0), /outside the main screen/);
assert.throws(() => api.screen.capture(3, 0, 2, 1), /Failed to capture screen/);
assert.throws(() => api.screen.capture(0, 0, 0, 1), /Failed to capture screen/);
const screenLog = fs.readFileSync(logPath, 'utf8');
assert.match(screenLog, /display id=7/);
assert.match(screenLog, /display width=4/);
assert.match(screenLog, /display capture=7 width=4 height=3 stride=19 format=4/);
assert.match(screenLog, /read-pixels width=4 height=3 stride=19 format=4/);

fs.writeFileSync(logPath, '');
const k = (action, code) => 'key action=' + action + ' keyCode=' + code;
const m = (action, button, x, y, axisType, axisValue) =>
  'mouse action=' + action + ' button=' + button + ' x=' + x + ' y=' + y +
  ' axisType=' + axisType + ' axisValue=' + axisValue;
api.setMouseDelay(0);
assert.equal(api.setMouseDelay(0), 1);
assert.deepEqual(api.getMousePos(), { x: 64, y: 37 });
assert.equal(api.moveMouse(120, 80), 1);
assert.deepEqual(api.getMousePos(), { x: 120, y: 80 });
assert.equal(api.mouseToggle('down', 'left'), 1);
assert.equal(api.mouseToggle('up', 'left'), 1);
assert.equal(api.mouseClick('middle'), 1);
assert.equal(api.dragMouse(200, 150, 'left'), 1);
assert.deepEqual(api.getMousePos(), { x: 200, y: 150 });
assert.equal(api.moveMouse(1, 1), 1);
assert.equal(api.moveMouseSmooth(2, 2, 3), 1);
assert.deepEqual(api.getMousePos(), { x: 2, y: 2 });
assert.equal(api.scrollMouse(0, 3), 1);
assert.equal(api.scrollMouse(-2, 0), 1);
assert.equal(api.scrollMouse(1, -2), 1);
assert.equal(api.mouseClick('right', true), 1);
assert.throws(() => api.moveMouse(0), /Invalid number/);
assert.throws(() => api.moveMouse(0, 1, 2, 3), /Invalid number/);
assert.throws(() => api.mouseClick('party'), /Invalid mouse/);
assert.throws(() => api.mouseToggle('side', 'left'), /Invalid mouse/);
assert.throws(() => api.scrollMouse(1), /Invalid number/);
const mouseLines = fs.readFileSync(logPath, 'utf8').trim().split('\\n')
  .filter((line) => line.startsWith('mouse '));
assert.deepEqual(mouseLines, [
  m(1, -1, 120, 80, -1, '0.00'),
  m(2, 0, 120, 80, -1, '0.00'),
  m(3, 0, 120, 80, -1, '0.00'),
  m(2, 1, 120, 80, -1, '0.00'),
  m(3, 1, 120, 80, -1, '0.00'),
  m(1, -1, 200, 150, -1, '0.00'),
  m(1, -1, 1, 1, -1, '0.00'),
  m(1, -1, 2, 2, -1, '0.00'),
  m(4, -1, 2, 2, 0, '3.00'),
  m(4, -1, 2, 2, 1, '-2.00'),
  m(4, -1, 2, 2, 0, '-2.00'),
  m(4, -1, 2, 2, 1, '1.00'),
  m(2, 2, 2, 2, -1, '0.00'),
  m(3, 2, 2, 2, -1, '0.00'),
  m(2, 2, 2, 2, -1, '0.00'),
  m(3, 2, 2, 2, -1, '0.00'),
]);

fs.writeFileSync(logPath, '');
assert.equal(api.setKeyboardDelay(0), 1);
const expectedKeys = [];
function expectTap(code) {
  expectedKeys.push(k(1, code), k(2, code));
}
function expectShifted(code) {
  expectedKeys.push(k(1, 2047), k(1, code), k(2, code), k(2, 2047));
}
function expectCtrlShifted(code) {
  expectedKeys.push(k(1, 2072), k(1, 2047), k(1, code), k(2, code), k(2, 2072), k(2, 2047));
}
assert.equal(api.keyTap('a'), 1);
expectTap(2017);
assert.equal(api.keyTap('A'), 1);
expectShifted(2017);
assert.equal(api.keyTap('!', 'control'), 1);
expectCtrlShifted(2001);
assert.equal(api.keyToggle('right', 'down', ['shift', 'control']), 1);
expectedKeys.push(k(1, 2072), k(1, 2047), k(1, 2015));
assert.equal(api.keyToggle('right', 'up', ['shift', 'control']), 1);
expectedKeys.push(k(2, 2015), k(2, 2072), k(2, 2047));
assert.equal(api.unicodeTap('r'.charCodeAt(0)), 1);
expectTap(2034);
assert.equal(api.typeString('Hi!'), 1);
expectShifted(2024);
expectTap(2025);
expectShifted(2001);
assert.equal(api.typeStringDelayed('a', 60000), 1);
expectTap(2017);
assert.equal(api.keyTap('enter'), 1);
expectTap(2054);
assert.equal(api.keyTap('numpad_9'), 1);
expectTap(2112);
assert.equal(api.keyTap('audio_vol_up'), 1);
expectTap(16);
assert.equal(api.keyTap('lights_mon_up'), 1);
expectTap(40);
assert.throws(() => api.keyTap('not-a-key'), /Invalid key code/);
assert.throws(() => api.keyTap('\\u03ac'), /Invalid key code/);
assert.throws(() => api.keyToggle('a', 'side'), /Invalid key state/);
assert.throws(() => api.keyToggle('a', 'down', 'badmodifier'), /Invalid key flag/);
assert.throws(() => api.unicodeTap(0), /Invalid character typed/);
assert.throws(() => api.unicodeTap(0x03ac), /Unsupported Unicode character on OpenHarmony/);
assert.throws(() => api.typeString('non-ascii-\\u00e9'), /Only ASCII strings are supported on OpenHarmony/);
assert.throws(() => api.typeStringDelayed('non-ascii-\\u00e9', 60), /Only ASCII strings are supported on OpenHarmony/);
assert.throws(() => api.typeString(), /Invalid number/);
const keyLines = fs.readFileSync(logPath, 'utf8').trim().split('\\n')
  .filter((line) => line.startsWith('key '));
assert.deepEqual(keyLines, expectedKeys);
assert.throws(() => api.getXDisplayName(), /only supported on Linux/);
assert.throws(() => api.setXDisplayName('x'), /only supported on Linux/);

fs.writeFileSync(process.env.ROBOTJS_RESULT, JSON.stringify({
  screen: true,
  mouse: true,
  keyboard: true,
  pixelFormats: true,
}));
`;

const formatChildScript = `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const api = createRequire(path.join(process.env.ROBOTJS_PROJECT_DIR, 'package.json'))('@jitsi/robotjs');
const format = process.env.ROBOTJS_TEST_PIXEL_FORMAT;
const width = Number(process.env.ROBOTJS_TEST_DISPLAY_WIDTH);
const height = Number(process.env.ROBOTJS_TEST_DISPLAY_HEIGHT);
function rgb(x, y) {
  return [(x * 17 + 1) & 255, (y * 29 + 2) & 255, ((x + y) * 13 + 3) & 255];
}
function quantize565(color) {
  const r5 = color[0] >> 3;
  const g6 = color[1] >> 2;
  const b5 = color[2] >> 3;
  return [Math.floor((r5 * 255 + 15) / 31), Math.floor((g6 * 255 + 31) / 63), Math.floor((b5 * 255 + 15) / 31)];
}
function expectedHex(x, y) {
  let color = rgb(x, y);
  if (format === 'rgb565') {
    color = quantize565(color);
  }
  return color.map((value) => value.toString(16).padStart(2, '0')).join('');
}
const bitmap = api.screen.capture();
assert.equal(bitmap.width, width);
assert.equal(bitmap.height, height);
for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    assert.equal(bitmap.colorAt(x, y), expectedHex(x, y), format + ' pixel ' + x + ',' + y);
  }
}
const log = fs.readFileSync(process.env.ROBOTJS_TEST_LOG, 'utf8');
const expectedFormat = format === 'rgba' ? 3 : (format === 'rgb888' ? 5 : 2);
assert.ok(log.includes('display capture=7 width=' + width + ' height=' + height), format + ' capture log');
assert.ok(log.includes('format=' + expectedFormat), format + ' pixel format log');
assert.ok(log.includes('read-pixels'), format + ' read pixels log');
fs.writeFileSync(process.env.ROBOTJS_RESULT, JSON.stringify({
  format,
  width,
  height,
  pixels: width * height,
}));
`;

const captureFailureChildScript = `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const api = createRequire(path.join(process.env.ROBOTJS_PROJECT_DIR, 'package.json'))('@jitsi/robotjs');
assert.deepEqual(api.getScreenSize(), { width: 4, height: 3 });
assert.throws(() => api.screen.capture(), /Failed to capture screen/);
assert.throws(() => api.getPixelColor(0, 0), /Failed to capture screen/);
const log = fs.readFileSync(process.env.ROBOTJS_TEST_LOG, 'utf8');
assert.ok(log.includes('display capture-failed 7'), 'capture failure must use the default display id');
fs.writeFileSync(process.env.ROBOTJS_RESULT, JSON.stringify({ size: true, captureError: true }));
`;

const pointerFallbackChildScript = `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const api = createRequire(path.join(process.env.ROBOTJS_PROJECT_DIR, 'package.json'))('@jitsi/robotjs');
assert.deepEqual(api.getMousePos(), { x: 0, y: 0 });
assert.equal(api.moveMouse(60, 70), 1);
assert.deepEqual(api.getMousePos(), { x: 60, y: 70 });
const log = fs.readFileSync(process.env.ROBOTJS_TEST_LOG, 'utf8');
assert.ok(log.includes('pointer failure'), 'pointer query failure must be exercised');
assert.ok(log.includes('mouse action=1 button=-1 x=60 y=70'), 'move must still reach Input Kit');
fs.writeFileSync(process.env.ROBOTJS_RESULT, JSON.stringify({ fallback: true }));
`;

export default function test({ projectDir, requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.typings, 'index.d.ts');

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string', 'runtime loader dependency is required');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined, 'build-only node-addon-api must be removed');
    assert.deepEqual(pkg.files, ['index.js', 'index.d.ts', 'README.md', 'LICENSE.md', 'prebuilds']);
    for (const removed of ['src', 'test', 'binding.gyp', 'node_modules']) {
      assert.equal(existsSync(join(packageRoot, removed)), false, `${removed} must not be published`);
    }
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    const binaryPath = join(packageRoot, nativeBinary);
    assertAarch64Elf(binaryPath);
    const binary = readFileSync(binaryPath);
    for (const symbol of openHarmonySymbols) {
      assert.ok(binary.includes(Buffer.from(symbol)), `OpenHarmony binding must contain ${symbol}`);
    }
    for (const symbol of ['XTestFakeKeyEvent', 'libX11.so', 'libXtst.so']) {
      assert.ok(!binary.includes(Buffer.from(symbol)), `OpenHarmony binding must not reference ${symbol}`);
    }
    for (const desktop of desktopPrebuilds) {
      const file = join(packageRoot, desktop);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${desktop} must remain a regular file`);
      assert.ok(stat.size > 0, `${desktop} must remain packaged`);
    }
  }

  const api = requirePackage(upstream);
  for (const name of expectedExports) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  assert.ok(api.screen && typeof api.screen === 'object', 'screen API must be exposed');
  assert.equal(typeof api.screen.capture, 'function', 'screen.capture must be a function');
  if (mode === 'overrides') {
    const binaryPath = resolve(packageRoot, nativeBinary);
    const loaded = process.report.getReport().sharedObjects.map((file) => {
      try { return realpathSync(file); } catch { return resolve(file); }
    });
    assert.ok(loaded.includes(realpathSync(binaryPath)), 'OpenHarmony loader did not select the packaged binding');
  }

  assert.equal(api.setMouseDelay(0), 1);
  assert.equal(api.setKeyboardDelay(0), 1);
  assert.equal(api.updateScreenMetrics(), 1);
  assert.equal(api.getColor({
    width: 2,
    height: 2,
    byteWidth: 8,
    bitsPerPixel: 32,
    bytesPerPixel: 4,
    image: Buffer.from([0x33, 0x66, 0x99, 0xff, 0xaa, 0xbb, 0xcc, 0xff]),
  }, 0, 0), '996633');
  assert.throws(() => api.getColor({
    width: 2,
    height: 2,
    byteWidth: 8,
    bitsPerPixel: 32,
    bytesPerPixel: 4,
    image: Buffer.from([0x33, 0x66, 0x99, 0xff, 0xaa, 0xbb, 0xcc, 0xff]),
  }, 2, 0), /outside the bitmap/);
  assert.throws(() => api.moveMouse(0), /Invalid number/);
  assert.throws(() => api.mouseClick('party'), /Invalid mouse/);
  assert.throws(() => api.keyTap('not-a-key'), /Invalid key code/);
  assert.throws(() => api.unicodeTap(0), /Invalid character typed/);
  assert.throws(() => api.unicodeTap(0x03ac), /Unsupported Unicode character on OpenHarmony/);
  assert.throws(() => api.typeString('non-ascii-\u00e9'), /Only ASCII strings are supported on OpenHarmony/);
  assert.throws(() => api.getXDisplayName(), /only supported on Linux/);
  assert.throws(() => api.setXDisplayName('x'), /only supported on Linux/);
  const size = api.getScreenSize();
  assert.equal(typeof size.width, 'number');
  assert.equal(typeof size.height, 'number');

  const workDir = mkdtempSync(join(tmpdir(), 'jitsi-robotjs-port-'));
  try {
    compileShim(run, workDir, 'libohinput.c', 'libohinput.so');
    compileShim(run, workDir, 'libnative_display_manager.c', 'libnative_display_manager.so');
    compileShim(run, workDir, 'libpixelmap.c', 'libpixelmap.so');

    const main = runChild(run, projectDir, workDir, 'main', mainChildScript, {}, 0);
    assert.deepEqual(main.result, {
      screen: true,
      mouse: true,
      keyboard: true,
      pixelFormats: true,
    });

    const formatResults = [];
    for (const [index, format] of ['rgba', 'rgb888', 'rgb565'].entries()) {
      const child = runChild(
        run,
        projectDir,
        workDir,
        `format-${format}`,
        formatChildScript,
        {
          ROBOTJS_TEST_PIXEL_FORMAT: format,
          ROBOTJS_TEST_DISPLAY_WIDTH: '3',
          ROBOTJS_TEST_DISPLAY_HEIGHT: '2',
        },
        index + 1,
      );
      assert.equal(child.result.format, format);
      assert.equal(child.result.width, 3);
      assert.equal(child.result.height, 2);
      assert.equal(child.result.pixels, 6);
      formatResults.push(child.result.format);
    }

    const captureFailure = runChild(
      run,
      projectDir,
      workDir,
      'capture-failure',
      captureFailureChildScript,
      { ROBOTJS_TEST_CAPTURE_FAIL: '1' },
      4,
    );
    assert.deepEqual(captureFailure.result, { size: true, captureError: true });

    const pointerFallback = runChild(
      run,
      projectDir,
      workDir,
      'pointer-fallback',
      pointerFallbackChildScript,
      { ROBOTJS_TEST_POINTER_FAIL: '1' },
      5,
    );
    assert.deepEqual(pointerFallback.result, { fallback: true });
    assert.match(pointerFallback.log, /mouse action=1 button=-1 x=60 y=70/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddon: true,
        loader: true,
        screenSize: true,
        screenCapture: true,
        pixelFormats: formatResults,
        captureError: true,
        mouse: true,
        keyboard: true,
        pointerFallback: true,
        asciiGuard: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
