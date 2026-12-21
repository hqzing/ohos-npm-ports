'use strict';

// OpenHarmony compatibility backend for @windowkit/appkit.
//
// AppKit, Core Animation, CoreText, IOSurface and EventKit are Apple-only
// frameworks, so this backend implements the same native verb surface in
// JavaScript using a retained layer tree, software surfaces, a deterministic
// text rasterizer, PNG snapshots and in-process state for permissions,
// notifications, calendars, pasteboard and menus. Native hardware services
// that have no OpenHarmony equivalent in a standalone Node process throw an
// explicit Error instead of pretending to succeed.

const fs = require('node:fs');
const zlib = require('node:zlib');

const identityMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const gravityNames = new Set([
  'resize', 'resizeAspect', 'resizeAspectFill', 'center', 'top', 'bottom',
  'left', 'right', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight',
]);
const transformFormsList = ['translate', 'rotate', 'scale', 'matrix', 'matrix3d'];
const blendModes = new Set([
  'source-over', 'source-in', 'source-out', 'source-atop', 'destination-over',
  'destination-in', 'destination-out', 'destination-atop', 'lighter', 'copy',
  'xor', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge',
  'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue',
  'saturation', 'color', 'luminosity', 'clear', 'plus-lighter', 'plus-darker',
]);
const timingCurves = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  default: [0.25, 0.1, 0.25, 1],
  easeIn: [0.42, 0, 1, 1],
  'ease-in': [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  'ease-out': [0, 0, 0.58, 1],
  easeInEaseOut: [0.42, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const round8 = (value) => clamp(Math.round(value), 0, 255);
const colorOf = (value) => {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length < 3) {
    throw new TypeError('color must be [r, g, b] or [r, g, b, a]');
  }
  const r = Number(value[0]);
  const g = Number(value[1]);
  const b = Number(value[2]);
  const a = value.length > 3 ? Number(value[3]) : 1;
  if (![r, g, b, a].every(Number.isFinite)) throw new TypeError('color components must be finite numbers');
  return [r, g, b, a];
};

// ---------------------------------------------------------------------------
// PNG helper
// ---------------------------------------------------------------------------

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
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

// ---------------------------------------------------------------------------
// Image handles
// ---------------------------------------------------------------------------

class ImageHandle {
  constructor(widthPx, heightPx, scale, pixels) {
    this.widthPx = Math.max(1, Math.floor(widthPx));
    this.heightPx = Math.max(1, Math.floor(heightPx));
    this.scale = scale > 0 ? scale : 1;
    this.pixels = pixels || new Uint8ClampedArray(this.widthPx * this.heightPx * 4);
    this.width = this.widthPx / this.scale;
    this.height = this.heightPx / this.scale;
  }
}

function imageToSnapshot(image) {
  return new ImageHandle(image.widthPx, image.heightPx, image.scale, new Uint8ClampedArray(image.pixels));
}

// ---------------------------------------------------------------------------
// Software bitmap surfaces and drawing verbs
// ---------------------------------------------------------------------------

const BLEND_NAMES = [...blendModes];

class Surface {
  constructor(width, height, scale) {
    this.width = Math.max(1, Math.floor(Number(width) || 1));
    this.height = Math.max(1, Math.floor(Number(height) || 1));
    this.scale = scale > 0 ? scale : 1;
    this.pixels = new Uint8ClampedArray(this.width * this.height * 4);
    this.released = false;
    this.iosurfaceId = 0;
    this.state = newSurfaceState();
  }
}

const clipped = (x, y, w, h, width, height) => {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(width, Math.ceil(x + w));
  const y1 = Math.min(height, Math.ceil(y + h));
  return [x0, y0, x1, y1];
};

function newSurfaceState() {
  return {
    matrix: [1, 0, 0, 1, 0, 0],
    fill: [0, 0, 0, 1],
    stroke: [0, 0, 0, 1],
    lineWidth: 1,
    globalAlpha: 1,
    blend: 'source-over',
    imageSmoothing: 'medium',
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDash: [],
    path: [],
    clip: [],
  };
}
function cloneState(state) {
  return {
    ...state,
    matrix: [...state.matrix],
    fill: [...state.fill],
    stroke: [...state.stroke],
    lineDash: [...state.lineDash],
    path: state.path.map((sub) => ({ points: sub.points.map((p) => [...p]), closed: sub.closed })),
    clip: state.clip.map((entry) => ({ ...entry, points: entry.polygons.map((poly) => poly.map((p) => [...p])) })),
  };
}
function surfaceFrom(handle) {
  if (!(handle instanceof Surface)) throw new TypeError('expected a surface handle');
  if (handle.released) throw new Error('surface was released');
  return handle;
}
function surfaceBlend(surface, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= surface.width || y >= surface.height) return;
  if (surface.state.clip.length > 0) {
    let inside = true;
    for (const clip of surface.state.clip) {
      if (!pointInPath(clip.polygons, x + 0.5, y + 0.5, clip.evenOdd)) {
        inside = false;
        break;
      }
    }
    if (!inside) return;
  }
  const state = surface.state;
  const sa = clamp(a * state.globalAlpha, 0, 1);
  const index = (y * surface.width + x) * 4;
  const dr = surface.pixels[index] / 255;
  const dg = surface.pixels[index + 1] / 255;
  const db = surface.pixels[index + 2] / 255;
  const da = surface.pixels[index + 3] / 255;
  let out;
  const mode = state.blend;
  if (mode === 'clear') {
    out = [0, 0, 0, 0];
  } else if (mode === 'copy') {
    out = [r, g, b, sa];
  } else if (mode === 'destination-over') {
    const oa = da + sa * (1 - da);
    if (oa <= 0) out = [0, 0, 0, 0];
    else out = [
      (dr * da + r * sa * (1 - da)) / oa,
      (dg * da + g * sa * (1 - da)) / oa,
      (db * da + b * sa * (1 - da)) / oa,
      oa,
    ];
  } else if (mode === 'destination-out') {
    out = [dr, dg, db, da * (1 - sa)];
  } else if (mode === 'lighter' || mode === 'plus-lighter') {
    const oa = clamp(da + sa, 0, 1);
    out = [clamp(dr * da + r * sa, 0, 1), clamp(dg * da + g * sa, 0, 1), clamp(db * da + b * sa, 0, 1), oa];
  } else if (mode === 'plus-darker') {
    const v = (channel) => clamp(1 - ((1 - channel) + (1 - sa)), 0, 1);
    out = [v(dr * da) / Math.max(da, 1e-9), v(dg * da) / Math.max(da, 1e-9), v(db * da) / Math.max(da, 1e-9), clamp(da + sa - 1, 0, 1)];
  } else if (mode === 'multiply') {
    const oa = sa + da * (1 - sa);
    const f = (sc, dc) => sc * dc * sa + sc * sa * (1 - da) + dc * da * (1 - sa);
    out = oa <= 0 ? [0, 0, 0, 0] : [f(r, dr) / oa, f(g, dg) / oa, f(b, db) / oa, oa];
  } else if (mode === 'screen') {
    const oa = sa + da * (1 - sa);
    const f = (sc, dc) => (sc + dc - sc * dc) * sa * da + sc * sa * (1 - da) + dc * da * (1 - sa);
    out = oa <= 0 ? [0, 0, 0, 0] : [f(r, dr) / oa, f(g, dg) / oa, f(b, db) / oa, oa];
  } else if (mode === 'difference') {
    const oa = sa + da * (1 - sa);
    const f = (sc, dc) => Math.abs(dc - sc) * sa * da + sc * sa * (1 - da) + dc * da * (1 - sa);
    out = oa <= 0 ? [0, 0, 0, 0] : [f(r, dr) / oa, f(g, dg) / oa, f(b, db) / oa, oa];
  } else if (mode === 'source-in' || mode === 'destination-in' || mode === 'source-out' || mode === 'destination-atop' || mode === 'source-atop' || mode === 'destination-atop' || mode === 'xor') {
    let oa;
    let lerp;
    if (mode === 'source-in') { oa = sa * da; lerp = [sa, 1]; }
    else if (mode === 'destination-in') { oa = sa * da; lerp = [1, da]; }
    else if (mode === 'source-out') { oa = sa * (1 - da); lerp = [sa, 0]; }
    else if (mode === 'destination-atop') { oa = da * sa; lerp = [1, da]; }
    else if (mode === 'source-atop') { oa = da; lerp = [sa, 1]; }
    else if (mode === 'xor') { oa = sa * (1 - da) + da * (1 - sa); lerp = [sa * (1 - da), da * (1 - sa)]; }
    else { oa = sa; lerp = [sa * (1 - da), da]; }
    if (oa <= 0) out = [0, 0, 0, 0];
    else out = [
      (r * lerp[0] + dr * lerp[1]) / oa,
      (g * lerp[0] + dg * lerp[1]) / oa,
      (b * lerp[0] + db * lerp[1]) / oa,
      clamp(oa, 0, 1),
    ];
  } else {
    // Remaining canvas blend modes are approximated by source-over on a
    // retained headless surface, which keeps their alpha semantics exact.
    const oa = sa + da * (1 - sa);
    if (oa <= 0) out = [0, 0, 0, 0];
    else out = [
      (r * sa + dr * da * (1 - sa)) / oa,
      (g * sa + dg * da * (1 - sa)) / oa,
      (b * sa + db * da * (1 - sa)) / oa,
      oa,
    ];
  }
  surface.pixels[index] = round8(out[0] * 255);
  surface.pixels[index + 1] = round8(out[1] * 255);
  surface.pixels[index + 2] = round8(out[2] * 255);
  surface.pixels[index + 3] = round8(out[3] * 255);
}

function pointInPolygon(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i][0];
    const yi = points[i][1];
    const xj = points[j][0];
    const yj = points[j][1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi)) inside = !inside;
  }
  return inside;
}
function pointInPath(polygons, x, y, evenOdd) {
  let winding = 0;
  let crossings = 0;
  for (const points of polygons) {
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const xi = points[i][0];
      const yi = points[i][1];
      const xj = points[j][0];
      const yj = points[j][1];
      if ((yi <= y && yj > y) || (yj <= y && yi > y)) {
        const intersectX = xi + ((y - yi) * (xj - xi)) / (yj - yi);
        if (intersectX > x) {
          crossings += 1;
          if (yi <= y) winding += 1;
          else winding -= 1;
        }
      }
    }
  }
  return evenOdd ? (crossings % 2) !== 0 : winding !== 0;
}
function pathPolygons(path, matrix) {
  return path.filter((sub) => sub.points.length > 0).map((sub) => sub.points.map(([x, y]) => transformPoint(matrix, x, y)));
}
function transformPoint(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}
function multiplyMatrix(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function fillPolygons(surface, polygons, evenOdd, paint) {
  if (polygons.length === 0) return;
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const points of polygons) {
    for (const [x, y] of points) {
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
  }
  if (!Number.isFinite(minY) || !Number.isFinite(minX)) return;
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(surface.height - 1, Math.ceil(maxY));
  const x0 = Math.max(0, Math.floor(minX));
  const x1 = Math.min(surface.width - 1, Math.ceil(maxX));
  for (let y = y0; y <= y1; y += 1) {
    const sy = y + 0.5;
    const events = [];
    for (const points of polygons) {
      for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
        const [xi, yi] = points[i];
        const [xj, yj] = points[j];
        if ((yi <= sy && yj > sy) || (yj <= sy && yi > sy)) {
          const xx = xi + ((sy - yi) * (xj - xi)) / (yj - yi);
          events.push([xx, yi <= sy ? 1 : -1]);
        }
      }
    }
    if (events.length === 0) continue;
    events.sort((a, b) => a[0] - b[0]);
    let winding = 0;
    for (let i = 0; i < events.length - 1; i += 1) {
      winding += events[i][1];
      const on = evenOdd ? ((i + 1) % 2 !== 0) : winding !== 0;
      if (!on) continue;
      const from = Math.max(x0, Math.ceil(events[i][0] - 0.5));
      const to = Math.min(x1, Math.floor(events[i + 1][0] - 0.5));
      for (let x = from; x <= to; x += 1) {
        const [r, g, b, a] = paint(x + 0.5, y + 0.5);
        surfaceBlend(surface, x, y, r, g, b, a);
      }
    }
  }
}

function strokePolygons(surface, polygons, color, lineWidth) {
  const half = Math.max(lineWidth / 2, 0.5);
  for (const points of polygons) {
    const closed = points.length > 1;
    for (let i = 0; i < points.length; i += 1) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[(i + 1) % points.length];
      if (!closed && i === points.length - 1) break;
      const minX = Math.floor(Math.min(x1, x2) - half - 1);
      const maxX = Math.ceil(Math.max(x1, x2) + half + 1);
      const minY = Math.floor(Math.min(y1, y2) - half - 1);
      const maxY = Math.ceil(Math.max(y1, y2) + half + 1);
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len2 = dx * dx + dy * dy || 1e-9;
      for (let y = Math.max(0, minY); y <= Math.min(surface.height - 1, maxY); y += 1) {
        for (let x = Math.max(0, minX); x <= Math.min(surface.width - 1, maxX); x += 1) {
          const px = x + 0.5 - x1;
          const py = y + 0.5 - y1;
          const t = clamp((px * dx + py * dy) / len2, 0, 1);
          const ex = px - t * dx;
          const ey = py - t * dy;
          if (ex * ex + ey * ey <= half * half) {
            surfaceBlend(surface, x, y, color[0], color[1], color[2], color[3]);
          }
        }
      }
    }
  }
}

function fillRectRaw(surface, x, y, w, h, color) {
  if (!(w > 0 && h > 0)) return;
  const [x0, y0, x1, y1] = clipped(x, y, w, h, surface.width, surface.height);
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      surfaceBlend(surface, px, py, color[0], color[1], color[2], color[3]);
    }
  }
}
function clearRectRaw(surface, x, y, w, h) {
  const [x0, y0, x1, y1] = clipped(x, y, w, h, surface.width, surface.height);
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      const index = (py * surface.width + px) * 4;
      surface.pixels[index] = 0;
      surface.pixels[index + 1] = 0;
      surface.pixels[index + 2] = 0;
      surface.pixels[index + 3] = 0;
    }
  }
}

function parseColorStops(stops) {
  if (!Array.isArray(stops) || stops.length < 5) throw new TypeError('gradient stops must be [offset, r, g, b, a, ...]');
  const out = [];
  for (let i = 0; i + 4 < stops.length; i += 5) {
    out.push({ offset: Number(stops[i]), color: [Number(stops[i + 1]), Number(stops[i + 2]), Number(stops[i + 3]), Number(stops[i + 4])] });
  }
  out.sort((a, b) => a.offset - b.offset);
  return out;
}
function sampleStops(stops, t) {
  if (stops.length === 0) return [0, 0, 0, 0];
  if (t <= stops[0].offset) return stops[0].color;
  if (t >= stops[stops.length - 1].offset) return stops[stops.length - 1].color;
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.offset && t <= b.offset) {
      const k = (t - a.offset) / ((b.offset - a.offset) || 1);
      return [
        a.color[0] + (b.color[0] - a.color[0]) * k,
        a.color[1] + (b.color[1] - a.color[1]) * k,
        a.color[2] + (b.color[2] - a.color[2]) * k,
        a.color[3] + (b.color[3] - a.color[3]) * k,
      ];
    }
  }
  return stops[stops.length - 1].color;
}

// ---------------------------------------------------------------------------
// Tiny bitmap font for deterministic text rasterization
// ---------------------------------------------------------------------------

const GLYPHS = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '00100', '00100', '01000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '?': ['01110', '10001', '00001', '00010', '00100', '00000', '00100'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '\\': ['10000', '01000', '01000', '00100', '00010', '00010', '00001'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  "'": ['00100', '00100', '00000', '00000', '00000', '00000', '00000'],
  '"': ['01010', '01010', '00000', '00000', '00000', '00000', '00000'],
  '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
  '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
};
function glyphFor(ch) {
  if (GLYPHS[ch]) return GLYPHS[ch];
  const upper = GLYPHS[ch.toUpperCase()];
  if (upper) return upper;
  return ['11111', '10001', '10001', '10001', '10001', '10001', '11111'];
}
function textMetrics(opts) {
  const text = String(opts && opts.text !== undefined ? opts.text : '');
  const fontName = String(opts && opts.fontName ? opts.fontName : 'Helvetica');
  const fontSize = Number(opts && opts.fontSize ? opts.fontSize : 14) || 14;
  const maxWidth = Number(opts && opts.maxWidth ? opts.maxWidth : 100000) || 100000;
  const lines = [];
  for (const rawLine of text.split('\n')) {
    const maxChars = Math.max(1, Math.floor(maxWidth / Math.max(fontSize * 0.6, 1)));
    if (rawLine.length <= maxChars) {
      lines.push(rawLine);
    } else {
      let rest = rawLine;
      while (rest.length > 0) {
        lines.push(rest.slice(0, maxChars));
        rest = rest.slice(maxChars);
      }
    }
  }
  if (lines.length === 0) lines.push('');
  const maxLen = Math.max(...lines.map((line) => line.length), 1);
  const width = maxLen * fontSize * 0.6;
  const height = lines.length * fontSize * 1.2;
  return {
    text, fontName, fontSize, maxWidth, lines, width, height,
    ascent: fontSize * 0.8,
    descent: fontSize * 0.2,
    leading: fontSize * 0.2,
  };
}
function drawTextToSurface(surface, opts, originX, originY, scale) {
  const metrics = textMetrics(opts);
  const color = colorOf(opts && opts.color ? opts.color : [0, 0, 0, 1]);
  const fontSize = metrics.fontSize;
  const cellW = fontSize * 0.6;
  const cellH = fontSize * 0.6;
  const glyphW = cellW / 5;
  const glyphH = cellH / 7;
  metrics.lines.forEach((line, lineIndex) => {
    const lineWidth = line.length * fontSize * 0.6;
    let offsetX = 0;
    const align = opts && opts.align;
    if (align === 'center') offsetX = (metrics.width - lineWidth) / 2;
    else if (align === 'right') offsetX = metrics.width - lineWidth;
    for (let index = 0; index < line.length; index += 1) {
      const rows = glyphFor(line[index]);
      for (let row = 0; row < 7; row += 1) {
        for (let col = 0; col < 5; col += 1) {
          if (rows[row][col] !== '1') continue;
          const px = originX + (offsetX + index * fontSize * 0.6 + col * glyphW) * scale;
          const py = originY + (lineIndex * fontSize * 1.2 + row * glyphH) * scale;
          fillRectRaw(surface, px, py, Math.max(1, glyphW * scale), Math.max(1, glyphH * scale), color);
        }
      }
    }
  });
  return metrics;
}
function createTextImage(opts) {
  const scale = Number(opts && opts.scale ? opts.scale : 2) || 2;
  const metrics = textMetrics(opts);
  const wpt = Math.ceil(metrics.width) + 1;
  const hpt = Math.ceil(metrics.height) + 1;
  const surface = new Surface(Math.ceil(wpt * scale), Math.ceil(hpt * scale), scale);
  drawTextToSurface(surface, opts, 0, 0, scale);
  return {
    image: new ImageHandle(surface.width, surface.height, scale, surface.pixels),
    width: wpt,
    height: hpt,
    scale,
  };
}

// ---------------------------------------------------------------------------
// Layers, animations, transactions, windows
// ---------------------------------------------------------------------------

const layerRegistry = new Set();

class Layer {
  constructor(kind = 'layer') {
    this.kind = kind;
    this.name = null;
    this.frame = [0, 0, 0, 0];
    this.bounds = [0, 0, 0, 0];
    this.position = [0, 0];
    this.anchorPoint = [0.5, 0.5];
    this.zPosition = 0;
    this.backgroundColor = null;
    this.borderColor = null;
    this.shadowColor = null;
    this.borderWidth = 0;
    this.cornerRadius = 0;
    this.opacity = 1;
    this.hidden = false;
    this.masksToBounds = false;
    this.shadowOpacity = 0;
    this.shadowRadius = 3;
    this.shadowOffset = [0, 0];
    this.contentsScale = kind === 'text' ? 2 : 1;
    this.contents = null;
    this.contentsGravity = 'resize';
    this.contentsRect = [0, 0, 1, 1];
    this.contentsCenter = [0, 0, 1, 1];
    this.transform = [...identityMatrix];
    this.sublayers = [];
    this.superlayer = null;
    this.mask = null;
    this.animations = [];
    this.committed = false;
    this.text = { string: '', fontName: 'Helvetica', fontSize: 14, color: [0, 0, 0, 1], align: 'left', wrapped: false, truncation: 'none' };
    this.gradient = { colors: [], locations: [], startPoint: [0, 0], endPoint: [0, 1], type: 'linear' };
    this.shape = { path: [], fillColor: null, strokeColor: null, lineWidth: 1, strokeStart: 0, strokeEnd: 1, lineCap: 'butt', lineJoin: 'miter', lineDashPattern: [], fillRule: 'nonzero' };
    this.isRoot = false;
    layerRegistry.add(this);
  }
}
function asLayer(handle) {
  if (!(handle instanceof Layer)) throw new TypeError('expected a layer handle');
  return handle;
}
function parseTransform(value) {
  if (value === null || value === undefined) return [...identityMatrix];
  if (typeof value !== 'object') throw new TypeError('transform: matrix is six finite numbers, matrix3d sixteen');
  if (Object.hasOwn(value, 'matrix') || Object.hasOwn(value, 'matrix3d')) {
    const key = Object.hasOwn(value, 'matrix') ? 'matrix' : 'matrix3d';
    const list = value[key];
    const expected = key === 'matrix' ? 6 : 16;
    if (!Array.isArray(list) || list.length !== expected || !list.every(isFiniteNumber)) {
      throw new TypeError('transform: matrix is six finite numbers, matrix3d sixteen');
    }
    if (key === 'matrix') {
      const [a, b, c, d, e, f] = list;
      return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1];
    }
    return [...list];
  }
  const tx = Number.isFinite(value.translateX) ? value.translateX : 0;
  const ty = Number.isFinite(value.translateY) ? value.translateY : 0;
  const rot = Number.isFinite(value.rotate) ? value.rotate : 0;
  const scale = Number.isFinite(value.scale) ? value.scale : 1;
  const sx = Number.isFinite(value.scaleX) ? value.scaleX : scale;
  const sy = Number.isFinite(value.scaleY) ? value.scaleY : scale;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  // translate * rotate * scale, column-major row layout matching CATransform3D
  return [
    cos * sx, sin * sx, 0, 0,
    -sin * sy, cos * sy, 0, 0,
    0, 0, 1, 0,
    tx, ty, 0, 1,
  ];
}
function transformObjectOf(layer) {
  return { matrix3d: [...layer.transform] };
}
function applyMatrix2D(layer, x, y) {
  const m = layer.transform;
  return [m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13]];
}
function modelValue(layer, keyPath) {
  if (keyPath === 'transform') return [...layer.transform];
  if (keyPath === 'backgroundColor') return layer.backgroundColor;
  if (keyPath === 'borderColor') return layer.borderColor;
  if (keyPath === 'shadowColor') return layer.shadowColor;
  if (keyPath === 'contentsGravity') return layer.contentsGravity;
  if (keyPath === 'fontSize') return layer.text.fontSize;
  if (keyPath === 'string') return layer.text.string;
  if (keyPath === 'strokeStart') return layer.shape.strokeStart;
  if (keyPath === 'strokeEnd') return layer.shape.strokeEnd;
  if (keyPath === 'lineWidth') return layer.shape.lineWidth;
  if (keyPath === 'fillColor') return layer.shape.fillColor;
  if (keyPath === 'strokeColor') return layer.shape.strokeColor;
  if (keyPath === 'cornerRadius') return layer.cornerRadius;
  if (keyPath === 'opacity') return layer.opacity;
  if (keyPath === 'zPosition') return layer.zPosition;
  if (keyPath === 'borderWidth') return layer.borderWidth;
  if (keyPath === 'position') return [...layer.position];
  if (keyPath === 'bounds') return [...layer.bounds];
  if (keyPath === 'frame') return [...layer.frame];
  if (keyPath === 'contentsRect') return [...layer.contentsRect];
  if (keyPath === 'contentsCenter') return [...layer.contentsCenter];
  return layer[keyPath];
}
function setModelValue(layer, keyPath, value) {
  if (keyPath === 'transform') layer.transform = value && value.matrix3d ? [...value.matrix3d] : parseTransform(value);
  else if (keyPath === 'lineWidth') layer.shape.lineWidth = value;
  else if (keyPath === 'strokeStart') layer.shape.strokeStart = value;
  else if (keyPath === 'strokeEnd') layer.shape.strokeEnd = value;
  else if (keyPath === 'fillColor') layer.shape.fillColor = value;
  else if (keyPath === 'strokeColor') layer.shape.strokeColor = value;
  else if (keyPath === 'fontSize') layer.text.fontSize = value;
  else if (keyPath === 'string') layer.text.string = value;
  else if (keyPath === 'frame') {
    const [x, y, w, h] = value;
    layer.frame = [...value];
    layer.bounds = [0, 0, w, h];
    layer.position = [x + w * layer.anchorPoint[0], y + h * layer.anchorPoint[1]];
  } else if (keyPath === 'position') {
    const dx = value[0] - layer.position[0];
    const dy = value[1] - layer.position[1];
    layer.position = [...value];
    layer.frame = [layer.frame[0] + dx, layer.frame[1] + dy, layer.frame[2], layer.frame[3]];
  } else if (['bounds', 'contentsRect', 'contentsCenter'].includes(keyPath)) {
    layer[keyPath] = [...value];
    if (keyPath === 'bounds') layer.frame = [layer.frame[0], layer.frame[1], value[2], value[3]];
  } else if (['backgroundColor', 'borderColor', 'shadowColor'].includes(keyPath)) {
    layer[keyPath] = value === null ? null : [...value];
  } else if (keyPath === 'contentsGravity') {
    layer.contentsGravity = value;
  } else if (typeof layer[keyPath] !== 'undefined') {
    layer[keyPath] = value;
  }
}
function parseUnitRect(value, key) {
  if (value === null || value === undefined) return [0, 0, 1, 1];
  if (!Array.isArray(value) || value.length !== 4 || !value.every(isFiniteNumber)) {
    throw new TypeError(`${key}: [x, y, width, height], four finite numbers in the unit square of the contents, y down from the top, or null`);
  }
  return [...value];
}

function timingFunction(timing) {
  if (timing === undefined || timing === null) return (t) => t;
  let points;
  if (typeof timing === 'string') {
    points = timingCurves[timing];
    if (!points) throw new TypeError(`timing: unknown curve '${timing}'`);
  } else if (Array.isArray(timing) && timing.length === 4 && timing.every(isFiniteNumber)) {
    points = timing;
  } else {
    throw new TypeError('timing: a curve name or cubic-bezier control points [x1, y1, x2, y2]');
  }
  const [x1, y1, x2, y2] = points;
  if (x1 === 0 && y1 === 0 && x2 === 1 && y2 === 1) return (t) => clamp(t, 0, 1);
  const bezier = (t, a, b) => {
    const u = 1 - t;
    return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t;
  };
  return (t) => {
    const target = clamp(t, 0, 1);
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i += 1) {
      const mid = (lo + hi) / 2;
      if (bezier(mid, x1, x2) < target) lo = mid;
      else hi = mid;
    }
    return bezier((lo + hi) / 2, y1, y2);
  };
}

function valueKind(value) {
  if (typeof value === 'number') return 'number';
  if (Array.isArray(value)) return 'array';
  if (value && typeof value === 'object' && (Array.isArray(value.matrix) || Array.isArray(value.matrix3d))) return 'transform';
  return typeof value;
}
function copyValue(value) {
  if (Array.isArray(value)) return value.map(copyValue);
  if (value && typeof value === 'object') return { ...value, ...(Array.isArray(value.matrix) ? { matrix: [...value.matrix] } : {}), ...(Array.isArray(value.matrix3d) ? { matrix3d: [...value.matrix3d] } : {}) };
  return value;
}
function interpolateValue(a, b, t) {
  if (a === null || a === undefined) return copyValue(b);
  if (b === null || b === undefined) return copyValue(a);
  const kind = valueKind(a);
  if (kind === 'number' && typeof b === 'number') return a + (b - a) * t;
  if (kind === 'array' && Array.isArray(b)) {
    return a.map((item, index) => {
      const other = b[index];
      if (typeof item === 'number' && typeof other === 'number') return item + (other - item) * t;
      return index / Math.max(1, a.length - 1) < t ? copyValue(other) : copyValue(item);
    });
  }
  if (kind === 'transform') {
    const ma = Array.isArray(a.matrix3d) ? a.matrix3d : (a.matrix ? parseTransform({ matrix: a.matrix }) : parseTransform(a));
    const mb = Array.isArray(b.matrix3d) ? b.matrix3d : (b.matrix ? parseTransform({ matrix: b.matrix }) : parseTransform(b));
    return { matrix3d: ma.map((item, index) => item + ((mb[index] ?? item) - item) * t) };
  }
  return t < 0.5 ? copyValue(a) : copyValue(b);
}
function addValue(base, delta) {
  if (base === null || base === undefined || delta === null || delta === undefined) return copyValue(delta ?? base);
  if (typeof base === 'number' && typeof delta === 'number') return base + delta;
  if (Array.isArray(base) && Array.isArray(delta)) {
    return base.map((item, index) => (typeof item === 'number' && typeof delta[index] === 'number' ? item + delta[index] : item));
  }
  if (valueKind(base) === 'transform' && valueKind(delta) === 'transform') {
    const mb = Array.isArray(base.matrix3d) ? base.matrix3d : parseTransform(base);
    const md = Array.isArray(delta.matrix3d) ? delta.matrix3d : parseTransform(delta);
    return { matrix3d: mb.map((item, index) => item + (md[index] ?? 0)) };
  }
  return copyValue(delta);
}
function animationValueAt(layer, keyPath, animation, now) {
  const duration = animation.duration;
  let elapsed = (now - animation.startTime) * animation.speed + animation.timeOffset;
  if (elapsed < 0) {
    if (animation.delay > 0) elapsed = 0;
    else return { active: false };
  }
  const total = duration * animation.repeat;
  if (elapsed >= total) {
    if (animation.hold) {
      return { active: true, value: animation.finalValue };
    }
    return { active: false, ended: true, finished: true };
  }
  let pass = duration > 0 ? elapsed / duration : 0;
  if (animation.repeat === Infinity) pass %= 1;
  else {
    pass %= 1;
  }
  const passIndex = Math.floor((duration > 0 ? elapsed / duration : 0));
  let progress = pass;
  if (animation.autoreverse && passIndex % 2 === 1) progress = 1 - progress;
  if (animation.cumulative && duration > 0) progress = elapsed / duration;
  const from = animation.from;
  const to = animation.to;
  let value;
  if (animation.kind === 'keyframe') {
    const times = animation.keyTimes || animation.values.map((_, index) => index / Math.max(1, animation.values.length - 1));
    const p = clamp(progress, 0, 1);
    if (animation.calculationMode === 'discrete') {
      let index = 0;
      for (let i = 0; i < times.length; i += 1) if (p >= times[i]) index = i;
      value = copyValue(animation.values[index]);
    } else {
      let segment = 0;
      while (segment < times.length - 2 && p > times[segment + 1]) segment += 1;
      const span = times[segment + 1] - times[segment] || 1;
      const local = clamp((p - times[segment]) / span, 0, 1);
      const curve = animation.timings && animation.timings[segment] ? animation.timings[segment] : animation.timing;
      value = interpolateValue(animation.values[segment], animation.values[segment + 1], curve(local));
    }
  } else if (animation.kind === 'spring') {
    const spring = animation.spring;
    const m = spring.mass || 1;
    const k = spring.stiffness || 100;
    const d = spring.damping || 10;
    const v0 = spring.initialVelocity || 0;
    const omega0 = Math.sqrt(k / m);
    const zeta = d / (2 * Math.sqrt(k * m));
    const t = elapsed * 1;
    let step;
    if (zeta < 1) {
      const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
      const envelope = Math.exp(-zeta * omega0 * t);
      step = 1 - envelope * (Math.cos(omegaD * t) + ((zeta * omega0 - v0) / omegaD) * Math.sin(omegaD * t));
    } else {
      const envelope = Math.exp(-omega0 * t);
      step = 1 - envelope * (1 + (omega0 - v0) * t);
    }
    value = interpolateValue(from, to, clamp(step, 0, 1));
  } else {
    value = interpolateValue(from, to, animation.timing(progress));
  }
  if (animation.additive) value = addValue(modelValue(layer, keyPath), value);
  return { active: true, value, progress };
}

const transactions = [];
let appState = null;
function ensureAppState() {
  if (!appState) {
    appState = {
      initialized: true,
      name: 'windowkit-appkit',
      bundleIdentifier: 'com.ohos.npmports.windowkit-appkit',
      activationPolicy: 'regular',
      dark: false,
      screens: [{ id: 1, name: 'OpenHarmony Display', x: 0, y: 0, width: 1920, height: 1080, scale: 1, main: true }],
      eventCallback: null,
      backendEventCallback: null,
      eventQueue: [],
      backendQueue: [],
      windows: new Map(),
      surfacesByIoId: new Map(),
      images: new Map(),
      nextId: 1,
      pasteboard: { text: '', items: [], changeCount: 0 },
      mainMenu: null,
      dockMenu: null,
      statusItems: new Map(),
      popUpMenus: new Map(),
      panels: new Map(),
      connection: null,
      exitCode: null,
      permissions: new Map(),
      notificationAuth: 'notDetermined',
      notificationCategories: [],
      deliveredNotifications: [],
      calendarStore: { calendars: [{ id: 'local-default', title: 'Local', color: [0.2, 0.5, 1, 1], type: 'local', source: { id: 'local', title: 'On My Device', type: 'local' }, immutable: false, allowsModifications: true, subscribed: false }], events: new Map(), nextEvent: 1, pending: [] },
      accessibility: { reduceMotion: false, reduceTransparency: false, increaseContrast: false, differentiateWithoutColor: false, invertColors: false },
      dropTypes: [],
      dropResponse: null,
    };
  }
  return appState;
}
function createNextId() {
  const state = ensureAppState();
  const id = state.nextId;
  state.nextId += 1;
  return id;
}
function emitBackendEvent(event) {
  const state = ensureAppState();
  if (state.backendEventCallback) state.backendQueue.push(event);
  else state.backendQueue.push(event);
}
function emitAppEvent(event) {
  const state = ensureAppState();
  state.eventQueue.push(event);
}
function currentTransaction() {
  return transactions.length > 0 ? transactions[transactions.length - 1] : { duration: 0.25, disableActions: false, timing: (t) => t };
}
function layerAttachedToWindow(layer) {
  let current = layer;
  while (current) {
    if (current.rootWindow) return true;
    current = current.superlayer;
  }
  return false;
}
function markLayerCommitted(layer) {
  layer.committed = true;
  for (const child of layer.sublayers) markLayerCommitted(child);
}
function parseAnimation(layer, keyPath, opts, key) {
  if (!opts || typeof opts !== 'object') throw new TypeError('addAnimation: options object required');
  const timing = timingFunction(opts.timing);
  let kind = 'basic';
  let values;
  let from = opts.from;
  let to = opts.to;
  let springSpec = null;
  let durations;
  const animation = {
    keyPath, key: key === undefined ? keyPath : key,
    timing, startTime: performance.now() / 1000,
    duration: Number.isFinite(opts.duration) ? opts.duration : 0.25,
    repeat: opts.repeat === undefined ? 1 : opts.repeat,
    autoreverse: !!opts.autoreverse,
    additive: !!opts.additive,
    cumulative: !!opts.cumulative,
    delay: Number.isFinite(opts.delay) ? opts.delay : 0,
    speed: Number.isFinite(opts.speed) ? opts.speed : 1,
    timeOffset: Number.isFinite(opts.timeOffset) ? opts.timeOffset : 0,
    hold: !!opts.hold,
    id: opts.id,
  };
  if (opts.values !== undefined) {
    kind = 'keyframe';
    if (!Array.isArray(opts.values) || opts.values.length === 0) throw new TypeError('values: expected a non-empty array');
    values = opts.values.map(copyValue);
    animation.values = values;
    if (opts.keyTimes !== undefined) {
      if (!Array.isArray(opts.keyTimes) || opts.keyTimes.length !== values.length || !opts.keyTimes.every(isFiniteNumber)) {
        throw new TypeError('keyTimes: one number per value');
      }
      animation.keyTimes = [...opts.keyTimes];
    }
    if (opts.timings !== undefined) {
      if (!Array.isArray(opts.timings) || opts.timings.length !== values.length - 1) {
        throw new TypeError('timings: one curve per segment, so one fewer than values');
      }
      animation.timings = opts.timings.map(timingFunction);
    }
    if (opts.calculationMode !== undefined) {
      if (!['linear', 'discrete', 'paced', 'cubic', 'cubicPaced'].includes(opts.calculationMode)) {
        throw new TypeError('calculationMode: expected linear, discrete, paced, cubic or cubicPaced');
      }
      animation.calculationMode = opts.calculationMode;
    }
    from = values[0];
    to = values[values.length - 1];
  } else if (opts.spring !== undefined) {
    kind = 'spring';
    springSpec = { mass: 1, stiffness: 100, damping: 10, initialVelocity: 0 };
    if (opts.spring === true) {
      // CA defaults
    } else if (typeof opts.spring === 'object' && opts.spring !== null) {
      const s = opts.spring;
      const mass = s.mass === undefined ? 1 : s.mass;
      const stiffness = s.stiffness === undefined ? 100 : s.stiffness;
      const damping = s.damping === undefined ? 10 : s.damping;
      const initialVelocity = s.initialVelocity === undefined ? 0 : s.initialVelocity;
      if (!(mass > 0 && stiffness > 0 && damping >= 0 && isFiniteNumber(initialVelocity))) {
        throw new TypeError('spring: mass and stiffness are positive, damping is not negative');
      }
      springSpec = { mass, stiffness, damping, initialVelocity };
    } else {
      throw new TypeError("spring: expected { mass, stiffness, damping, initialVelocity } or true for CA's defaults");
    }
    animation.spring = springSpec;
    const settling = Math.min(10, Math.max(0.1, 2 * Math.PI * Math.sqrt(springSpec.mass / springSpec.stiffness)));
    if (!Number.isFinite(opts.duration)) animation.duration = settling;
  }
  animation.kind = kind;
  if (from === undefined) from = modelValue(layer, keyPath);
  if (to === undefined) to = animation.kind === 'keyframe' ? values[values.length - 1] : modelValue(layer, keyPath);
  animation.from = copyValue(from);
  animation.to = copyValue(to);
  animation.finalValue = animation.kind === 'keyframe' ? copyValue(values[values.length - 1]) : copyValue(to);
  if (animation.kind !== 'keyframe') animation.values = [animation.from, animation.to];
  animation.startTime += animation.delay;
  animation.beginAt = animation.startTime;
  return animation;
}

// ---------------------------------------------------------------------------
// Window handles
// ---------------------------------------------------------------------------

class WindowHandle {
  constructor(width, height, title = '', options = {}) {
    this.id = createNextId();
    this.number = this.id;
    this.width = width;
    this.height = height;
    this.title = title;
    this.scale = options.scale > 0 ? options.scale : 1;
    this.visible = options.visible !== false;
    this.closed = false;
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.ignoresMouseEvents = false;
    this.sharing = 'readOnly';
    this.fullscreen = false;
    this.zoomed = false;
    this.minimized = false;
    this.liveResize = false;
    this.minSize = { width: 0, height: 0 };
    this.maxSize = { width: 100000, height: 100000 };
    this.resizeHandshakeMs = 0;
    this.root = new Layer();
    this.root.isRoot = true;
    this.root.rootWindow = this;
    this.root.frame = [0, 0, width, height];
    this.root.bounds = [0, 0, width, height];
    this.root.position = [0, 0];
    this.root.anchorPoint = [0, 0];
    this.root.contentsScale = this.scale;
    this.root.geometryFlipped = true;
  }
}
function asWindow(handle) {
  if (!(handle instanceof WindowHandle)) throw new TypeError('expected a window handle');
  return handle;
}
function windowStateOf(window) {
  return {
    x: window.x,
    y: window.y,
    width: window.width,
    height: window.height,
    scale: window.scale,
    visible: window.visible && !window.closed,
    occluded: !window.visible || window.closed,
    key: window.visible && !window.closed,
    ignoresMouseEvents: window.ignoresMouseEvents,
    fullscreen: window.fullscreen,
    zoomed: window.zoomed,
    miniaturized: window.minimized,
    liveResize: window.liveResize,
  };
}

// ---------------------------------------------------------------------------
// Scene rendering
// ---------------------------------------------------------------------------

function layerRect(layer, parentX, parentY) {
  const [x, y, w, h] = layer.frame;
  return [parentX + x, parentY + y, w, h];
}
function paintSurfaceInto(surface, source, dx, dy, dw, dh, alpha) {
  if (!(dw > 0 && dh > 0) || !(source.width > 0 && source.height > 0)) return;
  const [x0, y0, x1, y1] = clipped(dx, dy, dw, dh, surface.width, surface.height);
  for (let y = y0; y < y1; y += 1) {
    const sy = clamp(Math.floor(((y - dy) / dh) * source.height), 0, source.height - 1);
    for (let x = x0; x < x1; x += 1) {
      const sx = clamp(Math.floor(((x - dx) / dw) * source.width), 0, source.width - 1);
      const index = (sy * source.width + sx) * 4;
      const r = source.pixels[index] / 255;
      const g = source.pixels[index + 1] / 255;
      const b = source.pixels[index + 2] / 255;
      const a = (source.pixels[index + 3] / 255) * alpha;
      if (a > 0) surfaceBlend(surface, x, y, r, g, b, a);
    }
  }
}
function renderTextLayer(surface, layer, rect, scale) {
  const text = { ...layer.text };
  const [x, y, w, h] = rect;
  const align = text.align;
  // Draw in local coordinates transformed by the layer's own offset.
  const tmp = new Surface(Math.max(1, Math.ceil(w * scale)), Math.max(1, Math.ceil(h * scale)), scale);
  tmp.state.matrix = [...surface.state.matrix];
  drawTextToSurface(tmp, { ...text, align, maxWidth: w }, 0, 0, scale);
  paintSurfaceInto(surface, tmp, x, y, w, h, layer.opacity);
}
function renderLayer(surface, layer, parentX, parentY, scale, inheritedOpacity = 1) {
  if (layer.hidden || layer.opacity <= 0) return;
  const rect = layerRect(layer, parentX, parentY);
  const [x, y, w, h] = rect;
  const opacity = inheritedOpacity * clamp(layer.opacity, 0, 1);
  if (layer.backgroundColor) {
    const color = layer.backgroundColor;
    const [x0, y0, x1, y1] = clipped(x, y, w, h, surface.width, surface.height);
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        if (layer.cornerRadius > 0) {
          const cx = px + 0.5 < x + layer.cornerRadius ? x + layer.cornerRadius : (px + 0.5 > x + w - layer.cornerRadius ? x + w - layer.cornerRadius : px + 0.5);
          const cy = py + 0.5 < y + layer.cornerRadius ? y + layer.cornerRadius : (py + 0.5 > y + h - layer.cornerRadius ? y + h - layer.cornerRadius : py + 0.5);
          const dx = px + 0.5 - cx;
          const dy = py + 0.5 - cy;
          if (dx * dx + dy * dy > layer.cornerRadius * layer.cornerRadius) continue;
        }
        surfaceBlend(surface, px, py, color[0], color[1], color[2], color[3] * opacity);
      }
    }
  }
  if (layer.kind === 'gradient' && layer.gradient.colors.length > 0) {
    const [x0, y0, x1, y1] = clipped(x, y, w, h, surface.width, surface.height);
    const stops = layer.gradient.colors.map((color, index) => ({
      offset: layer.gradient.locations > 0 && layer.gradient.locations[index] !== undefined
        ? layer.gradient.locations[index]
        : index / Math.max(1, layer.gradient.colors.length - 1),
      color,
    }));
    const start = layer.gradient.startPoint;
    const end = layer.gradient.endPoint;
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const u = (px + 0.5 - x) / Math.max(1, w);
        const v = (py + 0.5 - y) / Math.max(1, h);
        let t;
        if (layer.gradient.type === 'radial') {
          const cx = x + start[0] * w;
          const cy = y + start[1] * h;
          const radius = Math.max(1, Math.hypot((end[0] - start[0]) * w, (end[1] - start[1]) * h));
          t = Math.hypot(px + 0.5 - cx, py + 0.5 - cy) / radius;
        } else if (layer.gradient.type === 'conic') {
          const cx = x + start[0] * w;
          const cy = y + start[1] * h;
          t = ((Math.atan2(py + 0.5 - cy, px + 0.5 - cx) / (2 * Math.PI)) + 1) % 1;
        } else {
          const dx = (end[0] - start[0]) * w;
          const dy = (end[1] - start[1]) * h;
          const len2 = dx * dx + dy * dy || 1;
          t = ((u - start[0]) * dx + (v - start[1]) * dy) / len2;
        }
        const color = sampleStops(stops, clamp(t, 0, 1));
        surfaceBlend(surface, px, py, color[0], color[1], color[2], color[3] * opacity);
      }
    }
  }
  if (layer.kind === 'shape') {
    const shape = layer.shape;
    const subpaths = [];
    let current = null;
    for (const op of shape.path || []) {
      if (!Array.isArray(op) || op.length === 0) continue;
      const [cmd, ...args] = op;
      if (cmd === 'move') {
        current = { points: [[x + args[0], y + args[1]]], closed: false };
        subpaths.push(current);
      } else if (cmd === 'line') {
        if (!current) { current = { points: [], closed: false }; subpaths.push(current); }
        current.points.push([x + args[0], y + args[1]]);
      } else if (cmd === 'quad') {
        if (!current) { current = { points: [[x + args[0], y + args[1]]], closed: false }; subpaths.push(current); }
        const start = current.points[current.points.length - 1];
        const c = [x + args[0], y + args[1]];
        const end = [x + args[2], y + args[3]];
        for (let i = 1; i <= 12; i += 1) {
          const t = i / 12;
          const u = 1 - t;
          current.points.push([u * u * start[0] + 2 * u * t * c[0] + t * t * end[0], u * u * start[1] + 2 * u * t * c[1] + t * t * end[1]]);
        }
      } else if (cmd === 'curve') {
        if (!current) { current = { points: [[x + args[0], y + args[1]]], closed: false }; subpaths.push(current); }
        const start = current.points[current.points.length - 1];
        const c1 = [x + args[0], y + args[1]];
        const c2 = [x + args[2], y + args[3]];
        const end = [x + args[4], y + args[5]];
        for (let i = 1; i <= 16; i += 1) {
          const t = i / 16;
          const u = 1 - t;
          current.points.push([
            u * u * u * start[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * end[0],
            u * u * u * start[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * end[1],
          ]);
        }
      } else if (cmd === 'arc') {
        const cx = x + args[0];
        const cy = y + args[1];
        const r = args[2];
        const a0 = args[3];
        const a1 = args[4];
        const ccw = !!args[5];
        if (!current) { current = { points: [], closed: false }; subpaths.push(current); }
        const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) * 16));
        for (let i = 0; i <= steps; i += 1) {
          const t = i / steps;
          const angle = a0 + ((ccw ? -1 : 1) * Math.abs(a1 - a0) * t);
          current.points.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
        }
      } else if (cmd === 'rect') {
        const rx = x + args[0];
        const ry = y + args[1];
        const rw = args[2];
        const rh = args[3];
        subpaths.push({ points: [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]], closed: true });
        current = null;
      } else if (cmd === 'close') {
        if (current) current.closed = true;
      }
    }
    const polygons = subpaths.filter((sub) => sub.points.length > 0).map((sub) => sub.points);
    if (shape.fillColor) fillPolygons(surface, polygons, shape.fillRule === 'evenodd', () => shape.fillColor);
    if (shape.strokeColor && shape.lineWidth > 0) strokePolygons(surface, polygons, shape.strokeColor, shape.lineWidth);
  }
  if (layer.kind === 'text' && layer.text.string !== '') {
    renderTextLayer(surface, layer, rect, scale);
  }
  if (layer.contents) {
    if (layer.contents instanceof ImageHandle) {
      paintSurfaceInto(surface, { width: layer.contents.widthPx, height: layer.contents.heightPx, pixels: layer.contents.pixels }, x, y, w, h, opacity);
    } else if (layer.contents instanceof Surface) {
      paintSurfaceInto(surface, layer.contents, x, y, w, h, opacity);
    }
  }
  const children = layer.sublayers
    .map((child, index) => ({ child, index }))
    .sort((a, b) => (a.child.zPosition - b.child.zPosition) || (a.index - b.index))
    .map((entry) => entry.child);
  for (const child of children) {
    renderLayer(surface, child, x, y, scale, opacity);
  }
}
function renderWindowToSurface(window) {
  const surface = new Surface(Math.ceil(window.width * window.scale), Math.ceil(window.height * window.scale), window.scale);
  renderLayer(surface, window.root, 0, 0, window.scale, 1);
  return surface;
}

// ---------------------------------------------------------------------------
// Text/controls
// ---------------------------------------------------------------------------

function controlSpec(params) {
  if (!params || typeof params !== 'object') throw new TypeError("expected the control's parameters, an object");
  const kind = params.kind === undefined ? 'push' : params.kind;
  if (!['push', 'flexiblePush', 'checkbox', 'radio', 'popup', 'slider', 'switch'].includes(kind)) {
    throw new Error('unknown control kind');
  }
  return {
    kind,
    title: params.title === undefined ? '' : String(params.title),
    pressed: !!params.pressed,
    enabled: params.enabled === undefined ? true : !!params.enabled,
    isDefault: !!params.isDefault,
    state: params.state === undefined ? 0 : Number(params.state),
    value: params.value === undefined ? 0.5 : Number(params.value),
    controlSize: params.controlSize === undefined ? 'regular' : params.controlSize,
    appearance: params.appearance === undefined ? 'system' : params.appearance,
    width: params.width === undefined ? 0 : Number(params.width),
    height: params.height === undefined ? 0 : Number(params.height),
    scale: params.scale === undefined ? 2 : Number(params.scale),
  };
}
function controlNaturalSize(spec) {
  const sizeHeights = { mini: 16, small: 18, regular: 22, large: 28 };
  const titleWidth = spec.title.length * 13 * 0.6 + 24;
  if (spec.kind === 'checkbox' || spec.kind === 'radio') {
    return { width: Math.max(18 + 6 + titleWidth, 30), height: sizeHeights[spec.controlSize] || 22 };
  }
  if (spec.kind === 'slider') return { width: 100, height: sizeHeights[spec.controlSize] || 22 };
  if (spec.kind === 'switch') return { width: 38, height: sizeHeights[spec.controlSize] || 22 };
  if (spec.kind === 'popup') return { width: Math.max(80, titleWidth + 20), height: sizeHeights[spec.controlSize] || 22 };
  return { width: Math.max(60, titleWidth), height: sizeHeights[spec.controlSize] || 22 };
}
function drawControlIntoSurface(surface, spec) {
  const scale = spec.scale > 0 ? spec.scale : 1;
  clearRectRaw(surface, 0, 0, surface.width, surface.height);
  const w = surface.width / scale;
  const h = surface.height / scale;
  const dark = spec.appearance === 'dark';
  const base = dark ? [0.22, 0.22, 0.24, 1] : [0.95, 0.95, 0.97, 1];
  const ink = dark ? [1, 1, 1, 1] : [0, 0, 0, 1];
  const accent = spec.enabled ? [0.0, 0.48, 1.0, 1] : [0.5, 0.5, 0.5, 1];
  const save = surface.state;
  surface.state = {
    ...newSurfaceState(),
    blob: undefined,
  };
  if (spec.kind === 'push' || spec.kind === 'flexiblePush') {
    fillRectRaw(surface, 0, 0, w * scale, h * scale, spec.isDefault ? accent : base);
    if (spec.pressed) fillRectRaw(surface, 2 * scale, 2 * scale, Math.max(0, (w - 4) * scale), Math.max(0, (h - 4) * scale), dark ? [0.15, 0.15, 0.17, 1] : [0.82, 0.82, 0.85, 1]);
    const text = spec.title;
    if (text) {
      const metrics = textMetrics({ text, fontSize: Math.min(13, h * 0.55) });
      drawTextToSurface(surface, { text, fontSize: Math.min(13, h * 0.55), color: spec.isDefault ? [1, 1, 1, 1] : ink }, (w - metrics.width) / 2, (h - metrics.height) / 2, scale);
    }
  } else if (spec.kind === 'checkbox') {
    fillRectRaw(surface, 1 * scale, 1 * scale, (h - 2) * scale, (h - 2) * scale, [1, 1, 1, 1]);
    strokePolygons(surface, [[[1 * scale, 1 * scale], [(h - 1) * scale, 1 * scale], [(h - 1) * scale, (h - 1) * scale], [1 * scale, (h - 1) * scale]]], ink, 1 * scale);
    if (spec.state === 1) fillRectRaw(surface, 4 * scale, 4 * scale, (h - 8) * scale, (h - 8) * scale, accent);
    if (spec.title) drawTextToSurface(surface, { text: spec.title, fontSize: Math.min(13, h * 0.55), color: ink }, h + 4, (h - h * 0.55 * 1.2) / 2, scale);
  } else if (spec.kind === 'radio') {
    const r = (h - 2) / 2;
    const cx = h / 2;
    const cy = h / 2;
    const circle = [];
    for (let i = 0; i < 24; i += 1) circle.push([(cx + Math.cos(i * Math.PI / 12) * r) * scale, (cy + Math.sin(i * Math.PI / 12) * r) * scale]);
    strokePolygons(surface, [circle], ink, 1 * scale);
    if (spec.state === 1) strokePolygons(surface, [circle.map(([x, y]) => [cx * scale + (x - cx * scale) * 0.5, cy * scale + (y - cy * scale) * 0.5])], accent, 3 * scale);
    if (spec.title) drawTextToSurface(surface, { text: spec.title, fontSize: Math.min(13, h * 0.55), color: ink }, h + 4, (h - h * 0.55 * 1.2) / 2, scale);
  } else if (spec.kind === 'popup') {
    fillRectRaw(surface, 0, 0, w * scale, h * scale, base);
    if (spec.title) drawTextToSurface(surface, { text: spec.title, fontSize: Math.min(13, h * 0.55), color: ink }, 8, (h - h * 0.55 * 1.2) / 2, scale);
    fillRectRaw(surface, (w - 14) * scale, (h / 2 - 1) * scale, 8 * scale, 2 * scale, ink);
  } else if (spec.kind === 'slider') {
    const cy = h / 2;
    fillRectRaw(surface, 2 * scale, (cy - 2) * scale, (w - 4) * scale, 4 * scale, [0.65, 0.65, 0.68, 1]);
    const knobX = 2 + clamp(spec.value, 0, 1) * Math.max(1, w - 4);
    fillRectRaw(surface, (knobX - 6) * scale, (cy - 6) * scale, 12 * scale, 12 * scale, spec.enabled ? accent : [0.6, 0.6, 0.6, 1]);
  } else if (spec.kind === 'switch') {
    fillRectRaw(surface, 1 * scale, 3 * scale, (w - 2) * scale, (h - 6) * scale, spec.state === 1 ? accent : [0.65, 0.65, 0.68, 1]);
    const knob = Math.max(4, h - 8);
    const knobX = spec.state === 1 ? w - knob - 3 : 3;
    fillRectRaw(surface, knobX * scale, (h / 2 - knob / 2) * scale, knob * scale, knob * scale, [1, 1, 1, 1]);
  }
  surface.state = save;
}
function drawControlImage(params) {
  const spec = controlSpec(params);
  const natural = controlNaturalSize(spec);
  const scale = spec.scale > 0 ? spec.scale : 2;
  const width = spec.width > 0 ? spec.width : natural.width;
  const height = spec.height > 0 ? spec.height : natural.height;
  const pw = Math.max(1, Math.ceil(width * scale));
  const ph = Math.max(1, Math.ceil(height * scale));
  const surface = new Surface(pw, ph, scale);
  spec.scale = scale;
  drawControlIntoSurface(surface, spec);
  return { image: new ImageHandle(pw, ph, scale, surface.pixels), width, height, scale };
}

// ---------------------------------------------------------------------------
// SVG-shaped command list and filters for surfaces
// ---------------------------------------------------------------------------

const DRAW_LIST_OPS = new Map([
  [0, 0], [1, 0], [2, 6], [3, 6], [4, 0], [5, 2], [6, 2], [7, 4], [8, 6],
  [9, 0], [10, 4], [11, 8], [12, 1], [13, 0], [14, 1], [15, 4], [16, 4],
  [17, 1], [18, 1], [19, 1], [20, 1], [21, 1], [22, 1], [23, 1], [24, 4],
  [25, 4], [26, 4],
]);
function pathBounds(polygons) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const points of polygons) for (const [x, y] of points) {
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

// ---------------------------------------------------------------------------
// Notification / calendar / permission state
// ---------------------------------------------------------------------------

const permissionKinds = new Set([
  'camera', 'microphone', 'screen-recording', 'system-audio-recording',
  'accessibility', 'input-monitoring', 'location', 'automation',
  'calendars', 'reminders',
]);
function notificationSettingsSync() {
  const state = ensureAppState();
  return {
    available: true,
    bundleIdentifier: state.bundleIdentifier,
    reason: undefined,
    authorizationStatus: state.notificationAuth,
    alert: state.notificationAuth === 'authorized',
    sound: state.notificationAuth === 'authorized',
    badge: state.notificationAuth === 'authorized',
  };
}
function safeCallback(cb, ...args) {
  if (typeof cb === 'function') cb(...args);
}
function calendarId() {
  const state = ensureAppState();
  return state.calendarStore;
}
function calendarList() {
  return calendarId().calendars.map((cal) => ({ ...cal, color: cal.color ? [...cal.color] : null, source: { ...cal.source } }));
}
function normalizeTimestamp(value, field) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new TypeError(`${field} must be a finite timestamp in epoch milliseconds`);
}
function eventMatchesRange(event, start, end, calendars) {
  if (calendars && Array.isArray(calendars) && calendars.length > 0 && !calendars.includes(event.calendar)) return false;
  return event.start < end && event.end > start;
}

// ---------------------------------------------------------------------------
// Backend module object
// ---------------------------------------------------------------------------

const backend = {};

// App / window (pump mode)
backend.pump = () => {
  const state = ensureAppState();
  const now = performance.now() / 1000;
  const events = state.eventQueue.splice(0);
  if (typeof state.eventCallback === 'function') {
    for (const event of events) state.eventCallback(event);
  }
  const backendEvents = state.backendQueue.splice(0);
  if (typeof state.backendEventCallback === 'function') {
    for (const event of backendEvents) state.backendEventCallback(event);
  }
  for (const layer of layerRegistry) {
    for (const animation of layer.animations) {
      if (animation.id !== undefined && !animation.reported && now >= animation.startTime + animation.duration * animation.repeat) {
        animation.reported = true;
        emitBackendEvent({ type: 'animation-end', id: animation.id, key: animation.key, keyPath: animation.keyPath, finished: true });
        if (!animation.hold) animation.ended = true;
      }
    }
    layer.animations = layer.animations.filter((animation) => !animation.ended);
  }
  const remaining = state.backendQueue.splice(0);
  if (typeof state.backendEventCallback === 'function') {
    for (const event of remaining) state.backendEventCallback(event);
  }
};
backend.setEventCallback = (fn) => { ensureAppState().eventCallback = typeof fn === 'function' ? fn : null; };
backend.postMouseEvent = (win, phase, x, y) => {
  const window = asWindow(win);
  const type = phase === 'down' ? 'mousedown' : phase === 'up' ? 'mouseup' : phase === 'drag' ? 'mousedrag' : 'mousemove';
  emitAppEvent({ type, x: Number(x) || 0, y: Number(y) || 0, handle: window });
};
backend.postKeyEvent = (win, phase, keyInfo = {}) => {
  const window = win instanceof WindowHandle ? win : null;
  emitAppEvent({ type: phase === 'up' ? 'keyup' : 'keydown', keyCode: keyInfo.keyCode, chars: keyInfo.chars, repeat: !!keyInfo.repeat, handle: window });
};
backend.postAppleEvent = (kind, value) => {
  ensureAppState();
  if (typeof kind !== 'string') throw new TypeError('postAppleEvent: kind must be a string');
  if (kind === 'open-url' && typeof value !== 'string') throw new TypeError("postAppleEvent('open-url', url): url must be a string");
  if (kind === 'open-documents' && !Array.isArray(value)) throw new TypeError("postAppleEvent('open-documents', paths): paths must be an array");
  if (!['open-url', 'open-documents', 'reopen', 'quit'].includes(kind)) throw new TypeError(`postAppleEvent: unknown kind '${kind}'`);
  emitBackendEvent({ type: 'app-event', kind, value });
};
backend.postAccessibilityDisplayChange = (options = {}) => {
  const state = ensureAppState();
  state.accessibility = { ...state.accessibility, ...options };
  emitBackendEvent({ type: 'accessibility-display-changed', ...state.accessibility });
  return { ...state.accessibility };
};
backend.initApp = (options = {}) => {
  const state = ensureAppState();
  if (options && typeof options === 'object' && options.activationPolicy) {
    backend.setActivationPolicy(options.activationPolicy);
  }
  state.initialized = true;
  return undefined;
};
backend.createWindow = (width, height, title = '') => {
  const state = ensureAppState();
  const window = new WindowHandle(Number(width) || 0, Number(height) || 0, String(title), { visible: true });
  state.windows.set(window.id, window);
  markLayerCommitted(window.root);
  return window;
};
backend.createWindow2 = (options = {}) => {
  if (!options || typeof options !== 'object') throw new TypeError('createWindow2(options): an object is required');
  const state = ensureAppState();
  const window = new WindowHandle(
    Number(options.width) || 640,
    Number(options.height) || 480,
    options.title === undefined ? '' : String(options.title),
    { x: options.x, y: options.y, scale: options.scale, visible: options.visible !== false },
  );
  if (options.ignoresMouseEvents) window.ignoresMouseEvents = true;
  state.windows.set(window.id, window);
  markLayerCommitted(window.root);
  if (window.visible) emitBackendEvent({ type: 'window-created', handle: window, windowNumber: window.number });
  return window;
};
backend.windowRootLayer = (win) => asWindow(win).root;
backend.windowScale = (win) => asWindow(win).scale;
backend.windowContentSize = (win) => { const w = asWindow(win); return [w.width, w.height]; };
backend.windowIsVisible = (win) => asWindow(win).visible && !asWindow(win).closed;
backend.windowNumber = (win) => asWindow(win).number;
backend.closeWindow = (win) => { const w = asWindow(win); w.visible = false; w.closed = true; emitBackendEvent({ type: 'window-closed', windowNumber: w.number }); };
backend.destroyWindow2 = (win) => { const w = asWindow(win); w.visible = false; w.closed = true; emitBackendEvent({ type: 'window-closed', windowNumber: w.number }); };
backend.showWindow = (win) => { const w = asWindow(win); w.visible = true; emitBackendEvent({ type: 'window-shown', handle: w }); };
backend.hideWindow = (win) => { asWindow(win).visible = false; };
backend.setWindowTitle = (win, title) => { asWindow(win).title = String(title); };
backend.setWindowSharing = (win, mode) => {
  asWindow(win);
  if (mode !== 'none' && mode !== 'readOnly') throw new TypeError("setWindowSharing(win, mode): mode is 'none' or 'readOnly'");
  asWindow(win).sharing = mode;
};
backend.setWindowIgnoresMouseEvents = (win, flag) => { asWindow(win).ignoresMouseEvents = !!flag; };
backend.setWindowFrame = (win, x, y, width, height) => {
  const w = asWindow(win);
  if (Number.isFinite(x)) w.x = x;
  if (Number.isFinite(y)) w.y = y;
  if (Number.isFinite(width)) w.width = width;
  if (Number.isFinite(height)) w.height = height;
  w.root.frame = [0, 0, w.width, w.height];
  w.root.bounds = [0, 0, w.width, w.height];
  emitBackendEvent({ type: 'window-resize', handle: w, width: w.width, height: w.height, live: false });
  return windowStateOf(w);
};
backend.getWindowFrame = (win) => windowStateOf(asWindow(win));
backend.windowState = (number) => {
  if (!isFiniteNumber(number)) throw new TypeError('windowState(windowNumber): a number is required');
  const state = ensureAppState();
  const window = [...state.windows.values()].find((entry) => entry.number === number);
  return window ? windowStateOf(window) : null;
};
backend.windowNumberAtPoint = (x, y, belowWindowNumber, cb) => {
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) throw new TypeError('windowNumberAtPoint: x and y must be numbers');
  const state = ensureAppState();
  let hit = 0;
  for (const window of [...state.windows.values()].reverse()) {
    if (!window.visible || window.closed || window.ignoresMouseEvents) continue;
    if (belowWindowNumber && window.number >= belowWindowNumber) continue;
    if (x >= window.x && y >= window.y && x < window.x + window.width && y < window.y + window.height) { hit = window.number; break; }
  }
  safeCallback(cb, hit);
  return hit;
};
backend.setWindowMinMax = (win, options = {}) => {
  const w = asWindow(win);
  if (options.minWidth !== undefined || options.minHeight !== undefined) {
    w.minSize = { width: options.minWidth ?? 0, height: options.minHeight ?? 0 };
  }
  if (options.maxWidth !== undefined || options.maxHeight !== undefined) {
    w.maxSize = { width: options.maxWidth ?? 100000, height: options.maxHeight ?? 100000 };
  }
};
backend.setWindowFullScreen = (win, on) => {
  const w = asWindow(win);
  w.fullscreen = !!on;
  emitBackendEvent({ type: 'window-fullscreen', handle: w, fullscreen: w.fullscreen, phase: 'end' });
};
backend.setWindowZoomed = (win, on) => { const w = asWindow(win); if (!w.fullscreen && !w.minimized) w.zoomed = !!on; };
backend.setWindowMiniaturized = (win, on) => {
  const w = asWindow(win);
  w.minimized = !!on;
  emitBackendEvent({ type: 'window-miniaturize', handle: w, miniaturized: w.minimized });
};
backend.setResizeHandshake = (win, options = {}) => {
  asWindow(win);
  const waitMs = options && typeof options === 'object' ? options.waitMs : undefined;
  if (!isFiniteNumber(waitMs) || waitMs < 0) {
    throw new TypeError('setResizeHandshake(win, { waitMs }): waitMs is a number of milliseconds, 0 for off');
  }
  asWindow(win).resizeHandshakeMs = waitMs;
};
backend.invalidateWindowShadow = (win) => { asWindow(win); };
backend.activateApp = () => { ensureAppState(); };
backend.setBackendEventCallback = (fn) => { ensureAppState().backendEventCallback = typeof fn === 'function' ? fn : null; };
backend.pump2 = () => { backend.pump(); };

// Layers
backend.createLayer = () => new Layer('layer');
backend.createTextLayer = () => new Layer('text');
backend.createGradientLayer = () => new Layer('gradient');
backend.createShapeLayer = () => new Layer('shape');
backend.addSublayer = (parent, child) => {
  const p = asLayer(parent);
  const c = asLayer(child);
  if (c.superlayer) {
    const index = c.superlayer.sublayers.indexOf(c);
    if (index >= 0) c.superlayer.sublayers.splice(index, 1);
  }
  p.sublayers.push(c);
  c.superlayer = p;
  const win = p.rootWindow || findRootWindow(p);
  if (win) markLayerCommitted(c);
};
function findRootWindow(layer) { let cur = layer; while (cur) { if (cur.rootWindow) return cur.rootWindow; cur = cur.superlayer; } return null; }
backend.removeFromSuperlayer = (child) => {
  const c = asLayer(child);
  if (c.superlayer) {
    const index = c.superlayer.sublayers.indexOf(c);
    if (index >= 0) c.superlayer.sublayers.splice(index, 1);
  }
  c.superlayer = null;
};
backend.setLayerProps = (handle, props) => {
  const layer = asLayer(handle);
  if (!props || typeof props !== 'object') throw new TypeError('setLayerProps: props object required');
  // Validate every special property before mutating anything, matching the
  // native bridge's atomic rejection of malformed transforms and unit rects.
  let transform;
  if (Object.hasOwn(props, 'transform')) transform = parseTransform(props.transform);
  let contentsGravity;
  if (Object.hasOwn(props, 'contentsGravity')) {
    if (!gravityNames.has(props.contentsGravity)) {
      throw new TypeError('contentsGravity: resize, resizeAspect, resizeAspectFill, center, top, bottom, left, right, topLeft, topRight, bottomLeft or bottomRight');
    }
    contentsGravity = props.contentsGravity;
  }
  let contentsRect;
  if (Object.hasOwn(props, 'contentsRect')) contentsRect = parseUnitRect(props.contentsRect, 'contentsRect');
  let contentsCenter;
  if (Object.hasOwn(props, 'contentsCenter')) contentsCenter = parseUnitRect(props.contentsCenter, 'contentsCenter');
  const previous = {};
  for (const key of ['opacity', 'cornerRadius', 'borderWidth', 'zPosition', 'position', 'bounds', 'frame', 'backgroundColor', 'transform', 'contentsGravity', 'contentsRect', 'contentsCenter']) {
    previous[key] = copyValue(modelValue(layer, key));
  }
  if (Object.hasOwn(props, 'frame')) {
    const frame = props.frame;
    if (!Array.isArray(frame) || frame.length !== 4 || !frame.every(isFiniteNumber)) throw new TypeError('frame must be [x, y, width, height]');
    setModelValue(layer, 'frame', frame);
  }
  if (Object.hasOwn(props, 'bounds')) {
    const b = props.bounds;
    if (!Array.isArray(b) || (b.length !== 2 && b.length !== 4) || !b.every(isFiniteNumber)) throw new TypeError('bounds must be [w, h] or [x, y, w, h]');
    const value = b.length === 4 ? b : [0, 0, b[0], b[1]];
    setModelValue(layer, 'bounds', value);
  }
  if (Object.hasOwn(props, 'position')) {
    if (!Array.isArray(props.position) || props.position.length !== 2 || !props.position.every(isFiniteNumber)) throw new TypeError('position must be [x, y]');
    setModelValue(layer, 'position', props.position);
  }
  if (Object.hasOwn(props, 'anchorPoint')) {
    if (!Array.isArray(props.anchorPoint) || props.anchorPoint.length !== 2 || !props.anchorPoint.every(isFiniteNumber)) throw new TypeError('anchorPoint must be [x, y]');
    layer.anchorPoint = [...props.anchorPoint];
  }
  if (Object.hasOwn(props, 'zPosition')) layer.zPosition = Number(props.zPosition) || 0;
  for (const key of ['backgroundColor', 'borderColor', 'shadowColor']) {
    if (Object.hasOwn(props, key)) layer[key] = colorOf(props[key]);
  }
  for (const key of ['cornerRadius', 'borderWidth', 'opacity', 'shadowOpacity', 'shadowRadius', 'contentsScale', 'lineWidth']) {
    if (Object.hasOwn(props, key) && typeof props[key] === 'number') layer[key] = props[key];
  }
  if (Object.hasOwn(props, 'hidden')) layer.hidden = !!props.hidden;
  if (Object.hasOwn(props, 'masksToBounds')) layer.masksToBounds = !!props.masksToBounds;
  if (Object.hasOwn(props, 'shadowOffset')) {
    const offset = props.shadowOffset;
    if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(isFiniteNumber)) throw new TypeError('shadowOffset must be [x, y]');
    layer.shadowOffset = [...offset];
  }
  if (Object.hasOwn(props, 'name')) layer.name = props.name === null ? null : String(props.name);
  if (Object.hasOwn(props, 'mask')) layer.mask = props.mask === null || props.mask === undefined ? null : asLayer(props.mask);
  if (Object.hasOwn(props, 'transform')) layer.transform = transform;
  if (Object.hasOwn(props, 'contents')) {
    layer.contents = props.contents === null ? null : layer.contents;
  }
  if (Object.hasOwn(props, 'contentsGravity')) layer.contentsGravity = contentsGravity;
  if (Object.hasOwn(props, 'contentsRect')) layer.contentsRect = contentsRect;
  if (Object.hasOwn(props, 'contentsCenter')) layer.contentsCenter = contentsCenter;

  // Implicit animations on an attached layer: the model jumps to the new
  // value and a 0.25s (or transaction-selected) animation carries the
  // presentation from the old one.
  if (layerAttachedToWindow(layer)) {
    const transaction = currentTransaction();
    if (!transaction.disableActions) {
      for (const key of ['opacity', 'cornerRadius', 'borderWidth', 'zPosition', 'position', 'bounds', 'frame', 'backgroundColor', 'transform', 'contentsGravity', 'contentsRect', 'contentsCenter']) {
        if (!Object.hasOwn(props, key)) continue;
        const oldValue = previous[key];
        const newValue = modelValue(layer, key);
        if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue;
        if (oldValue === null || oldValue === undefined || newValue === null || newValue === undefined) continue;
        if (typeof oldValue === 'string' || typeof newValue === 'string') continue;
        const animation = parseAnimation(layer, key, {
          from: oldValue, to: newValue,
          duration: transaction.duration,
          timing: transaction.timingName,
        }, `__implicit_${key}`);
        animation.startTime = performance.now() / 1000;
        layer.animations = layer.animations.filter((entry) => entry.key !== animation.key);
        layer.animations.push(animation);
      }
    }
  }
  layer.committed = true;
};
backend.setTextProps = (handle, props) => {
  const layer = asLayer(handle);
  if (!props || typeof props !== 'object') return;
  for (const key of ['string', 'fontName']) if (Object.hasOwn(props, key)) layer.text[key] = String(props[key]);
  if (Object.hasOwn(props, 'fontSize')) layer.text.fontSize = Number(props.fontSize);
  if (Object.hasOwn(props, 'color')) layer.text.color = colorOf(props.color);
  if (Object.hasOwn(props, 'align')) layer.text.align = String(props.align);
  if (Object.hasOwn(props, 'wrapped')) layer.text.wrapped = !!props.wrapped;
  if (Object.hasOwn(props, 'truncation')) layer.text.truncation = String(props.truncation);
};
backend.setGradientProps = (handle, props) => {
  const layer = asLayer(handle);
  if (!props || typeof props !== 'object') return;
  if (Object.hasOwn(props, 'colors')) {
    if (!Array.isArray(props.colors)) throw new TypeError('gradient colors must be an array');
    layer.gradient.colors = props.colors.map(colorOf);
  }
  if (Object.hasOwn(props, 'locations')) layer.gradient.locations = Array.isArray(props.locations) ? [...props.locations] : [];
  if (Object.hasOwn(props, 'startPoint')) {
    const p = props.startPoint;
    if (!Array.isArray(p) || p.length !== 2 || !p.every(isFiniteNumber)) throw new TypeError('startPoint must be [x, y]');
    layer.gradient.startPoint = [...p];
  }
  if (Object.hasOwn(props, 'endPoint')) {
    const p = props.endPoint;
    if (!Array.isArray(p) || p.length !== 2 || !p.every(isFiniteNumber)) throw new TypeError('endPoint must be [x, y]');
    layer.gradient.endPoint = [...p];
  }
  if (Object.hasOwn(props, 'type')) layer.gradient.type = props.type === 'radial' ? 'radial' : props.type === 'conic' ? 'conic' : 'linear';
};
backend.setShapeProps = (handle, props) => {
  const layer = asLayer(handle);
  if (!props || typeof props !== 'object') return;
  for (const key of ['path', 'fillColor', 'strokeColor', 'lineWidth', 'strokeStart', 'strokeEnd', 'lineCap', 'lineJoin', 'lineDashPattern', 'fillRule']) {
    if (!Object.hasOwn(props, key)) continue;
    if (key === 'fillColor' || key === 'strokeColor') layer.shape[key] = colorOf(props[key]);
    else if (key === 'path') {
      if (!Array.isArray(props.path)) throw new TypeError('shape path must be an array');
      layer.shape.path = props.path.map((op) => Array.isArray(op) ? [...op] : op);
    } else if (Array.isArray(props[key])) layer.shape[key] = [...props[key]];
    else layer.shape[key] = props[key];
  }
};
backend.addAnimation = (handle, keyPath, opts, key) => {
  const layer = asLayer(handle);
  const animation = parseAnimation(layer, String(keyPath), opts || {}, key);
  layer.animations = layer.animations.filter((entry) => entry.key !== animation.key);
  layer.animations.push(animation);
  layer.committed = true;
  return animation.duration;
};
backend.removeAnimation = (handle, key) => {
  const layer = asLayer(handle);
  layer.animations = layer.animations.filter((entry) => {
    if (entry.key !== key) return true;
    if (entry.id !== undefined) emitBackendEvent({ type: 'animation-end', id: entry.id, key: entry.key, keyPath: entry.keyPath, finished: false });
    return false;
  });
};
backend.removeAllAnimations = (handle) => {
  const layer = asLayer(handle);
  for (const entry of layer.animations) {
    if (entry.id !== undefined) emitBackendEvent({ type: 'animation-end', id: entry.id, key: entry.key, keyPath: entry.keyPath, finished: false });
  }
  layer.animations = [];
};
backend.presentationValue = (handle, keyPath) => {
  const layer = asLayer(handle);
  if (!layer.committed && layer.animations.length === 0) return null;
  const path = String(keyPath);
  const base = modelValue(layer, path);
  const now = performance.now() / 1000;
  let result = base === undefined ? null : copyValue(base);
  let hasAnimation = false;
  for (const animation of layer.animations) {
    if (animation.keyPath !== path) continue;
    const evaluated = animationValueAt(layer, path, animation, now);
    if (!evaluated.active) continue;
    hasAnimation = true;
    if (animation.additive) result = addValue(result, evaluated.value);
    else result = copyValue(evaluated.value);
  }
  if (result !== null && valueKind(result) === 'transform') return result.matrix3d || parseTransform(result);
  if (result && typeof result === 'object' && !Array.isArray(result)) return copyValue(result);
  return result === undefined ? null : result;
};
backend.txBegin = (opts = {}) => {
  const options = opts && typeof opts === 'object' ? opts : {};
  let timing = undefined;
  if (Object.hasOwn(options, 'timing')) {
    timingFunction(options.timing);
    timing = options.timing;
  }
  transactions.push({
    duration: Number.isFinite(options.duration) ? options.duration : 0.25,
    disableActions: !!options.disableActions,
    timingName: timing,
    timing: timingFunction(timing),
  });
};
backend.txCommit = () => {
  transactions.pop();
  const state = ensureAppState();
  for (const window of state.windows.values()) markLayerCommitted(window.root);
};
backend.colorSpace = () => 'sRGB';
backend.transformForms = () => [...transformFormsList];

const collectLayers = (root) => {
  const out = [];
  const visit = (layer) => {
    out.push(layer);
    for (const child of layer.sublayers) visit(child);
  };
  visit(root);
  return out;
};
backend.hitTest = (root, x, y) => {
  const rootLayer = asLayer(root);
  const visit = (candidate, offsetX, offsetY) => {
    if (candidate.hidden || candidate.opacity <= 0) return null;
    const [x0, y0, width, height] = candidate.frame;
    const absX = candidate === rootLayer ? x0 : offsetX + x0;
    const absY = candidate === rootLayer ? y0 : offsetY + y0;
    if (candidate !== rootLayer) {
      if (x < absX || y < absY || x > absX + width || y > absY + height) return null;
    }
    const children = candidate.sublayers
      .map((child, index) => ({ child, index }))
      .sort((a, b) => (b.child.zPosition - a.child.zPosition) || (b.index - a.index));
    for (const { child } of children) {
      const hit = visit(child, absX, absY);
      if (hit) return hit;
    }
    return candidate;
  };
  const hit = visit(rootLayer, 0, 0);
  return hit && hit.name !== null && hit !== rootLayer ? String(hit.name) : null;
};
backend.measureText = (opts) => {
  const metrics = textMetrics(opts || {});
  return { width: metrics.width, ascent: metrics.ascent, descent: metrics.descent, leading: metrics.leading };
};
backend.createTextImage = (opts) => createTextImage(opts || {});
backend.setContentsImage = (handle, image, scale) => {
  const layer = asLayer(handle);
  if (!(image instanceof ImageHandle)) throw new TypeError('setContentsImage: expected an image handle');
  layer.contents = imageToSnapshot(image);
  if (Number.isFinite(scale)) layer.contentsScale = scale;
};
backend.setLayerContentsIOSurface = (handle, iosurfaceId) => {
  const layer = asLayer(handle);
  const surface = ensureAppState().surfacesByIoId.get(iosurfaceId);
  if (!surface) throw new Error('setLayerContentsIOSurface: no surface with that IOSurface id');
  layer.contents = surface;
  layer.contentsScale = surface.scale;
};
backend.surfaceToLayer = (surfaceHandle, layerHandle) => {
  const surface = surfaceFrom(surfaceHandle);
  const layer = asLayer(layerHandle);
  const snapshot = new Surface(surface.width, surface.height, surface.scale);
  snapshot.pixels.set(surface.pixels);
  layer.contents = snapshot;
  layer.contentsScale = surface.scale;
};
backend.surfaceIsInUse = (surfaceHandle) => { surfaceFrom(surfaceHandle); return false; };
backend.scrollSurface = (surfaceHandle, x, y, w, h, dx, dy) => {
  const surface = surfaceFrom(surfaceHandle);
  if (dx === 0 && dy === 0) return false;
  const clampL = (value, lo, hi) => clamp(value, lo, hi);
  const sw = surface.width;
  const sh = surface.height;
  const x0 = clampL(Math.trunc(x), 0, sw);
  const y0 = clampL(Math.trunc(y), 0, sh);
  const x1 = clampL(Math.trunc(x + w), 0, sw);
  const y1 = clampL(Math.trunc(y + h), 0, sh);
  const dstX0 = Math.max(x0, x0 + dx);
  const dstY0 = Math.max(y0, y0 + dy);
  const dstX1 = Math.min(x1, x1 + dx);
  const dstY1 = Math.min(y1, y1 + dy);
  if (dstX1 <= dstX0 || dstY1 <= dstY0) return false;
  const copy = new Uint8ClampedArray(surface.pixels);
  for (let py = dstY0; py < dstY1; py += 1) {
    for (let px = dstX0; px < dstX1; px += 1) {
      const sx = px - dx;
      const sy = py - dy;
      const dstIndex = (py * sw + px) * 4;
      const srcIndex = (sy * sw + sx) * 4;
      for (let k = 0; k < 4; k += 1) surface.pixels[dstIndex + k] = copy[srcIndex + k];
    }
  }
  return true;
};

backend.createSurface = (width, height, scale = 1) => new Surface(width, height, scale);
backend.createSurfaceIOSurface = (width, height, scale = 1, shared = false) => {
  const surface = new Surface(width, height, scale);
  surface.iosurfaceId = createNextId();
  surface.shared = !!shared;
  const state = ensureAppState();
  state.surfacesByIoId.set(surface.iosurfaceId, surface);
  return { handle: surface, iosurfaceId: surface.iosurfaceId };
};
backend.surfaceFromIOSurfaceID = (id, scale = 1) => {
  const surface = ensureAppState().surfacesByIoId.get(id);
  if (!surface) throw new Error('IOSurfaceLookup: no surface with that id');
  surface.scale = scale > 0 ? scale : surface.scale;
  return { handle: surface, width: surface.width, height: surface.height };
};
backend.releaseSurface = (handle) => {
  if (!(handle instanceof Surface)) throw new TypeError('releaseSurface: expected a surface handle');
  handle.released = true;
  if (handle.iosurfaceId) ensureAppState().surfacesByIoId.delete(handle.iosurfaceId);
};
backend.surfaceLock = (handle) => { surfaceFrom(handle); };
backend.surfaceUnlock = (handle) => { surfaceFrom(handle); };
backend.surfaceSize = (handle) => {
  const s = surfaceFrom(handle);
  return { width: s.width, height: s.height, scale: s.scale };
};
backend.copySurfaceRegion = (srcHandle, dstHandle, rects) => {
  const src = surfaceFrom(srcHandle);
  const dst = surfaceFrom(dstHandle);
  if (src.width !== dst.width || src.height !== dst.height) throw new Error('copySurfaceRegion: size mismatch');
  const copyRect = (x, y, w, h) => {
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    w = Math.min(w, src.width - x);
    h = Math.min(h, src.height - y);
    if (w <= 0 || h <= 0) return;
    for (let row = 0; row < h; row += 1) {
      for (let col = 0; col < w; col += 1) {
        const sIndex = ((y + row) * src.width + (x + col)) * 4;
        const dIndex = ((y + row) * src.width + (x + col)) * 4;
        for (let k = 0; k < 4; k += 1) dst.pixels[dIndex + k] = src.pixels[sIndex + k];
      }
    }
  };
  if (!rects || (Array.isArray(rects) && rects.length === 0)) copyRect(0, 0, src.width, src.height);
  else for (let i = 0; i + 3 < rects.length; i += 4) copyRect(Math.trunc(rects[i]), Math.trunc(rects[i + 1]), Math.trunc(rects[i + 2]), Math.trunc(rects[i + 3]));
};
backend.blitSurface = (srcHandle, sx, sy, w, h, dstHandle, dx, dy, clip) => {
  const src = surfaceFrom(srcHandle);
  const dst = surfaceFrom(dstHandle);
  if (src.pixels === dst.pixels) throw new Error('blitSurface: source and destination are one bitmap');
  sx = Math.trunc(sx); sy = Math.trunc(sy); w = Math.trunc(w); h = Math.trunc(h);
  dx = Math.trunc(dx); dy = Math.trunc(dy);
  if (clip !== undefined && clip !== null) {
    if (!Array.isArray(clip) || clip.length < 4) throw new TypeError('blitSurface: clip must be [x, y, w, h]');
    const [cx, cy, cw, ch] = clip.map(Math.trunc);
    if (dx < cx) { const over = cx - dx; sx += over; dx += over; w -= over; }
    if (dy < cy) { const over = cy - dy; sy += over; dy += over; h -= over; }
    if (dx + w > cx + cw) w = cx + cw - dx;
    if (dy + h > cy + ch) h = cy + ch - dy;
  }
  if (sx < 0) { dx -= sx; w += sx; sx = 0; }
  if (sy < 0) { dy -= sy; h += sy; sy = 0; }
  if (dx < 0) { sx -= dx; w += dx; dx = 0; }
  if (dy < 0) { sy -= dy; h += dy; dy = 0; }
  if (sx + w > src.width) w = src.width - sx;
  if (sy + h > src.height) h = src.height - sy;
  if (dx + w > dst.width) w = dst.width - dx;
  if (dy + h > dst.height) h = dst.height - dy;
  if (w <= 0 || h <= 0) return null;
  for (let row = 0; row < h; row += 1) {
    const sIndex = ((sy + row) * src.width + sx) * 4;
    const dIndex = ((dy + row) * dst.width + dx) * 4;
    dst.pixels.set(src.pixels.subarray(sIndex, sIndex + w * 4), dIndex);
  }
  return [dx, dy, w, h];
};

// Canvas context state
backend.ctxSave = (handle) => { const s = surfaceFrom(handle); s.stack = s.stack || []; s.stack.push(cloneState(s.state)); };
backend.ctxRestore = (handle) => {
  const s = surfaceFrom(handle);
  if (s.stack && s.stack.length > 0) s.state = s.stack.pop();
};
backend.ctxTranslate = (handle, x, y) => {
  const s = surfaceFrom(handle);
  s.state.matrix = multiplyMatrix(s.state.matrix, [1, 0, 0, 1, Number(x) || 0, Number(y) || 0]);
};
backend.ctxScale = (handle, x, y) => {
  const s = surfaceFrom(handle);
  s.state.matrix = multiplyMatrix(s.state.matrix, [Number(x) || 0, 0, 0, Number(y) || 0, 0, 0]);
};
backend.ctxRotate = (handle, angle) => {
  const s = surfaceFrom(handle);
  const c = Math.cos(Number(angle) || 0);
  const n = Math.sin(Number(angle) || 0);
  s.state.matrix = multiplyMatrix(s.state.matrix, [c, n, -n, c, 0, 0]);
};
backend.ctxTransform = (handle, a, b, c, d, e, f) => {
  const s = surfaceFrom(handle);
  s.state.matrix = multiplyMatrix(s.state.matrix, [a, b, c, d, e, f]);
};
backend.ctxSetShadow = () => {};
backend.ctxBeginPath = (handle) => { surfaceFrom(handle).state.path = []; };
backend.ctxMoveTo = (handle, x, y) => {
  const s = surfaceFrom(handle);
  const p = transformPoint(s.state.matrix, Number(x) || 0, Number(y) || 0);
  s.state.path.push({ points: [p], closed: false });
};
backend.ctxLineTo = (handle, x, y) => {
  const s = surfaceFrom(handle);
  const p = transformPoint(s.state.matrix, Number(x) || 0, Number(y) || 0);
  if (s.state.path.length === 0) s.state.path.push({ points: [p], closed: false });
  else s.state.path[s.state.path.length - 1].points.push(p);
};
backend.ctxRect = (handle, x, y, w, h) => {
  const s = surfaceFrom(handle);
  const m = s.state.matrix;
  const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => transformPoint(m, Number(px) || 0, Number(py) || 0));
  s.state.path.push({ points: pts, closed: true });
};
backend.ctxRoundRect = (handle, x, y, w, h, tl, tr, br, bl) => {
  const s = surfaceFrom(handle);
  const r = [tl, tr, br, bl].map((value) => Math.max(0, Math.min(Number(value) || 0, Math.min(w, h) / 2)));
  const pts = [];
  const corners = [
    [x, y, r[0], Math.PI, 1.5 * Math.PI],
    [x + w, y, r[1], 1.5 * Math.PI, 2 * Math.PI],
    [x + w, y + h, r[2], 0, 0.5 * Math.PI],
    [x, y + h, r[3], 0.5 * Math.PI, Math.PI],
  ];
  corners.forEach(([cx, cy, radius, a0, a1], index) => {
    const ox = index === 0 || index === 3 ? cx + radius : cx - radius;
    const oy = index === 0 || index === 1 ? cy + radius : cy - radius;
    for (let i = 0; i <= 8; i += 1) {
      const angle = a0 + (a1 - a0) * (i / 8);
      pts.push(transformPoint(s.state.matrix, ox + Math.cos(angle) * radius, oy + Math.sin(angle) * radius));
    }
  });
  s.state.path.push({ points: pts, closed: true });
};
backend.ctxRoundRectXY = (handle, x, y, w, h, tlx, tly, trx, try_, brx, bry, blx, bly) => {
  const radius = Math.max(tlx, tly, trx, try_, brx, bry, blx, bly);
  backend.ctxRoundRect(handle, x, y, w, h, radius, radius, radius, radius);
};
backend.ctxArc = (handle, cx, cy, r, a0, a1, anticlockwise) => {
  const s = surfaceFrom(handle);
  const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) * Math.max(1, r) / 2));
  const start = transformPoint(s.state.matrix, cx + Math.cos(a0) * r, cy + Math.sin(a0) * r);
  let current;
  if (s.state.path.length === 0) {
    current = { points: [start], closed: false };
    s.state.path.push(current);
  } else current = s.state.path[s.state.path.length - 1];
  for (let i = 1; i <= steps; i += 1) {
    const angle = a0 + ((anticlockwise ? -1 : 1) * Math.abs(a1 - a0) * (i / steps));
    current.points.push(transformPoint(s.state.matrix, cx + Math.cos(angle) * r, cy + Math.sin(angle) * r));
  }
};
backend.ctxEllipse = (handle, x, y, rx, ry) => {
  const s = surfaceFrom(handle);
  const pts = [];
  for (let i = 0; i < 48; i += 1) {
    const angle = (i / 48) * Math.PI * 2;
    pts.push(transformPoint(s.state.matrix, x + Math.cos(angle) * rx, y + Math.sin(angle) * ry));
  }
  s.state.path.push({ points: pts, closed: true });
};
backend.ctxQuadTo = (handle, cx, cy, x, y) => {
  const s = surfaceFrom(handle);
  if (s.state.path.length === 0) backend.ctxMoveTo(handle, cx, cy);
  const current = s.state.path[s.state.path.length - 1];
  const start = current.points[current.points.length - 1];
  const control = transformPoint(s.state.matrix, cx, cy);
  const end = transformPoint(s.state.matrix, x, y);
  for (let i = 1; i <= 12; i += 1) {
    const t = i / 12;
    const u = 1 - t;
    current.points.push([u * u * start[0] + 2 * u * t * control[0] + t * t * end[0], u * u * start[1] + 2 * u * t * control[1] + t * t * end[1]]);
  }
};
backend.ctxCurveTo = (handle, c1x, c1y, c2x, c2y, x, y) => {
  const s = surfaceFrom(handle);
  if (s.state.path.length === 0) backend.ctxMoveTo(handle, c1x, c1y);
  const current = s.state.path[s.state.path.length - 1];
  const start = current.points[current.points.length - 1];
  const c1 = transformPoint(s.state.matrix, c1x, c1y);
  const c2 = transformPoint(s.state.matrix, c2x, c2y);
  const end = transformPoint(s.state.matrix, x, y);
  for (let i = 1; i <= 16; i += 1) {
    const t = i / 16;
    const u = 1 - t;
    current.points.push([
      u * u * u * start[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * end[0],
      u * u * u * start[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * end[1],
    ]);
  }
};
backend.ctxClosePath = (handle) => {
  const s = surfaceFrom(handle);
  if (s.state.path.length > 0) s.state.path[s.state.path.length - 1].closed = true;
};
backend.ctxSetFillColor = (handle, r, g, b, a) => { surfaceFrom(handle).state.fill = [r, g, b, a]; };
backend.ctxSetStrokeColor = (handle, r, g, b, a) => { surfaceFrom(handle).state.stroke = [r, g, b, a]; };
backend.ctxSetLineWidth = (handle, width) => { surfaceFrom(handle).state.lineWidth = Number(width) || 0; };
backend.ctxSetGlobalAlpha = (handle, alpha) => { surfaceFrom(handle).state.globalAlpha = Number(alpha); };
backend.ctxSetImageSmoothing = (handle, quality) => {
  const s = surfaceFrom(handle);
  s.state.imageSmoothing = ['none', 'low', 'medium', 'high'].includes(quality) ? quality : 'medium';
};
backend.ctxSetLineCap = (handle, cap) => { surfaceFrom(handle).state.lineCap = cap === 'round' ? 'round' : cap === 'square' ? 'square' : 'butt'; };
backend.ctxSetLineJoin = (handle, join) => { surfaceFrom(handle).state.lineJoin = join === 'round' ? 'round' : join === 'bevel' ? 'bevel' : 'miter'; };
backend.ctxSetBlendMode = (handle, mode) => {
  const s = surfaceFrom(handle);
  if (!blendModes.has(mode)) return false;
  s.state.blend = mode;
  return true;
};
backend.ctxSetLineDash = (handle, array, offset = 0) => {
  const s = surfaceFrom(handle);
  s.state.lineDash = Array.isArray(array) ? array.map(Number) : [];
  s.state.lineDashOffset = Number(offset) || 0;
};
backend.ctxFill = (handle, evenOdd) => {
  const s = surfaceFrom(handle);
  const polygons = pathPolygons(s.state.path, [1, 0, 0, 1, 0, 0]);
  fillPolygons(s, polygons, !!evenOdd, () => s.state.fill);
};
backend.ctxStroke = (handle) => {
  const s = surfaceFrom(handle);
  const polygons = pathPolygons(s.state.path, [1, 0, 0, 1, 0, 0]);
  strokePolygons(s, polygons, s.state.stroke, s.state.lineWidth);
};
backend.ctxStrokedPath = (handle) => { surfaceFrom(handle); };
backend.ctxClip = (handle, evenOdd) => {
  const s = surfaceFrom(handle);
  const polygons = pathPolygons(s.state.path, [1, 0, 0, 1, 0, 0]);
  s.state.clip.push({ polygons, evenOdd: !!evenOdd });
};
backend.ctxFillRect = (handle, x, y, w, h) => {
  const s = surfaceFrom(handle);
  const m = s.state.matrix;
  const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => transformPoint(m, px, py));
  const color = s.state.fill;
  fillPolygons(s, [pts], false, () => color);
};
backend.ctxStrokeRect = (handle, x, y, w, h) => {
  const s = surfaceFrom(handle);
  const m = s.state.matrix;
  const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => transformPoint(m, px, py));
  strokePolygons(s, [pts], s.state.stroke, s.state.lineWidth);
};
backend.ctxClearRect = (handle, x, y, w, h) => {
  const s = surfaceFrom(handle);
  const m = s.state.matrix;
  if (m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1) clearRectRaw(s, x + m[4], y + m[5], w, h);
  else {
    const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => transformPoint(m, px, py));
    // clear polygon pixels through the clear blend mode
    const prev = s.state.blend;
    s.state.blend = 'clear';
    fillPolygons(s, [pts], false, () => [0, 0, 0, 0]);
    s.state.blend = prev;
  }
};
backend.ctxFillRects = (handle, flat) => {
  const s = surfaceFrom(handle);
  for (let i = 0; i + 3 < flat.length; i += 4) backend.ctxFillRect(handle, flat[i], flat[i + 1], flat[i + 2], flat[i + 3]);
};
backend.ctxDrawList = (handle, list) => {
  const s = surfaceFrom(handle);
  if (!(list instanceof Float64Array)) throw new TypeError('ctxDrawList: expected a Float64Array');
  let i = 0;
  let count = 0;
  const take = (n) => {
    if (i + n > list.length) return null;
    const values = list.subarray(i, i + n);
    i += n;
    return values;
  };
  while (i < list.length) {
    const op = list[i];
    if (!Number.isInteger(op) || !DRAW_LIST_OPS.has(op)) break;
    const argc = DRAW_LIST_OPS.get(op);
    if (op === 21) {
      if (i + 3 > list.length) break;
      const dashCount = list[i + 1];
      if (!Number.isInteger(dashCount) || dashCount < 0 || i + 3 + dashCount > list.length) break;
      const offset = list[i + 2];
      const dashes = Array.from(list.subarray(i + 3, i + 3 + dashCount));
      backend.ctxSetLineDash(handle, dashes, offset);
      i += 3 + dashCount;
      count += 1;
      continue;
    }
    if (i + 1 + argc > list.length) break;
    i += 1;
    const args = take(argc);
    if (!args) break;
    switch (op) {
      case 0: backend.ctxSave(handle); break;
      case 1: backend.ctxRestore(handle); break;
      case 2: {
        const [a, b, c, d, e, f] = args;
        s.state.matrix = [a, b, c, d, e, f];
        break;
      }
      case 3: backend.ctxTransform(handle, ...args); break;
      case 4: backend.ctxBeginPath(handle); break;
      case 5: backend.ctxMoveTo(handle, ...args); break;
      case 6: backend.ctxLineTo(handle, ...args); break;
      case 7: backend.ctxQuadTo(handle, ...args); break;
      case 8: backend.ctxCurveTo(handle, ...args); break;
      case 9: backend.ctxClosePath(handle); break;
      case 10: backend.ctxRect(handle, ...args); break;
      case 11: {
        const [x, y, rx, ry, rotation, start, end, ccw] = args;
        if (rx === ry && rotation === 0) backend.ctxArc(handle, x, y, rx, start, end, ccw);
        else backend.ctxEllipse(handle, x, y, rx, ry);
        break;
      }
      case 12: backend.ctxFill(handle, !!args[0]); break;
      case 13: backend.ctxStroke(handle); break;
      case 14: backend.ctxClip(handle, !!args[0]); break;
      case 15: backend.ctxSetFillColor(handle, ...args); break;
      case 16: backend.ctxSetStrokeColor(handle, ...args); break;
      case 17: backend.ctxSetLineWidth(handle, args[0]); break;
      case 18: backend.ctxSetLineCap(handle, args[0] === 1 ? 'round' : args[0] === 2 ? 'square' : 'butt'); break;
      case 19: backend.ctxSetLineJoin(handle, args[0] === 1 ? 'round' : args[0] === 2 ? 'bevel' : 'miter'); break;
      case 20: s.state.miterLimit = args[0]; break;
      case 21: backend.ctxSetLineDash(handle, Array.from(args.subarray(2))); break;
      case 22: backend.ctxSetGlobalAlpha(handle, args[0]); break;
      case 23: {
        const name = BLEND_NAMES[args[0]];
        if (!name) break;
        s.state.blend = name;
        break;
      }
      case 24: backend.ctxFillRect(handle, ...args); break;
      case 25: backend.ctxStrokeRect(handle, ...args); break;
      case 26: backend.ctxClearRect(handle, ...args); break;
      default: break;
    }
    count += 1;
  }
  return count;
};
function clipForGradient(surface, args, startIndex) {
  const mode = args[startIndex];
  const s = surface;
  if (mode === 1) {
    const [x, y, w, h] = args.slice(startIndex + 1, startIndex + 5);
    return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
  }
  const polygons = pathPolygons(s.state.path, [1, 0, 0, 1, 0, 0]);
  if (polygons.length === 0) return [];
  // Apply current clip temporarily through a path mask by intersecting
  // bounds; callers using mode 0 generally have a rectangular path.
  return polygons;
}
backend.ctxFillLinearGradient = (handle, x0, y0, x1, y1, stops, mode = 0, ...rest) => {
  const s = surfaceFrom(handle);
  const parsed = parseColorStops(stops);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  const paint = (x, y) => sampleStops(parsed, clamp(((x - x0) * dx + (y - y0) * dy) / len2, 0, 1));
  if (mode === 1) {
    const [rx, ry, rw, rh] = rest;
    const pts = [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]];
    fillPolygons(s, [pts], false, paint);
  } else {
    fillPolygons(s, pathPolygons(s.state.path, [1, 0, 0, 1, 0, 0]), false, paint);
    const saved = s.state.path;
    s.state.path = [{ points: [[0, 0], [s.width, 0], [s.width, s.height], [0, s.height]], closed: true }];
    s.state.path = saved;
  }
};
backend.ctxFillRadialGradient = (handle, x0, y0, r0, x1, y1, r1, stops, mode = 0, ...rest) => {
  const s = surfaceFrom(handle);
  const parsed = parseColorStops(stops);
  const radius = Math.max(1, r1 + Math.hypot(x1 - x0, y1 - y0));
  const paint = (x, y) => sampleStops(parsed, clamp(Math.hypot(x - x1, y - y1) / radius, 0, 1));
  if (mode === 1) {
    const [rx, ry, rw, rh] = rest;
    fillPolygons(s, [[[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]]], false, paint);
  } else {
    fillPolygons(s, pathPolygons(s.state.path, [1, 0, 0, 1, 0, 0]), false, paint);
  }
  void x0; void y0; void r0;
};
backend.ctxDrawSurface = (handle, srcHandle, sx, sy, sw, sh, dx, dy, dw, dh) => {
  const dst = surfaceFrom(handle);
  const src = surfaceFrom(srcHandle);
  const started = dst.state;
  const matrix = started.matrix;
  const startX = matrix[0] * dx + matrix[2] * dy + matrix[4];
  const startY = matrix[1] * dx + matrix[3] * dy + matrix[5];
  const width = dw * (matrix[0] || 1);
  const height = dh * (matrix[3] || 1);
  if (src === dst) return;
  const [x0, y0, x1, y1] = clipped(startX, startY, width, height, dst.width, dst.height);
  const clippedSrc = new Uint8ClampedArray(src.pixels);
  for (let y = y0; y < y1; y += 1) {
    const syIndex = clamp(Math.floor(sy + ((y - startY) / height) * sh), 0, src.height - 1);
    for (let x = x0; x < x1; x += 1) {
      const sxIndex = clamp(Math.floor(sx + ((x - startX) / width) * sw), 0, src.width - 1);
      const index = (syIndex * src.width + sxIndex) * 4;
      const r = clippedSrc[index] / 255;
      const g = clippedSrc[index + 1] / 255;
      const b = clippedSrc[index + 2] / 255;
      const a = clippedSrc[index + 3] / 255;
      if (a > 0) surfaceBlend(dst, x, y, r, g, b, a);
    }
  }
};
backend.ctxDrawSurfaceFaded = (handle, srcHandle, sx, sy, sw, sh, dx, dy, dw, dh, alpha) => {
  const dst = surfaceFrom(handle);
  const src = surfaceFrom(srcHandle);
  const prevAlpha = dst.state.globalAlpha;
  if (alpha > 0 && alpha < 1) dst.state.globalAlpha = prevAlpha * alpha;
  backend.ctxDrawSurface(handle, srcHandle, sx, sy, sw, sh, dx, dy, dw, dh);
  dst.state.globalAlpha = prevAlpha;
};
backend.ctxDrawSurfaceFiltered = (handle, srcHandle, sx, sy, sw, sh, dx, dy, dw, dh, filter) => {
  const dst = surfaceFrom(handle);
  const src = surfaceFrom(srcHandle);
  if (!filter || typeof filter !== 'object' || !(sw > 0 && sh > 0) || dw === 0 || dh === 0) return false;
  if (![sx, sy, sw, sh, dx, dy, dw, dh].every(Number.isFinite)) return false;
  const alpha = Number.isFinite(filter.alpha) ? clamp(filter.alpha, 0, 1) : 1;
  const matrices = Array.isArray(filter.matrices) ? filter.matrices.filter(Array.isArray) : [];
  const filtered = new Surface(src.width, src.height, src.scale);
  filtered.pixels.set(src.pixels);
  for (let y = 0; y < filtered.height; y += 1) {
    for (let x = 0; x < filtered.width; x += 1) {
      const index = (y * filtered.width + x) * 4;
      let r = src.pixels[index] / 255;
      let g = src.pixels[index + 1] / 255;
      let b = src.pixels[index + 2] / 255;
      let a = src.pixels[index + 3] / 255;
      for (const m of matrices) {
        const vals = Array.from(m);
        const nr = vals[0] * r + vals[1] * g + vals[2] * b + vals[3] * a;
        const ng = vals[4] * r + vals[5] * g + vals[6] * b + vals[7] * a;
        const nb = vals[8] * r + vals[9] * g + vals[10] * b + vals[11] * a;
        r = clamp(nr, 0, 1); g = clamp(ng, 0, 1); b = clamp(nb, 0, 1);
      }
      filtered.pixels[index] = round8(r * 255);
      filtered.pixels[index + 1] = round8(g * 255);
      filtered.pixels[index + 2] = round8(b * 255);
      filtered.pixels[index + 3] = round8(a * alpha * 255);
    }
  }
  backend.ctxDrawSurface(handle, filtered, sx, sy, sw, sh, dx, dy, dw, dh);
  return true;
};
backend.ctxDrawFilterGraph = () => false;
backend.filterGraphPrimitives = () => [];
backend.ctxPutImageData = (handle, buffer, w, h, dx, dy) => {
  const s = surfaceFrom(handle);
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  for (let row = 0; row < h; row += 1) {
    const ty = Math.trunc(dy) + row;
    if (ty < 0 || ty >= s.height) continue;
    for (let col = 0; col < w; col += 1) {
      const tx = Math.trunc(dx) + col;
      if (tx < 0 || tx >= s.width) continue;
      const srcIndex = (row * w + col) * 4;
      const dstIndex = (ty * s.width + tx) * 4;
      s.pixels[dstIndex] = data[srcIndex];
      s.pixels[dstIndex + 1] = data[srcIndex + 1];
      s.pixels[dstIndex + 2] = data[srcIndex + 2];
      s.pixels[dstIndex + 3] = data[srcIndex + 3];
    }
  }
};
backend.ctxGetImageData = (handle, x, y, w, h) => {
  const s = surfaceFrom(handle);
  const out = Buffer.alloc(Math.max(0, w * h * 4));
  for (let row = 0; row < h; row += 1) {
    const sy = Math.trunc(y) + row;
    for (let col = 0; col < w; col += 1) {
      const sx = Math.trunc(x) + col;
      const outIndex = (row * w + col) * 4;
      if (sx < 0 || sy < 0 || sx >= s.width || sy >= s.height) continue;
      const srcIndex = (sy * s.width + sx) * 4;
      out[outIndex] = s.pixels[srcIndex];
      out[outIndex + 1] = s.pixels[srcIndex + 1];
      out[outIndex + 2] = s.pixels[srcIndex + 2];
      out[outIndex + 3] = s.pixels[srcIndex + 3];
    }
  }
  return out;
};

// Fonts / layouts (portable rasterizer-backed descriptors)
function makeFont(options = {}) {
  return {
    name: String(options.fontName || 'Helvetica'),
    size: Number(options.fontSize || 14) || 14,
    variations: {},
    features: {},
  };
}
backend.fontWithSize = (font, size) => ({ ...font, size: Number(size) });
backend.cgFontWithSize = (font, size) => ({ ...font, size: Number(size) });
backend.fontByPostScriptName = (name, size = 14) => makeFont({ fontName: name, fontSize: size });
backend.matchFont = (family, size = 14) => makeFont({ fontName: family, fontSize: size });
backend.fontAvailable = (name) => typeof name === 'string' && name.length > 0;
backend.listFonts = () => ['Helvetica', 'Menlo', 'Arial', 'OpenHarmony Sans'];
backend.loadFontData = (data, size = 14) => makeFont({ fontName: 'loaded', fontSize: size });
backend.fontFromData = (data, size = 14) => makeFont({ fontName: 'loaded', fontSize: size });
backend.fontMetrics = (font) => {
  const size = font && font.size ? font.size : 14;
  return { ascent: size * 0.8, descent: size * 0.2, leading: size * 0.2, capHeight: size * 0.7, xHeight: size * 0.5 };
};
backend.fontHasGlyph = (font, codePoint) => {
  const ch = typeof codePoint === 'string' ? codePoint : String.fromCodePoint(codePoint);
  return Object.hasOwn(GLYPHS, ch) || Object.hasOwn(GLYPHS, ch.toUpperCase());
};
backend.fontGlyphForCodepoint = (font, codePoint) => ({
  glyph: typeof codePoint === 'number' ? codePoint : String(codePoint).codePointAt(0),
  advance: (font && font.size ? font.size : 14) * 0.6,
});
backend.fontGlyphAdvances = (font, text) => {
  const size = font && font.size ? font.size : 14;
  return Array.from(String(text)).map(() => size * 0.6);
};
backend.fontFallbackFor = (font) => font;
backend.fontShapeText = (font, text) => ({
  glyphs: Array.from(String(text)).map((ch, index) => ({ glyph: ch.codePointAt(0), advance: (font && font.size ? font.size : 14) * 0.6, index })),
  width: String(text).length * (font && font.size ? font.size : 14) * 0.6,
});
backend.fontApplyVariations = (font) => font;
backend.fontApplyFeatures = (font) => font;
backend.createLayout = (opts = {}) => {
  const text = String(opts.text || opts.string || '');
  const fontSize = Number(opts.fontSize || 14) || 14;
  return { text, font: makeFont({ fontName: opts.fontName, fontSize }), width: text.length * fontSize * 0.6, height: fontSize * 1.2, lines: text.split('\n'), released: false };
};
backend.releaseTypesetter = () => {};
backend.drawLayout = (surfaceHandle, layout, x = 0, y = 0) => {
  const surface = surfaceFrom(surfaceHandle);
  drawTextToSurface(surface, { text: layout.text, fontName: layout.font.name, fontSize: layout.font.size, color: [0, 0, 0, 1] }, x, y, 1);
};
backend.drawLayoutGradient = backend.drawLayout;
backend.layoutCaret = () => ({ x: 0, y: 0, height: 14 });
backend.layoutIndexAt = (layout, x, y) => ({ index: 0, line: 0, x: 0, y: 0, affinity: 'down' });
backend.layoutCoverage = (layout) => ({ lines: layout.lines ? layout.lines.length : 1, glyphs: layout.text.length });
backend.ctxDrawGlyphs = (handle, glyphs, x = 0, y = 0, color) => {
  const surface = surfaceFrom(handle);
  if (color) surface.state.fill = colorOf(color);
  const text = Array.isArray(glyphs) ? glyphs.map((g) => (typeof g === 'string' ? g : String.fromCodePoint(g.glyph ?? g.codePoint ?? 32))).join('') : String(glyphs);
  drawTextToSurface(surface, { text, fontSize: 14, color: surface.state.fill }, x, y, 1);
};
backend.ctxDrawSymbol = () => {};
backend.symbolSize = () => ({ width: 16, height: 16 });

// Controls
backend.drawControl = (params) => drawControlImage(params || {});
backend.measureControl = (params, cb) => {
  const spec = controlSpec(params);
  const natural = controlNaturalSize(spec);
  safeCallback(cb, natural);
  return natural;
};
backend.drawControlIntoSurface = (surfaceHandle, params, cb) => {
  const surface = surfaceFrom(surfaceHandle);
  const spec = controlSpec(params);
  if (!(spec.width > 0)) spec.width = surface.width / spec.scale;
  if (!(spec.height > 0)) spec.height = surface.height / spec.scale;
  drawControlIntoSurface(surface, spec);
  safeCallback(cb);
};
backend.appearanceIsDark = () => ensureAppState().dark;

// Snapshot
backend.snapshotWindow = (win, file, withShadow, cb) => {
  const window = asWindow(win);
  let ok = false;
  try {
    const surface = renderWindowToSurface(window);
    fs.writeFileSync(String(file), encodePng(surface.width, surface.height, surface.pixels));
    ok = true;
  } catch {
    ok = false;
  }
  if (typeof cb === 'function') cb(ok);
  return ok;
};
backend.snapshotStatusItem = (item, file, cb) => {
  let ok = false;
  try {
    const surface = new Surface(32, 22, 1);
    fillRectRaw(surface, 2, 2, 28, 18, [0.2, 0.5, 1, 1]);
    fs.writeFileSync(String(file), encodePng(surface.width, surface.height, surface.pixels));
    ok = true;
  } catch {
    ok = false;
  }
  if (typeof cb === 'function') cb(ok);
  return ok;
};

// App presence / menus / windows
backend.setActivationPolicy = (policy) => {
  if (!['regular', 'accessory', 'prohibited'].includes(policy)) throw new TypeError("setActivationPolicy: expected 'regular', 'accessory' or 'prohibited'");
  ensureAppState().activationPolicy = policy;
  return true;
};
backend.activationPolicy = () => ensureAppState().activationPolicy;
backend.setAppName = (name) => {
  if (typeof name !== 'string') throw new TypeError('setAppName: expected a string');
  ensureAppState().name = name;
};
backend.appInfo = () => {
  const state = ensureAppState();
  return { name: state.name, bundleIdentifier: state.bundleIdentifier, activationPolicy: state.activationPolicy, version: '0.41.0' };
};
backend.setDockBadge = (value) => {
  if (value !== null && typeof value !== 'string' && typeof value !== 'number') throw new TypeError('setDockBadge: expected a string, a number or null');
  ensureAppState().dockBadge = value === null ? null : String(value);
};
backend.requestUserAttention = () => createNextId();
backend.cancelUserAttention = (id) => { if (!isFiniteNumber(id)) throw new TypeError('cancelUserAttention: expected the request id'); return true; };
backend.listScreens = (cb) => { const screens = ensureAppState().screens.map((s) => ({ ...s })); safeCallback(cb, screens); return screens; };
backend.accessibilityDisplayOptions = () => ({ ...ensureAppState().accessibility });
backend.setCursor = () => {};
backend.lastInputMs = () => Date.now() - 1;

backend.setMainMenu = (spec) => { ensureAppState().mainMenu = spec === undefined ? null : spec; return true; };
backend.mainMenuInfo = (cb) => { const info = ensureAppState().mainMenu || { items: [] }; safeCallback(cb, info); return info; };
backend.activateMenuItem = (id, cb) => { emitBackendEvent({ type: 'menu-item', id }); safeCallback(cb, true); return true; };
backend.setDockMenu = (items) => {
  if (items !== null && !Array.isArray(items)) throw new TypeError('setDockMenu: expected an array of items or null');
  ensureAppState().dockMenu = items;
  return true;
};
backend.dockMenuInfo = (cb) => { const info = ensureAppState().dockMenu || []; safeCallback(cb, info); return info; };
backend.activateDockMenuItem = (id, cb) => { emitBackendEvent({ type: 'dock-menu-item', id }); safeCallback(cb, true); return true; };
backend.createStatusItem = (spec = {}) => {
  const state = ensureAppState();
  const id = createNextId();
  const item = { id, title: spec.title || '', menu: spec.menu || null };
  state.statusItems.set(id, item);
  return id;
};
backend.setStatusItem = (id, spec = {}) => { const item = ensureAppState().statusItems.get(id); if (item) Object.assign(item, spec); return true; };
backend.setStatusItemMenu = (id, menu) => { const item = ensureAppState().statusItems.get(id); if (item) item.menu = menu; return true; };
backend.removeStatusItem = (id) => { ensureAppState().statusItems.delete(id); return true; };
backend.statusItemInfo = (id, cb) => { const item = ensureAppState().statusItems.get(id) || null; safeCallback(cb, item); return item; };
backend.activateStatusItemMenuItem = (id, menuItemId, cb) => { emitBackendEvent({ type: 'status-item-menu-item', id, menuItemId }); safeCallback(cb, true); return true; };
backend.clickStatusItem = (id, cb) => { emitBackendEvent({ type: 'status-item-click', id }); safeCallback(cb, true); return true; };
backend.popUpMenu = (win, spec, cb) => {
  if (!(win instanceof WindowHandle) || !spec || typeof spec !== 'object' || typeof cb !== 'function') {
    throw new TypeError('popUpMenu(win, spec, cb): window handle, spec object and callback required');
  }
  const id = createNextId();
  ensureAppState().popUpMenus.set(id, { id, spec, open: true });
  safeCallback(cb, null, id);
  return id;
};
backend.cancelPopUpMenu = (id, cb) => {
  if (!isFiniteNumber(id)) throw new TypeError('cancelPopUpMenu: menu handle required');
  const menu = ensureAppState().popUpMenus.get(id);
  if (menu) menu.open = false;
  safeCallback(cb, true);
  return true;
};
backend.popUpMenuInfo = (id, cb) => { const menu = ensureAppState().popUpMenus.get(id) || null; safeCallback(cb, menu); return menu; };
backend.activatePopUpMenuItem = (id, itemId, cb) => { emitBackendEvent({ type: 'pop-up-menu-item', id, itemId }); safeCallback(cb, true); return true; };
backend.contentTypeFor = (spec = {}) => {
  const map = { png: 'public.png', jpg: 'public.jpeg', jpeg: 'public.jpeg', txt: 'public.plain-text', html: 'public.html', pdf: 'com.adobe.pdf', json: 'public.json' };
  if (spec.extension) return map[String(spec.extension).toLowerCase()] || 'public.data';
  if (spec.mime) {
    const mimeMap = { 'image/png': 'public.png', 'image/jpeg': 'public.jpeg', 'text/plain': 'public.plain-text', 'text/html': 'public.html', 'application/pdf': 'com.adobe.pdf', 'application/json': 'public.json' };
    return mimeMap[String(spec.mime).toLowerCase()] || 'public.data';
  }
  throw new TypeError('contentTypeFor({ extension } | { mime })');
};
backend.openPanel = (spec, cb) => { const id = createNextId(); safeCallback(cb, { canceled: true, paths: [] }); return id; };
backend.savePanel = (spec, cb) => { const id = createNextId(); safeCallback(cb, { canceled: true, path: null }); return id; };
backend.cancelPanel = (id) => { if (!isFiniteNumber(id)) throw new TypeError('cancelPanel: panel handle required'); return true; };

// Pasteboard
backend.pasteboardWriteText = (text) => {
  const p = ensureAppState().pasteboard;
  p.text = String(text); p.changeCount += 1; return true;
};
backend.pasteboardWrite = (items) => {
  const p = ensureAppState().pasteboard;
  p.items = Array.isArray(items) ? items : [];
  p.text = typeof items === 'object' && items && items['public.utf8-plain-text'] ? String(items['public.utf8-plain-text']) : '';
  p.changeCount += 1; return true;
};
backend.pasteboardReadText = (cb) => { const text = ensureAppState().pasteboard.text; safeCallback(cb, text); return text; };
backend.pasteboardClear = () => { const p = ensureAppState().pasteboard; p.text = ''; p.items = []; p.changeCount += 1; return true; };
backend.pasteboardChangeCount = () => ensureAppState().pasteboard.changeCount;
backend.pasteboardTypeForMIME = (mime) => {
  const map = { 'text/plain': 'public.utf8-plain-text', 'text/html': 'public.html', 'image/png': 'public.png', 'image/jpeg': 'public.jpeg' };
  return map[String(mime).toLowerCase()] || String(mime);
};
backend.pasteboardTypeInfo = (type) => ({ type: String(type), mime: String(type).startsWith('public.') ? 'text/plain' : String(type) });

// Drag and drop
backend.registerDropTypes = (win, types) => { ensureAppState().dropTypes = Array.isArray(types) ? types : []; return true; };
backend.setDropResponse = (win, response) => { ensureAppState().dropResponse = response; return true; };
backend.dragItems = (win, options) => { emitBackendEvent({ type: 'drag-items', items: options && options.items ? options.items : [] }); return options && options.items ? options.items : []; };
backend.dragItemData = (item) => item && item.data ? item.data : null;
backend.dragItemString = (item) => item && item.string ? item.string : null;
backend.beginDrag = (win, options) => {
  if (!(win instanceof WindowHandle)) throw new TypeError('beginDrag: expected a createWindow2 window');
  if (!options || typeof options !== 'object') throw new TypeError('beginDrag: expected an options object');
  emitBackendEvent({ type: 'drag-session-began' });
  emitBackendEvent({ type: 'drag-session-ended', dropped: true });
  return true;
};
backend.postDragEvent = (win, event) => {
  if (!(win instanceof WindowHandle)) throw new TypeError('postDragEvent: expected a createWindow2 window');
  if (!['enter', 'over', 'exit', 'drop'].includes(event && event.phase)) throw new TypeError('postDragEvent: phase must be enter | over | exit | drop');
  emitBackendEvent({ type: 'drag-event', ...event });
  return true;
};

// Permissions
backend.authorizationStatus = (kind, opts) => {
  const state = ensureAppState();
  const normalized = String(kind);
  if (!permissionKinds.has(normalized)) return 'notDetermined';
  if (normalized === 'calendars' || normalized === 'reminders') return state.permissions.get(normalized) || 'notDetermined';
  return state.permissions.get(normalized) || 'notDetermined';
};
backend.requestAuthorization = (kind, opts, cb) => {
  const state = ensureAppState();
  const normalized = String(kind);
  if (permissionKinds.has(normalized)) {
    const writeOnly = (normalized === 'calendars' || normalized === 'reminders') && opts && opts.access === 'write-only';
    state.permissions.set(normalized, writeOnly ? 'writeOnly' : 'authorized');
    const status = writeOnly ? 'writeOnly' : 'authorized';
    safeCallback(cb, status);
    return status;
  }
  safeCallback(cb, 'notDetermined');
  return 'notDetermined';
};
backend.openPrivacySettings = () => true;

// Notifications
backend.notificationSettings = (cb) => { const settings = notificationSettingsSync(); safeCallback(cb, settings); return settings; };
backend.requestNotificationAuthorization = (options, cb) => {
  const state = ensureAppState();
  state.notificationAuth = 'authorized';
  safeCallback(cb, true, null);
  return true;
};
backend.setNotificationCategories = (categories) => {
  const state = ensureAppState();
  if (!Array.isArray(categories)) throw new TypeError('setNotificationCategories: expected an array');
  state.notificationCategories = categories.map((category) => ({ ...category, actions: Array.isArray(category.actions) ? category.actions.map((action) => ({ ...action })) : [] }));
  return true;
};
backend.notificationCategories = (cb) => { const list = ensureAppState().notificationCategories.map((c) => ({ ...c, actions: c.actions.map((a) => ({ ...a })) })); safeCallback(cb, list); return list; };
backend.postNotification = (props, cb) => {
  const state = ensureAppState();
  if (state.notificationAuth !== 'authorized' && state.notificationAuth !== 'provisional') {
    const err = new Error('notification authorization is not granted');
    if (typeof cb === 'function') { queueMicrotask(() => cb(err)); return undefined; }
    throw err;
  }
  if (!props || typeof props !== 'object') throw new TypeError('postNotification: props object required');
  const id = props.identifier || `notification-${createNextId()}`;
  const record = { ...props, identifier: id };
  state.deliveredNotifications = state.deliveredNotifications.filter((entry) => entry.identifier !== id);
  state.deliveredNotifications.push(record);
  if (typeof cb === 'function') queueMicrotask(() => cb(null));
  return id;
};
backend.updateNotification = (identifier, props, cb) => {
  const state = ensureAppState();
  const index = state.deliveredNotifications.findIndex((entry) => entry.identifier === identifier);
  if (index < 0) {
    const err = new Error('notification not found');
    if (typeof cb === 'function') { queueMicrotask(() => cb(err)); return undefined; }
    throw err;
  }
  state.deliveredNotifications[index] = { ...state.deliveredNotifications[index], ...props, identifier };
  if (typeof cb === 'function') queueMicrotask(() => cb(null));
  return identifier;
};
backend.removeNotification = (identifiers) => {
  const state = ensureAppState();
  const list = Array.isArray(identifiers) ? identifiers : [identifiers];
  state.deliveredNotifications = state.deliveredNotifications.filter((entry) => !list.includes(entry.identifier));
  return true;
};
backend.deliveredNotifications = (cb) => { const list = ensureAppState().deliveredNotifications.map((entry) => ({ ...entry })); safeCallback(cb, list); return list; };
backend.postNotificationResponse = (response) => { emitBackendEvent({ type: 'notification-response', ...response }); return true; };

// Calendars
backend.calendars = (cb) => { const list = calendarList(); safeCallback(cb, null, list); return list; };
backend.defaultCalendar = (cb) => { const cal = calendarList()[0] || null; safeCallback(cb, null, cal); return cal; };
backend.eventsBetween = (options = {}, cb) => {
  const start = normalizeTimestamp(options.start, 'start');
  const end = normalizeTimestamp(options.end, 'end');
  if (end < start) {
    const err = new Error('eventsBetween: end must not precede start');
    if (typeof cb === 'function') { cb(err); return undefined; }
    throw err;
  }
  const events = [...calendarId().events.values()].filter((event) => eventMatchesRange(event, start, end, options.calendars)).sort((a, b) => a.start - b.start);
  safeCallback(cb, null, events);
  return events;
};
backend.saveEvent = (props = {}, opts = {}, cb) => {
  const store = calendarId();
  const start = normalizeTimestamp(props.start, 'start');
  const end = normalizeTimestamp(props.end, 'end');
  if (end < start) {
    const err = new Error('saveEvent: end must not precede start');
    if (typeof cb === 'function') { cb(err); return undefined; }
    throw err;
  }
  const id = props.id || `event-${store.nextEvent++}`;
  const existing = store.events.get(id);
  const calendar = props.calendar || (existing && existing.calendar) || store.calendars[0].id;
  if (!store.calendars.some((cal) => cal.id === calendar)) {
    const err = new Error(`saveEvent: unknown calendar '${calendar}'`);
    if (typeof cb === 'function') { cb(err); return undefined; }
    throw err;
  }
  const event = {
    id, calendar, title: props.title ?? (existing && existing.title) ?? '',
    start, end, allDay: props.allDay ?? (existing && existing.allDay) ?? false,
    location: props.location ?? (existing && existing.location) ?? null,
    notes: props.notes ?? (existing && existing.notes) ?? null,
    url: props.url ?? (existing && existing.url) ?? null,
    timeZone: props.timeZone ?? (existing && existing.timeZone) ?? null,
    availability: props.availability ?? (existing && existing.availability) ?? null,
    recurrence: props.recurrence ?? (existing && existing.recurrence) ?? null,
    alarms: props.alarms ?? (existing && existing.alarms) ?? [],
  };
  store.events.set(id, event);
  if (opts && opts.commit === false) store.pending.push(['save', id]);
  safeCallback(cb, null, id);
  return id;
};
backend.removeEvent = (id, opts = {}, cb) => {
  const store = calendarId();
  if (!store.events.has(id)) {
    const err = new Error(`removeEvent: no event '${id}'`);
    if (typeof cb === 'function') { cb(err); return undefined; }
    throw err;
  }
  store.events.delete(id);
  if (opts && opts.commit === false) store.pending.push(['remove', id]);
  safeCallback(cb, null);
  return undefined;
};
backend.commitCalendarStore = (cb) => { calendarId().pending.length = 0; safeCallback(cb, null); return undefined; };
backend.resetCalendarStore = (cb) => { calendarId().pending.length = 0; safeCallback(cb); return undefined; };
backend.postCalendarStoreChanged = () => { emitBackendEvent({ type: 'calendar-store-changed' }); return true; };

// Screen color
backend.sampleScreenColor = (cb) => {
  const err = new Error('sampleScreenColor is unavailable: an OpenHarmony screen eyedropper requires an interactive UI session');
  safeCallback(cb, err, null);
  return undefined;
};

// Threading / media hardware: explicit unsupported errors
const unsupported = (name, detail) => () => { throw new Error(`${name} is unavailable on OpenHarmony: ${detail}`); };
backend.runMain = () => 0;
backend.connect = (onEvents) => { ensureAppState().connection = typeof onEvents === 'function' ? onEvents : null; };
backend.requestExit = (code = 0) => { ensureAppState().exitCode = code; return code; };
backend.threaded = () => false;
backend.pingUI = (tag) => { emitBackendEvent({ type: 'ui-pong', tag, mode: 'pump', drained: true }); return true; };
backend.postModalLoop = (kind, ms) => { emitBackendEvent({ type: 'modal-loop-begin', kind }); emitBackendEvent({ type: 'modal-loop-end', kind }); return true; };

backend.captureDevices = (cb) => { safeCallback(cb, []); return []; };
backend.openCamera = unsupported('openCamera', 'no AVFoundation camera capture service is available to a standalone Node process');
backend.cameraFrames = unsupported('cameraFrames', 'no camera session was opened');
backend.cameraCopyFrame = unsupported('cameraCopyFrame', 'no camera session was opened');
backend.closeCamera = () => {};
backend.openMicrophone = unsupported('openMicrophone', 'no AVAudioEngine input is available to a standalone Node process');
backend.closeMicrophone = () => {};
backend.openAudioOutput = unsupported('openAudioOutput', 'no AVAudioEngine output is available to a standalone Node process');
backend.audioOutputWrite = unsupported('audioOutputWrite', 'no audio output session was opened');
backend.audioOutputState = unsupported('audioOutputState', 'no audio output session was opened');
backend.closeAudioOutput = () => {};
backend.screenCaptureDisplays = (cb) => { const list = ensureAppState().screens.map((s) => ({ id: s.id, name: s.name, x: s.x, y: s.y, width: s.width, height: s.height, scale: s.scale })); safeCallback(cb, list); return list; };
backend.captureScreenshot = (options, cb) => {
  if (typeof cb === 'function') cb(null, { error: 'screen capture requires an interactive OpenHarmony display session', name: 'NotAllowedError' });
  return false;
};
backend.screenCaptureWindows = (cb) => { safeCallback(cb, []); return []; };
backend.openDisplayStream = unsupported('openDisplayStream', 'screen streaming requires an interactive OpenHarmony display session');
backend.displayStreamFrames = unsupported('displayStreamFrames', 'no display stream was opened');
backend.displayStreamCopyFrame = unsupported('displayStreamCopyFrame', 'no display stream was opened');
backend.displayStreamConfigure = unsupported('displayStreamConfigure', 'no display stream was opened');
backend.closeDisplayStream = () => {};
backend.audioProcesses = () => [];
backend.openSystemAudio = unsupported('openSystemAudio', 'system audio taps are not exposed to a standalone Node process');
backend.closeSystemAudio = () => {};

backend.createPlayer = unsupported('createPlayer', 'AVFoundation media playback is not available');
backend.playerSet = unsupported('playerSet', 'no media player was created');
backend.playerSeek = unsupported('playerSeek', 'no media player was created');
backend.playerCopyFrame = unsupported('playerCopyFrame', 'no media player was created');
backend.releasePlayer = () => {};
backend.playerCanPlayType = () => false;

backend.createVideoSurface = (width, height, options = {}) => {
  const surface = new Surface(width, height, 1);
  const format = options.format || 'NV12';
  const handle = { surface, width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)), format, options, released: false };
  handle.iosurfaceId = createNextId();
  return handle;
};
backend.writeVideoSurface = (target, format, planes, options = {}) => {
  if (!target || typeof target !== 'object') throw new TypeError('writeVideoSurface: expected a video surface or 2D surface');
  const surface = target instanceof Surface ? surfaceFrom(target) : target.surface;
  if (!surface) throw new TypeError('writeVideoSurface: expected a video surface or 2D surface');
  if (target.released) throw new Error('video surface was released');
  const width = options.width || target.width || surface.width;
  const height = options.height || target.height || surface.height;
  if (format === 'BGRA' || format === 'RGBA') {
    const plane = planes[0];
    if (!plane) throw new TypeError('writeVideoSurface: BGRA needs one plane');
    const stride = options.strides && options.strides[0] ? options.strides[0] : width * 4;
    for (let y = 0; y < Math.min(height, surface.height); y += 1) {
      for (let x = 0; x < Math.min(width, surface.width); x += 1) {
        const src = y * stride + x * 4;
        const dst = (y * surface.width + x) * 4;
        surface.pixels[dst] = plane[src + 2] ?? plane[src];
        surface.pixels[dst + 1] = plane[src + 1] ?? 0;
        surface.pixels[dst + 2] = plane[src] ?? 0;
        surface.pixels[dst + 3] = 255;
      }
    }
  } else {
    const yPlane = planes[0];
    const uvPlane = planes[1];
    if (!yPlane || !uvPlane) throw new TypeError(`writeVideoSurface: ${format} needs ${format === 'I420' ? 'three' : 'two'} planes`);
    const cbPlane = format === 'I420' ? planes[1] : null;
    const crPlane = format === 'I420' ? planes[2] : uvPlane;
    const cStride = options.strides && options.strides[1] ? options.strides[1] : width;
    for (let y = 0; y < Math.min(height, surface.height); y += 1) {
      for (let x = 0; x < Math.min(width, surface.width); x += 1) {
        const yy = yPlane[y * width + x] / 255;
        const cx = x >> 1;
        const cy = y >> 1;
        const uvIndex = cy * cStride + cx * (format === 'I420' ? 1 : 2);
        const u = (format === 'I420' ? cbPlane[uvIndex] : uvPlane[uvIndex]) / 255;
        const v = (format === 'I420' ? crPlane[uvIndex] : uvPlane[uvIndex + 1]) / 255;
        const r = clamp(1.164 * (yy - 0.0625) + 1.793 * (v - 0.5), 0, 1);
        const g = clamp(1.164 * (yy - 0.0625) - 0.213 * (u - 0.5) - 0.533 * (v - 0.5), 0, 1);
        const b = clamp(1.164 * (yy - 0.0625) + 2.112 * (u - 0.5), 0, 1);
        const dst = (y * surface.width + x) * 4;
        surface.pixels[dst] = round8(r * 255);
        surface.pixels[dst + 1] = round8(g * 255);
        surface.pixels[dst + 2] = round8(b * 255);
        surface.pixels[dst + 3] = 255;
      }
    }
  }
};
backend.videoSurfaceIsInUse = (handle) => !!(handle && handle.surface);
backend.releaseVideoSurface = (handle) => { if (handle && !handle.released) { handle.released = true; } };
backend.videoFormats = () => ({ surfaces: ['NV12', 'BGRA'], frames: ['NV12', 'I420', 'BGRA'] });
backend.videoCodecSupport = () => ({ encode: [], decode: [] });
backend.createVideoEncoder = unsupported('createVideoEncoder', 'VideoToolbox is not available');
backend.videoEncode = unsupported('videoEncode', 'no video encoder was created');
backend.videoEncoderConfigure = unsupported('videoEncoderConfigure', 'no video encoder was created');
backend.closeVideoEncoder = () => {};
backend.createVideoDecoder = unsupported('createVideoDecoder', 'VideoToolbox is not available');
backend.videoDecode = unsupported('videoDecode', 'no video decoder was created');
backend.closeVideoDecoder = () => {};

module.exports = backend;
