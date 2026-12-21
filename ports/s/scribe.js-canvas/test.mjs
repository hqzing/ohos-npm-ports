import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fontBase64 } from './test-font.mjs';

const upstream = '@scribe.js/canvas';
const portPackage = '@ohos-npm-ports/scribe.js-canvas';
const nativeBinary = 'skia.openharmony-arm64.node';
const upstreamPlatforms = [
  '@scribe.js/canvas-linux-x64-gnu',
  '@scribe.js/canvas-darwin-x64',
  '@scribe.js/canvas-win32-x64-msvc',
  '@scribe.js/canvas-win32-arm64-msvc',
  '@scribe.js/canvas-linux-arm-gnueabihf',
  '@scribe.js/canvas-linux-x64-musl',
  '@scribe.js/canvas-linux-arm64-gnu',
  '@scribe.js/canvas-linux-arm64-musl',
  '@scribe.js/canvas-darwin-arm64',
  '@scribe.js/canvas-android-arm64',
  '@scribe.js/canvas-linux-riscv64-gnu',
];

function assertElfAarch64(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    for (const file of [
      'index.js',
      'index.d.ts',
      'geometry.js',
      'js-binding.js',
      'load-image.js',
      'node-canvas.js',
      'node-canvas.d.ts',
      nativeBinary,
      'libgraphite2.so.3',
    ]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.equal(pkg.workspaces, undefined, 'workspace metadata must be removed');
    assert.equal(pkg.devDependencies, undefined, 'development dependencies must be removed');
    assert.ok(pkg.optionalDependencies, 'upstream platform optionalDependencies must be preserved');
    for (const name of upstreamPlatforms) {
      assert.equal(
        pkg.optionalDependencies[name],
        version,
        `optionalDependencies["${name}"] must remain at upstream ${version}`,
      );
    }

    const loader = readFileSync(join(packageRoot, 'js-binding.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes("process.arch === 'arm64'"), 'loader must handle OpenHarmony arm64');
    const localProbe = loader.indexOf(`require('./${nativeBinary}')`);
    const packageFallback = loader.indexOf("require('@scribe.js/canvas-openharmony-arm64')");
    assert.ok(localProbe > 0, 'loader must probe the packaged OpenHarmony binding');
    assert.ok(packageFallback > localProbe, 'packaged OpenHarmony binding must be preferred over package fallback');

    const bindingPath = join(packageRoot, nativeBinary);
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 1024 * 1024, 'OpenHarmony binding is unexpectedly small');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertElfAarch64(bindingPath);
    const graphite = join(packageRoot, 'libgraphite2.so.3');
    const graphiteStat = lstatSync(graphite);
    assert.ok(graphiteStat.isFile() && !graphiteStat.isSymbolicLink(), 'graphite2 runtime must be a regular file');
    assert.ok(graphiteStat.size > 1024, 'graphite2 runtime is unexpectedly small');
    assert.equal(graphiteStat.mode & 0o111, 0, 'graphite2 runtime must not be executable');
    assertElfAarch64(graphite);
  }

  const api = requirePackage(upstream);
  const imported = await importPackage(upstream);
  assert.equal(imported.default ?? imported, api);

  for (const name of ['createCanvas', 'convertSVGTextToPath', 'clearAllCache', 'loadImage']) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  for (const name of [
    'Canvas',
    'Path2D',
    'ImageData',
    'Image',
    'GlobalFonts',
    'DOMPoint',
    'DOMMatrix',
    'DOMRect',
    'GifEncoder',
    'PDFDocument',
    'SVGCanvas',
    'CanvasElement',
    'SvgExportFlag',
    'PathOp',
    'FillType',
    'GifDisposal',
  ]) {
    assert.ok(api[name], `missing export ${name}`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => file.replaceAll('\\', '/'));
    const expected = join(packageRoot, nativeBinary).replaceAll('\\', '/');
    assert.ok(
      loaded.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const canvas = api.createCanvas(48, 36);
  assert.ok(canvas instanceof api.Canvas);
  assert.equal(canvas.width, 48);
  assert.equal(canvas.height, 36);
  const ctx = canvas.getContext('2d');
  assert.ok(ctx);

  ctx.fillStyle = '#336699';
  ctx.fillRect(0, 0, 48, 36);
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(4, 5, 10, 10);
  assert.deepEqual([...ctx.getImageData(5, 6, 1, 1).data], [255, 0, 0, 255]);
  assert.deepEqual([...ctx.getImageData(20, 20, 1, 1).data], [51, 102, 153, 255]);

  const gradient = ctx.createLinearGradient(0, 0, 48, 0);
  gradient.addColorStop(0, '#000000');
  gradient.addColorStop(1, '#ffffff');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 48, 4);
  const gradientLeft = ctx.getImageData(2, 1, 1, 1).data[0];
  const gradientRight = ctx.getImageData(45, 1, 1, 1).data[0];
  assert.ok(gradientLeft < gradientRight, 'linear gradient did not vary across the canvas');

  const imageData = ctx.createImageData(2, 2);
  imageData.data.set([9, 8, 7, 255, 1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255]);
  ctx.putImageData(imageData, 1, 1);
  assert.deepEqual([...ctx.getImageData(1, 1, 1, 1).data], [9, 8, 7, 255]);
  assert.deepEqual([...ctx.getImageData(2, 2, 1, 1).data], [7, 8, 9, 255]);

  const path = new api.Path2D();
  path.rect(0, 0, 10, 10);
  assert.equal(path.toSVGString(), 'M0 0L10 0L10 10L0 10L0 0Z');
  assert.deepEqual(path.getBounds(), [0, 0, 10, 10]);
  const triangle = new api.Path2D('M0 0L10 0L10 10Z');
  triangle.setFillType(api.FillType.EvenOdd);
  assert.equal(triangle.getFillTypeString(), 'evenodd');
  assert.equal(triangle.asWinding().getFillType(), api.FillType.Winding);
  const left = new api.Path2D();
  left.rect(0, 0, 10, 10);
  const right = new api.Path2D();
  right.rect(5, 0, 10, 10);
  const union = left.op(right, api.PathOp.Union);
  assert.ok(union.toSVGString().length > 0);

  const matrix = new api.DOMMatrix().translate(5, 6).scale(2, 3);
  assert.equal(matrix.a, 2);
  assert.equal(matrix.d, 3);
  assert.equal(matrix.e, 5);
  assert.equal(matrix.f, 6);
  const transformed = new api.DOMPoint(1, 2).matrixTransform(new api.DOMMatrix([1, 0, 0, 1, 5, 6]));
  assert.deepEqual([transformed.x, transformed.y], [6, 8]);
  const rect = new api.DOMRect(1, 2, 3, 4);
  assert.deepEqual([rect.left, rect.top, rect.right, rect.bottom], [1, 2, 4, 6]);
  assert.equal(matrix.is2D, true);
  assert.equal(new api.DOMMatrix().isIdentity, true);

  const fontData = gunzipSync(Buffer.from(fontBase64, 'base64'));
  const fontKey = api.GlobalFonts.register(fontData, 'PortTestLato');
  assert.ok(fontKey, 'font registration must return a key');
  assert.equal(api.GlobalFonts.has('PortTestLato'), true);
  const textCanvas = api.createCanvas(96, 40);
  const textCtx = textCanvas.getContext('2d');
  textCtx.font = '24px PortTestLato';
  assert.ok(textCtx.measureText('Hello').width > 0, 'registered font must produce glyph metrics');
  textCtx.fillStyle = '#000000';
  textCtx.fillText('Hello', 2, 30);
  assert.ok(
    textCtx.getImageData(4, 10, 60, 20).data.some((value, index) => index % 4 === 3 && value > 0),
    'text rendering must draw pixels',
  );
  assert.ok(api.GlobalFonts.families.some((entry) => entry.family === 'PortTestLato'));

  const png = canvas.toBuffer('image/png');
  assert.ok(Buffer.isBuffer(png) && png.length > 8);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const encodedPng = await canvas.encode('png');
  assert.equal(encodedPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(canvas.toDataURL('image/png').startsWith('data:image/png;base64,'));
  const pngImage = await api.loadImage(png);
  assert.equal(pngImage.width, 48);
  assert.equal(pngImage.height, 36);
  const pngCanvas = api.createCanvas(48, 36);
  const pngCtx = pngCanvas.getContext('2d');
  pngCtx.drawImage(pngImage, 0, 0);
  assert.deepEqual([...pngCtx.getImageData(5, 6, 1, 1).data], [255, 0, 0, 255]);

  const jpeg = canvas.toBuffer('image/jpeg', { quality: 0.9 });
  assert.ok(Buffer.isBuffer(jpeg) && jpeg.length > 4);
  assert.equal(jpeg.subarray(0, 2).toString('hex'), 'ffd8');
  const jpegImage = await api.loadImage(jpeg);
  assert.equal(jpegImage.width, 48);
  assert.equal(jpegImage.height, 36);

  const webp = await canvas.encode('webp', 90);
  assert.equal(webp.subarray(0, 4).toString(), 'RIFF');
  assert.equal(webp.subarray(8, 12).toString(), 'WEBP');
  const webpImage = await api.loadImage(webp);
  assert.equal(webpImage.width, 48);
  assert.equal(webpImage.height, 36);

  const gifDataUrl =
    'data:image/gif;base64,R0lGODlhAgACAIAAAP8AAAAAACwAAAAAAgACAAACAoRRADs=';
  const gifImage = await api.loadImage(gifDataUrl);
  assert.equal(gifImage.width, 2);
  assert.equal(gifImage.height, 2);
  const gifCanvas = api.createCanvas(2, 2);
  const gifCtx = gifCanvas.getContext('2d');
  gifCtx.drawImage(gifImage, 0, 0);
  assert.deepEqual([...gifCtx.getImageData(0, 0, 1, 1).data], [255, 0, 0, 255]);

  const encoder = new api.GifEncoder(4, 4, { repeat: 0, quality: 10 });
  const redFrame = new Uint8Array(4 * 4 * 4);
  for (let index = 0; index < 16; index += 1) {
    redFrame[index * 4] = 255;
    redFrame[index * 4 + 3] = 255;
  }
  encoder.addFrame(redFrame, 4, 4, { delay: 100 });
  assert.equal(encoder.frameCount, 1);
  const animatedGif = encoder.finish();
  assert.equal(animatedGif.subarray(0, 4).toString(), 'GIF8');
  assert.equal(animatedGif.length > 20, true);
  const singleGif = await canvas.encode('gif');
  assert.equal(singleGif.subarray(0, 4).toString(), 'GIF8');

  const svgImage = await api.loadImage(
    'data:image/svg+xml;base64,' +
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="#00ff00"/></svg>',
      ).toString('base64'),
  );
  assert.equal(svgImage.width, 12);
  assert.equal(svgImage.height, 8);
  const svgRasterCanvas = api.createCanvas(12, 8);
  const svgRasterCtx = svgRasterCanvas.getContext('2d');
  svgRasterCtx.drawImage(svgImage, 0, 0);
  assert.deepEqual([...svgRasterCtx.getImageData(6, 4, 1, 1).data], [0, 255, 0, 255]);

  const svgCanvas = api.createCanvas(20, 10, api.SvgExportFlag.NoPrettyXML);
  assert.ok(svgCanvas instanceof api.SVGCanvas);
  const svgCtx = svgCanvas.getContext('2d');
  svgCtx.fillStyle = '#ff00ff';
  svgCtx.fillRect(0, 0, 20, 10);
  const svgContent = svgCanvas.getContent().toString('utf8');
  assert.match(svgContent, /<svg/);
  assert.match(svgContent, /<rect/);
  assert.match(svgContent, /fuchsia|ff00ff/i);

  const doc = new api.PDFDocument({ title: 'OpenHarmony Canvas Port', author: 'Port Test' });
  const pdfCtx = doc.beginPage(100, 80);
  pdfCtx.fillStyle = '#123456';
  pdfCtx.fillRect(0, 0, 100, 80);
  pdfCtx.strokeStyle = '#ffffff';
  pdfCtx.lineWidth = 2;
  pdfCtx.strokeRect(10, 10, 80, 60);
  doc.endPage();
  const pdf = doc.close();
  assert.ok(Buffer.isBuffer(pdf) && pdf.length > 100);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.includes(Buffer.from('%%EOF')));
  const pdfText = pdf.toString('latin1');
  assert.ok(pdfText.includes('OpenHarmony Canvas Port'));
  assert.ok(pdfText.includes('/Type /Page'));

  const compat = requirePackage(`${upstream}/node-canvas.js`);
  assert.equal(typeof compat.createCanvas, 'function');
  assert.equal(typeof compat.createImageData, 'function');
  assert.equal(typeof compat.registerFont, 'function');
  assert.equal(typeof compat.deregisterAllFonts, 'function');
  assert.equal(compat.Context2d, compat.CanvasRenderingContext2D);
  const compatCanvas = compat.createCanvas(16, 12);
  const compatCtx = compatCanvas.getContext('2d');
  compatCtx.fillStyle = '#112233';
  compatCtx.fillRect(0, 0, 16, 12);
  const compatPng = compatCanvas.toBuffer();
  assert.equal(compatPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const streamPng = await collect(compatCanvas.createPNGStream());
  assert.equal(streamPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const compatJpeg = compatCanvas.toBuffer('image/jpeg', { quality: 0.9 });
  assert.equal(compatJpeg.subarray(0, 2).toString('hex'), 'ffd8');
  assert.equal(typeof compatCanvas.toBuffer('raw').length, 'number');

  api.clearAllCache();
  assert.equal(typeof api.convertSVGTextToPath, 'function');

  return {
    result: {
      api: true,
      pixels: true,
      gradient: true,
      imageData: true,
      path2d: true,
      domGeometry: true,
      text: true,
      png: true,
      jpeg: true,
      webp: true,
      gif: true,
      svg: true,
      pdf: true,
      nodeCanvasCompat: true,
      streams: true,
      openharmonyBinding: process.platform === 'openharmony' && mode === 'overrides',
    },
    assets: [],
  };
}
