import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@stoprocent/bleno';
const portPackage = '@ohos-npm-ports/stoprocent-bleno';
const slotPackage = '@ohos-npm-ports/stoprocent-bleno-hci-socket';
const hciSocket = '@stoprocent/bluetooth-hci-socket';
const openharmonyPrebuild = 'prebuilds/openharmony-arm64/@stoprocent+bluetooth-hci-socket.node';

function assertAarch64Elf(file, label) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${label} must be a regular file`);
  assert.ok(stat.size > 0, `${label} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${label} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label} must be ELF`);
  assert.equal(header[4], 2, `${label} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${label} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${label} must target AArch64`);
}

function loadedSharedObjects() {
  return process.report.getReport().sharedObjects.map((file) => {
    try { return realpathSync(file); } catch { return file; }
  });
}

class MockBindings extends EventEmitter {
  constructor() {
    super();
    this.initCalls = 0;
    this.advertisements = [];
    this.servicesSets = 0;
    this.disconnects = [];
    this.stopCalls = 0;
  }

  init() {
    this.initCalls += 1;
  }

  setServices(services) {
    this.services = services;
    this.servicesSets += 1;
  }

  startAdvertising(name, serviceUuids) {
    this.advertisements.push({ name, serviceUuids });
  }

  stopAdvertising() {
    this.stopAdvertisingCalls = (this.stopAdvertisingCalls ?? 0) + 1;
  }

  setAddress(address) {
    this.address = address;
    this.emit('addressChange', address);
  }

  disconnect(handle) {
    this.disconnects.push(handle);
  }

  updateRssi() {
    this.emit('rssiUpdate', -42);
  }

  stop() {
    this.stopCalls += 1;
  }
}

export default async function test({ mode, version, revision, requirePackage, resolvePackage }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, './index.js');
  assert.ok(Array.isArray(pkg.os) && pkg.os.includes(process.platform), 'package must install on this platform');
  assert.equal(typeof pkg.dependencies?.debug, 'string');
  assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
  assert.ok(existsSync(join(packageRoot, 'index.d.ts')));

  const packageRequire = createRequire(join(packageRoot, 'package.json'));
  const hciManifestPath = packageRequire.resolve(`${hciSocket}/package.json`);
  const hciRoot = dirname(hciManifestPath);
  const hciPkg = JSON.parse(readFileSync(hciManifestPath, 'utf8'));
  assert.equal(typeof hciPkg.main, 'string');

  if (mode === 'overrides') {
    assert.ok(pkg.os.includes('openharmony'), 'main manifest must support OpenHarmony');
    assert.equal(pkg.scripts?.install, undefined, 'main package must not run node-gyp on install');
    assert.equal(
      pkg.optionalDependencies?.[hciSocket],
      `npm:${slotPackage}@${expectedVersion}`,
      'HCI socket optional dependency must reference the slot package',
    );
    const resolveSource = readFileSync(join(packageRoot, 'lib', 'resolve-bindings.js'), 'utf8');
    assert.match(resolveSource, /platform === 'openharmony'/, 'default binding resolver must recognize OpenHarmony');

    assert.equal(hciPkg.name, slotPackage);
    assert.equal(hciPkg.version, expectedVersion);
    assert.ok(Array.isArray(hciPkg.os) && hciPkg.os.includes('openharmony'));
    assert.equal(hciPkg.scripts?.install, 'node-gyp-build');
    assert.equal(typeof hciPkg.dependencies?.['node-gyp-build'], 'string');
    assert.equal(typeof hciPkg.dependencies?.['node-addon-api'], 'string');
    for (const dir of ['linux-x64', 'linux-arm64', 'darwin-x64+arm64', 'win32-x64']) {
      assert.ok(existsSync(join(hciRoot, 'prebuilds', dir)), `missing bundled prebuild directory: ${dir}`);
    }
    const prebuild = join(hciRoot, openharmonyPrebuild);
    assertAarch64Elf(prebuild, 'OpenHarmony HCI socket prebuild');
  } else {
    assert.equal(hciPkg.name, hciSocket);
    assert.equal(typeof hciPkg.version, 'string');
  }

  const bleno = requirePackage(upstream);
  assert.equal(typeof bleno.on, 'function');
  assert.equal(typeof bleno.startAdvertising, 'function');
  assert.equal(typeof bleno.startAdvertisingAsync, 'function');
  assert.equal(typeof bleno.setServices, 'function');
  assert.equal(typeof bleno.waitForPoweredOnAsync, 'function');
  assert.equal(typeof bleno.withBindings, 'function');
  assert.equal(bleno.initialized, false);
  assert.equal(bleno.state, 'unknown');

  let expectedBinding;
  let bindingModule;
  if (['linux', 'freebsd', 'android', 'openharmony'].includes(process.platform)) {
    expectedBinding = 'hci';
    bindingModule = 'lib/hci-socket/bindings';
  } else if (process.platform === 'darwin') {
    expectedBinding = 'mac';
    bindingModule = 'lib/mac/bindings';
  } else if (process.platform === 'win32') {
    expectedBinding = 'win';
    bindingModule = 'lib/win/bindings';
  } else {
    throw new Error(`Unsupported test platform: ${process.platform}`);
  }
  const BindingClass = requirePackage(`${upstream}/${bindingModule}`);
  assert.ok(bleno._bindings instanceof BindingClass, `default binding must be ${expectedBinding}`);

  const replacement = bleno.withBindings('default');
  assert.equal(typeof replacement.on, 'function');
  assert.equal(typeof replacement.setServices, 'function');
  assert.throws(() => bleno.withBindings('bogus'), /Unsupported binding type: bogus/);

  const hciModule = packageRequire(hciSocket);
  assert.equal(typeof hciModule.loadDriver, 'function');
  let hciNativeVerified = false;
  if (process.platform === 'linux' || process.platform === 'openharmony') {
    const NativeDriver = hciModule.loadDriver('native');
    assert.equal(typeof NativeDriver, 'function');
    const socket = new NativeDriver();
    assert.equal(typeof socket.bindRaw, 'function');
    assert.equal(typeof socket.bindUser, 'function');
    assert.equal(typeof socket.isDevUp, 'function');
    assert.equal(typeof socket.getDeviceList, 'function');
    const errors = [];
    socket.on('error', (error) => errors.push(error));
    assert.equal(typeof socket.isDevUp(), 'boolean');
    assert.ok(Array.isArray(socket.getDeviceList()));
    for (const error of errors) {
      assert.equal(typeof error.syscall, 'string');
      assert.equal(typeof error.errno, 'number');
    }
    const hciRealRoot = realpathSync(hciRoot);
    const expectedDir = join(hciRealRoot, 'prebuilds', `${process.platform}-${process.arch}`);
    const loaded = loadedSharedObjects();
    const selected = loaded.find((file) => dirname(file) === expectedDir);
    assert.ok(selected, `HCI native prebuild was not loaded from ${expectedDir}: ${loaded.join(', ')}`);
    assert.equal(dirname(selected), expectedDir);
    if (process.platform === 'openharmony') {
      assert.equal(selected, realpathSync(join(hciRoot, openharmonyPrebuild)));
      assertAarch64Elf(selected, 'loaded OpenHarmony HCI socket prebuild');
    }
    hciNativeVerified = true;
  }

  const Bleno = requirePackage(`${upstream}/lib/bleno`);
  const Characteristic = requirePackage(`${upstream}/lib/characteristic`);
  const PrimaryService = requirePackage(`${upstream}/lib/primary-service`);
  const Descriptor = requirePackage(`${upstream}/lib/descriptor`);

  const bindings = new MockBindings();
  const instance = new Bleno(bindings);
  assert.equal(instance.state, 'unknown');
  const states = [];
  instance.on('stateChange', (state) => states.push(state));
  assert.equal(bindings.initCalls, 1, 'listening for stateChange must initialize bindings once');

  bindings.emit('platform', 'openharmony');
  assert.equal(instance.platform, 'openharmony');
  bindings.emit('stateChange', 'poweredOn');
  assert.equal(instance.state, 'poweredOn');
  assert.deepEqual(states, ['poweredOn']);
  await instance.waitForPoweredOnAsync(1000);

  const advertising = new Promise((resolve) => {
    instance.startAdvertising('Port', ['D00D-1234', 'b00b'], (error) => resolve(error));
  });
  assert.deepEqual(bindings.advertisements, [{ name: 'Port', serviceUuids: ['D00D1234', 'b00b'] }]);
  bindings.emit('advertisingStart', undefined);
  assert.equal(await advertising, undefined);

  const servicesError = new Error('service setup failed');
  let servicesSetError;
  instance.once('servicesSetError', (error) => { servicesSetError = error; });
  const servicesResult = new Promise((resolve) => {
    instance.setServices([], (error) => resolve(error));
  });
  assert.equal(bindings.servicesSets, 1);
  bindings.emit('servicesSet', servicesError);
  assert.equal(await servicesResult, servicesError);
  assert.equal(servicesSetError, servicesError);

  await instance.setAddressAsync('AA:BB:CC:DD:EE:FF');
  assert.equal(bindings.address, 'AA:BB:CC:DD:EE:FF');
  await instance.updateRssiAsync();
  instance.disconnect(7);
  assert.deepEqual(bindings.disconnects, [7]);
  instance.stop();
  assert.equal(bindings.stopCalls, 1);
  assert.equal(instance.state, 'unknown');

  const offlineBindings = new MockBindings();
  const offline = new Bleno(offlineBindings);
  assert.throws(() => offline.startAdvertising('Offline', []), /not poweredOn/);

  const characteristic = new Characteristic({
    uuid: 'ABCD-1234',
    properties: ['read', 'notify'],
    secure: ['read'],
  });
  assert.equal(characteristic.uuid, 'ABCD1234');
  assert.deepEqual(characteristic.properties, ['read', 'notify']);
  assert.deepEqual(characteristic.secure, ['read']);
  assert.equal(
    characteristic.toString(),
    JSON.stringify({ uuid: 'ABCD1234', properties: ['read', 'notify'], secure: ['read'], value: null, descriptors: [] }),
  );
  assert.throws(
    () => new Characteristic({ uuid: 'abcd', properties: ['write'], value: Buffer.from('value') }),
    /Characteristics with value can be read only!/,
  );
  const readResult = await new Promise((resolve) => {
    characteristic.emit('readRequest', 0, 0, (result, data) => resolve({ result, data }));
  });
  assert.equal(readResult.result, Characteristic.RESULT_UNLIKELY_ERROR);
  assert.equal(readResult.data, null);
  const writeResult = await new Promise((resolve) => {
    characteristic.emit('writeRequest', 0, Buffer.alloc(0), 0, false, (result) => resolve(result));
  });
  assert.equal(writeResult, Characteristic.RESULT_UNLIKELY_ERROR);

  const notifications = [];
  characteristic.emit('subscribe', 1, 20, (data) => notifications.push(`1:${data}`));
  characteristic.emit('subscribe', 2, 30, (data) => notifications.push(`2:${data}`));
  assert.equal(characteristic.getMaxValueSize(1), 20);
  assert.equal(characteristic.getMaxValueSize(2), 30);
  characteristic.notify('first', 1);
  characteristic.notify('all');
  characteristic.emit('unsubscribe', 1);
  assert.equal(characteristic.getMaxValueSize(1), undefined);
  characteristic.notify('second');
  assert.deepEqual(notifications, ['1:first', '1:all', '2:all', '2:second']);

  const descriptor = new Descriptor({ uuid: '2902', value: Buffer.from('mock value') });
  assert.equal(descriptor.toString(), JSON.stringify({ uuid: '2902', value: Buffer.from('mock value').toString('hex') }));
  assert.equal(new Descriptor({ uuid: '2902' }).value.length, 0);

  const service = new PrimaryService({ uuid: '180D', characteristics: [characteristic] });
  assert.equal(service.uuid, '180D');
  assert.equal(service.characteristics[0], characteristic);
  assert.ok(service.toString().includes('180D'));

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      defaultBinding: expectedBinding,
      api: true,
      mockBindings: true,
      servicesSetError: true,
      advertising: true,
      addressAndRssi: true,
      characteristic: true,
      descriptor: true,
      primaryService: true,
      hciNative: hciNativeVerified,
      openharmonyNative: process.platform === 'openharmony' && hciNativeVerified,
    },
    assets: [],
  };
}
