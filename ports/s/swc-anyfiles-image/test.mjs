import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const upstream = '@swc/anyfiles-image';
const portPackage = '@ohos-npm-ports/swc-anyfiles-image';
const nativeBinary = 'anyfiles-image.openharmony-arm64.node';

function solid(width, height, color) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(color, i);
  return { width, height, data };
}

function checkered(width, height) {
  const image = solid(width, height, [255, 255, 255, 255]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((x + y) % 2) image.data.set([20, 40, 60, 128], (y * width + x) * 4);
    }
  }
  return image;
}

function row(colors) {
  const data = new Uint8Array(colors.length * 4);
  colors.forEach((color, index) => data.set(color.length === 3 ? [...color, 255] : color, index * 4));
  return { width: colors.length, height: 1, data };
}

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'binding.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name.startsWith('@swc/anyfiles-image-')) {
        assert.equal(range, version, `optionalDependencies["${name}"] must keep upstream ${version}`);
      }
    }
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  for (const name of [
    'detect',
    'detectSync',
    'detectFile',
    'detectFileSync',
    'readImageInfo',
    'readImageInfoSync',
    'readImageInfoFile',
    'readImageInfoFileSync',
    'decode',
    'decodeSync',
    'decodeFile',
    'decodeFileSync',
    'encode',
    'encodeSync',
    'compareImages',
    'compareImagesSync',
    'ssim',
    'ssimSync',
    'resizeDimensions',
    'resizeDimensionsSync',
    'resize',
    'resizeSync',
    'crop',
    'cropSync',
    'alphaBounds',
    'alphaBoundsSync',
    'hashImage',
    'hashImageSync',
    'hashDistanceSync',
    'extractPalette',
    'extractPaletteSync',
    'extractSwatches',
    'extractSwatchesSync',
    'quantize',
    'quantizeSync',
    'applyPalette',
    'applyPaletteSync',
    'nearestColorSync',
  ]) {
    assert.equal(typeof api[name], 'function', `missing CJS export ${name}`);
  }
  for (const name of ['encodeSync', 'decodeSync', 'detectSync', 'hashImageSync', 'extractPaletteSync']) {
    assert.equal(typeof esm[name], 'function', `missing ESM export ${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    loadedBindings.some((file) => basename(file).startsWith('anyfiles-image.')),
    `anyfiles-image native binding was not loaded: ${loadedBindings.join(', ')}`,
  );
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = join(packageRoot, nativeBinary).replaceAll('\\', '/');
    assert.ok(
      loadedBindings.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const supported = api.supportedFormats();
  assert.ok(supported.includes('png') && supported.includes('jpeg') && supported.includes('gif'));
  assert.ok(Object.isFrozen(api.formatSupport));
  const pngSupport = api.formatSupport.find((entry) => entry.format === 'png');
  assert.deepEqual(pngSupport, { format: 'png', mimeType: 'image/png', readInfo: true, decode: true, encode: true });
  assert.equal(api.formatSupport.find((entry) => entry.format === 'gif').decode, false);
  assert.equal(api.DEFAULT_MAX_PIXELS, 16384 * 16384);
  assert.equal(api.webPalette.length, 226);
  assert.deepEqual(api.swatchRoles, ['Vibrant', 'DarkVibrant', 'LightVibrant', 'Muted', 'DarkMuted', 'LightMuted']);

  const pngHeader = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
  assert.deepEqual(api.detectSync(pngHeader), { format: 'png', mimeType: 'image/png' });
  assert.deepEqual(await api.detect(pngHeader), { format: 'png', mimeType: 'image/png' });
  assert.equal(api.detectSync(Buffer.from('plain text')), null);
  assert.throws(() => api.detectSync(123), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });

  const image = checkered(7, 5);
  const png = api.encodeSync(image, { format: 'png' });
  assert.ok(Buffer.isBuffer(png));
  assert.equal(api.detectSync(png).format, 'png');
  const decoded = api.decodeSync(png);
  assert.deepEqual([decoded.width, decoded.height, decoded.pixelFormat], [7, 5, 'rgba8']);
  assert.ok(Buffer.isBuffer(decoded.data));
  assert.deepEqual(new Uint8Array(decoded.data), image.data);
  assert.equal(decoded.info.format, 'png');
  assert.equal(decoded.info.colorType, 'rgba');
  const asyncPng = await api.encode(image, { format: 'png' });
  const asyncDecoded = await api.decode(asyncPng);
  assert.deepEqual(new Uint8Array(asyncDecoded.data), image.data);
  assert.deepEqual(esm.detectSync(asyncPng), { format: 'png', mimeType: 'image/png' });

  const grayPng = api.encodeSync(solid(3, 2, [9, 9, 9, 255]), {
    format: 'png',
    colorType: 'auto',
    compression: 'high',
    filter: 'paeth',
  });
  assert.equal(api.readImageInfoSync(grayPng).colorType, 'gray');
  const indexedPng = api.encodeSync(checkered(4, 4), { format: 'png', colorType: 'auto' });
  assert.equal(api.readImageInfoSync(indexedPng).colorType, 'indexed');

  const jpegImage = solid(19, 7, [200, 100, 50, 255]);
  const jpeg = await api.encode(jpegImage, { format: 'jpeg', quality: 95 });
  assert.equal(api.detectSync(jpeg).format, 'jpeg');
  const jpegInfo = await api.readImageInfo(jpeg);
  assert.deepEqual([jpegInfo.width, jpegInfo.height, jpegInfo.colorSpace], [19, 7, 'ycbcr']);
  const jpegDecoded = api.decodeSync(jpeg);
  assert.deepEqual([jpegDecoded.width, jpegDecoded.height], [19, 7]);
  for (let i = 0; i < jpegDecoded.data.length; i++) {
    assert.ok(Math.abs(jpegDecoded.data[i] - jpegImage.data[i]) <= 3, `JPEG pixel mismatch at byte ${i}`);
  }

  const temporary = mkdtempSync(join(tmpdir(), 'anyfiles-image-port-'));
  try {
    const pngPath = join(temporary, 'sample.png');
    writeFileSync(pngPath, png);
    assert.deepEqual(api.detectFileSync(pngPath), { format: 'png', mimeType: 'image/png' });
    assert.deepEqual(await api.detectFile(pngPath), { format: 'png', mimeType: 'image/png' });
    assert.equal(api.readImageInfoFileSync(pngPath).width, 7);
    assert.equal((await api.decodeFile(pngPath)).height, 5);
    assert.throws(() => api.decodeFileSync(join(temporary, 'missing.png')), { code: 'ENOENT' });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  const a = solid(6, 4, [255, 255, 255, 255]);
  const b = solid(6, 4, [255, 255, 255, 255]);
  b.data.set([0, 0, 0, 255], (2 * 6 + 3) * 4);
  const comparison = await api.compareImages(a, b, { diff: 'raw', windowSize: 3 });
  assert.equal(comparison.diffPixels, 1);
  assert.equal(comparison.antialiasedPixels, 0);
  assert.equal(comparison.windowDiffPixels, 1);
  assert.deepEqual(comparison.diffBounds, { x: 3, y: 2, width: 1, height: 1 });
  assert.deepEqual([...comparison.diffImage.data.subarray(60, 64)], [255, 0, 0, 255]);
  const sameImage = api.compareImagesSync(a, a);
  assert.deepEqual([sameImage.diffPixels, sameImage.diffBounds, sameImage.diffImage], [0, null, null]);

  const ssimA = solid(12, 12, [20, 40, 60, 255]);
  const ssimB = solid(12, 12, [20, 40, 60, 255]);
  ssimB.data.set([200, 100, 50, 255], 0);
  const ssimChanged = await api.ssim(ssimA, ssimB);
  assert.ok(ssimChanged.ssim > 0 && ssimChanged.ssim < 1);
  assert.equal(ssimChanged.map, null);
  const ssimIdentical = api.ssimSync(ssimA, ssimA, { map: true });
  assert.equal(ssimIdentical.ssim, 1);
  assert.deepEqual([ssimIdentical.map.width, ssimIdentical.map.height], [12, 12]);
  assert.ok(ssimIdentical.map.data.every((byte) => byte === 255));

  assert.deepEqual(api.resizeDimensionsSync(4, 3, { width: 2 }), { width: 2, height: 2 });
  assert.deepEqual(await api.resizeDimensions(4, 3, { width: 2 }), { width: 2, height: 2 });
  const resized = api.resizeSync(checkered(4, 4), { width: 2, height: 2, filter: 'nearest' });
  assert.deepEqual([resized.width, resized.height, resized.pixelFormat], [2, 2, 'rgba8']);
  const resizedAsync = await api.resize(checkered(4, 4), { width: 2, height: 2, filter: 'nearest' });
  assert.deepEqual(new Uint8Array(resizedAsync.data), new Uint8Array(resized.data));
  const cropped = api.cropSync(a, { x: 1, y: 1, width: 2, height: 2 });
  assert.deepEqual([cropped.width, cropped.height, cropped.data.length], [2, 2, 16]);

  const capture = solid(9, 8, [0, 0, 0, 60]);
  for (let y = 2; y < 6; y++) {
    for (let x = 3; x < 8; x++) capture.data.set([200, 100, 50, 255], (y * 9 + x) * 4);
  }
  const capturePng = api.encodeSync(capture, { format: 'png' });
  const bounds = await api.alphaBounds(capturePng);
  assert.deepEqual(bounds, { x: 3, y: 2, width: 5, height: 4 });
  const window = api.cropSync(capturePng, bounds);
  assert.ok(window.data.every((value, index) => value === [200, 100, 50, 255][index % 4]));
  assert.equal(api.alphaBoundsSync(solid(5, 4, [10, 20, 30, 254])), null);

  const hash = api.hashImageSync(png, { algorithm: 'dhash' });
  assert.equal(hash.algorithm, 'dhash');
  assert.deepEqual([hash.rows, hash.columns], [8, 8]);
  assert.match(hash.hex, /^[0-9a-f]{16}$/);
  assert.deepEqual(await api.hashImage(png, { algorithm: 'dhash' }), hash);
  assert.equal(api.hashDistanceSync(hash, hash), 0);
  assert.equal(api.hashDistanceSync({ algorithm: 'phash', rows: 4, columns: 4, hex: 'ff00' }, '0000'), 8);

  const sampleRow = row([
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
    [255, 255, 255],
  ]);
  const paletteHex = api
    .extractPaletteSync(sampleRow, { algorithm: 'exact', colors: 10, sort: 'none' })
    .map((color) => color.hex)
    .sort();
  assert.deepEqual(paletteHex, ['#0000ff', '#00ff00', '#ff0000', '#ffffff']);
  const swatches = api.extractSwatchesSync(png);
  assert.deepEqual(Object.keys(swatches), api.swatchRoles);

  const quantized = api.quantizeSync(checkered(8, 8), { colors: 4 });
  assert.ok(quantized.palette.length >= 1 && quantized.palette.length <= 4);
  assert.equal(quantized.data.length, 64);
  const applied = api.applyPaletteSync(
    row([
      [250, 0, 0],
      [0, 0, 5],
      [240, 10, 0],
    ]),
    [
      [0, 0, 0],
      [255, 0, 0],
    ],
  );
  assert.deepEqual([...applied.data], [1, 0, 1]);
  const nearest = api.nearestColorSync(
    [
      [0, 0, 0],
      [200, 0, 0],
    ],
    [10, 0, 0],
  );
  assert.deepEqual(nearest, { index: 0, distance: 10 });

  assert.throws(() => api.decodeSync(Buffer.from('plain text')), { code: 'ERR_UNSUPPORTED_FORMAT' });
  assert.throws(() => api.encodeSync(image, { format: 'gif' }), { code: 'ERR_UNSUPPORTED_FORMAT' });
  assert.throws(() => api.decodeSync(png, { maxPixels: 1 }), { code: 'ERR_IMAGE_LIMIT' });
  await assert.rejects(api.decode(42), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => api.hashDistanceSync('xyz', 'abc'), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.equal(esm.hashImageSync(png, { algorithm: 'dhash' }).hex, hash.hex);

  return {
    result: {
      formatSupport: {
        png: pngSupport.readInfo && pngSupport.decode && pngSupport.encode,
        gifDecode: false,
      },
      pngRoundtrip: true,
      jpegRoundtrip: true,
      pngColorTypes: ['gray', 'indexed'],
      fileIO: true,
      comparison: {
        diffPixels: comparison.diffPixels,
        antialiasedPixels: comparison.antialiasedPixels,
        windowDiffPixels: comparison.windowDiffPixels,
        diffBounds: comparison.diffBounds,
      },
      ssim: {
        identical: ssimIdentical.ssim,
        changed: Number(ssimChanged.ssim.toFixed(6)),
      },
      resize: [resized.width, resized.height],
      crop: [cropped.width, cropped.height],
      alphaBounds: bounds,
      hash: hash.hex,
      hashDistance: 0,
      palette: paletteHex,
      quantizedColors: quantized.palette.length,
      applied: [...applied.data],
      nearest,
      errors: {
        unsupportedFormat: true,
        maxPixels: true,
        invalidTypeRejected: true,
      },
      esmMatchesCjs: true,
      binding: process.platform === 'openharmony' && mode === 'overrides' ? nativeBinary : 'host-platform',
    },
    assets: [],
  };
}
