import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const upstream = 'heif2jpeg';
const portPackage = '@ohos-npm-ports/heif2jpeg';
const fixture = readFileSync(fileURLToPath(new URL('./fixtures/sample.heic', import.meta.url)));

function jpegDimensions(jpeg) {
  assert.ok(Buffer.isBuffer(jpeg), 'result must be a Buffer');
  assert.equal(jpeg[0], 0xff);
  assert.equal(jpeg[1], 0xd8);
  for (let offset = 2; offset + 9 < jpeg.length;) {
    if (jpeg[offset] !== 0xff) throw new Error(`Invalid JPEG marker at offset ${offset}`);
    while (jpeg[offset] === 0xff) offset++;
    const marker = jpeg[offset++];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = jpeg.readUInt16BE(offset);
    assert.ok(length >= 2, 'invalid JPEG segment length');
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
      return { height: jpeg.readUInt16BE(offset + 3), width: jpeg.readUInt16BE(offset + 5) };
    }
    offset += length;
  }
  throw new Error('JPEG SOF marker not found');
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(resolvePackage(`${upstream}/package.json`), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const { heifToJpeg } = requirePackage(upstream);
  assert.equal(typeof heifToJpeg, 'function');

  const jpeg = await heifToJpeg(fixture);
  const dimensions = jpegDimensions(jpeg);
  assert.deepEqual(dimensions, { height: 960, width: 1440 });
  assert.equal(jpeg.subarray(-2).toString('hex'), 'ffd9');

  const low = await heifToJpeg(fixture, { quality: 10 });
  const high = await heifToJpeg(fixture, { quality: 95 });
  const max = await heifToJpeg(fixture, { quality: 300 });
  assert.ok(low.length > 1000);
  assert.ok(low.length < high.length && high.length < max.length);
  assert.deepEqual(jpegDimensions(low), dimensions);
  assert.deepEqual(jpegDimensions(max), dimensions);

  await assert.rejects(() => heifToJpeg(Buffer.from('not a heif file')));
  await assert.rejects(() => heifToJpeg(Buffer.alloc(0)));

  const [copyFromBuffer, copyFromUint8Array] = await Promise.all([
    heifToJpeg(fixture, { quality: 85 }),
    heifToJpeg(new Uint8Array(fixture), { quality: 85 }),
  ]);
  assert.ok(copyFromBuffer.equals(jpeg), 'explicit quality 85 must match the default');
  assert.ok(copyFromUint8Array.equals(jpeg), 'Uint8Array input must match Buffer input');

  return {
    result: {
      dimensions,
      jpegHeader: true,
      qualityOrdering: true,
      invalidInputRejected: true,
      concurrentConversions: true,
    },
    assets: [],
  };
}
