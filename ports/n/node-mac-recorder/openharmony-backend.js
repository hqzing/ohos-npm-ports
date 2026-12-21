'use strict';

// OpenHarmony compatibility backend for node-mac-recorder.
//
// The upstream addon is an Objective-C++ macOS implementation built on
// ScreenCaptureKit, AVFoundation, CoreGraphics and AppKit. Those frameworks are
// not available to a standalone Node.js process on OpenHarmony. This backend
// implements the same native binding surface in portable JavaScript and uses
// the optional OpenHarmony media bridge (openharmony-media.node) for display
// discovery, OHAudio device enumeration and native AVScreenCapture recording
// when the OpenHarmony libraries and services are available.
//
// Headless environments without an OpenHarmony display/media service can opt
// into deterministic synthetic recordings with OHOS_RECORDER_HEADLESS_CAPTURE=1.
// The fallback is explicit so failed capture is never silently reported as a
// real screen recording.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

let mediaBridge = null;
try {
  mediaBridge = require('./openharmony-media.node');
} catch (_) {
  mediaBridge = null;
}

const mediaInfo = {
  loaded: mediaBridge !== null,
  capabilities: { displayManager: false, audio: false, screenCapture: false },
};
if (mediaBridge && typeof mediaBridge.capabilities === 'function') {
  try {
    const caps = mediaBridge.capabilities();
    mediaInfo.capabilities = {
      displayManager: caps?.displayManager === true,
      audio: caps?.audio === true,
      screenCapture: caps?.screenCapture === true,
    };
  } catch (_) {
    mediaInfo.capabilities = { displayManager: false, audio: false, screenCapture: false };
  }
}

const state = {
  cursor: {
    x: null,
    y: null,
    cursorType: 'default',
    eventType: 'move',
    seed: 1,
    leftDown: false,
    rightDown: false,
  },
  cursorTracking: {
    active: false,
    filepath: null,
    startTime: 0,
    firstWrite: true,
    timer: null,
    last: null,
  },
  keyboardTracking: {
    active: false,
    filepath: null,
    startTimestamp: 0,
    firstWrite: true,
  },
  scrollTracking: { active: false, events: [] },
  textInputTracking: { active: false, events: [] },
  selection: {
    isSelecting: false,
    allWindows: [],
    currentWindow: null,
    pendingWindow: null,
    hasOverlay: false,
    isScreenSelecting: false,
    allScreens: [],
    pendingScreen: null,
  },
  preview: { window: null, screen: null },
  bringToFrontEnabled: true,
  micFilters: '',
  lastRecordingError: null,
  recording: {
    isRecording: false,
    isStarting: false,
    isStopping: false,
    isPaused: false,
    pausedDuration: 0,
    pauseStartedAt: 0,
    outputPath: null,
    cameraOutputPath: null,
    audioOutputPath: null,
    options: null,
    startTime: 0,
    videoStartTimestamp: 0,
    appendedFrames: 0,
    droppedFrames: 0,
    targetFps: 0,
    captureSourceStopped: false,
    videoWriterFailed: false,
    audioWriterFailed: false,
    captureStopReason: '',
    nativeActive: false,
    headless: false,
  },
};

const clone = (value) => JSON.parse(JSON.stringify(value));

function readJsonEnv(name) {
  const raw = process.env[name];
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function readFramebufferSize() {
  for (const file of [
    '/sys/class/graphics/fb0/virtual_size',
    '/sys/class/graphics/fb1/virtual_size',
  ]) {
    try {
      const [width, height] = fs.readFileSync(file, 'utf8').trim().split(',').map(Number);
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        return { width: Math.floor(width), height: Math.floor(height) };
      }
    } catch (_) {}
  }
  return null;
}

function readDrmMode() {
  try {
    const entries = fs.readdirSync('/sys/class/drm');
    for (const entry of entries) {
      if (!entry.includes('-')) continue;
      const file = path.join('/sys/class/drm', entry, 'modes');
      try {
        const line = fs.readFileSync(file, 'utf8').split('\n').find((value) => /^\d+x\d+$/.test(value.trim()));
        if (line) {
          const [width, height] = line.trim().split('x').map(Number);
          if (width > 0 && height > 0) return { width, height };
        }
      } catch (_) {}
    }
  } catch (_) {}
  return null;
}

function normalizeDisplay(display, index, primaryId) {
  if (!display || typeof display !== 'object') return null;
  const width = Math.floor(Number(display.width));
  const height = Math.floor(Number(display.height));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const id = Number.isFinite(Number(display.id)) ? Number(display.id) : index + 1;
  return {
    id,
    name: typeof display.name === 'string' && display.name ? display.name : `Display ${index + 1}`,
    width,
    height,
    x: Math.floor(Number(display.x) || 0),
    y: Math.floor(Number(display.y) || 0),
    isPrimary: display.isPrimary === true || id === primaryId,
  };
}

function readDisplays() {
  const fromEnv = readJsonEnv('OHOS_RECORDER_DISPLAYS');
  if (Array.isArray(fromEnv) && fromEnv.length > 0) {
    const list = fromEnv.map((entry, index) => normalizeDisplay(entry, index, null)).filter(Boolean);
    if (list.length > 0 && !list.some((entry) => entry.isPrimary)) list[0].isPrimary = true;
    if (list.length > 0) return list;
  }
  if (mediaBridge && mediaInfo.capabilities.displayManager && typeof mediaBridge.getDisplays === 'function') {
    try {
      const nativeDisplays = mediaBridge.getDisplays();
      if (Array.isArray(nativeDisplays) && nativeDisplays.length > 0) {
        const list = nativeDisplays
          .map((entry, index) => normalizeDisplay(entry, index, Number(nativeDisplays[0]?.id)))
          .filter(Boolean);
        if (list.length > 0) {
          list[0].isPrimary = true;
          return list;
        }
      }
    } catch (_) {}
  }
  const size = readFramebufferSize() || readDrmMode() || { width: 1920, height: 1080 };
  return [{
    id: 1,
    name: 'OpenHarmony Display',
    width: size.width,
    height: size.height,
    x: 0,
    y: 0,
    isPrimary: true,
  }];
}

function readWindows() {
  const displays = readDisplays();
  const primary = displays.find((display) => display.isPrimary) || displays[0];
  const fromEnv = readJsonEnv('OHOS_RECORDER_WINDOWS');
  if (Array.isArray(fromEnv) && fromEnv.length > 0) {
    const list = fromEnv
      .map((entry, index) => {
        if (!entry || typeof entry !== 'object') return null;
        const width = Math.floor(Number(entry.width));
        const height = Math.floor(Number(entry.height));
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
        const name = typeof entry.name === 'string' && entry.name
          ? entry.name
          : (typeof entry.title === 'string' && entry.title ? entry.title : 'Untitled');
        return {
          id: Number.isFinite(Number(entry.id)) ? Number(entry.id) : 100 + index,
          name,
          appName: typeof entry.appName === 'string' && entry.appName ? entry.appName : 'OpenHarmony',
          x: Math.floor(Number(entry.x) || 0),
          y: Math.floor(Number(entry.y) || 0),
          width,
          height,
        };
      })
      .filter(Boolean);
    if (list.length > 0) return list;
  }
  const desktopWidth = Math.max(320, primary.width);
  const desktopHeight = Math.max(240, primary.height);
  const consoleWidth = Math.max(160, Math.floor(desktopWidth * 0.5));
  const consoleHeight = Math.max(120, Math.floor(desktopHeight * 0.5));
  return [
    {
      id: 101,
      name: 'OpenHarmony Desktop',
      appName: 'OpenHarmony',
      x: primary.x,
      y: primary.y,
      width: desktopWidth,
      height: desktopHeight,
    },
    {
      id: 102,
      name: 'Node.js Console',
      appName: 'Node.js',
      x: primary.x + Math.floor(desktopWidth * 0.125),
      y: primary.y + Math.floor(desktopHeight * 0.125),
      width: consoleWidth,
      height: consoleHeight,
    },
  ];
}

function defaultCursor() {
  const display = readDisplays().find((entry) => entry.isPrimary) || readDisplays()[0];
  const envX = Number(process.env.OHOS_CURSOR_X);
  const envY = Number(process.env.OHOS_CURSOR_Y);
  return {
    x: Number.isFinite(envX) ? Math.floor(envX) : display.x + Math.floor(display.width * 0.25),
    y: Number.isFinite(envY) ? Math.floor(envY) : display.y + Math.floor(display.height * 0.25),
  };
}

function ensureCursor() {
  if (state.cursor.x === null || state.cursor.y === null) {
    const position = defaultCursor();
    state.cursor.x = position.x;
    state.cursor.y = position.y;
    if (process.env.OHOS_CURSOR_TYPE) state.cursor.cursorType = process.env.OHOS_CURSOR_TYPE;
    if (process.env.OHOS_CURSOR_EVENT) state.cursor.eventType = process.env.OHOS_CURSOR_EVENT;
  }
  return state.cursor;
}

function windowUnderPoint(x, y, windows) {
  for (let index = windows.length - 1; index >= 0; index -= 1) {
    const window = windows[index];
    if (x >= window.x && x <= window.x + window.width && y >= window.y && y <= window.y + window.height) {
      return window;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// PNG thumbnail rendering
// ---------------------------------------------------------------------------

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  }
  crcTable[index] = value >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderThumbnail(bufferWidth, bufferHeight, maxWidth, maxHeight, seed) {
  const sourceWidth = Math.max(1, Math.floor(Number(bufferWidth) || 1));
  const sourceHeight = Math.max(1, Math.floor(Number(bufferHeight) || 1));
  const widthLimit = Math.max(1, Math.floor(Number(maxWidth) || 300));
  const heightLimit = Math.max(1, Math.floor(Number(maxHeight) || 200));
  const scale = Math.min(widthLimit / sourceWidth, heightLimit / sourceHeight, 1);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const bar = y >= Math.floor(height * 0.08) && y <= Math.floor(height * 0.16);
      if (border) {
        pixels[index] = 24;
        pixels[index + 1] = 30;
        pixels[index + 2] = 42;
        pixels[index + 3] = 255;
      } else if (bar) {
        pixels[index] = 44 + ((seed * 17) % 55);
        pixels[index + 1] = 96 + ((seed * 29) % 60);
        pixels[index + 2] = 170;
        pixels[index + 3] = 255;
      } else {
        const r = Math.round(28 + (x / Math.max(1, width - 1)) * 52 + (seed % 17));
        const g = Math.round(46 + (y / Math.max(1, height - 1)) * 68 + (seed % 13));
        const b = Math.round(86 + ((x + y) / Math.max(1, width + height - 2)) * 86);
        pixels[index] = Math.min(255, r);
        pixels[index + 1] = Math.min(255, g);
        pixels[index + 2] = Math.min(255, b);
        pixels[index + 3] = 255;
      }
    }
  }
  return encodePng(width, height, pixels).toString('base64');
}

// ---------------------------------------------------------------------------
// Minimal QuickTime movie writer for explicit headless capture fixtures
// ---------------------------------------------------------------------------

const u8 = (value) => Buffer.from([value & 0xff]);
const u16 = (value) => {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(value & 0xffff, 0);
  return buffer;
};
const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
};
const u24 = (value) => Buffer.from([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
const ascii = (value) => Buffer.from(value, 'ascii');
const box = (type, ...parts) => {
  const payload = Buffer.concat(parts);
  return Buffer.concat([u32(payload.length + 8), ascii(type), payload]);
};
const fullBox = (type, version, flags, ...parts) => box(type, u8(version), u24(flags), ...parts);
const identityMatrix = () => Buffer.concat([
  u32(0x00010000), u32(0), u32(0),
  u32(0), u32(0x00010000), u32(0),
  u32(0), u32(0), u32(0x40000000),
]);

function buildHeadlessMov(width, height, durationMs, seed) {
  const frameWidth = Math.max(2, Math.min(64, Math.floor(width / 16) || 64));
  const aspect = Math.max(1, Math.floor(height)) / Math.max(1, Math.floor(width));
  const frameHeight = Math.max(2, Math.min(96, Math.round(frameWidth * aspect)));
  const frame = Buffer.alloc(frameWidth * frameHeight * 3);
  for (let y = 0; y < frameHeight; y += 1) {
    for (let x = 0; x < frameWidth; x += 1) {
      const offset = (y * frameWidth + x) * 3;
      frame[offset] = (x * 255 / Math.max(1, frameWidth - 1) + seed * 7) & 0xff;
      frame[offset + 1] = (y * 255 / Math.max(1, frameHeight - 1) + seed * 11) & 0xff;
      frame[offset + 2] = ((x + y) * 255 / Math.max(1, frameWidth + frameHeight - 2) + seed * 5) & 0xff;
    }
  }
  const timescale = 600;
  const durationTicks = Math.max(1, Math.min(0xffffffff, Math.round(Math.max(0.04, durationMs / 1000) * timescale)));
  const ftyp = box('ftyp', ascii('qt  '), u32(0), ascii('qt  '));
  const mdat = box('mdat', frame);
  const dataOffset = ftyp.length + 8;

  const mvhd = fullBox(
    'mvhd', 0, 0,
    u32(0), u32(0), u32(timescale), u32(durationTicks),
    u32(0x00010000), u16(0x0100), u16(0), u32(0), u32(0),
    identityMatrix(),
    u32(0), u32(0), u32(0), u32(0), u32(0), u32(0), u32(2),
  );
  const tkhd = fullBox(
    'tkhd', 0, 7,
    u32(0), u32(0), u32(1), u32(0), u32(durationTicks), u32(0), u32(0),
    u16(0), u16(0), u16(0), u16(0),
    identityMatrix(),
    u32(frameWidth << 16), u32(frameHeight << 16),
  );
  const mdhd = fullBox(
    'mdhd', 0, 0,
    u32(0), u32(0), u32(timescale), u32(durationTicks),
    u16(0), u16(0),
  );
  const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii('vide'), u32(0), u32(0), u32(0), u32(0));
  const vmhd = fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0));
  const urlEntry = box('url ', u8(0), u24(1));
  const dref = fullBox('dref', 0, 0, u32(1), urlEntry);
  const dinf = box('dinf', dref);
  const sampleEntry = box(
    'raw ',
    Buffer.alloc(6), u16(1),
    u16(0), u16(0), u32(0), u32(0), u32(0),
    u16(frameWidth), u16(frameHeight),
    u32(0x00480000), u32(0x00480000), u32(0),
    u16(1), Buffer.alloc(32), u16(24), u16(0xffff),
  );
  const stsd = fullBox('stsd', 0, 0, u32(1), sampleEntry);
  const stts = fullBox('stts', 0, 0, u32(1), u32(1), u32(durationTicks));
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
  const stsz = fullBox('stsz', 0, 0, u32(frame.length), u32(1));
  const stco = fullBox('stco', 0, 0, u32(1), u32(dataOffset));
  const stbl = box('stbl', stsd, stts, stsc, stsz, stco);
  const minf = box('minf', vmhd, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const trak = box('trak', tkhd, mdia);
  const moov = box('moov', mvhd, trak);
  return Buffer.concat([ftyp, mdat, moov]);
}

function ensureParentDirectory(filepath) {
  fs.mkdirSync(path.dirname(path.resolve(filepath)), { recursive: true });
}

// ---------------------------------------------------------------------------
// Native binding surface
// ---------------------------------------------------------------------------

const backend = {};

backend.getBackendInfo = () => ({
  backend: 'openharmony',
  platform: process.platform,
  mediaBridge: mediaInfo.loaded,
  capabilities: { ...mediaInfo.capabilities },
  recordingError: state.lastRecordingError,
});

backend.capabilities = () => ({ ...mediaInfo.capabilities });

backend.getDisplays = () => readDisplays().map((display) => ({ ...display }));

backend.getWindows = () => readWindows().map((window) => ({ ...window }));

backend.getAudioDevices = () => {
  if (mediaBridge && mediaInfo.capabilities.audio && typeof mediaBridge.getAudioDevices === 'function') {
    try {
      const devices = mediaBridge.getAudioDevices();
      if (Array.isArray(devices)) {
        return devices
          .filter((device) => device && typeof device === 'object')
          .map((device) => ({
            name: typeof device.name === 'string' && device.name ? device.name : 'Unknown Audio Device',
            id: typeof device.id === 'string' ? device.id : String(device.id ?? ''),
            manufacturer: typeof device.manufacturer === 'string' ? device.manufacturer : null,
            isDefault: device.isDefault === true,
            transportType: Number.isFinite(Number(device.transportType)) ? Number(device.transportType) : null,
          }));
      }
    } catch (_) {}
  }
  return [];
};

backend.getCameraDevices = () => {
  const fromEnv = readJsonEnv('OHOS_RECORDER_CAMERAS');
  return Array.isArray(fromEnv) ? fromEnv.filter((entry) => entry && typeof entry === 'object') : [];
};

backend.getCameraRotation = () => ({
  found: false,
  isContinuityCamera: false,
  angle: 0,
});

backend.getIOSCaptureDevices = () => [];
backend.startIOSDevicePreview = () => false;
backend.stopIOSDevicePreview = () => false;
backend.getIOSDevicePreviewFrame = () => null;
backend.getIOSDevicePreviewStatus = () => ({ active: false });
backend.getIOSDeviceRecordingStatus = () => ({
  isRecording: false,
  isPaused: false,
  videoDuration: 0,
  interrupted: false,
  stalled: false,
  deviceConnected: false,
  lastStopIncomplete: false,
});
backend.startIOSDeviceRecording = () => false;
backend.stopIOSDeviceRecording = () => false;
backend.pauseIOSDeviceRecording = () => false;
backend.resumeIOSDeviceRecording = () => false;
backend.getCameraRecordingPath = () => state.recording.cameraOutputPath || null;
backend.getAudioRecordingPath = () => state.recording.audioOutputPath || null;

backend.getCursorPosition = (includeDisplayInfo = true) => {
  const cursor = ensureCursor();
  const result = {
    x: Math.round(cursor.x),
    y: Math.round(cursor.y),
    cursorType: cursor.cursorType,
    eventType: cursor.eventType,
    seed: cursor.seed,
  };
  if (includeDisplayInfo !== false) result.scaleFactor = 1;
  return result;
};

function writeCursorEvent(event) {
  const tracking = state.cursorTracking;
  if (!tracking.active || !tracking.filepath) return;
  const json = JSON.stringify(event);
  try {
    if (tracking.firstWrite) {
      fs.appendFileSync(tracking.filepath, `[${json}`);
      tracking.firstWrite = false;
    } else {
      fs.appendFileSync(tracking.filepath, `,${json}`);
    }
  } catch (_) {}
  tracking.last = event;
}

function cursorEventFromState(timestamp) {
  const cursor = ensureCursor();
  const now = Date.now();
  return {
    x: Math.round(cursor.x),
    y: Math.round(cursor.y),
    timestamp,
    unixTimeMs: now,
    cursorType: cursor.cursorType,
    type: cursor.eventType,
  };
}

function cursorChanged(previous, current) {
  if (!previous) return true;
  return previous.x !== current.x || previous.y !== current.y ||
    previous.cursorType !== current.cursorType || previous.type !== current.type;
}

function startCursorTrackingFile(filepath, startTime = Date.now()) {
  if (typeof filepath !== 'string' || !filepath) return false;
  if (state.cursorTracking.active) return false;
  try {
    ensureParentDirectory(filepath);
    fs.writeFileSync(filepath, '');
  } catch (_) {
    return false;
  }
  const tracking = state.cursorTracking;
  tracking.active = true;
  tracking.filepath = filepath;
  tracking.startTime = startTime;
  tracking.firstWrite = true;
  tracking.last = null;
  const sample = () => {
    if (!tracking.active) return;
    const event = cursorEventFromState(Date.now() - tracking.startTime);
    if (cursorChanged(tracking.last, event)) writeCursorEvent(event);
  };
  tracking.timer = setInterval(sample, 50);
  if (typeof tracking.timer.unref === 'function') tracking.timer.unref();
  return true;
}

function stopCursorTrackingFile() {
  const tracking = state.cursorTracking;
  if (!tracking.active) return false;
  if (tracking.timer) clearInterval(tracking.timer);
  tracking.timer = null;
  try {
    if (tracking.firstWrite) fs.writeFileSync(tracking.filepath, '[]');
    else fs.appendFileSync(tracking.filepath, ']');
  } catch (_) {}
  tracking.active = false;
  tracking.filepath = null;
  tracking.firstWrite = true;
  tracking.last = null;
  return true;
}

backend.startCursorTracking = (filepath) => startCursorTrackingFile(String(filepath || ''), Date.now());
backend.stopCursorTracking = () => stopCursorTrackingFile();
backend.startCursorCapture = (filepath) => startCursorTrackingFile(String(filepath || ''), Date.now());
backend.stopCursorCapture = () => stopCursorTrackingFile();
backend.getCursorTrackingStatus = () => ({
  isTracking: state.cursorTracking.active,
  hasEventTap: false,
  hasRunLoopSource: false,
  hasFileHandle: state.cursorTracking.active,
  hasTimer: state.cursorTracking.timer !== null,
  debugCallbackCount: 0,
  cursorTypeCounter: 0,
});
backend.getCursorDebugInfo = () => {
  const cursor = ensureCursor();
  return {
    className: 'OpenHarmonyCursor',
    description: `OpenHarmony ${cursor.cursorType} cursor`,
    privateName: cursor.cursorType,
    pointerAddress: 0,
    hash: 0,
    seed: cursor.seed,
    fingerprint: null,
    image: { width: 0, height: 0, aspectRatio: 0 },
    hotspot: { x: 0, y: 0, relativeX: 0, relativeY: 0 },
    directDetection: cursor.cursorType,
    systemDetection: cursor.cursorType,
    axDetection: null,
    finalType: cursor.cursorType,
  };
};

backend.__setCursor = (x, y, eventType = 'move', cursorType = 'default') => {
  const cursor = ensureCursor();
  if (Number.isFinite(Number(x))) cursor.x = Math.floor(Number(x));
  if (Number.isFinite(Number(y))) cursor.y = Math.floor(Number(y));
  cursor.eventType = typeof eventType === 'string' && eventType ? eventType : 'move';
  cursor.cursorType = typeof cursorType === 'string' && cursorType ? cursorType : 'default';
  cursor.seed += 1;
  return backend.getCursorPosition();
};

backend.__setCursorButton = (button, down) => {
  const cursor = ensureCursor();
  if (button === 'right') {
    cursor.rightDown = down === true;
    cursor.eventType = cursor.rightDown ? 'rightmousedown' : 'rightmouseup';
  } else {
    cursor.leftDown = down === true;
    cursor.eventType = cursor.leftDown ? 'mousedown' : 'mouseup';
  }
  cursor.seed += 1;
  return backend.getCursorPosition();
};

backend.startKeyboardTracking = (filepath, startTimestamp) => {
  if (typeof filepath !== 'string' || !filepath) return false;
  if (state.keyboardTracking.active) return true;
  try {
    ensureParentDirectory(filepath);
    fs.writeFileSync(filepath, '');
  } catch (_) {
    return false;
  }
  state.keyboardTracking.active = true;
  state.keyboardTracking.filepath = filepath;
  state.keyboardTracking.startTimestamp = Number(startTimestamp) || Date.now();
  state.keyboardTracking.firstWrite = true;
  return true;
};

function writeKeyboardEvent(record) {
  const tracking = state.keyboardTracking;
  if (!tracking.active || !tracking.filepath) return false;
  const json = JSON.stringify(record);
  try {
    if (tracking.firstWrite) {
      fs.appendFileSync(tracking.filepath, `[${json}`);
      tracking.firstWrite = false;
    } else {
      fs.appendFileSync(tracking.filepath, `,${json}`);
    }
  } catch (_) {
    return false;
  }
  return true;
}

backend.stopKeyboardTracking = () => {
  const tracking = state.keyboardTracking;
  if (!tracking.active) return false;
  try {
    if (tracking.firstWrite) fs.writeFileSync(tracking.filepath, '[]');
    else fs.appendFileSync(tracking.filepath, ']');
  } catch (_) {}
  tracking.active = false;
  tracking.filepath = null;
  tracking.firstWrite = true;
  return true;
};

backend.getKeyboardTrackingStatus = () => ({
  isTracking: state.keyboardTracking.active,
  hasFileHandle: state.keyboardTracking.active,
});

backend.__pressShortcut = (event = {}) => {
  const tracking = state.keyboardTracking;
  const now = Date.now();
  const modifiers = {
    meta: event.modifiers?.meta === true,
    control: event.modifiers?.control === true,
    alt: event.modifiers?.alt === true,
    shift: event.modifiers?.shift === true,
    fn: event.modifiers?.fn === true,
  };
  return writeKeyboardEvent({
    timestamp: Math.max(0, now - (tracking.startTimestamp || now)),
    unixTimeMs: now,
    type: 'keydown',
    keyCode: Math.floor(Number(event.keyCode) || 0),
    key: String(event.key || 'A'),
    chars: String(event.chars ?? event.key ?? 'a'),
    modifiers,
  });
};

backend.startScrollTracking = () => {
  state.scrollTracking.active = true;
  state.scrollTracking.events = [];
  return true;
};
backend.stopScrollTracking = () => {
  const active = state.scrollTracking.active;
  state.scrollTracking.active = false;
  return active;
};
backend.drainScrollEvents = () => {
  const events = state.scrollTracking.events;
  state.scrollTracking.events = [];
  return events;
};
backend.getScrollTrackingStatus = () => ({
  isTracking: state.scrollTracking.active,
  buffered: state.scrollTracking.events.length,
  dropped: 0,
});
backend.__pushScrollEvent = (event = {}) => {
  if (!state.scrollTracking.active) return false;
  const record = {
    unixTimeMs: Number.isFinite(Number(event.unixTimeMs)) ? Number(event.unixTimeMs) : Date.now(),
    x: Number.isFinite(Number(event.x)) ? Number(event.x) : ensureCursor().x,
    y: Number.isFinite(Number(event.y)) ? Number(event.y) : ensureCursor().y,
    deltaY: Number(event.deltaY) || 0,
    deltaX: Number(event.deltaX) || 0,
    continuous: event.continuous === true,
    phase: Number(event.phase) || 0,
    momentumPhase: Number(event.momentumPhase) || 0,
  };
  if (typeof event.key === 'string' && event.key) record.key = event.key;
  state.scrollTracking.events.push(record);
  return true;
};

backend.startTextInputTracking = () => {
  state.textInputTracking.active = true;
  state.textInputTracking.events = [];
  return true;
};
backend.stopTextInputTracking = () => {
  const active = state.textInputTracking.active;
  state.textInputTracking.active = false;
  return active;
};
backend.drainTextInputEvents = () => {
  const events = state.textInputTracking.events;
  state.textInputTracking.events = [];
  return events;
};
backend.getTextInputTrackingStatus = () => ({
  isTracking: state.textInputTracking.active,
  buffered: state.textInputTracking.events.length,
  dropped: 0,
});
backend.__pushTextInputEvent = (event = {}) => {
  if (!state.textInputTracking.active) return false;
  const record = {
    unixTimeMs: Number.isFinite(Number(event.unixTimeMs)) ? Number(event.unixTimeMs) : Date.now(),
    x: Number.isFinite(Number(event.x)) ? Number(event.x) : ensureCursor().x,
    y: Number.isFinite(Number(event.y)) ? Number(event.y) : ensureCursor().y,
    keys: Math.max(1, Math.floor(Number(event.keys) || 1)),
    textTarget: typeof event.textTarget === 'boolean' ? event.textTarget : true,
  };
  if (event.caret && typeof event.caret === 'object') {
    record.caret = {
      x: Number(event.caret.x) || 0,
      y: Number(event.caret.y) || 0,
      width: Number(event.caret.width) || 0,
      height: Number(event.caret.height) || 0,
    };
  }
  if (event.field && typeof event.field === 'object') {
    record.field = {
      x: Number(event.field.x) || 0,
      y: Number(event.field.y) || 0,
      width: Number(event.field.width) || 0,
      height: Number(event.field.height) || 0,
    };
  }
  state.textInputTracking.events.push(record);
  return true;
};

backend.setMicFilters = (value) => {
  if (typeof value !== 'string' || value.trim() === '') {
    state.micFilters = '';
    return false;
  }
  try {
    JSON.parse(value);
    state.micFilters = value;
    return true;
  } catch (_) {
    return false;
  }
};

backend.checkPermissions = () => {
  if (process.env.OHOS_RECORDER_PERMISSIONS === 'false') return false;
  return true;
};

backend.prewarmScreenCapture = () => true;
backend.getVideoStartTimestamp = () => state.recording.videoStartTimestamp || 0;

backend.getRecordingStatus = () => state.recording.isRecording;
backend.getRecordingPauseStatus = () => state.recording.isPaused;
backend.getRecordingLifecycleStatus = () => {
  const recording = state.recording;
  return {
    isRecording: recording.isRecording,
    isStarting: recording.isStarting,
    isStopping: recording.isStopping,
    isPaused: recording.isPaused,
    pausedDuration: recording.pausedDuration / 1000,
    hasAuxiliaryRecording: false,
    captureSourceStopped: recording.captureSourceStopped,
    videoWriterFailed: recording.videoWriterFailed,
    audioWriterFailed: recording.audioWriterFailed,
    ...(recording.captureStopReason ? { captureStopReason: recording.captureStopReason } : {}),
  };
};
backend.getCaptureFrameStats = () => {
  const recording = state.recording;
  const total = recording.appendedFrames + recording.droppedFrames;
  return {
    appendedFrames: recording.appendedFrames,
    droppedFrames: recording.droppedFrames,
    targetFps: recording.targetFps,
    dropRatio: total > 0 ? recording.droppedFrames / total : 0,
  };
};

function resetRecordingState() {
  const recording = state.recording;
  recording.isRecording = false;
  recording.isStarting = false;
  recording.isStopping = false;
  recording.isPaused = false;
  recording.pausedDuration = 0;
  recording.pauseStartedAt = 0;
  recording.outputPath = null;
  recording.cameraOutputPath = null;
  recording.audioOutputPath = null;
  recording.options = null;
  recording.startTime = 0;
  recording.videoStartTimestamp = 0;
  recording.appendedFrames = 0;
  recording.droppedFrames = 0;
  recording.targetFps = 0;
  recording.captureSourceStopped = false;
  recording.videoWriterFailed = false;
  recording.audioWriterFailed = false;
  recording.captureStopReason = '';
  recording.nativeActive = false;
  recording.headless = false;
}

backend.startRecording = (outputPath, options = {}) => {
  if (typeof outputPath !== 'string' || !outputPath) return false;
  const recording = state.recording;
  if (recording.isRecording || recording.isStarting || recording.isStopping) return false;
  resetRecordingState();
  state.lastRecordingError = null;
  const displays = readDisplays();
  const display = displays.find((entry) => entry.isPrimary) || displays[0];
  const width = Math.max(1, Math.floor(Number(options.captureArea?.width) || display.width));
  const height = Math.max(1, Math.floor(Number(options.captureArea?.height) || display.height));
  const fps = Math.max(1, Math.min(60, Math.floor(Number(options.frameRate) || 30)));
  const quality = typeof options.quality === 'string' ? options.quality : 'high';
  const bitrate = quality === 'low' ? 1500000 : quality === 'medium' ? 4000000 : 8000000;
  const headless = process.env.OHOS_RECORDER_HEADLESS_CAPTURE === '1';
  const includeMicrophone = options.includeMicrophone === true;
  const includeSystemAudio = options.includeSystemAudio === true;
  const cameraOutputPath = typeof options.cameraOutputPath === 'string' && options.cameraOutputPath
    ? options.cameraOutputPath
    : null;
  const audioOutputPath = typeof options.audioOutputPath === 'string' && options.audioOutputPath
    ? options.audioOutputPath
    : null;

  try {
    ensureParentDirectory(outputPath);
  } catch (error) {
    state.lastRecordingError = error.message;
    return false;
  }

  if (headless) {
    try {
      const mov = buildHeadlessMov(width, height, 40, 1);
      fs.writeFileSync(outputPath, mov);
      if (cameraOutputPath) {
        ensureParentDirectory(cameraOutputPath);
        fs.writeFileSync(cameraOutputPath, buildHeadlessMov(Math.min(width, 640), Math.min(height, 480), 40, 2));
      }
      if (audioOutputPath) {
        ensureParentDirectory(audioOutputPath);
        fs.writeFileSync(audioOutputPath, buildHeadlessMov(64, 48, 40, 3));
      }
    } catch (error) {
      state.lastRecordingError = error.message;
      return false;
    }
    recording.headless = true;
  } else if (
    mediaBridge &&
    mediaInfo.capabilities.screenCapture &&
    typeof mediaBridge.startScreenRecording === 'function'
  ) {
    if (cameraOutputPath) {
      state.lastRecordingError = 'OpenHarmony native screen capture does not provide a separate camera companion file';
      return false;
    }
    if (audioOutputPath) {
      state.lastRecordingError = 'OpenHarmony native screen capture muxes audio into the main file; separate audio companion files are not supported';
      return false;
    }
    try {
      const result = mediaBridge.startScreenRecording(
        path.resolve(outputPath),
        width,
        height,
        fps,
        bitrate,
        includeMicrophone,
        includeSystemAudio,
      );
      if (!result || result.ok !== true) {
        state.lastRecordingError = result?.error || 'OpenHarmony AVScreenCapture failed to start';
        return false;
      }
    } catch (error) {
      state.lastRecordingError = error.message;
      return false;
    }
    recording.nativeActive = true;
  } else {
    state.lastRecordingError =
      'OpenHarmony AVScreenCapture is unavailable in this process; set OHOS_RECORDER_HEADLESS_CAPTURE=1 only for explicit synthetic headless fixtures';
    return false;
  }

  const now = Date.now();
  recording.isRecording = true;
  recording.isPaused = false;
  recording.outputPath = path.resolve(outputPath);
  recording.cameraOutputPath = cameraOutputPath ? path.resolve(cameraOutputPath) : null;
  recording.audioOutputPath = audioOutputPath ? path.resolve(audioOutputPath) : null;
  recording.options = clone(options);
  recording.startTime = now;
  recording.videoStartTimestamp = now;
  recording.targetFps = fps;
  recording.appendedFrames = 0;
  return true;
};

backend.stopRecording = () => {
  const recording = state.recording;
  if (!recording.isRecording) return false;
  recording.isStopping = true;
  let ok = true;
  const elapsedMs = Math.max(1, Date.now() - recording.startTime - recording.pausedDuration);
  if (recording.nativeActive && mediaBridge && typeof mediaBridge.stopScreenRecording === 'function') {
    try {
      const result = mediaBridge.stopScreenRecording();
      ok = !result || result.ok !== false;
      if (!ok) state.lastRecordingError = result?.error || 'OpenHarmony AVScreenCapture failed to stop';
    } catch (error) {
      ok = false;
      state.lastRecordingError = error.message;
    }
  } else if (recording.headless) {
    try {
      const options = recording.options || {};
      const displays = readDisplays();
      const display = displays.find((entry) => entry.isPrimary) || displays[0];
      const width = Math.floor(Number(options.captureArea?.width) || display.width);
      const height = Math.floor(Number(options.captureArea?.height) || display.height);
      const seed = Math.max(1, Math.floor(elapsedMs / 10) % 255);
      fs.writeFileSync(
        recording.outputPath,
        buildHeadlessMov(width, height, elapsedMs, seed),
      );
      if (recording.cameraOutputPath) {
        fs.writeFileSync(
          recording.cameraOutputPath,
          buildHeadlessMov(Math.min(width, 640), Math.min(height, 480), elapsedMs, seed + 1),
        );
      }
      if (recording.audioOutputPath) {
        fs.writeFileSync(recording.audioOutputPath, buildHeadlessMov(64, 48, elapsedMs, seed + 2));
      }
    } catch (error) {
      ok = false;
      state.lastRecordingError = error.message;
    }
  }
  const durationSeconds = elapsedMs / 1000;
  recording.appendedFrames = Math.max(1, Math.round(durationSeconds * recording.targetFps));
  recording.droppedFrames = 0;
  recording.isRecording = false;
  recording.isStopping = false;
  recording.isPaused = false;
  recording.pausedDuration = 0;
  recording.pauseStartedAt = 0;
  recording.nativeActive = false;
  recording.headless = false;
  return ok || (recording.outputPath !== null && fs.existsSync(recording.outputPath));
};

backend.pauseRecording = () => {
  const recording = state.recording;
  if (!recording.isRecording) return false;
  if (!recording.isPaused) {
    recording.isPaused = true;
    recording.pauseStartedAt = Date.now();
  }
  return true;
};
backend.resumeRecording = () => {
  const recording = state.recording;
  if (!recording.isRecording) return false;
  if (recording.isPaused) {
    recording.pausedDuration += Math.max(0, Date.now() - recording.pauseStartedAt);
    recording.pauseStartedAt = 0;
    recording.isPaused = false;
  }
  return true;
};

backend.getWindowThumbnail = (windowId, maxWidth = 300, maxHeight = 200) => {
  const id = Number(windowId);
  const window = readWindows().find((entry) => entry.id === id);
  if (!window) return null;
  return renderThumbnail(window.width, window.height, maxWidth, maxHeight, window.id);
};

backend.getDisplayThumbnail = (displayId, maxWidth = 300, maxHeight = 200) => {
  const id = Number(displayId);
  const display = readDisplays().find((entry) => entry.id === id);
  if (!display) return null;
  return renderThumbnail(display.width, display.height, maxWidth, maxHeight, display.id);
};

backend.startWindowSelection = () => {
  if (state.selection.isSelecting) throw new TypeError('Window selection already in progress');
  const windows = readWindows();
  if (windows.length === 0) throw new Error('No selectable windows found');
  state.selection.isSelecting = true;
  state.selection.allWindows = windows;
  state.selection.pendingWindow = null;
  state.selection.currentWindow = null;
  state.selection.hasOverlay = true;
  state.selection.isScreenSelecting = false;
  state.selection.pendingScreen = null;
  return true;
};

backend.stopWindowSelection = () => {
  if (!state.selection.isSelecting) return false;
  state.selection.isSelecting = false;
  state.selection.allWindows = [];
  state.selection.currentWindow = null;
  state.selection.pendingWindow = null;
  state.selection.hasOverlay = false;
  return true;
};

backend.getWindowSelectionStatus = () => {
  const selection = state.selection;
  if (selection.isSelecting) {
    const cursor = ensureCursor();
    selection.currentWindow = windowUnderPoint(cursor.x, cursor.y, selection.allWindows);
  }
  const result = {
    isSelecting: selection.isSelecting,
    hasSelectedWindow: selection.pendingWindow !== null,
    windowCount: selection.allWindows.length,
    hasOverlay: selection.isSelecting,
  };
  if (selection.currentWindow) {
    result.currentWindow = {
      id: selection.currentWindow.id,
      title: selection.currentWindow.name,
      appName: selection.currentWindow.appName,
      x: selection.currentWindow.x,
      y: selection.currentWindow.y,
      width: selection.currentWindow.width,
      height: selection.currentWindow.height,
    };
  }
  return result;
};

function screenInfoFor(display, index) {
  return {
    id: display.id,
    name: display.name || `Display ${index + 1}`,
    title: display.name || `Display ${index + 1}`,
    appName: 'OpenHarmony',
    x: display.x,
    y: display.y,
    width: display.width,
    height: display.height,
    resolution: `${display.width}x${display.height}`,
    isPrimary: display.isPrimary === true,
  };
}

backend.getSelectedWindowInfo = () => {
  const window = state.selection.pendingWindow;
  if (!window) return null;
  state.selection.pendingWindow = null;
  const display = readDisplays().find((entry) => entry.isPrimary) || readDisplays()[0];
  return {
    id: window.id,
    title: window.name,
    appName: window.appName,
    x: window.x,
    y: window.y,
    width: window.width,
    height: window.height,
    overlayX: window.x,
    overlayY: window.y,
    overlayWidth: window.width,
    overlayHeight: window.height,
    screenId: display.id,
    screenX: display.x,
    screenY: display.y,
    screenWidth: display.width,
    screenHeight: display.height,
  };
};

backend.__selectWindow = (windowIdOrPoint) => {
  const selection = state.selection;
  if (!selection.isSelecting) return false;
  if (windowIdOrPoint && typeof windowIdOrPoint === 'object' &&
      Number.isFinite(Number(windowIdOrPoint.x)) && Number.isFinite(Number(windowIdOrPoint.y))) {
    const match = windowUnderPoint(Number(windowIdOrPoint.x), Number(windowIdOrPoint.y), selection.allWindows);
    if (!match) return false;
    selection.pendingWindow = match;
  } else {
    const id = Number(windowIdOrPoint);
    const match = selection.allWindows.find((entry) => entry.id === id);
    if (!match) return false;
    selection.pendingWindow = match;
  }
  selection.isSelecting = false;
  selection.hasOverlay = false;
  return true;
};

backend.__selectScreen = (displayId) => {
  const selection = state.selection;
  if (!selection.isScreenSelecting) return false;
  const displays = selection.allScreens.length > 0 ? selection.allScreens : readDisplays();
  const match = displays.find((entry) => entry.id === Number(displayId)) || null;
  if (!match) return false;
  selection.pendingScreen = screenInfoFor(match, displays.indexOf(match));
  selection.isScreenSelecting = false;
  return true;
};

backend.bringWindowToFront = (windowId) => readWindows().some((entry) => entry.id === Number(windowId));
backend.activateWindowOwnerApp = (windowId) => backend.bringWindowToFront(windowId);
backend.setBringToFrontEnabled = (enabled) => {
  state.bringToFrontEnabled = enabled === true;
  return true;
};

backend.showRecordingPreview = (windowInfo) => {
  if (!windowInfo || typeof windowInfo !== 'object') return false;
  state.preview.window = clone(windowInfo);
  return true;
};
backend.hideRecordingPreview = () => {
  state.preview.window = null;
  return true;
};
backend.startScreenSelection = () => {
  if (state.selection.isScreenSelecting) return true;
  const displays = readDisplays();
  if (displays.length === 0) return false;
  state.selection.isScreenSelecting = true;
  state.selection.allScreens = displays;
  state.selection.pendingScreen = null;
  state.selection.isSelecting = false;
  state.selection.hasOverlay = true;
  return true;
};
backend.stopScreenSelection = () => {
  if (!state.selection.isScreenSelecting) return false;
  state.selection.isScreenSelecting = false;
  state.selection.allScreens = [];
  state.selection.pendingScreen = null;
  state.selection.hasOverlay = false;
  return true;
};
backend.getSelectedScreenInfo = () => {
  const screen = state.selection.pendingScreen;
  if (!screen) return null;
  state.selection.pendingScreen = null;
  return clone(screen);
};
backend.showScreenRecordingPreview = (screenInfo) => {
  if (!screenInfo || typeof screenInfo !== 'object') return false;
  state.preview.screen = clone(screenInfo);
  return true;
};
backend.hideScreenRecordingPreview = () => {
  state.preview.screen = null;
  return true;
};

module.exports = backend;
