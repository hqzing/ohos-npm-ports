import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const upstream = 'zstd-napi';
const portPackage = '@ohos-npm-ports/zstd-napi';
const minDict = Buffer.from(
  '37a430ec7448b2231310e84930ffffffddd253b6a45292b888f0cf195350c0801049e15a5729a5aaaa0764a05ac6838281c16030180c0683c16030180c0683c16030180c0683c1300cc3300c43310c4331c61863660774e0008303868383838383830386038683038683030606860306b8e473ce39e7ee0100000004000000080000003039653236653637376134383435346334333862333464643533313863383934386536383137353432623364323865353031366536343930376664363832623364363238323661646264643232333164343666356665363863613730623966656535393435386231353432646363343831633233643533396533623832',
  'hex',
);
const minDictId = 598886516;
const minDictFrame = Buffer.from('28b52ffd237448b22300010000', 'hex');
const minEmptyFrame = Buffer.from('28b52ffd2000010000', 'hex');
const minStreamFrame = Buffer.from('28b52ffd0000010000', 'hex');
const abcFrameContent = Buffer.from('abc123abc123abc123abc123abc123');
const abcFrame = Buffer.from('28b52ffd201e650000306162633132330100014b11', 'hex');
const abcDictFrame = Buffer.from('28b52ffd237448b2231e650000306162633132330100014b11', 'hex');
const abcStreamFrame = Buffer.from('28b52ffd0058650000306162633132330100014b11', 'hex');

function makeBinary(length) {
  const output = Buffer.allocUnsafe(length);
  let state = 0x12345678;
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    output[index] = state & 0xff;
  }
  return output;
}

function compressInto(binding, compress) {
  const output = Buffer.alloc(binding.compressBound(abcFrameContent.length));
  const length = compress(output, abcFrameContent);
  return output.subarray(0, length);
}

function decompressInto(binding, expectedLength, decompress) {
  const output = Buffer.alloc(expectedLength);
  const length = decompress(output);
  return output.subarray(0, length);
}

function checkElf(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], file);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

async function compressDecompressStream(zstd, chunks) {
  const output = [];
  const sink = new Writable({
    write(chunk, _encoding, done) {
      output.push(Buffer.from(chunk));
      done();
    },
  });
  await pipeline(
    Readable.from(chunks),
    new zstd.CompressStream(),
    new zstd.DecompressStream(),
    sink,
  );
  return Buffer.concat(output);
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');

  let packagedPrebuilt;
  if (mode === 'overrides') {
    packagedPrebuilt = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'binding.node');
    assert.ok(existsSync(packagedPrebuilt), `missing packaged prebuild: ${packagedPrebuilt}`);
    const stat = lstatSync(packagedPrebuilt);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'packaged prebuild must be a regular file');
    assert.ok(stat.size > 0, 'packaged prebuild is empty');
    assert.equal(stat.mode & 0o111, 0, 'packaged prebuild must not be executable');
    assert.ok(!existsSync(join(packageRoot, 'build', 'Release', 'binding.node')),
      'override package must not contain local build outputs');
    if (process.platform === 'openharmony') {
      checkElf(packagedPrebuilt);
    }
  }

  const zstd = requirePackage(upstream);
  const binding = requirePackage(`${upstream}/binding`);

  for (const name of ['compress', 'decompress', 'Compressor', 'Decompressor', 'CompressStream', 'DecompressStream']) {
    assert.ok(zstd[name], `missing high-level export: ${name}`);
  }
  assert.equal(binding.versionString(), '1.5.7');
  assert.equal(binding.versionNumber(), 10507);
  assert.equal(binding.MAGICNUMBER, 4247762216);
  assert.equal(binding.MAGIC_DICTIONARY, 0xEC30A437);
  assert.equal(binding.defaultCLevel(), 3);
  assert.ok(binding.minCLevel() < 0);
  assert.ok(binding.maxCLevel() > 0);
  for (const name of ['cStreamInSize', 'cStreamOutSize', 'dStreamInSize', 'dStreamOutSize']) {
    assert.ok(binding[name]() > 0, `${name} must be positive`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(loaded.includes(resolve(packagedPrebuilt).replaceAll('\\', '/')),
      `OpenHarmony prebuild was not loaded: ${loaded.join(', ')}`);
  }

  // Low-level exact frames pin the bundled Zstandard 1.5.7 behavior.
  assert.deepEqual(
    compressInto(binding, (dst, src) => new binding.CCtx().compress(dst, src, 3)),
    abcFrame,
  );
  assert.deepEqual(
    compressInto(binding, (dst, src) => new binding.CCtx().compressUsingDict(dst, src, minDict, 3)),
    abcDictFrame,
  );
  const cdict = new binding.CDict(minDict, 3);
  const ddict = new binding.DDict(minDict);
  assert.equal(cdict.getDictID(), minDictId);
  assert.equal(ddict.getDictID(), minDictId);
  assert.equal(binding.getDictIDFromDict(minDict), minDictId);
  assert.equal(binding.getDictIDFromFrame(minDictFrame), minDictId);
  assert.deepEqual(
    compressInto(binding, (dst, src) => new binding.CCtx().compressUsingCDict(dst, src, cdict)),
    abcDictFrame,
  );
  assert.deepEqual(
    decompressInto(binding, abcFrameContent.length, (dst) => new binding.DCtx().decompress(dst, abcFrame)),
    abcFrameContent,
  );
  assert.deepEqual(
    decompressInto(binding, abcFrameContent.length, (dst) => new binding.DCtx().decompressUsingDict(dst, abcDictFrame, minDict)),
    abcFrameContent,
  );
  assert.deepEqual(
    decompressInto(binding, abcFrameContent.length, (dst) => new binding.DCtx().decompressUsingDDict(dst, abcDictFrame, ddict)),
    abcFrameContent,
  );
  assert.equal(new binding.DCtx().decompressUsingDict(Buffer.alloc(0), minDictFrame, minDict), 0);

  // Context parameters, streaming primitives, resets, and pledged sizes.
  const parameterCtx = new binding.CCtx();
  parameterCtx.setParameter(binding.CParameter.contentSizeFlag, 0);
  parameterCtx.setParameter(binding.CParameter.windowLog, 10);
  const emptyOut = Buffer.alloc(binding.compressBound(0));
  const emptyLen = parameterCtx.compress2(emptyOut, Buffer.alloc(0));
  assert.deepEqual(emptyOut.subarray(0, emptyLen), minStreamFrame);
  assert.equal(binding.getFrameContentSize(minEmptyFrame), 0);
  assert.equal(binding.getFrameContentSize(minStreamFrame), null);
  assert.equal(binding.findFrameCompressedSize(minEmptyFrame), minEmptyFrame.length);
  assert.throws(() => binding.getFrameContentSize(minEmptyFrame.subarray(0, 4)), /Could not parse Zstandard header/);

  const streamOut = Buffer.alloc(abcStreamFrame.length);
  const streamCompress = new binding.CCtx();
  let [toFlush, produced, consumed] = streamCompress.compressStream2(streamOut, abcFrameContent, binding.EndDirective.continue);
  assert.equal(toFlush, 0);
  assert.equal(produced, 0);
  assert.equal(consumed, abcFrameContent.length);
  [toFlush, produced, consumed] = streamCompress.compressStream2(streamOut, Buffer.alloc(0), binding.EndDirective.end);
  assert.equal(toFlush, 0);
  assert.equal(produced, streamOut.length);
  assert.equal(consumed, 0);
  assert.deepEqual(streamOut, abcStreamFrame);

  const streamIn = Buffer.alloc(abcFrameContent.length);
  const streamDecompress = new binding.DCtx();
  let [inputHint, dstProduced, srcConsumed] = streamDecompress.decompressStream(streamIn, abcStreamFrame.subarray(0, 12));
  assert.equal(inputHint, abcStreamFrame.length - 12);
  assert.equal(dstProduced, 0);
  assert.equal(srcConsumed, 12);
  [inputHint, dstProduced, srcConsumed] = streamDecompress.decompressStream(streamIn, abcStreamFrame.subarray(srcConsumed));
  assert.equal(inputHint, 0);
  assert.equal(dstProduced, abcFrameContent.length);
  assert.equal(srcConsumed, abcStreamFrame.length - 12);
  assert.deepEqual(streamIn, abcFrameContent);

  const pledged = new binding.CCtx();
  const pledgeSrc = Buffer.from('hello');
  const pledgeOut = Buffer.alloc(binding.compressBound(pledgeSrc.length));
  pledged.setPledgedSrcSize(pledgeSrc.length + 1);
  pledged.compressStream2(pledgeOut, pledgeSrc, binding.EndDirective.continue);
  assert.throws(
    () => pledged.compressStream2(pledgeOut, Buffer.alloc(0), binding.EndDirective.end),
    /Src size is incorrect/,
  );

  const resetCtx = new binding.CCtx();
  const resetOut = Buffer.alloc(binding.compressBound(pledgeSrc.length * 2));
  const [, resetProduced] = resetCtx.compressStream2(resetOut, pledgeSrc, binding.EndDirective.continue);
  assert.equal(resetProduced, 0);
  resetCtx.reset(binding.ResetDirective.sessionAndParameters);
  const [, resetProduced2] = resetCtx.compressStream2(resetOut, pledgeSrc, binding.EndDirective.end);
  assert.deepEqual(zstd.decompress(resetOut.subarray(0, resetProduced2)), pledgeSrc);

  const dictCtx = new binding.CCtx();
  dictCtx.loadDictionary(minDict);
  assert.deepEqual(
    compressInto(binding, (dst, src) => {
      dictCtx.reset(binding.ResetDirective.sessionAndParameters);
      dictCtx.loadDictionary(minDict);
      const length = dictCtx.compress2(dst, src);
      return length;
    }),
    abcDictFrame,
  );

  const decompressParameter = new binding.DCtx();
  decompressParameter.setParameter(binding.DParameter.windowLogMax, 10);
  const { upperBound } = binding.dParamGetBounds(binding.DParameter.windowLogMax);
  assert.throws(
    () => decompressParameter.setParameter(binding.DParameter.windowLogMax, upperBound + 1),
    /Parameter is out of bound/,
  );

  for (const param of Object.values(binding.CParameter).filter((value) => typeof value === 'number')) {
    const bounds = binding.cParamGetBounds(param);
    assert.ok(bounds.lowerBound <= bounds.upperBound);
  }
  for (const param of Object.values(binding.DParameter).filter((value) => typeof value === 'number')) {
    const bounds = binding.dParamGetBounds(param);
    assert.ok(bounds.lowerBound <= bounds.upperBound);
  }

  // High-level API: simple functions, parameters, dictionaries, and frames.
  const input = Buffer.from('abc123abc123abc123abc123abc123');
  assert.deepEqual(zstd.decompress(zstd.compress(input)), input);
  assert.deepEqual(zstd.compress(input), abcFrame);
  const noSize = zstd.compress(input, { contentSizeFlag: false });
  assert.equal(binding.getFrameContentSize(noSize), null);
  assert.deepEqual(new zstd.Decompressor().decompress(noSize), input);
  const multipleFrames = Buffer.concat([
    zstd.compress(Buffer.from('hello'), { contentSizeFlag: false }),
    zstd.compress(Buffer.from(' world'), { contentSizeFlag: false }),
  ]);
  assert.deepEqual(new zstd.Decompressor().decompress(multipleFrames), Buffer.from('hello world'));

  const dictCompressor = new zstd.Compressor();
  dictCompressor.loadDictionary(minDict);
  assert.deepEqual(dictCompressor.compress(input), abcDictFrame);
  const dictDecompressor = new zstd.Decompressor();
  dictDecompressor.loadDictionary(minDict);
  assert.deepEqual(dictDecompressor.decompress(abcDictFrame), input);

  const zeros = Buffer.alloc(256 * 1024);
  const compressedZeros = zstd.compress(zeros, { contentSizeFlag: false });
  assert.ok(compressedZeros.length < 256, 'high-ratio payload was not compressed');
  assert.deepEqual(new zstd.Decompressor().decompress(compressedZeros), zeros);

  const levels = [1, 3, 9, 19];
  const binary = makeBinary(96 * 1024);
  for (const level of levels) {
    const encoded = zstd.compress(binary, { compressionLevel: level });
    assert.ok(encoded.length > 0);
    assert.deepEqual(zstd.decompress(encoded), binary, `round trip failed at level ${level}`);
  }
  assert.deepEqual(zstd.compress(binary, { compressionLevel: undefined }), zstd.compress(binary));

  // Streaming transforms, frame boundaries, flush/endFrame, and truncation.
  const streamPayload = makeBinary(binding.dStreamOutSize() + 1);
  const streamChunks = [
    Buffer.from('stream-prefix-'),
    streamPayload.subarray(0, 32768),
    streamPayload.subarray(32768),
  ];
  const streamed = await compressDecompressStream(zstd, streamChunks);
  assert.deepEqual(streamed, Buffer.concat(streamChunks));

  const compressedChunks = [];
  const compressStream = new zstd.CompressStream();
  compressStream.on('data', (chunk) => compressedChunks.push(Buffer.from(chunk)));
  const compressEnded = new Promise((done, fail) => {
    compressStream.on('end', done);
    compressStream.on('error', fail);
  });
  compressStream.write(Buffer.from('hello'));
  await new Promise((done, fail) => compressStream.flush((error) => (error ? fail(error) : done())));
  await new Promise((done, fail) => compressStream.endFrame((error) => (error ? fail(error) : done())));
  compressStream.end(Buffer.from('world'));
  await compressEnded;
  const framed = Buffer.concat(compressedChunks);
  const firstFrameLength = binding.findFrameCompressedSize(framed);
  assert.ok(firstFrameLength > 0 && firstFrameLength < framed.length);
  assert.deepEqual(zstd.decompress(framed.subarray(0, firstFrameLength)), Buffer.from('hello'));
  const secondFrame = framed.subarray(firstFrameLength);
  assert.equal(binding.findFrameCompressedSize(secondFrame), secondFrame.length);
  assert.deepEqual(zstd.decompress(secondFrame), Buffer.from('world'));

  const truncated = zstd.compress(Buffer.from('truncated payload'));
  const truncatedStream = new zstd.DecompressStream();
  const truncationError = await new Promise((done) => {
    truncatedStream.on('error', done);
    truncatedStream.resume();
    truncatedStream.end(truncated.subarray(0, truncated.length - 1));
  });
  assert.match(truncationError.message, /Stream ended in middle of compressed data frame/);

  // Parameter validation, argument validation, and native error propagation.
  assert.throws(
    () => new zstd.Compressor().updateParameters({ invalidName: 42 }),
    /Invalid parameter name: invalidName/,
  );
  assert.throws(
    () => new zstd.Compressor().updateParameters({ compressionLevel: '3' }),
    /Invalid type for parameter: compressionLevel/,
  );
  assert.throws(
    () => new zstd.Decompressor().updateParameters({ windowLogMax: '3' }),
    /Invalid type for parameter: windowLogMax/,
  );
  assert.throws(() => binding.compressBound(), /Expected 1 arguments, got 0/);
  assert.throws(() => binding.compressBound(-1), /Src size is incorrect/);
  assert.throws(
    () => binding.compress(Buffer.alloc(0), Buffer.alloc(0), 3),
    /Destination buffer is too small/,
  );
  assert.throws(() => new binding.CDict(minDict.subarray(0, 32), 3), /Failed to create CDict/);
  assert.throws(() => new binding.DDict(minDict.subarray(0, 32)), /Failed to create DDict/);
  assert.throws(
    () => new binding.CCtx().compressUsingCDict(Buffer.alloc(0), Buffer.alloc(0), ddict),
    /Native object tag mismatch/,
  );
  assert.throws(
    () => new binding.DCtx().decompressUsingDDict(Buffer.alloc(0), Buffer.alloc(0), cdict),
    /Native object tag mismatch/,
  );
  assert.throws(() => zstd.decompress(Buffer.from('not a zstd frame')), /Could not parse Zstandard header/);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      zstdVersion: binding.versionString(),
      zstdVersionNumber: binding.versionNumber(),
      compressionLevels: levels.length,
      dictionaryId: minDictId,
      exactFrames: 4,
      streamingFrames: 2,
      largePayloadBytes: streamPayload.length,
      errorHandling: true,
    },
    assets: [],
  };
}
