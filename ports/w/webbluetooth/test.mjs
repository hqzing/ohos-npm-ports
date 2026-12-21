import assert from 'node:assert/strict';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'webbluetooth';
const portPackage = '@ohos-npm-ports/webbluetooth';
const slotPackage = '@ohos-npm-ports/webbluetooth-openharmony-arm64';
const upstreamSlot = '@webbluetooth/webbluetooth-openharmony-arm64';
const nativeBinary = 'webbluetooth.openharmony-arm64.node';

function assertAarch64SharedObject(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(16), 3, 'binding must be a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  const bytes = readFileSync(file);
  for (const marker of [
    'napi_register_module_v1',
    'OH_Bluetooth_GetBluetoothSwitchState',
    'libbluetooth_ndk.so',
  ]) {
    assert.ok(bytes.includes(Buffer.from(marker)), `binding must contain ${marker}`);
  }
}

function createMockNativeBinding() {
  const deviceInformationUuid = '0000180a-0000-1000-8000-00805f9b34fb';
  const batteryServiceUuid = '0000180f-0000-1000-8000-00805f9b34fb';
  const modelNumberUuid = '00002a24-0000-1000-8000-00805f9b34fb';
  const ledTextUuid = 'e95d93ee-251d-470a-a062-fa1922dfa9a8';
  const descriptorUuid = '00002902-0000-1000-8000-00805f9b34fb';
  const batteryLevelUuid = '00002a19-0000-1000-8000-00805f9b34fb';

  class MockDescriptor {
    constructor() {
      this.uuid = descriptorUuid;
      this.value = new Uint8Array([0, 0]);
      this.writes = [];
    }
    nativeReadValue() {
      return Promise.resolve(Uint8Array.from(this.value));
    }
    nativeWriteValue(value) {
      this.value = Uint8Array.from(value);
      this.writes.push(Array.from(value));
      return Promise.resolve();
    }
  }

  class MockCharacteristic {
    constructor(uuid, properties, defaultValue) {
      this.uuid = uuid;
      this.broadcast = false;
      this.read = Boolean(properties.read);
      this.writeWithoutResponse = Boolean(properties.writeWithoutResponse);
      this.write = Boolean(properties.write);
      this.notify = Boolean(properties.notify);
      this.indicate = false;
      this.authenticatedSignedWrites = false;
      this.reliableWrite = false;
      this.writableAuxiliaries = false;
      this.defaultValue = defaultValue;
      this.writes = [];
      this.descriptors = [];
      this.listener = null;
    }
    getDescriptors() {
      return Promise.resolve(this.descriptors);
    }
    nativeReadValue() {
      return Promise.resolve(Uint8Array.from(this.defaultValue));
    }
    nativeWriteValueWithResponse(value) {
      this.writes.push({ type: 'response', bytes: Array.from(value) });
      return Promise.resolve();
    }
    nativeWriteValueWithoutResponse(value) {
      this.writes.push({ type: 'withoutResponse', bytes: Array.from(value) });
      return Promise.resolve();
    }
    nativeStartNotifications(callback) {
      this.listener = callback;
      return Promise.resolve();
    }
    nativeStopNotifications() {
      this.listener = null;
      return Promise.resolve();
    }
  }

  class MockService {
    constructor(uuid, characteristics) {
      this.uuid = uuid;
      this.isPrimary = true;
      this.characteristics = characteristics;
    }
    getCharacteristics() {
      return Promise.resolve(this.characteristics);
    }
    getIncludedService() {
      return Promise.reject(new Error('getIncludedService error: method not implemented'));
    }
    getIncludedServices() {
      return Promise.resolve([]);
    }
  }

  class MockGattServer {
    constructor() {
      this.connected = false;
      this.nativeDisconnectCalls = 0;
      const modelNumber = new MockCharacteristic(modelNumberUuid, { read: true }, [0x48, 0x65, 0x6c, 0x6c, 0x6f]);
      const ledText = new MockCharacteristic(
        ledTextUuid,
        { write: true, writeWithoutResponse: true, notify: true },
        [],
      );
      const descriptor = new MockDescriptor();
      ledText.descriptors.push(descriptor);
      const batteryLevel = new MockCharacteristic(batteryLevelUuid, { read: true, notify: true }, [85]);
      const deviceInformation = new MockService(deviceInformationUuid, [modelNumber, ledText]);
      const batteryService = new MockService(batteryServiceUuid, [batteryLevel]);
      this.services = [deviceInformation, batteryService];
      this.descriptor = descriptor;
      this.modelNumber = modelNumber;
      this.ledText = ledText;
    }
    nativeConnect() {
      this.connected = true;
      return Promise.resolve();
    }
    nativeDisconnect() {
      this.connected = false;
      this.nativeDisconnectCalls += 1;
      return Promise.resolve();
    }
    nativeGetPrimaryServices() {
      return Promise.resolve(this.services);
    }
  }

  class MockDevice {
    constructor() {
      this.id = 'AA:BB:CC:DD:EE:FF';
      this.name = 'BBC micro:bit [mock]';
      this.watchingAdvertisements = false;
      this.serviceUuids = [deviceInformationUuid, batteryServiceUuid];
      this.forgetCalls = 0;
      this.gattServer = null;
    }
    gatt() {
      if (!this.gattServer) this.gattServer = new MockGattServer();
      return this.gattServer;
    }
    nativeForget() {
      this.forgetCalls += 1;
      return Promise.resolve();
    }
    watchAdvertisements() {
      return Promise.reject(new Error('watchAdvertisements error: method not implemented'));
    }
    unwatchAdvertisements() {
      return Promise.reject(new Error('unwatchAdvertisements error: method not implemented'));
    }
  }

  class MockAdapterEmitter {
    constructor() {
      this.startScanCalls = 0;
      this.stopScanCalls = 0;
    }
    startScan(adapterIndex, callback) {
      this.startScanCalls += 1;
      this.adapterIndex = adapterIndex;
      this.callback = callback;
      queueMicrotask(() => {
        if (this.callback === callback) callback(new MockDevice());
      });
      return Promise.resolve();
    }
    stopScan() {
      this.stopScanCalls += 1;
      return Promise.resolve();
    }
    addConnect() {
      return Promise.resolve();
    }
    removeConnect() {
      return Promise.resolve();
    }
    addDisconnect() {
      return Promise.resolve();
    }
    removeDisconnect() {
      return Promise.resolve();
    }
    addServicesModified() {
      return Promise.resolve();
    }
    removeServicesModified() {
      return Promise.resolve();
    }
  }

  const binding = {
    AdapterEmitter: MockAdapterEmitter,
    BluetoothDevice: MockDevice,
    BluetoothRemoteGattCharacteristic: MockCharacteristic,
    BluetoothRemoteGATTCharacteristic: MockCharacteristic,
    BluetoothRemoteGattDescriptor: MockDescriptor,
    BluetoothRemoteGATTDescriptor: MockDescriptor,
    BluetoothRemoteGattServer: MockGattServer,
    BluetoothRemoteGATTServer: MockGattServer,
    BluetoothRemoteGattService: MockService,
    BluetoothRemoteGATTService: MockService,
    getAdapters: () => Promise.resolve([{ index: 0, address: 'mock-adapter', active: true }]),
    getAvailability: () => Promise.resolve(true),
    nativeGetDevices: () => Promise.resolve([new MockDevice()]),
  };
  return binding;
}

function runNativeProbe(projectDir, run) {
  const script = `
const assert = require('node:assert/strict');
const path = require('node:path');
(async () => {
  const api = require('webbluetooth');
  for (const [name, type] of [
    ['Bluetooth', 'function'],
    ['bluetooth', 'object'],
    ['webbluetooth', 'object'],
    ['getAdapters', 'function'],
    ['BluetoothUUID', 'object'],
  ]) {
    assert.equal(typeof api[name], type, 'missing public export ' + name);
  }
  const availability = await api.bluetooth.getAvailability();
  assert.equal(typeof availability, 'boolean', 'getAvailability must resolve to a boolean');
  let adapters = null;
  try {
    adapters = await api.getAdapters();
  } catch (error) {
    assert.match(error.message, /getAdapters error|adapter error/);
  }
  if (adapters !== null) {
    assert.ok(Array.isArray(adapters), 'getAdapters must resolve to an array');
    for (const adapter of adapters) {
      assert.equal(typeof adapter.index, 'number');
      assert.equal(typeof adapter.address, 'string');
      assert.equal(typeof adapter.active, 'boolean');
    }
  }
  const loadedBindings = Object.keys(require.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => path.resolve(file));
  assert.ok(loadedBindings.length > 0, 'webbluetooth native binding was not loaded');
  const native = require(loadedBindings[0]);
  for (const name of [
    'AdapterEmitter',
    'BluetoothDevice',
    'BluetoothRemoteGattCharacteristic',
    'BluetoothRemoteGattDescriptor',
    'BluetoothRemoteGattServer',
    'BluetoothRemoteGattService',
    'getAdapters',
    'getAvailability',
    'nativeGetDevices',
  ]) {
    assert.equal(typeof native[name], 'function', 'missing native export ' + name);
  }
  const emitter = new native.AdapterEmitter();
  for (const method of [
    'startScan', 'stopScan', 'addConnect', 'removeConnect',
    'addDisconnect', 'removeDisconnect', 'addServicesModified', 'removeServicesModified',
  ]) {
    assert.equal(typeof emitter[method], 'function', 'missing AdapterEmitter.' + method);
  }
  const nativeBinding = loadedBindings
    .map((file) => path.basename(file))
    .find((file) => /^webbluetooth\\..+\\.node$/.test(file)) || '';
  process.stdout.write(JSON.stringify({
    availabilityIsBoolean: true,
    adaptersCallable: true,
    loadedBindings: loadedBindings.map((file) => path.basename(file)),
    nativeBinding,
  }));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;
  const result = run(process.execPath, ['-e', script], {
    cwd: projectDir,
    capture: true,
    timeout: 30000,
  });
  return JSON.parse(result.stdout.trim());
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
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.browser, 'dist/browser.js');
  assert.ok(pkg.dependencies?.['@types/web-bluetooth']);

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be declared');
    for (const entry of ['dist', 'index.d.ts', 'index.js']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    for (const system of ['linux', 'darwin', 'win32', 'openharmony']) {
      assert.ok(Array.isArray(pkg.os) && pkg.os.includes(system), `package os must include ${system}`);
    }
    const optional = pkg.optionalDependencies ?? {};
    for (const [name, range] of Object.entries(optional)) {
      if (name === upstreamSlot) {
        assert.equal(range, `npm:${slotPackage}@${expectedVersion}`, 'OpenHarmony binding alias must track the port version');
      } else {
        assert.ok(name.startsWith('@webbluetooth/webbluetooth-'), `unexpected optional dependency ${name}`);
        assert.equal(range, version, `${name} must stay at upstream ${version}`);
      }
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the OpenHarmony binding');
    assert.ok(loader.includes(upstreamSlot), 'loader must keep the OpenHarmony package fallback');
    if (process.platform === 'openharmony') {
      const slotManifestPath = resolvePackage(`${upstreamSlot}/package.json`);
      const slotRoot = dirname(slotManifestPath);
      const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotManifest.name, slotPackage);
      assert.equal(slotManifest.version, expectedVersion);
      assert.equal(slotManifest.main, nativeBinary);
      assert.deepEqual(slotManifest.os, ['openharmony']);
      assert.deepEqual(slotManifest.cpu, ['arm64']);
      assert.ok(slotManifest.files.includes(nativeBinary));
      assertAarch64SharedObject(join(slotRoot, nativeBinary));
    }
  }

  const nativeProbe = runNativeProbe(projectDir, run);
  assert.equal(nativeProbe.availabilityIsBoolean, true);
  assert.equal(nativeProbe.adaptersCallable, true);
  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.ok(
      nativeProbe.loadedBindings.includes(nativeBinary),
      `OpenHarmony binding was not loaded: ${nativeProbe.loadedBindings.join(', ')}`,
    );
    assert.equal(nativeProbe.nativeBinding, nativeBinary);
  } else {
    assert.ok(nativeProbe.nativeBinding.length > 0, 'native binding file name was not detected');
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const mock = createMockNativeBinding();
  const originalLoad = Module._load;
  let mockLoaded = false;
  let api;
  let notificationEvents = 0;
  try {
    Module._load = function (request, parent, isMain) {
      if (parent && parent.filename === join(packageRoot, 'index.js')) {
        if (request.endsWith('.node') || request.startsWith('@webbluetooth/webbluetooth-')) {
          mockLoaded = true;
          return mock;
        }
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    for (const key of Object.keys(projectRequire.cache)) {
      if (key.startsWith(packageRoot + sep)) delete projectRequire.cache[key];
    }
    api = requirePackage(upstream);
    assert.equal(mockLoaded, true, 'test mock did not intercept the native binding loader');
    assert.equal(typeof api.Bluetooth, 'function');
    assert.equal(typeof api.getAdapters, 'function');
    assert.equal(typeof api.bluetooth, 'object');
    assert.equal(api.bluetooth instanceof api.Bluetooth, true);
    assert.equal(api.webbluetooth, api.bluetooth);
    assert.equal(typeof api.bluetooth.getAvailability, 'function');
    assert.equal(typeof api.bluetooth.requestDevice, 'function');
    assert.equal(typeof api.bluetooth.getDevices, 'function');
    assert.equal(typeof api.bluetooth.loadDevices, 'function');
    assert.equal(typeof api.bluetooth.cancelRequest, 'function');
    assert.equal(typeof api.bluetooth.requestLEScan, 'function');
    assert.equal(await api.bluetooth.getAvailability(), true);
    assert.deepEqual(await api.getAdapters(), [{ index: 0, address: 'mock-adapter', active: true }]);

    const uuid = api.BluetoothUUID;
    assert.equal(uuid.getService('cycling_power'), '00001818-0000-1000-8000-00805f9b34fb');
    assert.equal(uuid.getService('heart_rate'), '0000180d-0000-1000-8000-00805f9b34fb');
    assert.equal(uuid.getService(0x180d), '0000180d-0000-1000-8000-00805f9b34fb');
    assert.equal(
      uuid.getCharacteristic('ieee_11073-20601_regulatory_certification_data_list'),
      '00002a2a-0000-1000-8000-00805f9b34fb',
    );
    assert.equal(uuid.getCharacteristic('battery_level'), '00002a19-0000-1000-8000-00805f9b34fb');
    assert.equal(
      uuid.getDescriptor('gatt.characteristic_presentation_format'),
      '00002904-0000-1000-8000-00805f9b34fb',
    );
    assert.equal(uuid.canonicalUUID(0x2a2b), '00002a2b-0000-1000-8000-00805f9b34fb');
    assert.equal(
      uuid.canonicalUUID('0000180d00001000800000805f9b34fb'),
      '0000180d-0000-1000-8000-00805f9b34fb',
    );

    assert.throws(() => api.bluetooth.requestDevice(), /no filters specified/);
    assert.throws(() => api.bluetooth.requestDevice({ filters: [{}] }), /empty filter specified/);
    assert.throws(() => api.bluetooth.requestDevice({ filters: [{ namePrefix: '' }] }), /empty namePrefix/);
    assert.throws(() => api.bluetooth.requestDevice({}), /specify filters or acceptAllDevices/);
    assert.throws(() => api.bluetooth.requestLEScan(), /method not implemented/);

    const custom = new api.Bluetooth({ scanTime: 5, allowAllDevices: true, adapterIndex: 0 });
    const device = await custom.requestDevice({
      filters: [{ namePrefix: 'BBC micro:bit', services: ['device_information'] }],
      optionalServices: ['battery_service'],
    });
    assert.equal(device.id, 'AA:BB:CC:DD:EE:FF');
    assert.equal(device.name, 'BBC micro:bit [mock]');
    assert.ok(device.serviceUuids.includes('0000180a-0000-1000-8000-00805f9b34fb'));
    assert.equal(typeof device.forget, 'function');
    assert.equal(typeof device.watchAdvertisements, 'function');
    await assert.rejects(() => device.watchAdvertisements(), /method not implemented/);
    await assert.rejects(() => device.unwatchAdvertisements(), /method not implemented/);

    const listed = await custom.getDevices();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, device.id);
    assert.equal((await custom.loadDevices()).length, 1);

    assert.equal(device.gatt.connected, false);
    const disconnectEvents = [];
    device.addEventListener('gattserverdisconnected', (event) => {
      disconnectEvents.push(event.target === device);
    });
    const gatt = await device.gatt.connect();
    assert.equal(gatt, device.gatt);
    assert.equal(gatt.connected, true);
    assert.equal(await device.gatt.connect(), device.gatt);
    const services = await gatt.getPrimaryServices();
    assert.deepEqual(services.map((service) => service.uuid), [
      '0000180a-0000-1000-8000-00805f9b34fb',
      '0000180f-0000-1000-8000-00805f9b34fb',
    ]);
    assert.equal(services[0].isPrimary, true);
    assert.equal(services[0].device, device);
    const deviceInformation = await gatt.getPrimaryService('device_information');
    const batteryService = await gatt.getPrimaryService('battery_service');
    assert.equal(batteryService.uuid, '0000180f-0000-1000-8000-00805f9b34fb');
    await assert.rejects(() => gatt.getPrimaryServices('heart_rate'), /service not found/);
    await assert.rejects(() => gatt.getPrimaryService('heart_rate'), /service not found/);
    await assert.rejects(() => gatt.getPrimaryService(''), /no service specified/);

    const characteristics = await deviceInformation.getCharacteristics();
    assert.equal(characteristics.length, 2);
    const modelNumber = await deviceInformation.getCharacteristic('model_number_string');
    assert.deepEqual(modelNumber.properties, {
      broadcast: false,
      read: true,
      writeWithoutResponse: false,
      write: false,
      notify: false,
      indicate: false,
      authenticatedSignedWrites: false,
      reliableWrite: false,
      writableAuxiliaries: false,
    });
    await assert.rejects(() => deviceInformation.getCharacteristic(''), /no characteristic specified/);
    await assert.rejects(() => deviceInformation.getCharacteristic('heart_rate_measurement'), /characteristic not found/);
    const readValue = await modelNumber.readValue();
    assert.ok(readValue instanceof DataView);
    assert.equal(Buffer.from(readValue.buffer, readValue.byteOffset, readValue.byteLength).toString(), 'Hello');
    assert.equal(modelNumber.value, readValue);

    const ledText = await deviceInformation.getCharacteristic('e95d93ee-251d-470a-a062-fa1922dfa9a8');
    await ledText.writeValueWithResponse(new Uint8Array([1, 2, 3]));
    assert.equal(Buffer.from(ledText.value.buffer, ledText.value.byteOffset, ledText.value.byteLength).toString('hex'), '010203');
    await ledText.writeValueWithoutResponse(new Uint8Array([4, 5]));
    assert.equal(Buffer.from(ledText.value.buffer, ledText.value.byteOffset, ledText.value.byteLength).toString('hex'), '0405');
    await ledText.writeValue(new Uint8Array([6]));
    assert.equal(Buffer.from(ledText.value.buffer, ledText.value.byteOffset, ledText.value.byteLength).toString('hex'), '06');
    assert.equal(ledText.write, true);

    const descriptors = await ledText.getDescriptors();
    assert.equal(descriptors.length, 1);
    const descriptor = await ledText.getDescriptor('gatt.client_characteristic_configuration');
    assert.equal(descriptor.characteristic, ledText);
    await assert.rejects(() => ledText.getDescriptor(''), /no descriptor specified/);
    await assert.rejects(
      () => ledText.getDescriptor('gatt.characteristic_presentation_format'),
      /descriptor not found/,
    );
    const descriptorValue = await descriptor.readValue();
    assert.deepEqual([...new Uint8Array(descriptorValue.buffer, descriptorValue.byteOffset, descriptorValue.byteLength)], [0, 0]);
    await descriptor.writeValue(new Uint8Array([7, 8]));
    assert.equal(descriptor.value.getUint8(0), 7);
    assert.equal(descriptor.value.getUint8(1), 8);

    const changedEvents = [];
    ledText.addEventListener('characteristicvaluechanged', (event) => changedEvents.push(event.target === ledText));
    deviceInformation.addEventListener('characteristicvaluechanged', (event) => changedEvents.push(event.target === deviceInformation));
    device.addEventListener('characteristicvaluechanged', (event) => changedEvents.push(event.target === device));
    custom.addEventListener('characteristicvaluechanged', (event) => changedEvents.push(event.target === custom));
    assert.equal(await ledText.startNotifications(), ledText);
    assert.equal(typeof ledText.listener, 'function');
    ledText.listener([9, 8, 7]);
    assert.deepEqual(changedEvents, [true, true, true, true]);
    notificationEvents = changedEvents.length;
    assert.equal(Buffer.from(ledText.value.buffer, ledText.value.byteOffset, ledText.value.byteLength).toString('hex'), '090807');
    assert.equal(await ledText.stopNotifications(), ledText);
    assert.equal(ledText.listener, null);

    device.gatt.disconnect();
    assert.equal(gatt.connected, false);
    assert.deepEqual(disconnectEvents, [true]);
    await Promise.resolve();
    await assert.rejects(() => modelNumber.readValue(), /device not connected/);
    await assert.rejects(() => gatt.getPrimaryServices(), /device not connected/);
    await assert.rejects(() => deviceInformation.getCharacteristics(), /device not connected/);
    await assert.rejects(() => descriptor.readValue(), /device not connected/);

    await device.forget();
    assert.equal(device.forgetCalls, 1);

    const removed = new api.Bluetooth({ scanTime: 1 });
    await removed.cancelRequest();
  } finally {
    Module._load = originalLoad;
    for (const key of Object.keys(projectRequire.cache)) {
      if (key.startsWith(packageRoot + sep)) delete projectRequire.cache[key];
    }
  }

  const esm = await import(pathToFileURL(join(packageRoot, 'dist', 'uuid.js')).href);
  const esmUuid = esm.BluetoothUUID ?? esm.default?.BluetoothUUID;
  assert.equal(esmUuid.getService('cycling_power'), '00001818-0000-1000-8000-00805f9b34fb');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      api: true,
      uuid: true,
      validation: true,
      mockNative: true,
      requestDevice: true,
      gatt: true,
      descriptors: true,
      notifications: notificationEvents,
      disconnect: true,
      forget: true,
      nativeLoaded: nativeProbe.loadedBindings.length > 0,
      openharmonyBinding: process.platform === 'openharmony' && mode === 'overrides',
    },
    assets: [],
  };
}
