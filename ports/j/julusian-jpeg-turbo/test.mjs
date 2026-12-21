import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@julusian/jpeg-turbo';
const portPackage = '@ohos-npm-ports/julusian-jpeg-turbo';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkgPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const jpg = requirePackage(upstream);
  for (const name of [
    'bufferSize', 'compressSync', 'compress', 'decompressSync', 'decompress',
    'FORMAT_RGB', 'FORMAT_BGR', 'FORMAT_RGBX', 'FORMAT_BGRX', 'FORMAT_XRGB', 'FORMAT_XBGR',
    'FORMAT_GRAY', 'FORMAT_RGBA', 'FORMAT_BGRA', 'FORMAT_ABGR', 'FORMAT_ARGB',
    'SAMP_444', 'SAMP_422', 'SAMP_420', 'SAMP_GRAY', 'SAMP_440',
  ]) {
    assert.ok(name in jpg, `missing export: ${name}`);
  }
  assert.equal(typeof jpg.compressSync, 'function');
  assert.equal(typeof jpg.compress, 'function');
  assert.equal(typeof jpg.decompressSync, 'function');
  assert.equal(typeof jpg.decompress, 'function');

  const width = 32;
  const height = 24;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3;
      raw[offset] = Math.round((x * 255) / (width - 1));
      raw[offset + 1] = Math.round((y * 255) / (height - 1));
      raw[offset + 2] = ((x + y) * 5) % 256;
    }
  }
  const options = {
    width,
    height,
    format: jpg.FORMAT_BGR,
    subsampling: jpg.SAMP_444,
    quality: 95,
  };

  const size = jpg.bufferSize(options);
  assert.ok(Number.isInteger(size) && size > raw.length, 'bufferSize must cover the image');
  const outBuffer = Buffer.alloc(size);
  const encoded = jpg.compressSync(raw, outBuffer, options);
  assert.ok(Buffer.isBuffer(encoded));
  assert.ok(encoded.length > 100 && encoded.length <= size);
  assert.equal(encoded.subarray(0, 2).toString('hex'), 'ffd8');
  assert.equal(encoded.subarray(-2).toString('hex'), 'ffd9');

  const decoded = jpg.decompressSync(encoded, { format: jpg.FORMAT_BGR });
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.format, jpg.FORMAT_BGR);
  assert.equal(decoded.data.length, raw.length);
  let totalError = 0;
  for (let i = 0; i < raw.length; i++) totalError += Math.abs(decoded.data[i] - raw[i]);
  assert.ok(totalError / raw.length < 20, `round-trip error too large: ${totalError / raw.length}`);

  const decodeBuffer = Buffer.alloc(raw.length);
  const decodedInto = jpg.decompressSync(encoded, decodeBuffer, { format: jpg.FORMAT_BGR });
  assert.ok(decodedInto.data.equals(decoded.data));

  const asyncEncoded = await jpg.compress(raw, options);
  assert.ok(asyncEncoded.equals(encoded));
  const asyncDecoded = await jpg.decompress(encoded, { format: jpg.FORMAT_BGR });
  assert.equal(asyncDecoded.width, width);
  assert.equal(asyncDecoded.height, height);
  assert.ok(asyncDecoded.data.equals(decoded.data));

  const scaled = jpg.decompressSync(encoded, { format: jpg.FORMAT_BGR, scale: { num: 1, denom: 2 } });
  assert.equal(scaled.width, width / 2);
  assert.equal(scaled.height, height / 2);
  assert.equal(scaled.data.length, (width / 2) * (height / 2) * 3);

  const rgba = Buffer.alloc(width * height * 4, 0x80);
  const rgbaJpeg = jpg.compressSync(rgba, {
    width,
    height,
    format: jpg.FORMAT_RGBA,
    subsampling: jpg.SAMP_420,
    quality: 80,
  });
  const rgbaDecoded = jpg.decompressSync(rgbaJpeg, { format: jpg.FORMAT_RGBA });
  assert.equal(rgbaDecoded.data.length, rgba.length);

  assert.throws(() => jpg.bufferSize({ width: 0, height: 10 }), /Invalid width/);
  assert.throws(() => jpg.compressSync(Buffer.alloc(0), options), /Source data is not long enough/);
  await assert.rejects(jpg.compress(raw, { ...options, width: 0 }), /Invalid width/);
  await assert.rejects(jpg.decompress(encoded, { format: -1 }), /Invalid output format/);

  let bundledLibraryLoaded = null;
  if (mode === 'overrides') {
    const packageRoot = dirname(pkgPath);
    assert.ok(!existsSync(join(packageRoot, 'build')), 'port package must not contain a local build directory');
    if (process.platform === 'openharmony') {
      const prebuildDir = join(packageRoot, 'prebuilds', 'jpeg-turbo-openharmony-arm64');
      const addon = join(prebuildDir, 'node-napi-v10.node');
      const library = join(prebuildDir, 'libturbojpeg.so.0');
      for (const file of [addon, library]) {
        const stat = statSync(file);
        assert.ok(stat.isFile() && stat.size > 0, `missing packaged file: ${file}`);
        assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
      }
      const header = readFileSync(addon).subarray(0, 20);
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
      assert.equal(header[4], 2);
      assert.equal(header[5], 1);
      assert.equal(header.readUInt16LE(18), 183);
      const maps = readFileSync('/proc/self/maps', 'utf8').split('\n');
      assert.ok(maps.some((line) => line.includes(addon)), 'packaged OpenHarmony addon was not loaded');
      assert.ok(maps.some((line) => line.includes(library)), 'bundled libturbojpeg.so.0 was not loaded');
      bundledLibraryLoaded = true;
    }
  }

  return {
    result: {
      compress: true,
      decompress: true,
      asyncRoundTrip: true,
      scale: true,
      rgba: true,
      validation: true,
      bundledLibraryLoaded,
    },
    assets: [],
  };
}
