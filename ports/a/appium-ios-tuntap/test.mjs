import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';

const upstream = 'appium-ios-tuntap';
const portPackage = '@ohos-npm-ports/appium-ios-tuntap';
const expectedExports = [
  'TunTap',
  'TunTapDeviceError',
  'TunTapError',
  'TunTapPermissionError',
  'TunnelForwarder',
  'TunnelManager',
  'connectToTunnelLockdown',
  'connectToTunnelPsk',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'native addon must be a non-empty regular file');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'native addon must be an ELF file');
  assert.equal(header[4], 2, 'native addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'native addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'native addon must target AArch64');
}

async function checkTlsCredentialRejection(api) {
  const server = net.createServer((socket) => {
    socket.resume();
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  let socket;
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    socket = net.connect({ host: '127.0.0.1', port: address.port });
    await new Promise((resolveConnect, rejectConnect) => {
      socket.once('connect', resolveConnect);
      socket.once('error', rejectConnect);
    });
    const forwarder = new api.TunnelForwarder();
    try {
      await assert.rejects(
        forwarder.connect(socket, { cert: 'not a certificate', key: 'not a key' }),
        (error) => error instanceof Error && /Failed to load TLS certificate PEM/.test(error.message),
      );
    } finally {
      forwarder.stop();
    }
  } finally {
    socket?.destroy();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  importPackage,
  resolvePackage,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  const packageRoot = resolve(dirname(manifestPath));
  const packageRequire = createRequire(join(packageRoot, 'package.json'));

  const prebuildPath = resolve(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'appium-ios-tuntap.node');
  assert.ok(existsSync(prebuildPath), `missing packaged prebuild for ${process.platform}-${process.arch}`);
  const prebuildStat = lstatSync(prebuildPath);
  assert.ok(prebuildStat.isFile() && !prebuildStat.isSymbolicLink() && prebuildStat.size > 0);
  assert.equal(prebuildStat.mode & 0o111, 0, 'the packaged native addon must not be executable');

  const nodeGypBuild = packageRequire('node-gyp-build');
  assert.equal(resolve(nodeGypBuild.path(packageRoot)), prebuildPath, 'node-gyp-build must resolve the packaged prebuild');

  if (mode === 'overrides') {
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.main, 'lib/src/index.js');
    assert.equal(pkg.types, 'lib/src/index.d.ts');
    assert.equal(pkg.gypfile, true);
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    for (const name of ['prepare', 'build', 'test', 'test:unit', 'test:integration']) {
      assert.equal(pkg.scripts?.[name], undefined, `development script ${name} must not be published`);
    }
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'));
    for (const dependency of ['@appium/support', 'node-addon-api', 'node-gyp-build']) {
      assert.ok(pkg.dependencies?.[dependency], `missing runtime dependency ${dependency}`);
    }

    const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'appium-ios-tuntap.node');
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing');
    assertAarch64Elf(openharmonyPrebuild);
    assert.equal(lstatSync(openharmonyPrebuild).mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    if (process.platform === 'openharmony' && process.arch === 'arm64') {
      assert.equal(resolve(nodeGypBuild.path(packageRoot)), resolve(openharmonyPrebuild));
    }

    const { createTunTapPlatform } = await importPackage(`${upstream}/lib/src/platform/create-platform.js`);
    const { LinuxTunTapPlatform } = await importPackage(`${upstream}/lib/src/platform/linux.js`);
    const { UnsupportedTunTapPlatform } = await importPackage(`${upstream}/lib/src/platform/unsupported.js`);
    assert.ok(createTunTapPlatform('openharmony') instanceof LinuxTunTapPlatform);
    assert.ok(createTunTapPlatform('linux') instanceof LinuxTunTapPlatform);
    assert.ok(createTunTapPlatform('unknown-port-platform') instanceof UnsupportedTunTapPlatform);
    assert.match(readFileSync(join(packageRoot, 'src', 'platform', 'create-platform.ts'), 'utf8'), /case 'openharmony'/);
    assert.match(readFileSync(join(packageRoot, 'lib', 'src', 'platform', 'create-platform.js'), 'utf8'), /case 'openharmony'/);
    assert.match(readFileSync(join(packageRoot, 'src', 'pkg-root.ts'), 'utf8'), /PORT_PACKAGE_NAME/);
    assert.match(readFileSync(join(packageRoot, 'lib', 'src', 'pkg-root.js'), 'utf8'), /PORT_PACKAGE_NAME/);
    assert.match(readFileSync(join(packageRoot, 'src', 'native', 'tun_backend_linux.cc'), 'utf8'), /__OHOS__/);
    assert.match(readFileSync(join(packageRoot, 'binding.gyp'), 'utf8'), /OS=='linux' or OS=='openharmony'/);
  }

  const { getPkgRoot } = await importPackage(`${upstream}/lib/src/pkg-root.js`);
  assert.equal(realpathSync(getPkgRoot()), realpathSync(packageRoot));

  const api = await importPackage(upstream);
  for (const name of expectedExports) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }

  const cause = new Error('native failure');
  const baseError = new api.TunTapError('tuntap failed', 'EIO', { cause });
  assert.ok(baseError instanceof Error);
  assert.equal(baseError.name, 'TunTapError');
  assert.equal(baseError.message, 'tuntap failed');
  assert.equal(baseError.code, 'EIO');
  assert.equal(baseError.cause, cause);
  const permissionError = new api.TunTapPermissionError('permission denied');
  assert.ok(permissionError instanceof api.TunTapError);
  assert.equal(permissionError.name, 'TunTapPermissionError');
  assert.equal(permissionError.code, 'EPERM');
  const deviceError = new api.TunTapDeviceError('device missing');
  assert.ok(deviceError instanceof api.TunTapError);
  assert.equal(deviceError.name, 'TunTapDeviceError');
  assert.equal(deviceError.code, 'ENODEV');

  const tun = new api.TunTap();
  assert.equal(tun.isOpen, false);
  assert.equal(tun.isClosed, false);
  assert.equal(tun.fd, -1);
  assert.equal(tun.name, '');
  assert.throws(() => tun.read(), (error) => error instanceof api.TunTapError && /Device not open/.test(error.message));
  assert.throws(() => tun.write(Buffer.from([0])), (error) => error instanceof api.TunTapError && /Device not open/.test(error.message));
  await assert.rejects(tun.getStats(), (error) => error instanceof api.TunTapError && /Device not open/.test(error.message));
  await assert.rejects(tun.configure('fd00::1'), /Device not open/);
  await assert.rejects(tun.addRoute('fd00::/64'), /Device not open/);
  await assert.rejects(tun.removeRoute('fd00::/64'), /Device not open/);
  assert.throws(() => tun.forwardingHandle, /Device not open/);
  assert.equal(tun.close(), true);
  assert.equal(tun.isClosed, true);
  assert.equal(tun.close(), true);
  assert.throws(() => tun.open(), (error) => error instanceof api.TunTapError && /closed and cannot be reopened/.test(error.message));
  assert.throws(() => tun.read(), /Device has been closed/);
  assert.throws(() => tun.write(Buffer.from([0])), /Device has been closed/);

  const liveTun = new api.TunTap();
  try {
    assert.equal(liveTun.open(), true);
    assert.equal(liveTun.isOpen, true);
    assert.equal(liveTun.isClosed, false);
    assert.ok(liveTun.name.length > 0, 'open TUN device must have an interface name');
    if (process.platform !== 'win32') {
      assert.ok(liveTun.fd >= 0, 'open POSIX TUN device must expose a file descriptor');
    }
    assert.equal(liveTun.close(), true);
    assert.equal(liveTun.isOpen, false);
  } catch (error) {
    assert.ok(error instanceof api.TunTapError, `unexpected open error: ${error}`);
    assert.equal(liveTun.isOpen, false);
    liveTun.close();
  }

  const { getRequestedTunnelMtu } = await importPackage(`${upstream}/lib/src/tunnel/constants.js`);
  const previousMtu = process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE;
  try {
    delete process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE;
    assert.equal(getRequestedTunnelMtu(), 1280);
    process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE = '1500';
    assert.equal(getRequestedTunnelMtu(), 1500);
    process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE = '100';
    assert.equal(getRequestedTunnelMtu(), 1280);
    process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE = '70000';
    assert.equal(getRequestedTunnelMtu(), 65000);
    process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE = 'invalid';
    assert.equal(getRequestedTunnelMtu(), 1280);
  } finally {
    if (previousMtu === undefined) {
      delete process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE;
    } else {
      process.env.APPIUM_TUNTAP_MTU_REQUEST_SIZE = previousMtu;
    }
  }

  const forwarder = new api.TunnelForwarder();
  await assert.rejects(forwarder.handshake(1280), /Tunnel forwarder is not connected/);
  assert.throws(() => forwarder.startForwarding({ forwardingHandle: null }), /Tunnel forwarder is not connected/);
  assert.doesNotThrow(() => forwarder.stop());
  assert.doesNotThrow(() => forwarder.stop());

  const manager = new api.TunnelManager();
  const firstStop = manager.stop();
  const secondStop = manager.stop();
  assert.ok(firstStop instanceof Promise);
  assert.ok(secondStop instanceof Promise);
  await Promise.all([firstStop, secondStop]);
  await manager.stop();

  if (process.platform !== 'win32') {
    await checkTlsCredentialRejection(api);
  }

  const addon = packageRequire(prebuildPath);
  assert.equal(typeof addon.TunDevice, 'function');
  assert.equal(typeof addon.TunnelForwarder, 'function');
  assert.equal(typeof addon.getInterfaceStats, 'function');
  const rawTun = new addon.TunDevice('');
  assert.equal(rawTun.getName(), '');
  assert.equal(rawTun.getFd(), -1);
  assert.equal(rawTun.isOpen(), false);
  assert.throws(() => rawTun.read(64), /Device not open/);
  assert.throws(() => rawTun.write(Buffer.from([0])), /Device not open/);
  assert.throws(() => rawTun.getStats(), /Device not open/);
  assert.throws(() => rawTun.getForwardingHandle(), /Device not open/);
  assert.equal(rawTun.close(), true);
  assert.throws(() => addon.getInterfaceStats(''), TypeError);
  assert.throws(() => addon.getInterfaceStats('ohos-appium-tuntap-missing-if'), Error);
  const rawForwarder = new addon.TunnelForwarder();
  for (const method of ['connect', 'connectHost', 'connectPsk', 'connectPskHost', 'handshake', 'startForwarding', 'stop']) {
    assert.equal(typeof rawForwarder[method], 'function', `missing native TunnelForwarder method ${method}`);
  }
  rawForwarder.stop();

  if (process.platform !== 'win32') {
    const sharedObjects = process.report?.getReport?.().sharedObjects ?? [];
    const expected = realpathSync(prebuildPath);
    assert.ok(
      sharedObjects.some((file) => {
        try {
          return realpathSync(file) === expected;
        } catch {
          return resolve(file) === prebuildPath;
        }
      }),
      'the packaged native addon must be loaded by the installed package',
    );
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      platform: process.platform,
      arch: process.arch,
      exports: expectedExports.length,
      nativeAddonLoaded: true,
      errorHierarchy: true,
      mtuValidation: true,
      tunnelStateManagement: true,
      tlsCredentialRejection: process.platform !== 'win32',
    },
    assets: [],
  };
}
