// @test-platforms: openharmony
// @test-platform-reason: The port ships a source-built OpenHarmony AArch64 addon with a HID/USB DDK and sysfs hidraw backend; desktop packages keep the verified upstream prebuilds.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const upstream = 'node-hid';
const portPackage = '@ohos-npm-ports/node-hid';
const addonRelative = 'prebuilds/HID_hidraw-openharmony-arm64/node-napi-v4.node';
const reportDescriptor = [
  0x05, 0x01, 0x09, 0x02, 0xa1, 0x01, 0x09, 0x01, 0xa1, 0x00,
  0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x15, 0x00, 0x25, 0x01,
  0x95, 0x03, 0x75, 0x01, 0x81, 0x02, 0x95, 0x01, 0x75, 0x05,
  0x81, 0x03, 0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x15, 0x81,
  0x25, 0x7f, 0x75, 0x08, 0x95, 0x02, 0x81, 0x06, 0xc0, 0xc0,
];

function assertElfAarch64(file) {
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'addon must be an ELF file');
  assert.equal(header[4], 2, 'addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function createMockSysfs(fixtureRoot) {
  const sysfs = join(fixtureRoot, 'sys');
  const devRoot = join(fixtureRoot, 'dev');
  const deviceDir = join(sysfs, 'devices', 'usb1', '1-1', '1-1:1.0', '0003:1234:5678.0001');
  const hidrawDir = join(sysfs, 'class', 'hidraw', 'hidraw0');
  const interfaceDir = join(deviceDir, '..');
  const usbDir = join(interfaceDir, '..');

  rmSync(fixtureRoot, { recursive: true, force: true });
  mkdirSync(deviceDir, { recursive: true });
  mkdirSync(hidrawDir, { recursive: true });
  mkdirSync(devRoot, { recursive: true });
  symlinkSync(relative(hidrawDir, deviceDir), join(hidrawDir, 'device'));
  writeFileSync(join(deviceDir, 'uevent'), [
    'HID_ID=0003:00001234:00005678',
    'HID_NAME=Mock HID Device',
    'HID_UNIQ=SERIAL123',
    '',
  ].join('\n'));
  writeFileSync(join(interfaceDir, 'bInterfaceNumber'), '3\n');
  writeFileSync(join(usbDir, 'manufacturer'), 'Mock Maker\n');
  writeFileSync(join(usbDir, 'product'), 'Mock Product\n');
  writeFileSync(join(usbDir, 'bcdDevice'), '0201\n');
  writeFileSync(join(deviceDir, 'report_descriptor'), Buffer.from(reportDescriptor));
  return { sysfs, devRoot };
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './nodehid.js');
  assert.equal(pkg.types, './nodehid.d.ts');
  assert.equal(pkg.bin['hid-showdevices'], './src/show-devices.js');
  assert.equal(pkg.gypfile, false);
  assert.equal(pkg.scripts, undefined);
  assert.equal(pkg.dependencies?.['node-addon-api'], undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.ok(pkg.dependencies?.['pkg-prebuilds'], 'pkg-prebuilds runtime dependency is missing');
  assert.deepEqual(pkg.files, [
    'nodehid.js',
    'nodehid.d.ts',
    'report-descriptor.js',
    'binding-options.js',
    'prebuilds',
    'src/show-devices.js',
    'LICENSE-bsd.txt',
    'README.md',
    'hidapi/LICENSE*',
  ]);
  for (const forbidden of ['binding.gyp', 'src/HID.cc', 'src/exports.cc', 'hidapi/linux', 'hidapi/libusb', 'node_modules', 'package-lock.json']) {
    assert.equal(existsSync(join(packageDir, forbidden)), false, `${forbidden} must not be published`);
  }
  for (const required of [
    'nodehid.js',
    'nodehid.d.ts',
    'report-descriptor.js',
    'binding-options.js',
    'src/show-devices.js',
    'README.md',
    'LICENSE-bsd.txt',
    'hidapi/LICENSE-bsd.txt',
    'hidapi/LICENSE-gpl3.txt',
    'hidapi/LICENSE-orig.txt',
    'hidapi/LICENSE.txt',
    'prebuilds/HID-linux-x64/node-napi-v4.node',
    'prebuilds/HID-linux-arm64/node-napi-v4.node',
    'prebuilds/HID_hidraw-linux-x64/node-napi-v4.node',
    'prebuilds/HID-darwin-arm64/node-napi-v4.node',
    'prebuilds/HID-win32-x64/node-napi-v4.node',
  ]) {
    const stat = lstatSync(join(packageDir, required));
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${required} must be a regular file`);
  }
  assert.match(readFileSync(join(packageDir, 'README.md'), 'utf8'), /OpenHarmony/);
  assert.match(readFileSync(join(packageDir, 'nodehid.js'), 'utf8'), /process\.platform === "openharmony"/);
  assert.match(readFileSync(join(packageDir, 'nodehid.js'), 'utf8'), /Unsupported HID driverType on OpenHarmony/);
  assert.match(readFileSync(join(packageDir, 'src/show-devices.js'), 'utf8'), /^#!\/usr\/bin\/env node/);

  const addonPath = resolve(packageDir, addonRelative);
  assert.ok(existsSync(addonPath), `missing OpenHarmony addon: ${addonPath}`);
  const addonStat = lstatSync(addonPath);
  assert.ok(addonStat.isFile() && !addonStat.isSymbolicLink(), 'addon must be a regular file');
  assert.ok(addonStat.size > 0, 'addon must not be empty');
  assert.equal(addonStat.mode & 0o111, 0, 'addon must not be executable');
  assertElfAarch64(addonPath);
  const addonBinary = readFileSync(addonPath);
  for (const marker of [
    'napi_register_module_v1',
    'OH_Hid_Open',
    'OH_Hid_ReadTimeout',
    'OH_Hid_Write',
    'OH_Hid_GetReportDescriptor',
    'OH_Usb_GetDevices',
    'OH_Usb_GetConfigDescriptor',
    'libhid.z.so',
    'libusb_ndk.z.so',
    'NODE_HID_SYSFS_ROOT',
    'NODE_HID_DEV_ROOT',
  ]) {
    assert.ok(addonBinary.includes(Buffer.from(marker)), `addon is missing ${marker}`);
  }
  for (const forbidden of ['libudev.so', 'udev_new', 'libusb-1.0.so']) {
    assert.ok(!addonBinary.includes(Buffer.from(forbidden)), `addon must not reference ${forbidden}`);
  }

  const api = requirePackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), [
    'HID',
    'HIDAsync',
    'devices',
    'devicesAsync',
    'getHidapiVersion',
    'parseReportDescriptor',
    'setDriverType',
  ]);
  assert.equal(api.getHidapiVersion(), '0.15.0');
  assert.ok(Array.isArray(api.devices()));
  const resolvedAddon = resolvePackage(addonPath);
  const sharedObjects = process.report.getReport().sharedObjects.map((file) => resolve(file));
  assert.ok(sharedObjects.includes(resolvedAddon), `upstream loader did not load ${resolvedAddon}: ${sharedObjects.join(', ')}`);

  const collections = api.parseReportDescriptor(reportDescriptor);
  assert.equal(collections.length, 1);
  assert.equal(collections[0].usagePage, 1);
  assert.equal(collections[0].usage, 2);
  assert.equal(collections[0].type, 1);
  assert.equal(collections[0].children.length, 1);
  assert.equal(collections[0].children[0].usagePage, 1);
  assert.equal(collections[0].children[0].usage, 1);
  assert.equal(collections[0].children[0].type, 0);
  assert.equal(collections[0].inputReports.length, 1);
  assert.equal(collections[0].inputReports[0].byteLength, 3);
  assert.equal(collections[0].inputReports[0].items.length, 3);
  assert.equal(collections[0].inputReports[0].items[0].usageMinimum, 589825);
  assert.equal(collections[0].inputReports[0].items[0].usageMaximum, 589827);
  assert.equal(collections[0].inputReports[0].items[1].isConstant, true);
  assert.deepEqual(collections[0].inputReports[0].items[2].usages, [65584, 65585]);
  assert.equal(collections[0].inputReports[0].items[2].logicalMinimum, -127);
  assert.equal(collections[0].inputReports[0].items[2].logicalMaximum, 127);
  assert.equal(collections[0].inputReports[0].items[2].isAbsolute, false);
  assert.throws(() => api.parseReportDescriptor('not a descriptor'), /descriptor must be a Buffer/);

  assert.throws(() => api.HID('/definitely/missing/hidraw99'), /must be called with 'new' operator/);
  assert.throws(() => new api.HID('/definitely/missing/hidraw99'), /cannot open device with path \/definitely\/missing\/hidraw99/);
  assert.throws(() => new api.HID('ohosddk:0:0'), /cannot open device with path ohosddk:0:0.*DDK/);
  assert.throws(() => new api.HID(0x1234, 0x5678), /cannot open device with vendor id 0x1234 and product id 0x5678/);
  assert.throws(() => api.devices(1), /unexpected number of arguments/);
  assert.throws(() => api.devices(1, 2, 3), /unexpected number of arguments/);
  await assert.rejects(api.HIDAsync.open('/definitely/missing/hidraw99'), /cannot open device with path/);
  await assert.rejects(api.HIDAsync.open(0x1234, 0x5678), /cannot open device with vendor id 0x1234/);

  const fixtureRoot = join(projectDir, '.port-tests-node-hid');
  const { sysfs, devRoot } = createMockSysfs(fixtureRoot);
  try {
    const mockScript = `
const assert = require('node:assert/strict');
const api = require(process.env.NODE_HID_PACKAGE_DIR);
api.setDriverType('hidraw');
const devices = api.devices(0x1234, 0x5678);
assert.equal(devices.length, 1);
assert.equal(devices[0].vendorId, 0x1234);
assert.equal(devices[0].productId, 0x5678);
assert.equal(devices[0].path, process.env.NODE_HID_DEV_ROOT + '/hidraw0');
assert.equal(devices[0].serialNumber, 'SERIAL123');
assert.equal(devices[0].manufacturer, 'Mock Maker');
assert.equal(devices[0].product, 'Mock Product');
assert.equal(devices[0].release, 0x0201);
assert.equal(devices[0].interface, 3);
assert.equal(devices[0].usagePage, 1);
assert.equal(devices[0].usage, 2);
assert.equal(api.devices(0x1234, 0x9999).length, 0);
assert.equal(api.devices(0x9999, 0x5678).length, 0);
process.stdout.write(JSON.stringify(devices[0]));
`;
    const mockResult = run(process.execPath, ['-e', mockScript], {
      cwd: projectDir,
      capture: true,
      timeout: 15000,
      env: {
        NODE_HID_PACKAGE_DIR: packageDir,
        NODE_HID_SYSFS_ROOT: sysfs,
        NODE_HID_DEV_ROOT: devRoot,
      },
    });
    assert.equal(mockResult.code, 0);
    const mockDevice = JSON.parse(mockResult.stdout);
    assert.equal(mockDevice.vendorId, 0x1234);
    assert.equal(mockDevice.product, 'Mock Product');
    assert.equal(mockDevice.usagePage, 1);

    const driverGuard = run(process.execPath, [
      '-e',
      [
        `const api = require(${JSON.stringify(packageDir)});`,
        "api.setDriverType('libusb');",
        "if (!/Unsupported HID driverType on OpenHarmony/.test((() => { try { api.devices(); return ''; } catch (e) { return e.message; } })())) {",
        "  throw new Error('libusb driver type must be rejected on OpenHarmony');",
        '}',
      ].join('\n'),
    ], { cwd: projectDir, capture: true, timeout: 15000 });
    assert.equal(driverGuard.code, 0);

    const cliPath = join(packageDir, 'src', 'show-devices.js');
    const cliResult = run(process.execPath, [cliPath, 'hidraw'], {
      cwd: projectDir,
      capture: true,
      timeout: 15000,
      env: {
        NODE_HID_SYSFS_ROOT: sysfs,
        NODE_HID_DEV_ROOT: devRoot,
      },
    });
    assert.equal(cliResult.code, 0);
    assert.match(cliResult.stdout, /driverType: hidraw/);
    assert.match(cliResult.stdout, /0x1234/);
    assert.match(cliResult.stdout, /0x5678/);
    assert.match(cliResult.stdout, /0x0201/);
    assert.match(cliResult.stdout, /Mock Product/);
    assert.match(cliResult.stdout, /hidraw0/);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      hidapiVersion: api.getHidapiVersion(),
      nativeAddonLoaded: true,
      openHarmonyBackend: ['HID_DDK', 'sysfs_hidraw'],
      descriptorCollections: collections.length,
      descriptorInputBytes: collections[0].inputReports[0].byteLength,
      mockDevices: 1,
      cliMock: true,
      driverTypeGuard: true,
      errorPaths: true,
    },
    assets: [],
  };
}
