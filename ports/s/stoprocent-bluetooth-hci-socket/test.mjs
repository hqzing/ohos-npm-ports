import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@stoprocent/bluetooth-hci-socket';
const portPackage = '@ohos-npm-ports/stoprocent-bluetooth-hci-socket';
const prebuildRelative = 'prebuilds/openharmony-arm64/@stoprocent+bluetooth-hci-socket.napi.node';

function assertOpenHarmonyAddon(packageDir) {
  const prebuild = join(packageDir, prebuildRelative);
  const stat = lstatSync(prebuild);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
  const header = readFileSync(prebuild).subarray(0, 20);
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
  assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
  assert.equal(existsSync(join(packageDir, 'build')), false,
    'OpenHarmony package must not contain local build outputs');
}

export default function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'),
      'main package must declare OpenHarmony in os');
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    assert.equal(typeof pkg.dependencies?.['node-addon-api'], 'string');
  }

  const BluetoothHciSocket = requirePackage(upstream);
  assert.equal(typeof BluetoothHciSocket, 'function');
  assert.equal(typeof BluetoothHciSocket.loadDriver, 'function');

  const defaultDriverNative = BluetoothHciSocket.name === 'BluetoothHciSocketWrapped';
  if (process.platform === 'openharmony') {
    assert.equal(defaultDriverNative, true, 'OpenHarmony must select the native HCI driver by default');
  }
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assertOpenHarmonyAddon(packageDir);
  }

  const nativePlatform = ['linux', 'android', 'openharmony'].includes(process.platform);
  let loadedNative = false;
  let errorShape = true;
  if (nativePlatform) {
    const NativeBluetoothHciSocket = BluetoothHciSocket.loadDriver('native');
    assert.equal(typeof NativeBluetoothHciSocket, 'function');
    const socket = new NativeBluetoothHciSocket();
    assert.equal(typeof socket.on, 'function');
    const errors = [];
    socket.on('error', (error) => errors.push(error));

    for (const method of [
      'bindRaw', 'bindUser', 'bindControl', 'isDevUp', 'getDeviceList',
      'setFilter', 'start', 'stop', 'write', 'reset', 'cleanup', 'emit', 'on',
    ]) {
      assert.equal(typeof socket[method], 'function', `missing native method: ${method}`);
    }

    const devices = socket.getDeviceList();
    assert.ok(Array.isArray(devices), 'getDeviceList must return an array');
    assert.equal(typeof socket.isDevUp(), 'boolean', 'isDevUp must return a boolean');
    socket.setFilter(Buffer.alloc(14));
    errorShape = errors.every((error) => (
      error instanceof Error &&
      typeof error.syscall === 'string' &&
      Number.isInteger(error.errno)
    ));
    assert.equal(errorShape, true, 'native errors must expose syscall and errno');

    const loadedAddon = Object.keys(projectRequire.cache)
      .map((file) => file.replaceAll('\\', '/'))
      .find((file) => file.endsWith('.node') && file.includes('bluetooth-hci-socket'));
    assert.ok(loadedAddon, 'native addon must be loaded by the package');
    loadedNative = true;
    if (process.platform === 'openharmony') {
      assert.ok(loadedAddon.endsWith(`/${prebuildRelative}`),
        `unexpected OpenHarmony addon path: ${loadedAddon}`);
      if (mode === 'overrides') {
        const sharedObjects = process.report.getReport().sharedObjects
          .map((file) => file.replaceAll('\\', '/'));
        assert.ok(sharedObjects.some((file) => file.endsWith(`/${prebuildRelative}`)),
          `packaged OpenHarmony addon was not loaded: ${sharedObjects.join(', ')}`);
      }
    }
  }

  const UartBluetoothHciSocket = BluetoothHciSocket.loadDriver('uart');
  assert.equal(typeof UartBluetoothHciSocket, 'function');
  const uart = new UartBluetoothHciSocket();
  assert.equal(typeof uart.getDeviceList, 'function');
  assert.equal(uart.isDevUp(), false);
  assert.throws(
    () => uart.bindUser(0, { uart: { port: 5, baudRate: 1000000 } }),
    /Invalid UART parameters/,
  );

  const UnsupportedBluetoothHciSocket = BluetoothHciSocket.loadDriver('unsupported');
  assert.equal(typeof UnsupportedBluetoothHciSocket, 'function');
  assert.throws(() => new UnsupportedBluetoothHciSocket(), /Unsupported platform/);

  return {
    result: {
      defaultDriverNative,
      nativeMethods: true,
      deviceListIsArray: true,
      deviceIsUpBoolean: true,
      errorShape,
      uartValidation: true,
      unsupportedRejected: true,
      loadedNative,
      openharmonyAddon: process.platform === 'openharmony' && mode === 'overrides',
    },
    assets: [],
  };
}
