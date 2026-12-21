import assert from 'node:assert/strict';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'usb';
const portPackage = '@ohos-npm-ports/usb';
const nativeBinary = 'usb.openharmony-arm64.node';

function createFakeDevice({ vendorId, productId, serialNumber, serialError, openError, handle, deviceClass = 0 }) {
  let opened = false;
  let openCalls = 0;

  return {
    vendorId,
    productId,
    manufacturerName: null,
    productName: null,
    configurations: [],
    deviceClass,
    deviceSubclass: 0,
    deviceProtocol: 0,
    handle: handle || `${vendorId}:${productId}:${serialNumber || ''}`,
    get opened() {
      return opened;
    },
    get openCalls() {
      return openCalls;
    },
    async open() {
      openCalls += 1;
      if (openError) throw openError;
      opened = true;
    },
    async close() {
      opened = false;
    },
    get serialNumber() {
      if (serialError) throw serialError;
      return serialNumber || null;
    },
  };
}

function assertAarch64Elf(binaryPath) {
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

async function testWebusbApi(WebUSB) {
  const allowed = createFakeDevice({ vendorId: 0x1234, productId: 0x5678, serialNumber: 'ALLOWED' });
  const other = createFakeDevice({ vendorId: 0x9999, productId: 0x1111, serialNumber: 'OTHER' });
  const custom = new WebUSB({ allowedDevices: [{ vendorId: 0x1234 }] });
  custom.loadDevices = async () => [allowed, other];
  assert.deepEqual(await custom.getDevices(), [allowed]);

  const protectedDevice = createFakeDevice({
    vendorId: 0x0001,
    productId: 0x0001,
    deviceClass: 0x09,
    openError: new Error('open error: permission denied'),
  });
  const accessibleDevice = createFakeDevice({
    vendorId: 0x0002,
    productId: 0x0002,
    serialNumber: 'ACCESSIBLE',
  });
  const allDevices = new WebUSB({ allowAllDevices: true });
  allDevices.loadDevices = async () => [protectedDevice, accessibleDevice];
  assert.deepEqual(await allDevices.getDevices(), [accessibleDevice]);
  assert.equal(protectedDevice.openCalls, 0);

  const multi = createFakeDevice({ vendorId: 0x1111, productId: 0x2222, serialNumber: 'ALTERNATE' });
  multi.configurations = [
    {
      interfaces: [{
        alternates: [{
          interfaceClass: 0xff,
          interfaceSubclass: 0xff,
          interfaceProtocol: 0xff,
        }],
      }],
    },
    {
      interfaces: [{
        alternates: [
          { interfaceClass: 0xff, interfaceSubclass: 0xff, interfaceProtocol: 0xff },
          { interfaceClass: 0x07, interfaceSubclass: 0x01, interfaceProtocol: 0x04 },
        ],
      }],
    },
  ];
  multi.configuration = multi.configurations[0];
  const selector = new WebUSB();
  selector.loadDevices = async () => [multi];
  assert.equal(
    await selector.requestDevice({ filters: [{ classCode: 0x07, subclassCode: 0x01, protocolCode: 0x04 }] }),
    multi,
  );

  const unreadable = createFakeDevice({
    vendorId: 0x0001,
    productId: 0x0002,
    serialError: new Error('permission denied'),
  });
  const readable = createFakeDevice({
    vendorId: 0x0003,
    productId: 0x0004,
    serialNumber: 'READABLE',
  });
  const serialSelector = new WebUSB();
  serialSelector.loadDevices = async () => [unreadable, readable];
  assert.equal(await serialSelector.requestDevice({ filters: [] }), readable);
  assert.deepEqual(await serialSelector.getDevices(), [readable]);
  assert.equal(unreadable.openCalls, 0);

  const empty = new WebUSB();
  empty.loadDevices = async () => [];
  await assert.rejects(empty.requestDevice({ filters: [] }), (error) => error.name === 'NotFoundError');
  await assert.rejects(empty.requestDevice({ filters: [{ protocolCode: 0x01 }] }), TypeError);

  const hotplug = new WebUSB();
  const warnings = [];
  const expectedError = new Error('watch devices error');
  const originalWarn = console.warn;
  hotplug.nativeEmitter = {
    addAttach: async () => { throw expectedError; },
    addDetach: async () => {},
    removeAttach: async () => {},
    removeDetach: async () => {},
  };
  console.warn = (...args) => warnings.push(args);
  const listener = () => {};
  try {
    hotplug.addEventListener('connect', listener);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(warnings.some((args) => args[0] === 'usb: hotplug watcher error:' && args[1] === expectedError));
  } finally {
    hotplug.removeEventListener('connect', listener);
    console.warn = originalWarn;
  }
}

export default async function test({ requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('usb/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');

  const packageRoot = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published files whitelist is missing');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(Object.keys(pkg.scripts ?? {}).length, 0, 'build-only scripts must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 10, 'desktop optional bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const binaryPath = join(packageRoot, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertAarch64Elf(binaryPath);
  }

  const usbModule = requirePackage('usb');
  const loader = requirePackage(join(packageRoot, 'index.js'));
  assert.equal(loader.__napiBindingTarget, 'native');
  assert.equal(typeof loader.Emitter, 'function');
  assert.equal(typeof loader.UsbDevice, 'function');
  assert.equal(typeof loader.nativeGetDevices, 'function');
  assert.equal(typeof loader.nativeFindDeviceByIds, 'function');
  assert.equal(typeof loader.nativeFindDeviceBySerial, 'function');
  assert.equal(typeof usbModule.WebUSB, 'function');
  assert.equal(typeof usbModule.usb?.getDevices, 'function');
  assert.equal(typeof usbModule.webusb?.getDevices, 'function');
  assert.ok(usbModule.usb instanceof usbModule.WebUSB);
  assert.ok(usbModule.webusb instanceof usbModule.WebUSB);
  for (const method of ['open', 'close', 'reset', 'forget', 'controlTransferIn', 'controlTransferOut', 'transferIn', 'transferOut']) {
    assert.equal(typeof loader.UsbDevice.prototype[method], 'function', `missing UsbDevice.prototype.${method}`);
  }
  assert.equal(typeof loader.Emitter.prototype.addAttach, 'function');
  assert.equal(typeof loader.Emitter.prototype.addDetach, 'function');
  assert.equal(typeof loader.Emitter.prototype.removeAttach, 'function');
  assert.equal(typeof loader.Emitter.prototype.removeDetach, 'function');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const native = requirePackage(join(packageRoot, nativeBinary));
    assert.equal(loader.Emitter, native.Emitter);
    assert.equal(loader.UsbDevice, native.UsbDevice);
    assert.equal(loader.nativeGetDevices, native.nativeGetDevices);
    assert.equal(loader.nativeFindDeviceByIds, native.nativeFindDeviceByIds);
    assert.equal(loader.nativeFindDeviceBySerial, native.nativeFindDeviceBySerial);
    const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `loader did not load the packaged OpenHarmony binding: ${sharedObjects.join(', ')}`,
    );
  }

  const esm = await importPackage('usb');
  const esmUsb = esm.usb ?? esm.default?.usb;
  assert.equal(typeof esmUsb?.getDevices, 'function');

  const devices = await usbModule.usb.getDevices();
  assert.ok(Array.isArray(devices), 'getDevices must return an array');
  const missingById = await usbModule.usb.findDeviceByIds(0xffff, 0xffff);
  assert.ok(
    missingById === undefined || missingById === null || (missingById.vendorId === 0xffff && missingById.productId === 0xffff),
    'findDeviceByIds returned an unexpected device',
  );
  const serial = `ohos-port-missing-${process.pid}`;
  const missingBySerial = await usbModule.usb.findDeviceBySerial(serial);
  assert.ok(
    missingBySerial === undefined || missingBySerial === null || missingBySerial.serialNumber === serial,
    'findDeviceBySerial returned an unexpected device',
  );
  await testWebusbApi(usbModule.WebUSB);

  return {
    result: { native: true, exports: true, deviceList: true, filters: true, hotplugErrorHandled: true },
    assets: [],
  };
}
