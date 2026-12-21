import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';

const PLIST_MESSAGE = 8;
const HEADER_SIZE = 16;
const SOCKET_TIMEOUT_MS = 3000;
const FORWARD_TIMEOUT_MS = 8000;
const ERROR_BUFFER_SIZE = 4096;
const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_USBMUXD_PATHS = ['/var/run/usbmuxd', '/run/usbmuxd'];

let logger = null;
const watchers = new Map();
let watchTimer = null;
let pollPromise = null;
const forwardConnections = new Map();

function debug(namespace, message) {
  if (logger) {
    logger(namespace, message);
  }
}

function parseHostPort(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end === -1 || trimmed[end + 1] !== ':') {
      throw new Error(`Invalid usbmuxd TCP address: ${value}`);
    }
    const port = Number(trimmed.slice(end + 2));
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid usbmuxd TCP port: ${value}`);
    }
    return { type: 'tcp', host: trimmed.slice(1, end), port };
  }
  const separator = trimmed.lastIndexOf(':');
  if (separator === -1) {
    throw new Error(`Invalid usbmuxd TCP address: ${value}`);
  }
  const host = trimmed.slice(0, separator);
  const port = Number(trimmed.slice(separator + 1));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid usbmuxd TCP address: ${value}`);
  }
  return { type: 'tcp', host, port };
}

function parseEndpoint(value) {
  if (value.startsWith('UNIX:')) {
    return { type: 'unix', path: value.slice(5) };
  }
  if (value.startsWith('unix:')) {
    return { type: 'unix', path: value.slice(5) };
  }
  if (value.startsWith('tcp://')) {
    return parseHostPort(value.slice(6));
  }
  if (value.startsWith('/') || value.startsWith('.')) {
    return { type: 'unix', path: value };
  }
  if (value.includes(':')) {
    return parseHostPort(value);
  }
  return { type: 'unix', path: value };
}

function usbmuxdEndpoints() {
  const configured = [
    process.env.NODE_IOS_DEVICE_USBMUXD,
    process.env.USBMUXD_SOCKET_ADDRESS,
  ].filter((value) => typeof value === 'string' && value.trim().length > 0);
  if (configured.length > 0) {
    return configured.map(parseEndpoint);
  }
  return [
    ...DEFAULT_USBMUXD_PATHS.map((path) => ({ type: 'unix', path })),
    { type: 'tcp', host: '127.0.0.1', port: 27015 },
  ];
}

function connectEndpoint(endpoint, timeoutMs) {
  return new Promise((resolveConnect, rejectConnect) => {
    const socket = endpoint.type === 'unix'
      ? net.createConnection({ path: endpoint.path })
      : net.createConnection({ host: endpoint.host, port: endpoint.port });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const error = new Error(`Timed out connecting to usbmuxd at ${endpoint.type === 'unix' ? endpoint.path : `${endpoint.host}:${endpoint.port}`}`);
      error.code = 'ETIMEDOUT';
      rejectConnect(error);
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('error', onError);
    };
    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveConnect(socket);
    };
    const onError = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      rejectConnect(error);
    };
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

function isEndpointUnavailable(error) {
  return [
    'ENOENT',
    'ECONNREFUSED',
    'EACCES',
    'EPERM',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENETUNREACH',
  ].includes(error?.code);
}

function escapeXml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function encodePlistValue(value) {
  if (typeof value === 'string') {
    return `<string>${escapeXml(value)}</string>`;
  }
  if (typeof value === 'boolean') {
    return value ? '<true/>' : '<false/>';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Unsupported plist number: ${value}`);
    }
    return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`;
  }
  if (Array.isArray(value)) {
    return `<array>${value.map(encodePlistValue).join('')}</array>`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .map(([key, item]) => `<key>${escapeXml(key)}</key>${encodePlistValue(item)}`)
      .join('');
    return `<dict>${entries}</dict>`;
  }
  throw new TypeError(`Unsupported plist value: ${String(value)}`);
}

function encodePlist(value) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n`
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + `<plist version="1.0">${encodePlistValue(value)}</plist>\n`;
}

function decodeXmlEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x')) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return match;
  });
}

function parsePlist(xml) {
  let index = 0;
  const skipMisc = () => {
    while (index < xml.length) {
      if (xml.startsWith('<?', index)) {
        const end = xml.indexOf('?>', index + 2);
        if (end === -1) throw new Error('Unterminated XML processing instruction');
        index = end + 2;
      } else if (xml.startsWith('<!--', index)) {
        const end = xml.indexOf('-->', index + 4);
        if (end === -1) throw new Error('Unterminated XML comment');
        index = end + 3;
      } else if (xml.startsWith('<!DOCTYPE', index)) {
        const end = xml.indexOf('>', index + 9);
        if (end === -1) throw new Error('Unterminated XML doctype');
        index = end + 1;
      } else if (/\s/.test(xml[index])) {
        index += 1;
      } else {
        break;
      }
    }
  };
  const readTag = () => {
    if (xml[index] !== '<') {
      throw new Error(`Expected XML tag at offset ${index}`);
    }
    const end = xml.indexOf('>', index + 1);
    if (end === -1) throw new Error('Unterminated XML tag');
    const raw = xml.slice(index + 1, end).trim();
    index = end + 1;
    return raw;
  };
  const readTextElement = (name) => {
    const closing = `</${name}>`;
    const end = xml.indexOf(closing, index);
    if (end === -1) throw new Error(`Unterminated <${name}> element`);
    const raw = xml.slice(index, end);
    index = end + closing.length;
    return decodeXmlEntities(raw);
  };
  const parseValue = () => {
    skipMisc();
    const tag = readTag();
    if (tag === '/dict' || tag === '/array' || tag === '/plist') {
      throw new Error(`Unexpected closing tag </${tag.slice(1)}>`);
    }
    const selfClosing = tag.endsWith('/');
    const name = selfClosing ? tag.slice(0, -1).trim() : tag;
    if (name === 'true') return true;
    if (name === 'false') return false;
    if (selfClosing) {
      if (name === 'dict') return {};
      if (name === 'array') return [];
      if (name === 'string' || name === 'date') return '';
      if (name === 'data') return Buffer.alloc(0);
    }
    if (name === 'string') return readTextElement('string');
    if (name === 'integer') return Number.parseInt(readTextElement('integer').trim(), 10);
    if (name === 'real') return Number.parseFloat(readTextElement('real').trim());
    if (name === 'data') return Buffer.from(readTextElement('data').replace(/\s+/g, ''), 'base64');
    if (name === 'date') return readTextElement('date').trim();
    if (name === 'dict') {
      const result = {};
      for (;;) {
        skipMisc();
        if (xml.startsWith('</dict>', index)) {
          index += '</dict>'.length;
          return result;
        }
        const keyTag = readTag();
        if (keyTag !== 'key') throw new Error(`Expected <key> in plist dict, got <${keyTag}>`);
        const key = readTextElement('key');
        result[key] = parseValue();
      }
    }
    if (name === 'array') {
      const result = [];
      for (;;) {
        skipMisc();
        if (xml.startsWith('</array>', index)) {
          index += '</array>'.length;
          return result;
        }
        result.push(parseValue());
      }
    }
    throw new Error(`Unsupported plist element <${name}>`);
  };
  skipMisc();
  if (!xml.startsWith('<plist', index)) {
    throw new Error('Missing plist root element');
  }
  readTag();
  const value = parseValue();
  skipMisc();
  if (!xml.startsWith('</plist>', index)) {
    throw new Error('Missing closing plist element');
  }
  return value;
}

function writePlistPacket(socket, value, tag) {
  const payload = Buffer.from(encodePlist(value), 'utf8');
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt32LE(HEADER_SIZE + payload.length, 0);
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(PLIST_MESSAGE, 8);
  header.writeUInt32LE(tag, 12);
  socket.write(Buffer.concat([header, payload]));
}

function readPacket(socket, timeoutMs) {
  return new Promise((resolvePacket, rejectPacket) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPacket(new Error('Timed out waiting for usbmuxd response'));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      socket.off('end', onClose);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPacket(error);
    };
    const finish = () => {
      if (settled) return;
      const length = buffer.readUInt32LE(0);
      if (length < HEADER_SIZE || length > 16 * 1024 * 1024) {
        fail(new Error(`Invalid usbmuxd packet length: ${length}`));
        return;
      }
      if (buffer.length < length) return;
      const packet = buffer.subarray(0, length);
      const remainder = Buffer.from(buffer.subarray(length));
      const result = {
        version: packet.readUInt32LE(4),
        message: packet.readUInt32LE(8),
        tag: packet.readUInt32LE(12),
        payload: packet.subarray(HEADER_SIZE),
        remainder,
      };
      if (result.version !== 1) {
        fail(new Error(`Unsupported usbmuxd protocol version: ${result.version}`));
        return;
      }
      settled = true;
      cleanup();
      socket.pause();
      resolvePacket(result);
    };
    const onData = (chunk) => {
      if (settled) return;
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length >= 4) {
        finish();
      }
    };
    const onError = (error) => fail(error);
    const onClose = () => fail(new Error('usbmuxd closed the connection before replying'));
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.once('end', onClose);
    socket.resume();
  });
}

function clientMessage(type, extra = {}) {
  return {
    ClientVersionString: 'node-ios-device OpenHarmony backend',
    MessageType: type,
    ProgName: 'node-ios-device',
    kLibUSBMuxVersion: 3,
    ...extra,
  };
}

function htons(port) {
  return ((port & 0xff) << 8) | ((port >> 8) & 0xff);
}

function normalizeDeviceColor(value) {
  switch (value) {
    case '0':
      return 'White';
    case '1':
      return 'Black';
    case '2':
      return 'Silver';
    case '3':
      return 'Gold';
    case '4':
      return 'Rose Gold';
    case '5':
      return 'Jet Black';
    default:
      return value;
  }
}

function normalizeDeviceEntries(entries) {
  const byUdid = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.MessageType && entry.MessageType !== 'Attached') continue;
    const properties = entry.Properties && typeof entry.Properties === 'object' ? entry.Properties : {};
    const rawUdid = properties.SerialNumber ?? entry.SerialNumber ?? properties.UDID ?? entry.UDID;
    if (rawUdid === undefined || rawUdid === null) continue;
    const udid = String(rawUdid).trim();
    if (!udid) continue;
    const connectionType = String(properties.ConnectionType ?? entry.ConnectionType ?? 'USB');
    const iface = /^(?:network|wifi|wi-fi)$/i.test(connectionType) ? 'Wi-Fi' : 'USB';
    const deviceId = Number(entry.DeviceID ?? properties.DeviceID);
    let record = byUdid.get(udid);
    if (!record) {
      record = {
        udid,
        entry,
        properties: { ...properties },
        interfaces: new Set(),
        ids: {},
      };
      byUdid.set(udid, record);
    } else {
      for (const [key, value] of Object.entries(properties)) {
        if (!(key in record.properties) && value !== undefined && value !== null) {
          record.properties[key] = value;
        }
      }
    }
    record.interfaces.add(iface);
    if (Number.isFinite(deviceId) && deviceId > 0) {
      record.ids[iface] = deviceId;
    }
  }
  const devices = [];
  const records = {};
  for (const record of byUdid.values()) {
    const interfaces = ['USB', 'Wi-Fi'].filter((iface) => record.interfaces.has(iface));
    const read = (key) => {
      const value = record.properties[key] ?? record.entry[key];
      return value === undefined || value === null ? '' : String(value);
    };
    const trusted = record.properties.TrustedHostAttached ?? record.entry.TrustedHostAttached;
    devices.push({
      udid: record.udid,
      interfaces,
      name: read('DeviceName'),
      buildVersion: read('BuildVersion'),
      cpuArchitecture: read('CPUArchitecture'),
      deviceClass: read('DeviceClass'),
      deviceColor: normalizeDeviceColor(read('DeviceColor')),
      hardwareModel: read('HardwareModel'),
      modelNumber: read('ModelNumber'),
      productType: read('ProductType'),
      productVersion: read('ProductVersion'),
      serialNumber: read('SerialNumber') || record.udid,
      trustedHostAttached: trusted === true || trusted === 1 || trusted === 'true' || trusted === '1',
    });
    records[record.udid] = {
      udid: record.udid,
      interfaces,
      usbId: record.ids.USB ?? null,
      wifiId: record.ids['Wi-Fi'] ?? null,
    };
  }
  return { devices, records };
}

async function listSnapshotAsync() {
  let protocolError = null;
  for (const endpoint of usbmuxdEndpoints()) {
    let socket = null;
    try {
      socket = await connectEndpoint(endpoint, SOCKET_TIMEOUT_MS);
      writePlistPacket(socket, clientMessage('ListDevices'), 1);
      const reply = await readPacket(socket, SOCKET_TIMEOUT_MS);
      if (reply.message !== PLIST_MESSAGE) {
        throw new Error(`Unexpected usbmuxd reply message type: ${reply.message}`);
      }
      const plist = parsePlist(reply.payload.toString('utf8'));
      if (plist.MessageType === 'Result' && plist.Number !== 0) {
        throw new Error(`usbmuxd rejected ListDevices with result ${plist.Number}`);
      }
      if (plist.DeviceList !== undefined && !Array.isArray(plist.DeviceList)) {
        throw new Error('usbmuxd ListDevices reply has an invalid DeviceList');
      }
      const snapshot = normalizeDeviceEntries(plist.DeviceList ?? []);
      socket.destroy();
      return snapshot;
    } catch (error) {
      socket?.destroy();
      if (isEndpointUnavailable(error)) {
        debug('node-ios-device', `usbmuxd endpoint unavailable: ${error.message}`);
        continue;
      }
      protocolError ??= error;
    }
  }
  if (protocolError) throw protocolError;
  return { devices: [], records: {} };
}

function listSnapshotSync() {
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--list-json'], {
    encoding: 'utf8',
    env: process.env,
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const message = (result.stderr ?? '').trim();
    throw new Error(message || `usbmuxd list failed with exit code ${result.status}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`Invalid usbmuxd list response: ${error.message}`);
  }
  return {
    devices: Array.isArray(parsed?.devices) ? parsed.devices : [],
    records: parsed?.records && typeof parsed.records === 'object' ? parsed.records : {},
  };
}

function watchInterval() {
  const configured = Number(process.env.NODE_IOS_DEVICE_POLL_INTERVAL_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_POLL_INTERVAL_MS;
}

function pollWatchers() {
  if (pollPromise) return pollPromise;
  pollPromise = (async () => {
    let snapshot;
    try {
      snapshot = await listSnapshotAsync();
    } catch (error) {
      debug('node-ios-device', `device watch failed: ${error.message}`);
      return;
    }
    const serialized = JSON.stringify(snapshot.devices);
    for (const [emitFn, previous] of [...watchers]) {
      if (!watchers.has(emitFn) || previous === serialized) continue;
      watchers.set(emitFn, serialized);
      emitFn('change', snapshot.devices);
    }
  })().finally(() => {
    pollPromise = null;
  });
  return pollPromise;
}

function watch(emitFn) {
  if (typeof emitFn !== 'function') {
    throw new TypeError('Expected watch listener to be a function');
  }
  watchers.set(emitFn, null);
  if (!watchTimer) {
    watchTimer = setInterval(() => {
      void pollWatchers();
    }, watchInterval());
  }
  void pollWatchers();
}

function unwatch(emitFn) {
  watchers.delete(emitFn);
  if (watchers.size === 0 && watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
}

async function connectDevicePort(deviceId, port, timeoutMs) {
  let lastError = null;
  for (const endpoint of usbmuxdEndpoints()) {
    let socket = null;
    try {
      socket = await connectEndpoint(endpoint, timeoutMs);
      writePlistPacket(socket, clientMessage('Connect', {
        DeviceID: deviceId,
        PortNumber: htons(port),
      }), 1);
      const reply = await readPacket(socket, timeoutMs);
      if (reply.message !== PLIST_MESSAGE) {
        throw new Error(`Unexpected usbmuxd reply message type: ${reply.message}`);
      }
      const response = parsePlist(reply.payload.toString('utf8'));
      if (response.MessageType !== 'Result' || typeof response.Number !== 'number') {
        throw new Error(`Unexpected usbmuxd Connect reply: ${response.MessageType ?? 'missing MessageType'}`);
      }
      if (response.Number !== 0) {
        socket.destroy();
        throw new Error(`Failed to connect to port ${port} (usbmuxd result ${response.Number})`);
      }
      return { socket, remainder: reply.remainder };
    } catch (error) {
      socket?.destroy();
      lastError = error;
      if (isEndpointUnavailable(error)) {
        debug('node-ios-device', `usbmuxd endpoint unavailable: ${error.message}`);
        continue;
      }
      throw error;
    }
  }
  throw lastError ?? new Error(`Failed to connect to port ${port}`);
}

function relaySocket(socket, remainder) {
  let ended = false;
  const decoder = new StringDecoder('utf8');
  const emitText = (text) => {
    for (const line of text.split(/[\r\n\0]+/)) {
      if (line.length > 0) {
        parentPort.postMessage({ type: 'data', line });
      }
    }
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    socket.destroy();
    parentPort.postMessage({ type: 'end' });
    parentPort.close();
  };
  if (remainder.length > 0) {
    emitText(decoder.write(remainder));
  }
  socket.on('data', (chunk) => {
    emitText(decoder.write(chunk));
  });
  socket.on('end', () => {
    const tail = decoder.end();
    if (tail.length > 0) emitText(tail);
    finish();
  });
  socket.on('close', finish);
  socket.on('error', finish);
  socket.resume();
}

async function runRelayWorker(data) {
  const status = new Int32Array(data.statusBuffer, 0, 2);
  const errorBytes = new Uint8Array(data.statusBuffer, 8);
  const signal = (value, message = '') => {
    if (message) {
      const bytes = Buffer.from(message, 'utf8');
      const length = Math.min(bytes.length, errorBytes.length);
      errorBytes.set(bytes.subarray(0, length));
      Atomics.store(status, 1, length);
    }
    Atomics.store(status, 0, value);
    Atomics.notify(status, 0, 1);
  };
  try {
    const { socket, remainder } = await connectDevicePort(data.deviceId, data.port, SOCKET_TIMEOUT_MS);
    signal(1);
    relaySocket(socket, remainder);
  } catch (error) {
    signal(-1, error?.message ?? String(error));
  }
}

function finishForwardConnection(connection) {
  if (connection.ended) return;
  connection.ended = true;
  if (forwardConnections.get(connection.key) === connection) {
    forwardConnections.delete(connection.key);
  }
  const listeners = [...connection.listeners];
  connection.listeners.clear();
  try {
    for (const listener of listeners) {
      listener('end');
    }
  } finally {
    void connection.worker.terminate();
  }
}

function openForwardConnection(key, port, deviceId) {
  const statusBuffer = new SharedArrayBuffer(8 + ERROR_BUFFER_SIZE);
  const status = new Int32Array(statusBuffer, 0, 2);
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { type: 'relay', deviceId, port, statusBuffer },
  });
  const connection = {
    key,
    worker,
    listeners: new Set(),
    ended: false,
  };
  worker.on('message', (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'data') {
      for (const listener of [...connection.listeners]) {
        if (connection.listeners.has(listener)) {
          listener('data', message.line);
        }
      }
    } else if (message.type === 'end') {
      finishForwardConnection(connection);
    }
  });
  worker.on('error', () => finishForwardConnection(connection));
  worker.on('exit', () => {
    if (!connection.ended) finishForwardConnection(connection);
  });
  const waitResult = Atomics.wait(status, 0, 0, FORWARD_TIMEOUT_MS);
  const state = Atomics.load(status, 0);
  if (waitResult === 'timed-out' || state === 0) {
    connection.ended = true;
    void worker.terminate();
    throw new Error(`Failed to connect to port ${port}`);
  }
  if (state < 0) {
    const length = Atomics.load(status, 1);
    const message = length > 0
      ? Buffer.from(new Uint8Array(statusBuffer, 8, length)).toString('utf8')
      : `Failed to connect to port ${port}`;
    connection.ended = true;
    void worker.terminate();
    throw new Error(message);
  }
  return connection;
}

function startForward(udid, port, emitFn) {
  const key = `${udid}\u0000${port}`;
  let connection = forwardConnections.get(key);
  if (!connection) {
    const snapshot = listSnapshotSync();
    const record = snapshot.records[udid];
    if (!record) {
      throw new Error(`Device "${udid}" not found`);
    }
    if (!record.interfaces.includes('USB') || record.usbId === null) {
      throw new Error('Port forward requires a USB connected iOS device');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Expected port to be a number between 1 and 65535');
    }
    connection = openForwardConnection(key, port, record.usbId);
    forwardConnections.set(key, connection);
  }
  connection.listeners.add(emitFn);
}

function stopForward(udid, port, emitFn) {
  const key = `${udid}\u0000${port}`;
  const connection = forwardConnections.get(key);
  if (!connection) return;
  connection.listeners.delete(emitFn);
  if (connection.listeners.size === 0) {
    connection.ended = true;
    forwardConnections.delete(key);
    void connection.worker.terminate();
  }
}

function init(logFn) {
  if (typeof logFn !== 'function') {
    throw new TypeError('Expected log callback to be a function');
  }
  logger = logFn;
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const url = typeof pkg.homepage === 'string'
    ? pkg.homepage
    : typeof pkg.repository === 'string'
      ? pkg.repository
      : '';
  logger(null, `v${pkg.version} <${url}> (openharmony usbmuxd backend, ${process.version})`);
}

function list() {
  return listSnapshotSync().devices;
}

function install(udid, appPath) {
  const snapshot = listSnapshotSync();
  if (!snapshot.records[udid]) {
    throw new Error(`Device "${udid}" not found`);
  }
  const error = new Error(
    `Installing iOS apps is unavailable on OpenHarmony: Apple MobileDevice.framework and the iOS lockdown/installation_proxy services are required (device "${udid}", app "${appPath}")`,
  );
  error.code = 'ERR_IOS_DEVICE_INSTALL_UNSUPPORTED';
  throw error;
}

const backend = {
  init,
  list,
  install,
  startForward,
  stopForward,
  watch,
  unwatch,
};

export default backend;

const isEntryPoint = isMainThread
  && typeof process.argv[1] === 'string'
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (!isMainThread && workerData?.type === 'relay') {
  await runRelayWorker(workerData);
} else if (isEntryPoint) {
  try {
    const snapshot = await listSnapshotAsync();
    process.stdout.write(JSON.stringify(snapshot));
  } catch (error) {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  }
}
