// @test-platforms: openharmony
// @test-platform-reason: Upstream is a Windows-only libwdi WinUSB driver addon; this port adds an OpenHarmony arm64 N-API backend that enumerates sysfs USB devices and persists OpenHarmony driver associations, so functional verification targets OpenHarmony.

import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = 'winusb-driver-generator';
const portPackage = '@ohos-npm-ports/winusb-driver-generator';
const nativeBinary = 'build/Release/Generator.node';
const devicesEnv = 'OHOS_USB_DEVICES_DIR';
const driverEnv = 'OHOS_USB_DRIVER_DIR';

function writeFile(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(16), 3, 'addon must be a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function createUsbFixture(root) {
  const sysfs = join(root, 'sys-usb');
  mkdirSync(sysfs, { recursive: true });

  writeFile(join(sysfs, '1-1', 'idVendor'), '0a5c\n');
  writeFile(join(sysfs, '1-1', 'idProduct'), '2764\n');
  writeFile(join(sysfs, '1-1', 'serial'), 'RASPBERRYPI\n');
  writeFile(join(sysfs, '1-1', 'bDeviceClass'), '00\n');
  mkdirSync(join(sysfs, '1-1', '1-1:1.0'), { recursive: true });

  writeFile(join(sysfs, '1-2', 'idVendor'), '1234\n');
  writeFile(join(sysfs, '1-2', 'idProduct'), '5678\n');
  mkdirSync(join(sysfs, 'drivers', 'usbhid'), { recursive: true });
  mkdirSync(join(sysfs, '1-2:1.0'), { recursive: true });
  symlinkSync('../drivers/usbhid', join(sysfs, '1-2:1.0', 'driver'));

  writeFile(join(sysfs, '1-3', 'idVendor'), '1d6b\n');
  writeFile(join(sysfs, '1-3', 'idProduct'), '0002\n');
  writeFile(join(sysfs, '1-3', 'bDeviceClass'), '09\n');

  writeFile(join(sysfs, '1-4', 'idVendor'), '0bda\n');
  writeFile(join(sysfs, '1-4', 'idProduct'), '8153\n');
  mkdirSync(join(sysfs, 'drivers', 'usb-storage'), { recursive: true });
  mkdirSync(join(sysfs, '1-4', '1-4:1.0'), { recursive: true });
  symlinkSync('../../drivers/usb-storage', join(sysfs, '1-4', '1-4:1.0', 'driver'));

  writeFile(join(sysfs, '1-5', 'idVendor'), '1111\n');
  writeFile(join(sysfs, '1-5', 'idProduct'), '2222\n');

  writeFile(join(sysfs, '1-6', 'idVendor'), '2222\n');
  writeFile(join(sysfs, '1-7', 'idVendor'), 'not-hex\n');
  writeFile(join(sysfs, '1-7', 'idProduct'), '3333\n');

  writeFile(join(sysfs, 'usb1', 'idVendor'), '1d6b\n');
  writeFile(join(sysfs, 'usb1', 'idProduct'), '0002\n');

  const realDevice = join(root, 'real-devices', '2-1');
  writeFile(join(realDevice, 'idVendor'), '0f0d\n');
  writeFile(join(realDevice, 'idProduct'), '0092\n');
  mkdirSync(join(realDevice, '2-1:1.0'), { recursive: true });
  symlinkSync('../real-devices/2-1', join(sysfs, '2-1'));

  return sysfs;
}

function assertValidation(api) {
  assert.throws(
    () => api.associate(),
    (error) => error.name === 'TypeError' && error.message === 'This function expects 3 arguments',
  );
  assert.throws(
    () => api.associate(0x0a5c, 0x2764),
    (error) => error.name === 'TypeError' && error.message === 'This function expects 3 arguments',
  );
  assert.throws(
    () => api.associate(0x0a5c, 0x2764, 'Device', 'extra'),
    (error) => error.name === 'TypeError' && error.message === 'This function expects 3 arguments',
  );
  assert.throws(
    () => api.associate('0a5c', 0x2764, 'Device'),
    (error) => error.name === 'TypeError' && error.message === 'Product id must be a number',
  );
  assert.throws(
    () => api.associate(0x0a5c, '2764', 'Device'),
    (error) => error.name === 'TypeError' && error.message === 'Vendor id must be a number',
  );
  assert.throws(
    () => api.associate(0x0a5c, 0x2764, 42),
    (error) => error.name === 'TypeError' && error.message === 'Description must be a string',
  );
  assert.throws(
    () => api.associate(0x10000, 0x2764, 'Device'),
    (error) => error.name === 'TypeError' && error.message === 'Vendor id must be between 0 and 65535',
  );
  assert.throws(
    () => api.associate(0x0a5c, 0x10000, 'Device'),
    (error) => error.name === 'TypeError' && error.message === 'Product id must be between 0 and 65535',
  );
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined);
    assert.equal(pkg.dependencies?.['prebuild-install'], undefined);
    assert.equal(pkg.devDependencies, undefined);
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', nativeBinary, 'LICENSE', 'README.md']) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    assert.equal(existsSync(join(packageRoot, 'deps')), false, 'Windows libwdi sources must not be published');
    assert.equal(existsSync(join(packageRoot, 'src')), false, 'Windows addon sources must not be published');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not trigger install builds');
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes("require('./build/Release/Generator.node')"), 'loader must probe the packaged OpenHarmony addon');
    assert.ok(loader.includes("require('bindings')"), 'loader must preserve the upstream Windows binding path');
    assertAarch64Elf(join(packageRoot, nativeBinary));
    const binary = readFileSync(join(packageRoot, nativeBinary));
    for (const symbol of [
      devicesEnv,
      driverEnv,
      'ohos-usb-driver-association/1',
      'This function expects 3 arguments',
    ]) {
      assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain ${symbol}`);
    }
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const api = requirePackage(upstream);
  assert.equal(typeof api, 'object');
  assert.equal(typeof api.listDriverlessDevices, 'function');
  assert.equal(typeof api.associate, 'function');
  assert.equal(typeof api.hasDriver, 'function');
  const imported = await importPackage(upstream);
  const importedApi = imported.default ?? imported;
  assert.equal(typeof importedApi.hasDriver, 'function');
  assert.equal(typeof importedApi.listDriverlessDevices, 'function');

  if (mode === 'overrides') {
    const expectedBinding = resolve(packageRoot, nativeBinary);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === expectedBinding),
      `loader must select ${nativeBinary}`,
    );
    const sharedObjects = process.report.getReport().sharedObjects
      .map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/build/Release/Generator.node')),
      `OpenHarmony addon was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const savedEnv = new Map(
    [devicesEnv, driverEnv, 'HOME', 'XDG_DATA_HOME'].map((name) => [name, process.env[name]]),
  );
  const workDir = mkdtempSync(join(tmpdir(), 'winusb-driver-generator-port-'));
  try {
    const sysfs = createUsbFixture(workDir);
    const driverA = join(workDir, 'drivers-a');
    const driverB = join(workDir, 'drivers-b');
    const homeDir = join(workDir, 'home');
    const xdgDir = join(workDir, 'xdg');
    mkdirSync(driverA);
    mkdirSync(driverB);
    mkdirSync(homeDir);
    mkdirSync(xdgDir);
    writeFile(
      join(driverB, '1111_2222.json'),
      `${JSON.stringify({ schema: 'ohos-usb-driver-association/1', vendorId: 0x1111, productId: 0x2222 })}\n`,
    );
    process.env[devicesEnv] = sysfs;
    process.env[driverEnv] = `${driverA}:${driverB}`;

    assertValidation(api);
    assert.deepEqual(api.listDriverlessDevices(), [
      {
        vid: 0x0a5c,
        pid: 0x2764,
        hid: 'USB\\VID_0A5C&PID_2764',
        did: 'USB\\VID_0A5C&PID_2764\\RASPBERRYPI',
      },
      {
        vid: 0x0f0d,
        pid: 0x0092,
        hid: 'USB\\VID_0F0D&PID_0092',
        did: 'USB\\VID_0F0D&PID_0092\\2-1',
      },
    ]);
    assert.equal(api.hasDriver(0x0a5c, 0x2764), false);
    assert.equal(api.hasDriver(0x0f0d, 0x0092), false);
    assert.equal(api.hasDriver(0x1234, 0x5678), true);
    assert.equal(api.hasDriver(0x1111, 0x2222), true);
    assert.equal(api.hasDriver(0xffff, 0xffff), true);

    const description = 'Raspberry "Pi" \\ USB\nboot\t\u0001\u2713';
    assert.equal(api.associate(0x0a5c, 0x2764, description), undefined);
    assert.deepEqual(readdirSync(driverA), ['0a5c_2764.json']);
    assert.deepEqual(readdirSync(driverB), ['1111_2222.json']);
    const associationPath = join(driverA, '0a5c_2764.json');
    const associationStat = lstatSync(associationPath);
    assert.ok(associationStat.isFile() && !associationStat.isSymbolicLink());
    const association = JSON.parse(readFileSync(associationPath, 'utf8'));
    assert.deepEqual(Object.keys(association).sort(), [
      'description',
      'driver',
      'hardwareId',
      'platform',
      'productId',
      'productIdHex',
      'schema',
      'vendorId',
      'vendorIdHex',
    ]);
    assert.deepEqual(association, {
      schema: 'ohos-usb-driver-association/1',
      platform: 'openharmony',
      driver: 'winusb',
      vendorId: 0x0a5c,
      productId: 0x2764,
      vendorIdHex: '0a5c',
      productIdHex: '2764',
      hardwareId: 'USB\\VID_0A5C&PID_2764',
      description,
    });
    assert.deepEqual(
      api.listDriverlessDevices().map((device) => [device.vid, device.pid]),
      [[0x0f0d, 0x0092]],
    );
    assert.equal(api.hasDriver(0x0a5c, 0x2764), true);

    assert.equal(api.associate(0x0a5c, 0x2764, 'Updated description'), undefined);
    assert.deepEqual(readdirSync(driverA), ['0a5c_2764.json']);
    assert.equal(JSON.parse(readFileSync(associationPath, 'utf8')).description, 'Updated description');

    assert.equal(api.associate(0xabcd, 0xef01, 'Absent device'), undefined);
    const absentPath = join(driverA, 'abcd_ef01.json');
    assert.equal(JSON.parse(readFileSync(absentPath, 'utf8')).vendorId, 0xabcd);
    unlinkSync(absentPath);

    process.env[driverEnv] = `${driverB}:${driverA}`;
    assert.deepEqual(
      api.listDriverlessDevices().map((device) => [device.vid, device.pid]),
      [[0x0f0d, 0x0092]],
    );
    process.env[driverEnv] = `${driverA}:${driverB}`;

    process.env[devicesEnv] = '';
    assert.deepEqual(api.listDriverlessDevices(), []);
    assert.equal(api.hasDriver(0x0a5c, 0x2764), true);
    process.env[devicesEnv] = sysfs;

    process.env[driverEnv] = '';
    assert.deepEqual(
      api.listDriverlessDevices().map((device) => [device.vid, device.pid]),
      [[0x0a5c, 0x2764], [0x1111, 0x2222], [0x0f0d, 0x0092]],
    );
    assert.throws(
      () => api.associate(0x0a5c, 0x2764, 'No directory'),
      /no OpenHarmony USB driver directory is configured/,
    );

    delete process.env[driverEnv];
    process.env.HOME = homeDir;
    process.env.XDG_DATA_HOME = xdgDir;
    const homeDriverDir = join(homeDir, '.local', 'share', 'ohos', 'usb-drivers');
    const xdgDriverDir = join(xdgDir, 'ohos', 'usb-drivers');
    writeFile(join(homeDriverDir, '0a5c_2764.json'), '{}\n');
    assert.deepEqual(
      api.listDriverlessDevices().map((device) => [device.vid, device.pid]),
      [[0x1111, 0x2222], [0x0f0d, 0x0092]],
    );
    assert.equal(api.associate(0x0f0d, 0x0092, 'Default location device'), undefined);
    const defaultAssociationPath = join(xdgDriverDir, '0f0d_0092.json');
    assert.ok(existsSync(defaultAssociationPath), 'associate must write to the first default directory');
    assert.equal(JSON.parse(readFileSync(defaultAssociationPath, 'utf8')).description, 'Default location device');
    assert.deepEqual(
      api.listDriverlessDevices().map((device) => [device.vid, device.pid]),
      [[0x1111, 0x2222]],
    );

    process.env[driverEnv] = `${driverA}:${driverB}`;
    const childSource = `
'use strict';
const path = require('node:path');
const { createRequire } = require('node:module');
const api = createRequire(path.join(${JSON.stringify(projectDir)}, 'package.json'))(${JSON.stringify(upstream)});
const before = api.listDriverlessDevices();
const result = {
  before: before.map((device) => [device.vid, device.pid, device.hid, device.did]),
  associated: api.hasDriver(0x0a5c, 0x2764),
  bound: api.hasDriver(0x1234, 0x5678),
  preassociated: api.hasDriver(0x1111, 0x2222),
};
api.associate(0x0f0d, 0x0092, 'Child device');
result.after = api.listDriverlessDevices();
process.stdout.write(JSON.stringify(result));
`;
    const child = run(process.execPath, ['-e', childSource], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        [devicesEnv]: sysfs,
        [driverEnv]: `${driverA}:${driverB}`,
      },
    });
    assert.deepEqual(JSON.parse(child.stdout), {
      before: [[0x0f0d, 0x0092, 'USB\\VID_0F0D&PID_0092', 'USB\\VID_0F0D&PID_0092\\2-1']],
      associated: true,
      bound: true,
      preassociated: true,
      after: [],
    });
    assert.equal(JSON.parse(readFileSync(join(driverA, '0f0d_0092.json'), 'utf8')).description, 'Child device');
    assert.deepEqual(api.listDriverlessDevices(), []);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddon: nativeBinary,
        driverlessDevices: 2,
        sysfsEnumeration: true,
        driverFiltering: true,
        associationPersistence: true,
        associationSearchOrder: true,
        defaultLocations: true,
        validation: true,
        emptyConfiguration: true,
        crossProcess: true,
      },
      assets: [],
    };
  } finally {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
