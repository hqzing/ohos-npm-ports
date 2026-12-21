import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';

const upstream = 'yencode';
const portPackage = '@ohos-npm-ports/yencode';
const addonRelative = 'build/Release/yencode.node';

function referenceEncode(src, lineSize = 128, columnOffset = 0) {
  const result = [];
  let col = columnOffset;
  for (let i = 0; i < src.length; i += 1) {
    let c = (src[i] + 42) & 0xff;
    const ch = String.fromCharCode(c);
    let escape = false;
    switch (ch) {
      case '.':
        if (col > 0) break;
        escape = true;
        break;
      case '\t':
      case ' ':
        if (col > 0 && col < lineSize - 1) break;
        escape = true;
        break;
      case '\0':
      case '\r':
      case '\n':
      case '=':
        escape = true;
        break;
      default:
        break;
    }
    if (escape) {
      result.push('='.charCodeAt(0));
      c += 64;
      col += 1;
    }
    result.push(c);
    col += 1;
    if (col >= lineSize) {
      result.push('\r'.charCodeAt(0), '\n'.charCodeAt(0));
      col = 0;
    }
  }
  if (result[result.length - 2] === 13 && result[result.length - 1] === 10) {
    result.pop();
    result.pop();
  }
  if (result[result.length - 1] === '\t'.charCodeAt(0) || result[result.length - 1] === ' '.charCodeAt(0)) {
    const c = result.pop();
    result.push('='.charCodeAt(0), (c + 64) & 0xff);
  }
  return Buffer.from(result);
}

function referenceCrc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (~crc) >>> 0;
}

function hexCrc(buffer) {
  return buffer.readUInt32BE(0).toString(16).padStart(8, '0');
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');

  const addonPath = join(packageRoot, 'build', 'Release', 'yencode.node');
  assert.ok(existsSync(addonPath), `installed package is missing ${addonRelative}`);
  assert.ok(lstatSync(addonPath).isFile(), 'installed native addon must be a regular file');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node install.js');
    assert.equal(pkg.gypfile, true);
    for (const hook of ['preinstall', 'postinstall', 'prepare']) {
      assert.equal(pkg.scripts?.[hook], undefined, `unexpected ${hook} script in port package`);
    }
    for (const file of ['index.js', 'install.js', 'binding.gyp', 'src', 'crcutil-1.0', addonRelative]) {
      assert.ok(Array.isArray(pkg.files) && pkg.files.includes(file), `port manifest must publish ${file}`);
    }
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const stat = lstatSync(addonPath);
    assert.ok(!stat.isSymbolicLink(), 'OpenHarmony addon must not be a symbolic link');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    const header = readFileSync(addonPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
  }

  const y = requirePackage(upstream);
  const native = requirePackage(addonPath);
  for (const name of ['encodeTo', 'decodeTo', 'encodeIncr', 'decodeIncr', 'crc32', 'crc32_combine']) {
    assert.equal(typeof native[name], 'function', `missing native export ${name}`);
    assert.match(Function.prototype.toString.call(native[name]), /\[native code\]/, `${name} must be native`);
  }
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(loaded.includes(addonPath.replaceAll('\\', '/')), `OpenHarmony loader did not select packaged addon: ${loaded.join(', ')}`);
  }

  const allBytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const text = Buffer.from('OpenHarmony yEncode SIMD payload with = . and tabs\t.\r\n'.repeat(24));
  const cases = [
    { data: allBytes, lineSize: 128, col: 0 },
    { data: allBytes, lineSize: 37, col: 11 },
    { data: text, lineSize: 64, col: 17 },
    { data: Buffer.from([0, 1, 2, 3, 224, 4]), lineSize: 1, col: 0 },
    { data: Buffer.alloc(0), lineSize: 128, col: 0 },
  ];
  for (const { data, lineSize, col } of cases) {
    const expected = referenceEncode(data, lineSize, col);
    const encoded = y.encode(data, lineSize, col);
    assert.deepEqual(encoded, expected, `raw encoding mismatch for lineSize=${lineSize} col=${col}`);
    assert.deepEqual(y.decode(encoded), data);

    const output = Buffer.alloc(y.maxSize(data.length, lineSize));
    const written = y.encodeTo(data, output, lineSize, col);
    assert.deepEqual(output.subarray(0, written), expected);
    assert.equal(written, native.encodeTo(data, Buffer.alloc(output.length), lineSize, col));

    const inPlace = Buffer.from(encoded);
    const decodedLength = y.decodeTo(inPlace, inPlace, false);
    assert.deepEqual(inPlace.subarray(0, decodedLength), data);
  }
  assert.ok(y.minSize(5) < y.maxSize(5));
  assert.equal(y.maxSize(0), 0);
  assert.equal(y.minSize(0), 0);

  const chunkPayload = Buffer.from('Incremental OpenHarmony yEnc decoding across chunk boundaries. '.repeat(20));
  const chunkEncoded = y.encode(chunkPayload, 64);
  const wire = Buffer.concat([chunkEncoded, Buffer.from(`\r\n=yend size=${chunkPayload.length}`)]);
  for (const chunkSize of [1, 7, 23]) {
    const parts = [];
    let state = null;
    let ended = false;
    for (let offset = 0; offset < wire.length; offset += chunkSize) {
      const result = y.decodeChunk(wire.subarray(offset, offset + chunkSize), state);
      state = result.state;
      if (result.written > 0) {
        parts.push(Buffer.from(result.output.subarray(0, result.written)));
      }
      ended = Boolean(result.ended);
      if (ended) break;
    }
    assert.ok(ended, 'decodeChunk did not detect the yEnc end marker');
    assert.equal(state, '\r\n=y');
    assert.deepEqual(Buffer.concat(parts), chunkPayload);
  }
  const outBuffer = Buffer.alloc(wire.length);
  let outOffset = 0;
  let state = null;
  for (let offset = 0; offset < wire.length; offset += 5) {
    const result = y.decodeChunk(wire.subarray(offset, offset + 5), outBuffer.subarray(outOffset), state);
    state = result.state;
    outOffset += result.written;
    if (result.ended) break;
  }
  assert.deepEqual(outBuffer.subarray(0, outOffset), chunkPayload);

  assert.equal(
    y.post('bytes.bin', [0, 1, 2, 3, 4]).toString(),
    '=ybegin line=128 size=5 name=bytes.bin\r\n*+,-.\r\n=yend size=5 crc32=515ad3cc',
  );
  const post = y.from_post(Buffer.concat([y.post('file.dat', text, 32), Buffer.from('\r\n')]));
  assert.equal(post.props.begin.name, 'file.dat');
  assert.equal(post.props.begin.line, '32');
  assert.equal(post.props.end.size, String(text.length));
  assert.deepEqual(post.data, text);
  assert.equal(post.crc32.toString('hex'), hexCrc(y.crc32(text)));
  assert.equal(post.warnings, undefined);

  const multi = y.multi_post('bytes.bin', 5, 2);
  assert.equal(
    multi.encode([0, 1, 2, 3]).toString(),
    '=ybegin part=1 total=2 line=128 size=5 name=bytes.bin\r\n=ypart begin=1 end=4\r\n*+,-\r\n=yend size=4 part=1 pcrc32=8bb98613',
  );
  assert.equal(
    multi.encode([4]).toString(),
    '=ybegin part=2 total=2 line=128 size=5 name=bytes.bin\r\n=ypart begin=5 end=5\r\n=n\r\n=yend size=1 part=2 pcrc32=d56f2b94 crc32=515ad3cc',
  );
  assert.equal(multi.crc.toString('hex'), '515ad3cc');
  assert.throws(() => multi.encode([5]), /Exceeded number of specified yEnc parts/);

  const malformed = y.from_post(Buffer.from([
    'ignored data',
    '=ybegin part=5a some_prop=hello line=0 size=0 name=name with space and = chars',
    '.... data',
    '=yend size=2 pcrc32=invalid pcrc32=invalid invalid_prop',
  ].join('\r\n')));
  const warningCodes = new Set((malformed.warnings ?? []).map((warning) => warning.code));
  for (const code of [
    'ignored_line_data',
    'duplicate_property',
    'missing_yend_newline',
    'invalid_prop_part',
    'zero_prop_line',
    'invalid_prop_pcrc32',
    'size_mismatch',
  ]) {
    assert.ok(warningCodes.has(code), `missing expected warning code ${code}`);
  }
  assert.equal(y.from_post(Buffer.from('invalid post')).code, 'no_start_found');
  assert.equal(y.from_post(Buffer.from('=ybegin abc=def')).code, 'no_end_found');

  const crcVectors = [
    ['', '00000000'],
    ['123456789', 'cbf43926'],
    ['hello', '3610a686'],
    ['OpenHarmony yencode CRC32', hexCrc(y.crc32(Buffer.from('OpenHarmony yencode CRC32')))],
  ];
  for (const [input, expected] of crcVectors) {
    assert.equal(hexCrc(y.crc32(Buffer.from(input))), expected);
  }
  for (const data of [Buffer.alloc(0), Buffer.from('a'), allBytes, text]) {
    assert.equal(hexCrc(y.crc32(data)), referenceCrc32(data).toString(16).padStart(8, '0'));
  }
  const left = Buffer.from('first half of the yencode payload');
  const right = Buffer.from(' second half of the payload');
  assert.equal(
    hexCrc(y.crc32(right, y.crc32(left))),
    hexCrc(y.crc32(Buffer.concat([left, right]))),
  );
  assert.equal(
    hexCrc(y.crc32_combine(y.crc32(left), y.crc32(right), right.length)),
    hexCrc(y.crc32(Buffer.concat([left, right]))),
  );
  assert.equal(hexCrc(y.crc32_zeroes(4)), hexCrc(y.crc32(Buffer.alloc(4))));
  assert.equal(hexCrc(y.crc32_zeroes(-4, y.crc32_zeroes(4))), '00000000');
  assert.equal(hexCrc(y.crc32_multiply(Buffer.from([1, 2, 3, 4]), Buffer.from([5, 6, 7, 8]))), '81e243a3');
  assert.equal(hexCrc(y.crc32_shift(0)), '80000000');
  assert.equal(hexCrc(y.crc32_shift(-1)), 'db710641');

  assert.throws(() => y.encode('not a buffer'), /You must supply a Buffer/);
  assert.throws(() => y.decode(), /You must supply a Buffer/);
  assert.throws(() => y.encode(Buffer.from('x'), -1), /Line size must be at least 1 byte/);
  assert.throws(() => y.encode(Buffer.from('x'), 8, 9), /Column offset cannot exceed/);
  assert.throws(() => y.encodeTo(Buffer.from('x'), Buffer.alloc(1)), /Destination buffer does not have enough space/);
  assert.throws(() => y.crc32('not a buffer'), /You must supply a Buffer/);
  assert.throws(() => y.crc32(Buffer.from('x'), Buffer.alloc(3)), /Second argument must be a 4 byte buffer/);
  assert.throws(() => y.crc32_combine(y.crc32(Buffer.from('a'))), /At least 3 arguments required/);
  assert.throws(() => y.maxSize(5, 128, 2), /escape ratio must be between 0 and 1/);

  const workerResult = await new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort } = require('node:worker_threads');
      const y = require(${JSON.stringify(packageRoot)});
      const data = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
      parentPort.postMessage({
        crc: y.crc32(data).toString('hex'),
        roundTrip: y.decode(y.encode(data, 48, 3)).equals(data),
      });
    `, { eval: true });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`worker exited with code ${code}`));
    });
  });
  assert.equal(workerResult.crc, referenceCrc32(allBytes).toString(16).padStart(8, '0'));
  assert.equal(workerResult.roundTrip, true);
  assert.ok(projectDir.length > 0);

  return {
    result: {
      manifest: true,
      nativeAddon: true,
      referenceEncoding: true,
      incrementalDecoding: true,
      posts: true,
      crc32: true,
      workerThreads: true,
      errorHandling: true,
      openHarmonyElf: process.platform === 'openharmony' && mode === 'overrides',
    },
    assets: [],
  };
}
