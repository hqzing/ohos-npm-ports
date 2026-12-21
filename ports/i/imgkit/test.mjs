import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';

const upstream = 'imgkit';
const portPackage = '@ohos-npm-ports/imgkit';
const wasmRuntimeVersion = '1.2.4';

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function makePng(width, height, pixel) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  let offset = 0;
  for (let y = 0; y < height; y++) {
    raw[offset++] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      raw[offset++] = r;
      raw[offset++] = g;
      raw[offset++] = b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function gradientPng(width, height) {
  return makePng(width, height, (x, y) => [
    Math.round((x / (width - 1)) * 255),
    Math.round((y / (height - 1)) * 255),
    128,
  ]);
}

function solidPng(width, height, color) {
  return makePng(width, height, () => color);
}

export default async function test({ projectDir, requirePackage, importPackage, run, mode, version, revision }) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.dependencies['@napi-rs/wasm-runtime'], wasmRuntimeVersion);
    assert.equal(pkg.dependencies['@emnapi/core'], '2.0.0-alpha.5');
    assert.equal(pkg.dependencies['@emnapi/runtime'], '2.0.0-alpha.5');
    assert.ok(pkg.files.includes('dist'));
    assert.ok(pkg.files.includes('wasm/image-turbo.wasm32-wasi.wasm'));
    assert.ok(pkg.files.includes('wasm/image-turbo.wasi.cjs'));
    assert.ok(!pkg.files.some((file) => file.includes('debug.wasm')));
    assert.equal(pkg.browser, undefined);
    assert.equal(pkg.exports['.'].browser, undefined);
    assert.equal(pkg.optionalDependencies['imgkit-linux-arm64-gnu'], version);
    assert.equal(pkg.optionalDependencies['imgkit-darwin-arm64'], version);
    assert.equal(readdirSync(packageRoot).some((file) => file.endsWith('.node')), false, 'port package must not bundle a native addon');
    for (const loaderFile of ['dist/index.js', 'dist/index.mjs']) {
      const loader = readFileSync(join(packageRoot, loaderFile), 'utf8');
      assert.match(loader, /case "openharmony":/);
      assert.ok(loader.includes('"wasm", WASM_LOADER'));
    }
    const wasm = readFileSync(join(packageRoot, 'wasm/image-turbo.wasm32-wasi.wasm'));
    assert.deepEqual([...wasm.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d]);
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  const functions = [
    'metadata', 'metadataSync', 'resize', 'resizeSync', 'crop', 'cropSync',
    'toJpeg', 'toJpegSync', 'toPng', 'toPngSync', 'toWebp', 'toWebpSync',
    'transform', 'transformSync', 'blurhash', 'blurhashSync', 'thumbhash', 'thumbhashSync',
    'thumbhashToRgba', 'thumbhashToRgbaSync', 'thumbhashToDataUrl', 'writeExif', 'writeExifSync',
    'stripExif', 'stripExifSync', 'toTensor', 'toTensorSync', 'imageHash', 'imageHashSync',
    'imageHashDistance', 'imageHashDistanceSync', 'smartCrop', 'smartCropSync',
    'smartCropAnalyze', 'smartCropAnalyzeSync', 'dominantColors', 'dominantColorsSync',
    'thumbnail', 'thumbnailSync', 'thumbnailBuffer', 'thumbnailBufferSync',
    'composite', 'compositeSync', 'version', 'codecBackend',
  ];
  for (const name of functions) assert.equal(typeof api[name], 'function', `missing CJS export ${name}`);
  for (const name of ['metadata', 'metadataSync', 'resizeSync', 'toWebpSync', 'transformSync', 'codecBackend', 'version']) {
    assert.equal(typeof esm[name], 'function', `missing ESM export ${name}`);
  }
  assert.equal(typeof esm.default, 'object');
  assert.equal(api.version(), version);
  assert.equal(esm.version(), version);

  const backend = api.codecBackend();
  assert.ok(backend.backend === 'native' || backend.backend === 'pure-rust');
  if (backend.wasm) {
    assert.equal(backend.backend, 'pure-rust');
    assert.equal(backend.shrinkOnLoad, false);
    assert.equal(backend.webpLossyEncode, false);
    assert.equal(backend.heic, false);
  }
  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.equal(backend.wasm, true, 'OpenHarmony must load the bundled WebAssembly fallback');
  }
  assert.deepEqual(esm.codecBackend(), backend);

  const gradient = gradientPng(64, 48);
  const solid = solidPng(32, 24, [20, 120, 220]);
  const logo = solidPng(8, 8, [255, 0, 0]);

  const info = api.metadataSync(gradient);
  assert.deepEqual([info.width, info.height, info.format, info.channels, info.hasAlpha], [64, 48, 'png', 3, false]);
  assert.ok(info.size > 0);
  const asyncInfo = await api.metadata(gradient);
  assert.deepEqual(
    [asyncInfo.width, asyncInfo.height, asyncInfo.format, asyncInfo.channels],
    [info.width, info.height, info.format, info.channels],
  );
  assert.throws(() => api.metadataSync(Buffer.from('not an image')));
  await assert.rejects(api.metadata(Buffer.from('not an image')));

  const resized = api.resizeSync(gradient, { width: 16 });
  const resizedInfo = api.metadataSync(resized);
  assert.deepEqual([resizedInfo.width, resizedInfo.height], [16, 12]);
  const filled = await api.resize(gradient, { width: 10, height: 10, fit: 'fill' });
  const filledInfo = api.metadataSync(filled);
  assert.deepEqual([filledInfo.width, filledInfo.height], [10, 10]);

  const cropped = api.cropSync(gradient, { x: 2, y: 3, width: 20, height: 10 });
  const croppedInfo = api.metadataSync(cropped);
  assert.deepEqual([croppedInfo.width, croppedInfo.height], [20, 10]);
  const square = await api.crop(gradient, { aspectRatio: '1:1' });
  const squareInfo = api.metadataSync(square);
  assert.equal(squareInfo.width, squareInfo.height);

  const png = api.toPngSync(gradient, { compression: 9 });
  const pngInfo = api.metadataSync(png);
  assert.deepEqual([pngInfo.format, pngInfo.width, pngInfo.height], ['png', 64, 48]);
  const jpegHigh = api.toJpegSync(gradient, { quality: 95 });
  const jpegLow = await api.toJpeg(gradient, { quality: 20 });
  assert.equal(api.metadataSync(jpegHigh).format, 'jpeg');
  assert.equal(api.metadataSync(jpegLow).format, 'jpeg');
  assert.ok(jpegLow.length < jpegHigh.length);
  const webp = api.toWebpSync(gradient, { lossless: true });
  const webpInfo = api.metadataSync(webp);
  assert.deepEqual([webpInfo.format, webpInfo.width, webpInfo.height], ['webp', 64, 48]);
  if (!backend.webpLossyEncode) {
    const q10 = api.toWebpSync(gradient, { quality: 10 });
    const q90 = await api.toWebp(gradient, { quality: 90 });
    assert.equal(q10.length, q90.length);
  }

  const transformed = await api.transform(gradient, {
    crop: { aspectRatio: '1:1' },
    resize: { width: 24 },
    output: { format: 'webp', webp: { lossless: true } },
  });
  const transformedInfo = api.metadataSync(transformed);
  assert.deepEqual([transformedInfo.format, transformedInfo.width, transformedInfo.height], ['webp', 24, 24]);
  const rotated = api.transformSync(gradient, { rotate: 90, grayscale: true, output: { format: 'png' } });
  const rotatedInfo = api.metadataSync(rotated);
  assert.deepEqual([rotatedInfo.format, rotatedInfo.width, rotatedInfo.height], ['png', 48, 64]);

  const thumbnail = api.thumbnailSync(gradient, { width: 32, height: 24, format: 'Png' });
  assert.deepEqual([thumbnail.width, thumbnail.height], [32, 24]);
  assert.match(thumbnail.format, /^png$/i);
  assert.deepEqual([api.metadataSync(thumbnail.data).width, api.metadataSync(thumbnail.data).height], [32, 24]);
  const thumbBuffer = await api.thumbnailBuffer(gradient, { width: 16, format: 'Png' });
  const thumbInfo = api.metadataSync(thumbBuffer);
  assert.deepEqual([thumbInfo.width, thumbInfo.height], [16, 12]);

  const composited = await api.composite(gradient, {
    layers: [{ input: logo, gravity: 'southEast', opacity: 0.8 }],
  });
  const compositedInfo = api.metadataSync(composited);
  assert.deepEqual([compositedInfo.width, compositedInfo.height, compositedInfo.format], [64, 48, 'png']);

  const colors = api.dominantColorsSync(solid, 2);
  assert.ok(colors.colors.length >= 1 && colors.colors.length <= 2);
  assert.deepEqual(colors.primary, colors.colors[0]);
  for (const color of colors.colors) {
    assert.match(color.hex, /^#[0-9a-f]{6}$/i);
    assert.ok([color.r, color.g, color.b].every((value) => Number.isInteger(value) && value >= 0 && value <= 255));
  }
  assert.ok((await api.dominantColors(gradient, 3)).colors.length >= 1);

  const blurhash = api.blurhashSync(gradient);
  assert.equal(typeof blurhash.hash, 'string');
  assert.ok(blurhash.hash.length > 6);
  assert.deepEqual([blurhash.width, blurhash.height], [64, 48]);
  assert.equal((await api.blurhash(gradient)).hash, blurhash.hash);
  const thumbhash = api.thumbhashSync(gradient);
  assert.ok(Buffer.isBuffer(thumbhash.hash) && thumbhash.hash.length > 0);
  assert.deepEqual([thumbhash.width, thumbhash.height], [64, 48]);
  assert.ok(thumbhash.dataUrl.startsWith('data:image/png;base64,'));
  const rgba = api.thumbhashToRgbaSync(thumbhash.hash);
  assert.ok(rgba.width > 0 && rgba.height > 0);
  assert.equal(rgba.rgba.length, rgba.width * rgba.height * 4);
  assert.equal(api.thumbhashToDataUrl(thumbhash.hash), thumbhash.dataUrl);
  assert.ok((await api.thumbhash(gradient)).dataUrl.startsWith('data:image/png;base64,'));

  const tensor = api.toTensorSync(gradient, {
    width: 8, height: 8, layout: 'Chw', dtype: 'Float32', normalization: 'Imagenet',
  });
  assert.deepEqual(tensor.shape, [3, 8, 8]);
  assert.equal(tensor.data.length, 3 * 8 * 8 * 4);
  assert.equal(tensor.toFloat32Array().length, 3 * 8 * 8);
  assert.deepEqual([tensor.width, tensor.height, tensor.channels], [8, 8, 3]);
  const tensorAsync = await api.toTensor(gradient, { width: 4, height: 4, layout: 'Hwc', dtype: 'Uint8' });
  assert.deepEqual(tensorAsync.shape, [4, 4, 3]);
  assert.equal(tensorAsync.toUint8Array().length, 4 * 4 * 3);

  const gradientHash = api.imageHashSync(gradient, { algorithm: 'PHash', size: 'Size8' });
  const solidHash = api.imageHashSync(solid, { algorithm: 'PHash', size: 'Size8' });
  assert.equal(gradientHash.algorithm, 'PHash');
  assert.equal(gradientHash.hashSize, 8);
  assert.equal(typeof gradientHash.hash, 'string');
  assert.equal(api.imageHashDistanceSync(gradientHash.hash, gradientHash.hash), 0);
  assert.ok(api.imageHashDistanceSync(gradientHash.hash, solidHash.hash) > 0);
  assert.equal(await api.imageHashDistance(gradientHash.hash, gradientHash.hash), 0);
  const dhash = await api.imageHash(gradient, { algorithm: 'DHash', size: 'Size8' });
  assert.equal(dhash.algorithm, 'DHash');
  assert.equal(dhash.hashSize, 8);

  const smartCrop = api.smartCropSync(gradient, { aspectRatio: '1:1' });
  const smartInfo = api.metadataSync(smartCrop);
  assert.equal(smartInfo.width, smartInfo.height);
  const analysis = api.smartCropAnalyzeSync(gradient, { aspectRatio: '1:1' });
  assert.ok(analysis.width > 0 && analysis.height > 0 && analysis.score >= 0);

  const withExif = api.writeExifSync(jpegHigh, { artist: 'OpenHarmony', imageDescription: 'imgkit port test' });
  assert.equal(api.metadataSync(withExif).format, 'jpeg');
  const stripped = await api.stripExif(withExif);
  assert.equal(api.metadataSync(stripped).format, 'jpeg');

  const aborter = new AbortController();
  aborter.abort();
  await assert.rejects(
    api.resize(gradient, { width: 8 }, { signal: aborter.signal }),
    (error) => error.name === 'AbortError',
  );
  if (backend.wasm) {
    await assert.rejects(
      api.resize(gradient, { width: 8 }, { timeoutMs: 5000 }),
      /timeoutMs is not supported on the WebAssembly build/,
    );
  } else {
    const timed = await api.resize(gradient, { width: 8 }, { timeoutMs: 30000 });
    assert.equal(api.metadataSync(timed).width, 8);
  }

  assert.equal(esm.metadataSync(png).width, 64);
  const binPath = join(packageRoot, 'dist', 'bin', 'imgkit-build.js');
  assert.ok(existsSync(binPath));
  const help = run(process.execPath, [binPath, '--help'], { cwd: projectDir, capture: true });
  assert.equal(help.code, 0);
  assert.match(help.stdout, /imgkit-build/);

  return {
    result: {
      backend,
      apiVersion: api.version(),
      metadata: [info.width, info.height, info.format],
      resize: [resizedInfo.width, resizedInfo.height],
      fill: [filledInfo.width, filledInfo.height],
      crop: [croppedInfo.width, croppedInfo.height],
      png: [pngInfo.format, pngInfo.width, pngInfo.height],
      jpegQualityHonored: jpegLow.length < jpegHigh.length,
      webp: [webpInfo.format, webpInfo.width, webpInfo.height],
      transform: [transformedInfo.format, transformedInfo.width, transformedInfo.height],
      rotate: [rotatedInfo.format, rotatedInfo.width, rotatedInfo.height],
      thumbnail: [thumbnail.width, thumbnail.height],
      composite: [compositedInfo.width, compositedInfo.height],
      dominantColors: colors.colors.length,
      blurhash: blurhash.hash,
      thumbhashBytes: thumbhash.hash.length,
      tensor: [tensor.shape, tensor.data.length],
      tensorAsync: [tensorAsync.shape, tensorAsync.data.length],
      imageHash: gradientHash.hash,
      imageHashDistance: api.imageHashDistanceSync(gradientHash.hash, solidHash.hash) > 0,
      smartCropSquare: smartInfo.width === smartInfo.height,
      exifRoundtrip: true,
      timeoutBehavior: backend.wasm ? 'rejected' : 'honored',
      esmMatchesCjs: true,
      cliHelp: true,
    },
    assets: [],
  };
}
