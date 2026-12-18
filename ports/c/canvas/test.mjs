import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const upstream = 'canvas';
const portPackage = '@ohos-npm-ports/canvas';

const collect = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
};

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const canvas = requirePackage('canvas');
  const pkg = JSON.parse(readFileSync(resolvePackage('canvas/package.json'), 'utf8'));
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  if (mode === 'overrides') {
    assert.equal(pkg.name, portPackage);
  } else if (mode === 'baseline') {
    assert.equal(pkg.name, upstream);
  }
  assert.equal(pkg.version, expectedVersion);
  assert.equal(canvas.version, expectedVersion);

  for (const key of ['cairoVersion', 'jpegVersion', 'gifVersion', 'rsvgVersion', 'pangoVersion', 'freetypeVersion']) {
    assert.equal(typeof canvas[key], 'string', `${key} missing`);
    assert.ok(canvas[key].length > 0, `${key} empty`);
  }

  const canvasElement = canvas.createCanvas(40, 30);
  const ctx = canvasElement.getContext('2d');
  ctx.fillStyle = '#336699';
  ctx.fillRect(0, 0, 40, 30);
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(4, 5, 10, 10);
  assert.deepEqual([...ctx.getImageData(5, 6, 1, 1).data], [255, 0, 0, 255]);
  assert.deepEqual([...ctx.getImageData(20, 20, 1, 1).data], [51, 102, 153, 255]);

  const gradient = ctx.createLinearGradient(0, 0, 40, 0);
  gradient.addColorStop(0, '#000000');
  gradient.addColorStop(1, '#ffffff');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 40, 4);
  const gradientLeft = ctx.getImageData(2, 1, 1, 1).data[0];
  const gradientRight = ctx.getImageData(37, 1, 1, 1).data[0];
  assert.ok(gradientLeft < gradientRight, 'linear gradient did not vary across canvas');

  const imageData = ctx.createImageData(2, 2);
  imageData.data.set([9, 8, 7, 255, 1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255]);
  ctx.putImageData(imageData, 1, 1);
  assert.deepEqual([...ctx.getImageData(1, 1, 1, 1).data], [9, 8, 7, 255]);
  assert.deepEqual([...ctx.getImageData(2, 2, 1, 1).data], [7, 8, 9, 255]);

  const png = canvasElement.toBuffer('image/png');
  assert.ok(Buffer.isBuffer(png) && png.length > 8);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const pngUrl = canvasElement.toDataURL('image/png');
  assert.ok(pngUrl.startsWith('data:image/png;base64,'));
  const pngImage = await canvas.loadImage(pngUrl);
  assert.equal(pngImage.width, 40);
  assert.equal(pngImage.height, 30);

  const jpeg = canvasElement.toBuffer('image/jpeg', { quality: 0.9 });
  assert.ok(jpeg.length > 4);
  assert.equal(jpeg.subarray(0, 2).toString('hex'), 'ffd8');
  const jpegImage = await canvas.loadImage(jpeg);
  assert.equal(jpegImage.width, 40);
  assert.equal(jpegImage.height, 30);

  const gifImage = await canvas.loadImage('data:image/gif;base64,R0lGODlhAgACAIAAAP8AAAAAACwAAAAAAgACAAACAoRRADs=');
  assert.equal(gifImage.width, 2);
  assert.equal(gifImage.height, 2);
  const gifCanvas = canvas.createCanvas(2, 2);
  const gifCtx = gifCanvas.getContext('2d');
  gifCtx.drawImage(gifImage, 0, 0);
  assert.deepEqual([...gifCtx.getImageData(0, 0, 1, 1).data], [255, 0, 0, 255]);

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="#00ff00"/></svg>';
  const svgImage = await canvas.loadImage(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  assert.equal(svgImage.width, 12);
  assert.equal(svgImage.height, 8);
  const svgCanvas = canvas.createCanvas(12, 8);
  const svgCtx = svgCanvas.getContext('2d');
  svgCtx.drawImage(svgImage, 0, 0);
  assert.deepEqual([...svgCtx.getImageData(6, 4, 1, 1).data], [0, 255, 0, 255]);

  const pngStreamData = await collect(canvasElement.createPNGStream());
  assert.equal(pngStreamData.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const jpegStreamData = await collect(canvasElement.createJPEGStream());
  assert.equal(jpegStreamData.subarray(0, 2).toString('hex'), 'ffd8');

  const pdfCanvas = canvas.createCanvas(64, 48, 'pdf');
  const pdfCtx = pdfCanvas.getContext('2d');
  pdfCtx.fillStyle = '#123456';
  pdfCtx.fillRect(0, 0, 64, 48);
  const pdf = await collect(pdfCanvas.createPDFStream());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.includes(Buffer.from('%%EOF')));

  const matrix = new canvas.DOMMatrix().translate(5, 6);
  assert.equal(matrix.e, 5);
  assert.equal(matrix.f, 6);

  return {
    result: {
      png: true,
      jpeg: true,
      gif: true,
      svg: true,
      pdf: true,
      gradient: true,
      imageData: true,
      streams: true,
      domMatrix: true,
    },
    assets: [],
  };
}
