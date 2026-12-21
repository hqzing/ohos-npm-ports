import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = '@stoprocent/noble';
const portPackage = '@ohos-npm-ports/stoprocent-noble';
const vendorDir = 'native/bluetooth-hci-socket';
const addonRel = `${vendorDir}/prebuilds/openharmony-arm64/bluetooth_hci_socket.node`;

class MockBindings extends EventEmitter {
  constructor() {
    super();
    this.calls = [];
  }

  start() {
    this.calls.push(['start']);
  }

  stop() {
    this.calls.push(['stop']);
  }

  startScanning(serviceUuids, allowDuplicates) {
    this.calls.push(['startScanning', serviceUuids, allowDuplicates]);
    this.emit('scanStart', !allowDuplicates);
  }

  stopScanning() {
    this.calls.push(['stopScanning']);
    this.emit('scanStop');
  }

  addressToId(address) {
    return address.replaceAll(':', '').toLowerCase();
  }
}

function assertElfAarch64(file, label) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label} must be ELF`);
  assert.equal(header[4], 2, `${label} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${label} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${label} must target AArch64`);
}

function loadedSharedObjects() {
  return process.report.getReport().sharedObjects.map((file) => {
    try {
      return realpathSync(file).replaceAll('\\', '/');
    } catch {
      return file.replaceAll('\\', '/');
    }
  });
}

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));

  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, './index.js');
  assert.equal(pkg.types, './index.d.ts');

  const noble = requirePackage(upstream);
  assert.equal(typeof noble.on, 'function');
  assert.equal(typeof noble.startScanning, 'function');
  assert.equal(typeof noble.startScanningAsync, 'function');
  assert.equal(typeof noble.stopScanningAsync, 'function');
  assert.equal(typeof noble.withBindings, 'function');
  assert.equal(typeof noble.hciStatusMessage, 'function');
  assert.equal(noble.hciStatusMessage(0x3e), 'Connection Failed to be Established');
  assert.equal(noble.hciStatusMessage(0x01), 'Unknown HCI Command');
  assert.equal(noble.hciStatusMessage(0xff), 'Unknown HCI status (0xff)');
  assert.deepEqual(noble.DevicePairingKinds, {
    None: 0,
    ConfirmOnly: 0x00000008,
    DisplayPin: 0x00000010,
    ConfirmPinMatch: 0x00000020,
    ProvidePin: 0x00000040,
    ProvidePassword: 0x00000080,
    ConfirmPassword: 0x00000100,
  });
  assert.deepEqual(noble.DevicePairingProtectionLevel, {
    Default: 0,
    None: 1,
    Encryption: 2,
    EncryptionAndAuthentication: 3,
  });
  assert.throws(() => noble.withBindings('unknown'), /Unsupported binding type: unknown/);

  const explicitHci = noble.withBindings('hci');
  assert.equal(typeof explicitHci.startScanning, 'function');
  assert.equal(explicitHci._bindings.constructor.name, 'NobleBindings');

  const imported = await importPackage(upstream);
  const importedNoble = imported.default ?? imported;
  assert.equal(typeof importedNoble.withBindings, 'function');
  assert.equal(importedNoble.hciStatusMessage(0x3e), 'Connection Failed to be Established');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const Noble = projectRequire(join(packageRoot, 'lib', 'noble.js'));

  const bindings = new MockBindings();
  const mockNoble = new Noble(bindings);
  const states = [];
  const discoveries = [];
  mockNoble.on('stateChange', (state) => states.push(state));
  mockNoble.on('discover', (peripheral) => discoveries.push(peripheral));
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(bindings.calls[0], ['start'], 'Noble must start its bindings');
  bindings.emit('stateChange', 'poweredOn');
  assert.equal(mockNoble.state, 'poweredOn');
  assert.deepEqual(states, ['poweredOn']);
  await mockNoble.startScanningAsync(['180f'], false);
  assert.deepEqual(bindings.calls[1], ['startScanning', ['180f'], false]);
  bindings.emit(
    'discover',
    '001122334455',
    '00:11:22:33:44:55',
    'random',
    true,
    { localName: 'Noble Test', serviceUuids: ['180f'], serviceData: [] },
    -42,
    false,
  );
  assert.equal(discoveries.length, 1);
  assert.equal(discoveries[0].id, '001122334455');
  assert.equal(discoveries[0].address, '00:11:22:33:44:55');
  assert.equal(discoveries[0].advertisement.localName, 'Noble Test');
  assert.equal(discoveries[0].rssi, -42);
  await mockNoble.stopScanningAsync();
  assert.deepEqual(bindings.calls[2], ['stopScanning']);
  bindings.emit('stateChange', 'poweredOff');
  assert.equal(mockNoble.state, 'poweredOff');
  assert.deepEqual(states, ['poweredOn', 'poweredOff']);

  let openharmonyBindings = false;
  let nativeHciDriver = false;

  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts?.install, undefined, 'install-time compilation must be removed');
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      assert.equal(pkg.scripts?.[hook], undefined, `unexpected lifecycle hook ${hook}`);
    }
    assert.ok(Array.isArray(pkg.files), 'published files whitelist is missing');
    for (const entry of ['index.js', 'index.d.ts', 'lib', 'prebuilds', 'native', 'LICENSE', 'README.md']) {
      assert.ok(pkg.files.includes(entry), `missing published entry ${entry}`);
    }
    assert.equal(pkg.optionalDependencies?.['@stoprocent/bluetooth-hci-socket'], '^2.3.0');
    assert.equal(pkg.dependencies?.['node-gyp-build'], '^4.8.1');

    const resolveBindings = readFileSync(join(packageRoot, 'lib', 'resolve-bindings.js'), 'utf8');
    assert.ok(resolveBindings.includes("platform === 'openharmony'"), 'OpenHarmony must resolve to HCI bindings');
    const hciSource = readFileSync(join(packageRoot, 'lib', 'hci-socket', 'hci.js'), 'utf8');
    assert.ok(hciSource.includes("process.platform === 'openharmony'"), 'HCI loader must branch on OpenHarmony');
    assert.ok(hciSource.includes("require('../../native/bluetooth-hci-socket')"), 'HCI loader must use the bundled driver');
    const vendorIndex = readFileSync(join(packageRoot, vendorDir, 'index.js'), 'utf8');
    assert.ok(vendorIndex.includes("platform === 'openharmony'"), 'bundled driver must select native on OpenHarmony');
    assert.ok(readFileSync(join(packageRoot, vendorDir, 'LICENSE'), 'utf8').includes('MIT License'));

    assert.ok(mockNoble._bindings === bindings);
    assert.equal(noble._bindings.constructor.name, 'NobleBindings');
    assert.ok(Object.keys(projectRequire.cache).some((file) => file.endsWith('/lib/hci-socket/bindings.js')));
    assert.ok(Object.keys(projectRequire.cache).some((file) => file.endsWith('/native/bluetooth-hci-socket/index.js')));

    const addonPath = resolve(packageRoot, addonRel);
    const stat = lstatSync(addonPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'bundled HCI addon must be a regular file');
    assert.ok(stat.size > 0, 'bundled HCI addon is empty');
    assert.equal(stat.mode & 0o111, 0, 'bundled HCI addon must not be executable');
    assertElfAarch64(addonPath, 'bundled HCI addon');
    assert.ok(
      loadedSharedObjects().includes(realpathSync(addonPath).replaceAll('\\', '/')),
      'default OpenHarmony bindings did not load the bundled HCI addon',
    );
    assert.equal(noble._bindings.constructor.name, 'NobleBindings');
    openharmonyBindings = true;

    const driver = projectRequire(join(packageRoot, vendorDir));
    assert.equal(typeof driver.loadDriver, 'function');
    assert.equal(driver.loadDriver('default'), driver);
    const NativeSocket = driver.loadDriver('native');
    assert.equal(typeof NativeSocket, 'function');
    const socket = new NativeSocket();
    assert.equal(typeof socket.on, 'function');
    for (const method of ['bindRaw', 'bindUser', 'bindControl', 'isDevUp', 'getDeviceList', 'setFilter', 'start', 'stop', 'write', 'cleanup']) {
      assert.equal(typeof socket[method], 'function', `missing HCI socket method ${method}`);
    }
    const errors = [];
    socket.on('error', (error) => errors.push(error));
    let bound;
    try {
      bound = socket.bindRaw();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length > 0) {
      for (const error of errors) {
        assert.equal(typeof error.message, 'string');
        assert.ok(error.message.length > 0, 'HCI socket error must have a message');
      }
    } else {
      assert.ok(Number.isInteger(bound), 'successful bindRaw must return a device id');
      assert.ok(Array.isArray(socket.getDeviceList()), 'getDeviceList must return an array');
      assert.equal(typeof socket.isDevUp(), 'boolean');
    }
    let unsupportedError;
    try {
      const Unsupported = driver.loadDriver('unsupported');
      new Unsupported();
    } catch (error) {
      unsupportedError = error;
    }
    assert.match(unsupportedError?.message ?? '', /Unsupported platform/);
    nativeHciDriver = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: true,
      esm: true,
      bindings: true,
      discovery: true,
      openharmonyBindings,
      nativeHciDriver,
    },
    assets: [],
  };
}
