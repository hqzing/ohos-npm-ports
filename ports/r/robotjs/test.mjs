// @test-platforms: openharmony
// @test-platform-reason: This port builds an OpenHarmony AArch64 addon with Input Kit and Window Manager display backends; desktop platforms keep upstream's unchanged prebuilds and are covered by generic installation checks.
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
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = 'robotjs';
const portPackage = '@ohos-npm-ports/robotjs';
const shimSource = fileURLToPath(new URL('./test-ohos-shims.c', import.meta.url));
const desktopPrebuilds = [
  'darwin-arm64/node.napi.node',
  'darwin-x64/node.napi.node',
  'linux-arm64/node.napi.glibc.node',
  'linux-x64/node.napi.glibc.node',
  'win32-arm64/node.napi.node',
  'win32-x64/node.napi.node',
];
const exportsList = [
  'captureScreen',
  'countColor',
  'countImage',
  'dragMouse',
  'findColor',
  'findColors',
  'findImage',
  'findImages',
  'getAccessibilityPermission',
  'getColor',
  'getDisplays',
  'getMousePos',
  'getPixelColor',
  'getScreenCapturePermission',
  'getScreenSize',
  'getXDisplayName',
  'keyTap',
  'keyToggle',
  'loadImage',
  'mouseClick',
  'mouseToggle',
  'moveMouse',
  'moveMouseSmooth',
  'requestAccessibilityPermission',
  'requestScreenCapturePermission',
  'saveImage',
  'scrollMouse',
  'setKeyboardDelay',
  'setMouseDelay',
  'setXDisplayName',
  'typeString',
  'typeStringDelayed',
  'unicodeTap',
  'updateScreenMetrics',
];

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

function writeBitmapTest(robot, root) {
  const pixels = Buffer.from([
    0, 0, 255, 255, 0, 255, 0, 255,
    255, 0, 0, 255, 255, 255, 255, 255,
  ]);
  const bitmap = new robot.Bitmap(2, 2, 8, 32, 4, pixels);
  assert.equal(bitmap.colorAt(0, 0), 'ff0000');
  assert.equal(bitmap.colorAt(1, 0), '00ff00');
  assert.equal(bitmap.colorAt(0, 1), '0000ff');
  assert.equal(bitmap.colorAt(1, 1), 'ffffff');
  assert.deepEqual(robot.findColor(bitmap, '00ff00'), { x: 1, y: 0 });
  assert.deepEqual(robot.findColors(bitmap, '#0000ff'), [{ x: 0, y: 1 }]);
  assert.equal(robot.countColor(bitmap, 'ffffff'), 1);
  const needle = new robot.Bitmap(1, 1, 4, 32, 4, Buffer.from([0, 255, 0, 255]));
  assert.deepEqual(robot.findImage(bitmap, needle), { x: 1, y: 0 });
  assert.deepEqual(robot.findImages(bitmap, needle), [{ x: 1, y: 0 }]);
  assert.equal(robot.countImage(bitmap, needle), 1);
  assert.deepEqual(bitmap.toScreenPoint({ x: 0, y: 0 }, { width: 2, height: 2 }), { x: 1, y: 1 });
  const file = join(root, 'bitmap.bmp');
  assert.equal(robot.image.save(bitmap, file), true);
  const loaded = robot.image.load(file);
  assert.equal(loaded.width, 2);
  assert.equal(loaded.height, 2);
  assert.equal(loaded.colorAt(0, 0), 'ff0000');
  assert.equal(loaded.colorAt(1, 1), 'ffffff');
  assert.equal(loaded.colorAt(1, 0), '00ff00');
  assert.equal(loaded.save(join(root, 'bitmap-copy.bmp')), true);
  assert.equal(robot.image.load(join(root, 'bitmap-copy.bmp')).colorAt(0, 1), '0000ff');
}

function writeChildScripts(directory) {
  const inputScript = join(directory, 'input.cjs');
  writeFileSync(inputScript, `
const assert = require('node:assert/strict');
const robot = require(process.env.ROBOTJS_PACKAGE_DIR);
assert.deepEqual(robot.getMousePos(), { x: 10, y: 20 });
robot.setMouseDelay(0);
robot.setKeyboardDelay(0);
robot.moveMouse(320, 240);
assert.deepEqual(robot.getMousePos(), { x: 320, y: 240 });
robot.mouseClick('left');
robot.mouseClick('right');
robot.mouseClick('middle');
robot.mouseToggle('down', 'left');
robot.mouseToggle('up', 'left');
robot.dragMouse(330, 250, 'left');
robot.scrollMouse(2, -1);
robot.keyTap('a');
robot.keyTap('A');
robot.keyTap('!');
robot.keyTap('enter');
robot.keyTap('a', 'control');
robot.keyToggle('shift', 'down');
robot.keyToggle('shift', 'up');
robot.unicodeTap(97);
robot.typeString('Hi!');
console.log('INPUT_OK');
`);

  const displayScript = join(directory, 'display.cjs');
  writeFileSync(displayScript, `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const robot = require(process.env.ROBOTJS_PACKAGE_DIR);
assert.deepEqual(robot.getScreenSize(), { width: 8, height: 4 });
const displays = robot.getDisplays();
assert.equal(displays.length, 2);
assert.deepEqual(displays[0], { id: 7, x: 0, y: 0, width: 8, height: 4, isMain: true });
assert.deepEqual(displays[1], { id: 9, x: 8, y: 0, width: 4, height: 4, isMain: false });
assert.equal(robot.getPixelColor(1, 1), '32465a');
const region = robot.screen.capture(1, 1, 2, 2);
assert.equal(region.width, 2);
assert.equal(region.height, 2);
assert.equal(region.screenX, 1);
assert.equal(region.screenY, 1);
assert.equal(region.colorAt(0, 0), '32465a');
assert.equal(region.colorAt(1, 0), '5a4678');
assert.equal(region.colorAt(0, 1), '327878');
assert.equal(region.colorAt(1, 1), '5a7896');
const full = robot.screen.capture();
assert.equal(full.width, 8);
assert.equal(full.height, 4);
assert.equal(full.colorAt(7, 3), '22aa4a');
const secondary = robot.screen.capture(8, 0, 4, 4);
assert.equal(secondary.width, 4);
assert.equal(secondary.height, 4);
assert.equal(secondary.screenX, 8);
assert.equal(secondary.colorAt(0, 0), '0a141e');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotjs-capture-'));
try {
  const file = path.join(tempDir, 'capture.bmp');
  assert.equal(full.save(file), true);
  const loaded = robot.image.load(file);
  assert.equal(loaded.width, 8);
  assert.equal(loaded.height, 4);
  assert.equal(loaded.colorAt(1, 1), '32465a');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
console.log('DISPLAY_OK');
`);

  const fallbackScript = join(directory, 'fallback.cjs');
  writeFileSync(fallbackScript, `
const assert = require('node:assert/strict');
const robot = require(process.env.ROBOTJS_PACKAGE_DIR);
assert.deepEqual(robot.getScreenSize(), { width: 0, height: 0 });
assert.throws(() => robot.getDisplays(), /Failed to enumerate active displays/);
assert.throws(() => robot.screen.capture(), /Requested capture rect/);
robot.setMouseDelay(0);
robot.setKeyboardDelay(0);
robot.moveMouse(5, 6);
assert.deepEqual(robot.getMousePos(), { x: 5, y: 6 });
robot.mouseClick('left');
robot.keyTap('a');
robot.scrollMouse(1, 1);
console.log('FALLBACK_OK');
`);
  return { inputScript, displayScript, fallbackScript };
}

const inputLogExpected = [
  'inject-mouse 1 -1 320 240 -1 0.00',
  'inject-mouse 2 0 320 240 -1 0.00',
  'inject-mouse 3 0 320 240 -1 0.00',
  'inject-mouse 2 2 320 240 -1 0.00',
  'inject-mouse 3 2 320 240 -1 0.00',
  'inject-mouse 2 1 320 240 -1 0.00',
  'inject-mouse 3 1 320 240 -1 0.00',
  'inject-mouse 2 0 320 240 -1 0.00',
  'inject-mouse 3 0 320 240 -1 0.00',
  'inject-mouse 1 -1 330 250 -1 0.00',
  'inject-mouse 4 -1 330 250 0 -1.00',
  'inject-mouse 4 -1 330 250 1 2.00',
  'inject-key 1 2017',
  'inject-key 2 2017',
  'inject-key 1 2047',
  'inject-key 1 2017',
  'inject-key 2 2017',
  'inject-key 2 2047',
  'inject-key 1 2047',
  'inject-key 1 2001',
  'inject-key 2 2001',
  'inject-key 2 2047',
  'inject-key 1 2054',
  'inject-key 2 2054',
  'inject-key 1 2072',
  'inject-key 1 2017',
  'inject-key 2 2017',
  'inject-key 2 2072',
  'inject-key 1 2047',
  'inject-key 2 2047',
  'inject-key 1 2017',
  'inject-key 2 2017',
  'inject-key 1 2047',
  'inject-key 1 2024',
  'inject-key 2 2024',
  'inject-key 2 2047',
  'inject-key 1 2025',
  'inject-key 2 2025',
  'inject-key 1 2047',
  'inject-key 1 2001',
  'inject-key 2 2001',
  'inject-key 2 2047',
];

export default function test({
  requirePackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.typings, 'index.d.ts');
  assert.equal(pkg.gypfile, true);
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.equal(pkg.dependencies?.['node-addon-api'], '^4.2.0');
  assert.equal(pkg.dependencies?.['node-gyp-build'], '^4.8.4');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/'), 'files must include prebuilds/');
  assert.ok(pkg.files.includes('binding.gyp'));
  assert.ok(pkg.files.includes('src/'));
  assert.ok(pkg.files.includes('index.js'));

  for (const relative of desktopPrebuilds) {
    const prebuild = join(packageDir, 'prebuilds', relative);
    assert.ok(existsSync(prebuild), `upstream desktop prebuild ${relative} must remain published`);
  }
  const addonPath = join(packageDir, 'prebuilds', 'openharmony-arm64', 'node.napi.node');
  assert.ok(existsSync(addonPath), `missing OpenHarmony addon: ${addonPath}`);
  const addonStat = lstatSync(addonPath);
  assert.ok(addonStat.isFile() && !addonStat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(addonStat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(addonStat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
  assertElfAarch64(addonPath);

  const robot = requirePackage(upstream);
  for (const name of exportsList) {
    assert.equal(typeof robot[name], 'function', `missing export ${name}`);
  }
  assert.equal(typeof robot.Bitmap, 'function');
  assert.equal(robot.Bitmap, robot.Image);
  assert.equal(typeof robot.screen.capture, 'function');
  assert.equal(typeof robot.image.load, 'function');
  assert.equal(typeof robot.image.save, 'function');
  assert.equal(typeof robot.hasPNGSupport, 'boolean');
  assert.equal(robot.hasPNGSupport, false);
  assert.equal(robot.image.supportsPNG, false);
  assert.equal(typeof robot.getScreenSize(), 'object');

  const sharedObjects = process.report.getReport().sharedObjects.map((file) => {
    try {
      return realpathSync(file);
    } catch {
      return resolve(file);
    }
  });
  assert.ok(
    sharedObjects.includes(realpathSync(addonPath)),
    `installed package did not load the OpenHarmony addon: ${sharedObjects.join(', ')}`,
  );

  const tempDir = mkdtempSync(join(tmpdir(), 'robotjs-ohos-test-'));
  try {
    writeBitmapTest(robot, tempDir);
    assert.throws(() => robot.keyTap('notakey'), /Invalid key code/);
    assert.throws(() => robot.image.load(join(tempDir, 'unsupported.gif')), /Unsupported image type/);
    if (mode !== 'overrides') {
      return {
        result: {
          name: pkg.name,
          version: pkg.version,
          nativeAddonLoaded: true,
          imageApis: true,
          bmpRoundTrip: true,
        },
        assets: [],
      };
    }

    for (const library of ['libohinput.so', 'libnative_display_manager.so', 'libpixelmap.so']) {
      run(
        'clang',
        ['-std=c99', '-shared', '-fPIC', '-pthread', shimSource, '-o', join(tempDir, library)],
        { cwd: tempDir, capture: true, timeout: 60000 },
      );
      assert.ok(existsSync(join(tempDir, library)), `test shim was not built: ${library}`);
    }

    const { inputScript, displayScript, fallbackScript } = writeChildScripts(tempDir);
    const libraryPath = `${tempDir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`;

    const inputLog = join(tempDir, 'input.log');
    const inputRun = run(process.execPath, [inputScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        LD_LIBRARY_PATH: libraryPath,
        ROBOTJS_PACKAGE_DIR: packageDir,
        TEST_ROBOTJS_SHIM_LOG: inputLog,
      },
    });
    assert.match(inputRun.stdout, /INPUT_OK/);
    assert.ok(existsSync(inputLog), 'input shim log was not written');
    assert.deepEqual(readFileSync(inputLog, 'utf8').trim().split('\n'), inputLogExpected);

    const captureFormats = [
      { name: 'RGBA_8888', format: 3, stride: 32, secondaryStride: 16 },
      { name: 'BGRA_8888', format: 4, stride: 32, secondaryStride: 16 },
      { name: 'RGB_888', format: 5, stride: 24, secondaryStride: 12 },
    ];
    for (const captureFormat of captureFormats) {
      const displayLog = join(tempDir, `display-${captureFormat.name}.log`);
      const displayRun = run(process.execPath, [displayScript], {
        cwd: projectDir,
        capture: true,
        timeout: 30000,
        env: {
          LD_LIBRARY_PATH: libraryPath,
          ROBOTJS_PACKAGE_DIR: packageDir,
          TEST_ROBOTJS_SHIM_LOG: displayLog,
          TEST_ROBOTJS_PIXEL_FORMAT: captureFormat.name,
        },
      });
      assert.match(displayRun.stdout, /DISPLAY_OK/);
      assert.deepEqual(readFileSync(displayLog, 'utf8').trim().split('\n'), [
        `capture 7 8 4 ${captureFormat.format}`,
        `read-pixels 8 4 ${captureFormat.stride} ${captureFormat.format}`,
        `capture 7 8 4 ${captureFormat.format}`,
        `read-pixels 8 4 ${captureFormat.stride} ${captureFormat.format}`,
        `capture 7 8 4 ${captureFormat.format}`,
        `read-pixels 8 4 ${captureFormat.stride} ${captureFormat.format}`,
        `capture 9 4 4 ${captureFormat.format}`,
        `read-pixels 4 4 ${captureFormat.secondaryStride} ${captureFormat.format}`,
      ]);
    }

    const fallbackLog = join(tempDir, 'fallback.log');
    const fallbackRun = run(process.execPath, [fallbackScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        LD_LIBRARY_PATH: undefined,
        ROBOTJS_PACKAGE_DIR: packageDir,
        TEST_ROBOTJS_SHIM_LOG: fallbackLog,
      },
    });
    assert.match(fallbackRun.stdout, /FALLBACK_OK/);
    assert.equal(existsSync(fallbackLog), false, 'fallback child must not load service shims');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddonLoaded: true,
        imageApis: true,
        bmpRoundTrip: true,
        inputInjection: true,
        displayEnumeration: true,
        screenCaptureFormats: captureFormats.length,
        gracefulFallback: true,
      },
      assets: [],
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
