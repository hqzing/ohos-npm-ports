import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@argos-ci/iris';
const portPackage = '@ohos-npm-ports/argos-ci-iris';
const nativeBinary = 'iris.openharmony-arm64.node';
const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];

function crc32(data) {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    crc ^= data[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, checksum]);
}

function encodePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      const [red, green, blue, alpha] = pixel(x, y);
      raw[offset] = red;
      raw[offset + 1] = green;
      raw[offset + 2] = blue;
      raw[offset + 3] = alpha;
    }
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
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function shiftedPage(insertAt) {
  const line = (seed) => (x, y) => {
    const hash =
      Math.imul(seed + 1, 2654435761) ^
      Math.imul((x / 3) | 0, 40503) ^
      Math.imul(y + 7, 9973);
    return y < 12 && hash % 8 < 3 ? BLACK : WHITE;
  };
  return encodePng(160, 240, (x, y) => {
    if (insertAt !== null && y >= insertAt && y < insertAt + 24) {
      return [200, 40, 40, 255];
    }
    const source = insertAt !== null && y >= insertAt + 24 ? y - 24 : y;
    return line((source / 18) | 0)(x, source % 18);
  });
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal('packageManager' in pkg, false, 'packageManager pin must be removed');
    assert.equal(Object.keys(pkg.scripts ?? {}).length, 0, 'build-only scripts must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 5, 'desktop optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const bindingPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(bindingPath), 'installed package is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const contents = readFileSync(bindingPath);
    const header = contents.subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    assert.ok(contents.includes(Buffer.from('.note.ohos.ident')), 'OpenHarmony binding must be linked for OpenHarmony');
    const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const { diff, fingerprintDiff } = requirePackage(upstream);
  assert.equal(typeof diff, 'function');
  assert.equal(typeof fingerprintDiff, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const expected = join(packageDir, nativeBinary);
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith(nativeBinary));
    assert.ok(loaded.length > 0, 'OpenHarmony loader did not load the packaged binding');
    assert.ok(loaded.includes(expected), `OpenHarmony loader selected ${loaded.join(', ')} instead of ${expected}`);
  }

  const scratch = mkdtempSync(join(tmpdir(), 'argos-ci-iris-port-'));
  try {
    const base = encodePng(8, 4, () => WHITE);
    const head = encodePng(8, 4, (x, y) => (x === 5 && y === 2 ? BLACK : WHITE));
    const options = { tiers: [{ threshold: 0.1 }], exactScore: true, shifts: false };

    const identical = await diff(base, base, options);
    assert.equal(identical.score, 0);
    assert.equal(identical.diffPixels, 0);
    assert.equal(identical.width, 8);
    assert.equal(identical.height, 4);
    assert.equal(identical.mask, undefined);
    assert.equal(identical.fingerprint, undefined);
    assert.equal(identical.shift, undefined);

    const result = await diff(base, head, options);
    assert.equal(result.diffPixels, 1);
    assert.equal(result.score, 1 / 32);
    assert.equal(result.mask.path, undefined);
    assert.ok(Buffer.isBuffer(result.mask.data));
    assert.equal(result.mask.data.length, result.mask.byteLength);
    assert.equal(result.mask.sha256, createHash('sha256').update(result.mask.data).digest('hex'));
    assert.deepEqual(result.mask.bounds, { x: 5, y: 2, width: 1, height: 1 });
    assert.match(result.fingerprint, /^v1:g16:d1:t0\.002,0\.02,0\.08:[0-9a-f]{16}$/);
    assert.equal(await fingerprintDiff(result.mask.data), result.fingerprint);

    const basePath = join(scratch, 'base.png');
    const headPath = join(scratch, 'head.png');
    const maskPath = join(scratch, 'mask.png');
    writeFileSync(basePath, base);
    writeFileSync(headPath, head);

    const fromPaths = await diff(basePath, headPath, options);
    const fromMixed = await diff(basePath, head, options);
    assert.deepEqual(fromPaths, result);
    assert.deepEqual(fromMixed, result);

    const written = await diff(base, head, { ...options, output: maskPath });
    assert.equal(written.mask.path, maskPath);
    assert.equal(written.mask.data, undefined);
    assert.equal(readFileSync(maskPath).length, result.mask.byteLength);
    assert.equal(createHash('sha256').update(readFileSync(maskPath)).digest('hex'), result.mask.sha256);
    assert.equal(written.fingerprint, result.fingerprint);
    assert.equal(await fingerprintDiff(maskPath), result.fingerprint);

    const basePage = shiftedPage(null);
    const headPage = shiftedPage(54);
    const alignedPath = join(scratch, 'aligned.png');
    const shifted = await diff(basePage, headPage, { alignment: true, alignedOutput: alignedPath });
    assert.ok(shifted.shift, 'expected layout shift detection');
    assert.deepEqual(shifted.shift.segments, [
      { x: 0, width: 160, baseY: 54, headY: 78, height: 162, dy: 24, dx: 0 },
    ]);
    assert.deepEqual(shifted.shift.inserted, [{ x: 0, y: 54, width: 160, height: 24 }]);
    assert.deepEqual(shifted.shift.removed, [{ x: 0, y: 216, width: 160, height: 24 }]);
    assert.ok(shifted.shift.shiftedPixels > shifted.diffPixels * 0.6);
    assert.ok(shifted.shift.shiftedPixels < shifted.diffPixels - 24 * 160);
    const alignment = shifted.shift.alignment;
    assert.ok(alignment, 'expected aligned shift output');
    assert.equal(alignment.height, 264);
    assert.deepEqual(alignment.base, [
      { sourceY: 0, y: 0, height: 54 },
      { sourceY: 54, y: 78, height: 186 },
    ]);
    assert.deepEqual(alignment.head, [{ sourceY: 0, y: 0, height: 240 }]);
    assert.equal(alignment.mask.path, alignedPath);
    assert.equal(alignment.mask.data, undefined);
    assert.deepEqual(alignment.mask.bounds, { x: 0, y: 0, width: 0, height: 0 });
    assert.equal(readFileSync(alignedPath).length, alignment.mask.byteLength);
    assert.equal(
      createHash('sha256').update(readFileSync(alignedPath)).digest('hex'),
      alignment.mask.sha256,
    );

    const withoutShifts = await diff(basePage, headPage, { shifts: false });
    assert.equal(withoutShifts.shift, undefined);
    assert.equal(withoutShifts.fingerprint, shifted.fingerprint);

    await assert.rejects(diff(Buffer.from('not an image'), base), /unsupported image format/);
    await assert.rejects(diff(base, head, { maxPixels: 1 }), /exceeds the limit/);
    await assert.rejects(diff(base, head, { tiers: [] }), /invalid options/);
    await assert.rejects(
      diff(base, head, { antialiasing: 'fuzzy' }),
      /unknown antialiasing "fuzzy"/,
    );

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        identicalScore: identical.score,
        diffPixels: result.diffPixels,
        score: result.score,
        maskSha256: result.mask.sha256,
        maskBounds: result.mask.bounds,
        fingerprint: result.fingerprint,
        shiftSegments: shifted.shift.segments,
        shiftInserted: shifted.shift.inserted,
        shiftRemoved: shifted.shift.removed,
        alignmentHeight: alignment.height,
        alignmentBounds: alignment.mask.bounds,
        fingerprintParity: true,
      },
      assets: [],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
