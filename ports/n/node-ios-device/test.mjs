// @test-platforms: openharmony
// @test-platform-reason: Upstream only builds a macOS addon against Apple MobileDevice.framework and CoreFoundation; this port routes OpenHarmony to a usbmuxd protocol backend, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

const upstream = 'node-ios-device';
const portPackage = '@ohos-npm-ports/node-ios-device';
const backendFile = 'openharmony-backend.mjs';
const expectedExports = ['ForwardHandle', 'WatchHandle', 'forward', 'install', 'list', 'watch'];
const expectedDeviceKeys = [
  'buildVersion',
  'cpuArchitecture',
  'deviceClass',
  'deviceColor',
  'hardwareModel',
  'interfaces',
  'modelNumber',
  'name',
  'productType',
  'productVersion',
  'serialNumber',
  'trustedHostAttached',
  'udid',
].sort();

const serverSource = String.raw`
const { createServer } = require('node:net');
const { parentPort } = require('node:worker_threads');

const devices = new Map();
const requests = [];
const sockets = new Set();

function escapeXml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function encodePlistValue(value) {
  if (typeof value === 'string') return '<string>' + escapeXml(value) + '</string>';
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? '<integer>' + value + '</integer>' : '<real>' + value + '</real>';
  }
  if (Array.isArray(value)) return '<array>' + value.map(encodePlistValue).join('') + '</array>';
  if (value && typeof value === 'object') {
    return '<dict>' + Object.entries(value)
      .map(([key, item]) => '<key>' + escapeXml(key) + '</key>' + encodePlistValue(item))
      .join('') + '</dict>';
  }
  throw new TypeError('Unsupported test plist value: ' + String(value));
}

function framePlist(value, tag) {
  const payload = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    + '<plist version="1.0">' + encodePlistValue(value) + '</plist>',
    'utf8',
  );
  const header = Buffer.alloc(16);
  header.writeUInt32LE(16 + payload.length, 0);
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(8, 8);
  header.writeUInt32LE(tag, 12);
  return Buffer.concat([header, payload]);
}

function parseRequest(xml) {
  const messageType = xml.match(/<key>MessageType<\/key>\s*<string>([^<]*)<\/string>/)?.[1];
  const integer = (key) => {
    const match = xml.match(new RegExp('<key>' + key + '</key>\\s*<integer>(-?\\d+)</integer>'));
    return match ? Number(match[1]) : undefined;
  };
  return {
    MessageType: messageType,
    DeviceID: integer('DeviceID'),
    PortNumber: integer('PortNumber'),
    hasClientVersion: xml.includes('<key>ClientVersionString</key>'),
    hasProgName: xml.includes('<key>ProgName</key>'),
    hasLibVersion: xml.includes('<key>kLibUSBMuxVersion</key>'),
  };
}

const server = createServer((socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  socket.on('error', () => {});
  let buffer = Buffer.alloc(0);
  let relay = false;
  socket.on('data', (chunk) => {
    if (relay) return;
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    while (!relay && buffer.length >= 16) {
      const length = buffer.readUInt32LE(0);
      if (length < 16 || length > 1024 * 1024) {
        socket.destroy();
        return;
      }
      if (buffer.length < length) return;
      const packet = buffer.subarray(0, length);
      buffer = buffer.subarray(length);
      if (packet.readUInt32LE(4) !== 1 || packet.readUInt32LE(8) !== 8) {
        socket.destroy();
        return;
      }
      const tag = packet.readUInt32LE(12);
      const request = parseRequest(packet.subarray(16).toString('utf8'));
      requests.push(request);
      if (request.MessageType === 'ListDevices') {
        const deviceList = [...devices.entries()].map(([deviceId, properties]) => ({
          MessageType: 'Attached',
          DeviceID: deviceId,
          Properties: properties,
        }));
        socket.write(framePlist({ DeviceList: deviceList }, tag));
      } else if (request.MessageType === 'Connect') {
        const port = ((request.PortNumber & 0xff) << 8) | ((request.PortNumber >> 8) & 0xff);
        if (!devices.has(request.DeviceID)) {
          socket.write(framePlist({ MessageType: 'Result', Number: 2 }, tag));
        } else if (port === 4242) {
          relay = true;
          socket.write(Buffer.concat([
            framePlist({ MessageType: 'Result', Number: 0 }, tag),
            Buffer.from('alpha\nbeta\n', 'utf8'),
          ]));
        } else if (port === 4243) {
          relay = true;
          socket.write(framePlist({ MessageType: 'Result', Number: 0 }, tag));
          setTimeout(() => {
            if (socket.destroyed) return;
            socket.write('gamma\ndelta\r\n');
            setTimeout(() => {
              if (socket.destroyed) return;
              socket.write('epsilon\n');
              socket.end();
            }, 20);
          }, 10);
        } else {
          socket.end(framePlist({ MessageType: 'Result', Number: 3 }, tag));
        }
      } else {
        socket.end(framePlist({ MessageType: 'Result', Number: 1 }, tag));
      }
    }
  });
});

server.listen(0, '127.0.0.1', () => {
  parentPort.postMessage({ type: 'ready', port: server.address().port });
});

parentPort.on('message', (message) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'set') {
    devices.clear();
    for (const [id, properties] of message.entries) devices.set(id, properties);
    parentPort.postMessage({ type: 'ack', id: message.id });
  } else if (message.type === 'set-device') {
    devices.set(message.id, message.properties);
    parentPort.postMessage({ type: 'ack', id: message.id });
  } else if (message.type === 'remove-device') {
    devices.delete(message.id);
    parentPort.postMessage({ type: 'ack', id: message.id });
  } else if (message.type === 'clear') {
    devices.clear();
    parentPort.postMessage({ type: 'ack', id: message.id });
  } else if (message.type === 'requests') {
    parentPort.postMessage({ type: 'requests', id: message.id, requests: [...requests] });
  } else if (message.type === 'close') {
    for (const socket of sockets) socket.destroy();
    server.close(() => parentPort.postMessage({ type: 'ack', id: message.id }));
  }
});
`;

async function createMockUsbmuxd() {
  const worker = new Worker(serverSource, { eval: true });
  let nextId = 1;
  const pending = new Map();
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolveReady, rejectReady) => {
    readyResolve = resolveReady;
    readyReject = rejectReady;
  });
  worker.on('message', (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') {
      readyResolve(message.port);
      return;
    }
    const pendingCall = pending.get(message.id);
    if (!pendingCall) return;
    pending.delete(message.id);
    if (message.type === 'ack') pendingCall.resolve({});
    else if (message.type === 'requests') pendingCall.resolve({ requests: message.requests });
  });
  worker.on('error', rejectAll);
  function rejectAll(error) {
    readyReject(error);
    for (const pendingCall of pending.values()) pendingCall.reject(error);
    pending.clear();
  }
  const call = (message) => new Promise((resolveCall, rejectCall) => {
    const id = nextId;
    nextId += 1;
    pending.set(id, { resolve: resolveCall, reject: rejectCall });
    worker.postMessage({ ...message, id });
  });
  const port = await ready;
  return {
    port,
    set(entries) {
      return call({ type: 'set', entries });
    },
    setDevice(id, properties) {
      return call({ type: 'set-device', id, properties });
    },
    removeDevice(id) {
      return call({ type: 'remove-device', id });
    },
    clear() {
      return call({ type: 'clear' });
    },
    async getRequests() {
      const result = await call({ type: 'requests' });
      return result.requests;
    },
    async close() {
      await call({ type: 'close' });
      await worker.terminate();
    },
  };
}

function defaultDeviceEntries() {
  return [
    [7, {
      SerialNumber: 'mock-usb-1',
      ConnectionType: 'USB',
      DeviceName: 'Mock Phone',
      BuildVersion: '22B83',
      CPUArchitecture: 'arm64e',
      DeviceClass: 'iPhone',
      DeviceColor: '1',
      HardwareModel: 'D63AP',
      ModelNumber: 'MTQH3',
      ProductType: 'iPhone15,2',
      ProductVersion: '18.1',
      TrustedHostAttached: true,
    }],
    [8, {
      SerialNumber: 'mock-usb-1',
      ConnectionType: 'Network',
    }],
    [9, {
      SerialNumber: 'mock-usb-2',
      ConnectionType: 'USB',
    }],
    [10, {
      SerialNumber: 'mock-wifi-1',
      ConnectionType: 'Network',
    }],
  ];
}

function assertNoSymlinks(directory) {
  const stack = [directory];
  while (stack.length > 0) {
    const current = stack.pop();
    const stat = lstatSync(current);
    assert.equal(stat.isSymbolicLink(), false, `published package contains symlink: ${current}`);
    if (stat.isDirectory()) {
      for (const name of readdirSync(current)) {
        stack.push(join(current, name));
      }
    }
  }
}

function collectData(handle, count, timeoutMs = 5000) {
  return new Promise((resolveData, rejectData) => {
    const lines = [];
    const timer = setTimeout(() => {
      handle.off('data', onData);
      rejectData(new Error(`Timed out waiting for ${count} data events`));
    }, timeoutMs);
    const onData = (line) => {
      lines.push(line);
      if (lines.length === count) {
        clearTimeout(timer);
        handle.off('data', onData);
        resolveData(lines);
      }
    };
    handle.on('data', onData);
  });
}

function waitForEnd(handle, timeoutMs = 5000) {
  return new Promise((resolveEnd, rejectEnd) => {
    const timer = setTimeout(() => rejectEnd(new Error('Timed out waiting for end event')), timeoutMs);
    handle.once('end', () => {
      clearTimeout(timer);
      resolveEnd();
    });
  });
}

async function waitForChange(changes, startIndex, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (let index = startIndex; index < changes.length; index += 1) {
      if (predicate(changes[index])) {
        return { value: changes[index], index };
      }
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
  }
  throw new Error(`Timed out waiting for device change (${changes.length} changes observed)`);
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  importPackage,
  resolvePackage,
  run,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  let packageRoot = dirname(resolvePackage(upstream));
  let manifestPath = join(packageRoot, 'package.json');
  let pkg;
  for (;;) {
    if (existsSync(manifestPath)) {
      const candidate = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (candidate.name === upstream || candidate.name === portPackage) {
        pkg = candidate;
        break;
      }
    }
    const parent = dirname(packageRoot);
    if (parent === packageRoot) throw new Error(`Cannot locate installed package manifest for ${upstream}`);
    packageRoot = parent;
    manifestPath = join(packageRoot, 'package.json');
  }
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  if (mode === 'overrides') {
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.main, './dist/index.mjs');
    assert.equal(pkg.types, './dist/index.d.mts');
    assert.equal(pkg.gypfile, false, 'OpenHarmony consumers must not trigger node-gyp');
    assert.equal(pkg.scripts, undefined, 'upstream development/macOS scripts must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const entry of ['dist', 'bin/node-ios-device', backendFile, 'media']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.ok(!pkg.files.includes('binding.gyp'));
    assert.ok(!pkg.files.some((entry) => entry.startsWith('src')));
    assert.ok(!pkg.files.some((entry) => entry.startsWith('scripts')));
    assert.equal(typeof pkg.dependencies?.snooplogg, 'string');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false);
    assert.equal(existsSync(join(packageRoot, 'src')), false);
    assert.equal(existsSync(join(packageRoot, 'scripts')), false);

    const loaderSource = readFileSync(join(packageRoot, 'dist', 'index.mjs'), 'utf8');
    assert.match(loaderSource, /process\.platform===`openharmony`/);
    assert.match(loaderSource, /\.\.\/openharmony-backend\.mjs/);
    const backendPath = join(packageRoot, backendFile);
    const backendStat = lstatSync(backendPath);
    assert.ok(backendStat.isFile() && !backendStat.isSymbolicLink() && backendStat.size > 0);
    const backendSource = readFileSync(backendPath, 'utf8');
    for (const marker of [
      'usbmuxd',
      'ListDevices',
      'Connect',
      'PortNumber',
      'USBMUXD_SOCKET_ADDRESS',
      'NODE_IOS_DEVICE_USBMUXD',
      'ERR_IOS_DEVICE_INSTALL_UNSUPPORTED',
    ]) {
      assert.ok(backendSource.includes(marker), `OpenHarmony backend must contain ${marker}`);
    }
    assertNoSymlinks(packageRoot);
  }

  const mock = await createMockUsbmuxd();
  const savedEnvironment = new Map([
    'USBMUXD_SOCKET_ADDRESS',
    'NODE_IOS_DEVICE_USBMUXD',
    'NODE_IOS_DEVICE_POLL_INTERVAL_MS',
  ].map((name) => [name, process.env[name]]));
  const workDir = mkdtempSync(join(tmpdir(), 'node-ios-device-port-'));
  let watchHandle;
  try {
    process.env.USBMUXD_SOCKET_ADDRESS = `127.0.0.1:${mock.port}`;
    delete process.env.NODE_IOS_DEVICE_USBMUXD;
    process.env.NODE_IOS_DEVICE_POLL_INTERVAL_MS = '80';
    await mock.set(defaultDeviceEntries());

    const api = await importPackage(upstream);
    assert.deepEqual(Object.keys(api).sort(), expectedExports);
    for (const name of ['ForwardHandle', 'WatchHandle', 'forward', 'install', 'list', 'watch']) {
      assert.equal(typeof api[name], 'function', `${name} must be exported as a function`);
    }

    const devices = api.list();
    assert.equal(devices.length, 3, 'duplicate usbmux entries for one UDID must merge');
    for (const device of devices) {
      assert.deepEqual(Object.keys(device).sort(), expectedDeviceKeys);
    }
    const usbDevice = devices.find((device) => device.udid === 'mock-usb-1');
    assert.ok(usbDevice);
    assert.deepEqual(usbDevice.interfaces, ['USB', 'Wi-Fi']);
    assert.equal(usbDevice.name, 'Mock Phone');
    assert.equal(usbDevice.buildVersion, '22B83');
    assert.equal(usbDevice.cpuArchitecture, 'arm64e');
    assert.equal(usbDevice.deviceClass, 'iPhone');
    assert.equal(usbDevice.deviceColor, 'Black');
    assert.equal(usbDevice.hardwareModel, 'D63AP');
    assert.equal(usbDevice.modelNumber, 'MTQH3');
    assert.equal(usbDevice.productType, 'iPhone15,2');
    assert.equal(usbDevice.productVersion, '18.1');
    assert.equal(usbDevice.serialNumber, 'mock-usb-1');
    assert.equal(usbDevice.trustedHostAttached, true);
    const minimalDevice = devices.find((device) => device.udid === 'mock-usb-2');
    assert.ok(minimalDevice);
    assert.deepEqual(minimalDevice.interfaces, ['USB']);
    assert.equal(minimalDevice.name, '');
    assert.equal(minimalDevice.serialNumber, 'mock-usb-2');
    assert.equal(minimalDevice.trustedHostAttached, false);
    const wifiDevice = devices.find((device) => device.udid === 'mock-wifi-1');
    assert.ok(wifiDevice);
    assert.deepEqual(wifiDevice.interfaces, ['Wi-Fi']);

    assert.throws(() => api.forward(), /Expected udid to be a non-empty string/);
    assert.throws(() => api.forward('mock-usb-1', '4242'), /Expected port to be a number/);
    assert.throws(() => api.forward('missing-udid', 4242), /Device "missing-udid" not found/);
    assert.throws(() => api.forward('mock-wifi-1', 4242), /Port forward requires a USB connected iOS device/);
    assert.throws(() => api.forward('mock-usb-1', 70000), /Expected port to be a number between 1 and 65535/);
    assert.throws(() => api.forward('mock-usb-1', 4244), /Failed to connect to port 4244/);

    const forwardHandle = api.forward('mock-usb-1', 4242);
    assert.ok(forwardHandle instanceof api.ForwardHandle);
    assert.equal(forwardHandle.udid, 'mock-usb-1');
    assert.equal(forwardHandle.port, 4242);
    const relayed = await collectData(forwardHandle, 2);
    assert.deepEqual(relayed, ['alpha', 'beta']);
    forwardHandle.stop();

    const finiteHandle = api.forward('mock-usb-1', 4243);
    const finiteData = collectData(finiteHandle, 3);
    const finiteEnd = waitForEnd(finiteHandle);
    assert.deepEqual(await finiteData, ['gamma', 'delta', 'epsilon']);
    await finiteEnd;
    finiteHandle.stop();

    const appPath = join(workDir, 'Demo.app');
    mkdirSync(appPath);
    writeFileSync(join(appPath, 'PkgInfo'), 'APPL????');
    assert.throws(() => api.install('', appPath), /Expected udid to be a non-empty string/);
    assert.throws(() => api.install('mock-usb-1', ''), /Expected app path to be a non-empty string/);
    assert.throws(() => api.install('mock-usb-1', join(workDir, 'Missing.app')), /App not found:/);
    assert.throws(() => api.install('mock-usb-1', workDir), /Invalid app:/);
    assert.throws(() => api.install('missing-udid', appPath), /Device "missing-udid" not found/);
    assert.throws(
      () => api.install('mock-usb-1', appPath),
      (error) => error?.code === 'ERR_IOS_DEVICE_INSTALL_UNSUPPORTED'
        && /unavailable on OpenHarmony/.test(error.message),
    );

    await mock.clear();
    const changes = [];
    watchHandle = api.watch();
    assert.ok(watchHandle instanceof api.WatchHandle);
    watchHandle.on('change', (list) => {
      changes.push(list);
    });
    const initial = await waitForChange(changes, 0, (list) => Array.isArray(list) && list.length === 0);
    let cursor = initial.index + 1;
    await mock.setDevice(21, { SerialNumber: 'watch-udid', ConnectionType: 'USB' });
    const attached = await waitForChange(
      changes,
      cursor,
      (list) => list.some((device) => device.udid === 'watch-udid' && device.interfaces.length === 1),
    );
    assert.equal(attached.value[0].interfaces[0], 'USB');
    cursor = attached.index + 1;
    await mock.setDevice(22, { SerialNumber: 'watch-udid', ConnectionType: 'Network' });
    const dual = await waitForChange(
      changes,
      cursor,
      (list) => list.some((device) => device.udid === 'watch-udid' && device.interfaces.length === 2),
    );
    assert.deepEqual(dual.value[0].interfaces, ['USB', 'Wi-Fi']);
    cursor = dual.index + 1;
    await mock.clear();
    await waitForChange(changes, cursor, (list) => list.length === 0);
    watchHandle.stop();
    watchHandle = undefined;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
    const countAfterStop = changes.length;
    await mock.setDevice(23, { SerialNumber: 'after-stop', ConnectionType: 'USB' });
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
    assert.equal(changes.length, countAfterStop, 'watch must not emit changes after stop()');

    await mock.set(defaultDeviceEntries());
    const binEntry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['node-ios-device'];
    assert.equal(typeof binEntry, 'string', 'package must expose the node-ios-device CLI');
    const binPath = resolve(packageRoot, binEntry);
    const cliVersion = run(process.execPath, [binPath, '--version'], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
    });
    assert.equal(cliVersion.stdout.trim(), expectedVersion);
    const cliList = run(process.execPath, [binPath, 'list'], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
    });
    const listed = JSON.parse(cliList.stdout);
    assert.ok(Array.isArray(listed) && listed.some((device) => device.udid === 'mock-usb-1'));

    const requests = await mock.getRequests();
    assert.ok(requests.length > 0, 'mock usbmuxd received no protocol requests');
    for (const request of requests) {
      assert.ok(request.hasClientVersion, 'request must include ClientVersionString');
      assert.ok(request.hasProgName, 'request must include ProgName');
      assert.ok(request.hasLibVersion, 'request must include kLibUSBMuxVersion');
    }
    assert.ok(requests.some((request) => request.MessageType === 'ListDevices'));
    assert.ok(requests.some((request) => request.MessageType === 'Connect'
      && request.PortNumber === (((4242 & 0xff) << 8) | (4242 >> 8))));

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        exports: expectedExports.length,
        usbmuxList: true,
        watch: true,
        forward: true,
        installUnavailable: true,
        cli: true,
        openHarmonyBackend: true,
      },
      assets: [],
    };
  } finally {
    try {
      watchHandle?.stop();
    } catch {
      // The watcher may already be stopped by a failed assertion.
    }
    for (const [name, value] of savedEnvironment) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await mock.close();
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
