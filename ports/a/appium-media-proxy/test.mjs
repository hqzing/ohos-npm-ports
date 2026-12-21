import assert from 'node:assert/strict';
import { get } from 'node:http';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { patchDirectory } = createRequire(import.meta.url)('./patch-glibc.cjs');

const upstream = '@appium/media-proxy';
const portPackage = '@ohos-npm-ports/appium-media-proxy';
const fixturePath = fileURLToPath(new URL('./fixtures/hevc-360x640-30f.h265', import.meta.url));
const FRAMES = 30;
const WIDTH = 360;
const HEIGHT = 640;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function splitNals(stream) {
  const starts = [];
  for (let i = 0; i + 3 <= stream.length;) {
    if (stream[i] === 0 && stream[i + 1] === 0 && stream[i + 2] === 1) {
      const four = i > 0 && stream[i - 1] === 0;
      starts.push({ at: four ? i - 1 : i, length: four ? 4 : 3 });
      i += 3;
    } else {
      i++;
    }
  }
  return starts.map((start, index) => stream.subarray(start.at + start.length, starts[index + 1]?.at ?? stream.length));
}

function readHevcUnits() {
  const nalType = (nal) => (nal[0] >> 1) & 0x3f;
  const isVcl = (type) => type < 32;
  const trailingTypes = new Set([36, 37, 38, 40]);
  const units = [];
  let nals = [];
  let hasVcl = false;
  let key = false;
  const flush = () => {
    if (nals.length > 0) {
      units.push({ nals, isKeyFrame: key, timestamp: (units.length * 400) >>> 0 });
    }
    nals = [];
    hasVcl = false;
    key = false;
  };
  for (const nal of splitNals(readFileSync(fixturePath))) {
    const type = nalType(nal);
    if (hasVcl && (isVcl(type) ? (nal[2] & 0x80) !== 0 : !trailingTypes.has(type))) {
      flush();
    }
    nals.push(nal);
    if (isVcl(type)) {
      hasVcl = true;
      key ||= type >= 16 && type <= 21;
    }
  }
  flush();
  return units;
}

function jpegSize(jpeg) {
  for (let i = 2; i + 9 < jpeg.length;) {
    if (jpeg[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = jpeg[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { width: jpeg.readUInt16BE(i + 7), height: jpeg.readUInt16BE(i + 5) };
    }
    i += 2 + jpeg.readUInt16BE(i + 2);
  }
  throw new Error('JPEG has no SOF marker');
}

function assertAarch64Elf(path) {
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${path} must be a regular file`);
  assert.ok(stat.size > 0, `${path} is empty`);
  assert.equal(stat.mode & 0o111, 0, `${path} must not be executable`);
  const header = readFileSync(path).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, `${path} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${path} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${path} must target AArch64`);
}

async function* paced(units, paceMs = 10) {
  for (const unit of units) {
    yield unit;
    await sleep(paceMs);
  }
}

async function mjpegFrames(api, opts, units) {
  const frames = [];
  for await (const frame of api.transcode(paced(units), { codec: 'mjpeg', ...opts })) {
    frames.push(frame);
  }
  return frames;
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    get(url, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    }).on('error', reject);
  });
}

export default async function test({
  importPackage,
  resolvePackage,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(manifestPath);

  if (mode === 'baseline' && process.platform === 'linux' && process.arch === 'x64') {
    patchDirectory(join(root, 'prebuilds', 'linux-x64'));
  }

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'), 'prebuilds must be published');
    assert.equal(pkg.scripts?.install, 'node scripts/install.mjs');
    assert.equal(pkg.scripts?.prepare, undefined, 'prepare script must not run tsc from the tarball');
    assert.equal(pkg.scripts?.build, undefined, 'build script must not run from the tarball');
    const prebuild = join(root, 'prebuilds', 'openharmony-arm64');
    assert.ok(existsSync(prebuild), 'OpenHarmony prebuild directory is missing');
    for (const name of [
      '@appium+media-proxy.node',
      'libavcodec-appium.so.62',
      'libavutil-appium.so.60',
      'libswscale-appium.so.9',
    ]) {
      assertAarch64Elf(join(prebuild, name));
    }
    for (const name of ['ffmpeg-LICENSE-LGPL-2.1.txt', 'ffmpeg-build-info.txt']) {
      const path = join(prebuild, name);
      const stat = lstatSync(path);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
    }
    assert.match(readFileSync(join(prebuild, 'ffmpeg-LICENSE-LGPL-2.1.txt'), 'utf8'), /GNU LESSER GENERAL PUBLIC LICENSE/);
    assert.match(readFileSync(join(prebuild, 'ffmpeg-build-info.txt'), 'utf8'), /^FFmpeg 8\.1\.3 /);
  }

  const api = await importPackage(upstream);
  for (const name of [
    'listH264Encoders',
    'MediaProxyError',
    'MediaProxyEncoderUnavailableError',
    'MediaProxyOptionError',
    'MediaProxyProtocolError',
    'MediaProxyUnavailableError',
    'Transcoder',
    'createTranscoder',
    'transcode',
    'ApstParser',
    'encodeApstEndOfStream',
    'encodeApstFrame',
    'encodeApstFrameBuffer',
    'formatMjpegPart',
    'mjpegContentType',
    'mjpegPartHeader',
    'serveMjpeg',
  ]) {
    assert.ok(api[name] !== undefined, `missing public export ${name}`);
  }
  assert.equal(api.DEFAULT_FPS, 60);
  assert.equal(api.DEFAULT_BITRATE, 4_000_000);
  assert.equal(api.DEFAULT_QUALITY, 80);
  assert.equal(api.DEFAULT_SCALE, 100);
  assert.equal(api.APST_VERSION, 1);
  assert.equal(api.APST_HEADER_SIZE, 28);
  assert.equal(api.ApstTrack.Jpeg, 0);
  assert.equal(api.ApstTrack.Video, 1);
  assert.equal(api.ApstTrack.Audio, 2);

  const nativeModule = await import(pathToFileURL(join(root, 'lib', 'src', 'native.js')).href);
  const capabilities = nativeModule.loadNative().capabilities();
  assert.deepEqual(capabilities.decoders, ['hevc', 'aac']);
  assert.ok(capabilities.encoders.includes('mjpeg'));
  assert.ok(capabilities.encoders.includes('aac'));
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const arch of ['x64', 'arm64']) {
      assert.doesNotThrow(() => nativeModule.assertSupportedPlatform(platform, arch));
    }
  }
  if (mode === 'overrides') {
    assert.doesNotThrow(() => nativeModule.assertSupportedPlatform('openharmony', 'arm64'));
  }
  assert.throws(
    () => nativeModule.assertSupportedPlatform('freebsd', 'x64'),
    (error) => error instanceof api.MediaProxyUnavailableError && error.platform === 'freebsd' && error.arch === 'x64',
  );

  let calls = 0;
  const fakeNative = { capabilities: () => ({ decoders: [], encoders: [] }) };
  const loader = nativeModule.createNativeLoader(() => {
    if (++calls < 3) {
      throw new Error('dlopen failed: libavcodec not found');
    }
    return fakeNative;
  });
  assert.equal(calls, 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.throws(
      loader,
      (error) => error instanceof api.MediaProxyUnavailableError && /libavcodec not found/.test(error.message),
    );
  }
  assert.equal(loader(), fakeNative);
  assert.equal(loader(), fakeNative);
  assert.equal(calls, 3);

  const h264Encoders = api.listH264Encoders();
  assert.ok(Array.isArray(h264Encoders));
  for (const name of h264Encoders) {
    assert.ok(name.startsWith('h264_') || name === 'libopenh264', `unexpected H.264 encoder: ${name}`);
  }
  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    assert.deepEqual(capabilities.encoders, ['mjpeg', 'aac']);
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    for (const name of [
      '@appium+media-proxy.node',
      'libavcodec-appium.so.62',
      'libavutil-appium.so.60',
      'libswscale-appium.so.9',
    ]) {
      assert.ok(
        shared.some((file) => file.endsWith(`/prebuilds/openharmony-arm64/${name}`)),
        `OpenHarmony runtime did not load ${name}: ${shared.join(', ')}`,
      );
    }
  }

  assert.throws(() => api.createTranscoder({ codec: 'h265' }), api.MediaProxyOptionError);
  assert.throws(() => api.createTranscoder({ codec: 'mjpeg', fps: 0 }), RangeError);
  assert.throws(() => api.createTranscoder({ codec: 'h264', bitrate: 0 }), RangeError);
  assert.throws(() => api.createTranscoder({ codec: 'mjpeg', quality: 101 }), RangeError);
  assert.throws(() => api.createTranscoder({ codec: 'mjpeg', scale: 0 }), RangeError);
  assert.throws(() => api.createTranscoder({ codec: 'mjpeg', crop: { width: 3, height: 4 } }), RangeError);
  assert.throws(() => api.createTranscoder({ codec: 'mjpeg', rotation: 45 }), RangeError);
  assert.throws(
    () => api.createTranscoder({ codec: 'h264', audio: true, audioSpecificConfig: Buffer.alloc(0) }),
    RangeError,
  );
  if (h264Encoders.length === 0) {
    assert.throws(
      () => api.createTranscoder({ codec: 'h264' }),
      (error) => error instanceof api.MediaProxyEncoderUnavailableError
        && /OpenH264/.test(error.message)
        && /MEDIA_PROXY_OPENH264_PATH/.test(error.message),
    );
  }

  const units = readHevcUnits();
  assert.equal(units.length, FRAMES);
  assert.ok(units[0].isKeyFrame);
  assert.ok(units.filter((unit) => unit.isKeyFrame).length >= 2);

  const frames = await mjpegFrames(api, {}, units);
  assert.equal(frames.length, FRAMES);
  frames.forEach((frame, index) => {
    assert.equal(frame.sequence, index);
    assert.ok(Buffer.isBuffer(frame.data));
    assert.deepEqual([...frame.data.subarray(0, 2)], [0xff, 0xd8]);
    assert.deepEqual([...frame.data.subarray(-2)], [0xff, 0xd9]);
    assert.deepEqual(jpegSize(frame.data), { width: WIDTH, height: HEIGHT });
    if (index > 0) {
      assert.ok(frame.timestampMicros > frames[index - 1].timestampMicros);
    }
  });
  assert.equal(frames[0].timestampMicros, 0);
  assert.ok(Math.abs(frames.at(-1).timestampMicros - ((FRAMES - 1) * 1_000_000) / 60) < 2);

  const half = await mjpegFrames(api, { scale: 50 }, units.slice(0, 2));
  assert.deepEqual(jpegSize(half[0].data), { width: 180, height: 320 });
  const fractional = await mjpegFrames(api, { scale: 33.3 }, units.slice(0, 2));
  assert.deepEqual(jpegSize(fractional[0].data), { width: 120, height: 212 });
  const low = await mjpegFrames(api, { quality: 20 }, units.slice(0, 2));
  const high = await mjpegFrames(api, { quality: 95 }, units.slice(0, 2));
  assert.ok(low[0].data.length < high[0].data.length);
  const capped = await mjpegFrames(api, { fps: 30 }, units);
  assert.equal(capped.length, FRAMES / 2);

  for (const [rotation, width, height] of [
    [0, WIDTH, HEIGHT],
    [90, HEIGHT, WIDTH],
    [180, WIDTH, HEIGHT],
    [270, HEIGHT, WIDTH],
  ]) {
    const [frame] = await mjpegFrames(api, { rotation }, units.slice(0, 1));
    assert.deepEqual(jpegSize(frame.data), { width, height });
  }
  const cropCases = [
    [{ crop: { width: 300, height: 600 } }, 300, 600],
    [{ crop: { width: 300, height: 600 }, scale: 50 }, 150, 300],
    [{ crop: { width: 300, height: 600 }, rotation: 90 }, 600, 300],
    [{ crop: { width: 2000, height: 4000 } }, WIDTH, HEIGHT],
  ];
  for (const [opts, width, height] of cropCases) {
    const [frame] = await mjpegFrames(api, opts, units.slice(0, 1));
    assert.deepEqual(jpegSize(frame.data), { width, height });
  }

  const live = api.createTranscoder({ codec: 'mjpeg' });
  const sizes = [];
  const consumer = (async () => {
    for await (const frame of live.units()) {
      const size = jpegSize(frame.data);
      sizes.push(`${size.width}x${size.height}`);
    }
  })();
  for (const [index, unit] of units.entries()) {
    if (index === 15) {
      live.setRotation(90);
    }
    live.push(unit);
    await sleep(10);
  }
  await live.end();
  await consumer;
  assert.equal(sizes.length, FRAMES);
  assert.equal(sizes[0], `${WIDTH}x${HEIGHT}`);
  assert.deepEqual(sizes.filter((size, index) => index > 0 && size !== sizes[index - 1]), [`${HEIGHT}x${WIDTH}`]);

  const ended = api.createTranscoder({ codec: 'mjpeg' });
  for (const unit of units.slice(0, 3)) {
    ended.push(unit);
    await sleep(10);
  }
  await ended.end();
  let endedCount = 0;
  for await (const _ of ended.units()) {
    endedCount++;
  }
  assert.equal(endedCount, 3);

  const closed = api.createTranscoder({ codec: 'mjpeg' });
  closed.push(units[0]);
  await closed.close();
  closed.push(units[1]);
  assert.equal((await closed.units().next()).done, true);

  const garbage = api.createTranscoder({ codec: 'mjpeg' });
  garbage.push({ nals: [Buffer.from([0x26, 0x01, 0xde, 0xad, 0xbe, 0xef])], isKeyFrame: true, timestamp: 0 });
  await garbage.end();
  assert.equal((await garbage.units().next()).done, true);

  const videoUnit = {
    track: 'video',
    data: Buffer.from([0, 0, 0, 1, 0x67, 1, 2]),
    isKeyFrame: true,
    sequence: 5,
    timestampMicros: 123_456_789,
  };
  const jpegUnit = { data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), sequence: 2, timestampMicros: 40 };
  const audioUnit = {
    track: 'audio',
    data: Buffer.from([0xff, 0xf1, 1]),
    isKeyFrame: true,
    sequence: 0,
    timestampMicros: 0,
  };
  const encoded = api.encodeApstFrameBuffer(videoUnit);
  assert.equal(encoded.subarray(0, 4).toString('ascii'), 'APST');
  assert.equal(encoded.readUInt8(4), 1);
  assert.equal(encoded.readUInt8(5), 1);
  assert.equal(encoded.readUInt8(6), 0x02);
  assert.equal(encoded.readBigUInt64BE(8), 5n);
  assert.equal(encoded.readBigUInt64BE(16), 123_456_789n);
  assert.equal(encoded.readUInt32BE(24), videoUnit.data.length);
  assert.deepEqual(encoded.subarray(28), videoUnit.data);
  assert.equal(api.encodeApstFrameBuffer(audioUnit).readUInt8(5), 2);
  const [header, payload] = api.encodeApstFrame(jpegUnit);
  assert.equal(header.length, 28);
  assert.equal(payload, jpegUnit.data);
  const configFrame = api.encodeApstFrameBuffer({ ...videoUnit, isKeyFrame: false, sequence: 0 });
  configFrame.writeUInt8(configFrame.readUInt8(6) | 0x01, 6);
  const wire = Buffer.concat([configFrame, encoded, api.encodeApstFrameBuffer(jpegUnit)]);
  const parser = new api.ApstParser();
  const parsed = [];
  for (let offset = 0; offset < wire.length; offset += 3) {
    parsed.push(...parser.push(wire.subarray(offset, offset + 3)));
  }
  assert.deepEqual(
    parsed.map((frame) => [frame.track, frame.sequence, frame.isConfig, frame.isKeyFrame, frame.data.length]),
    [
      [api.ApstTrack.Video, 0, true, false, videoUnit.data.length],
      [api.ApstTrack.Video, 5, false, true, videoUnit.data.length],
      [api.ApstTrack.Jpeg, 2, false, false, jpegUnit.data.length],
    ],
  );
  assert.deepEqual(parsed[1].data, videoUnit.data);
  assert.equal(parsed[1].timestampMicros, 123_456_789);
  const [eos] = [...new api.ApstParser().push(api.encodeApstEndOfStream(api.ApstTrack.Video, 9, 1))];
  assert.equal(eos.isEndOfStream, true);
  assert.equal(eos.data.length, 0);
  assert.throws(() => [...new api.ApstParser().push(Buffer.alloc(40, 1))], api.MediaProxyProtocolError);
  const implausible = api.encodeApstFrameBuffer(jpegUnit);
  implausible.writeUInt32BE(0xffff_ffff, 24);
  assert.throws(() => [...new api.ApstParser().push(implausible)], api.MediaProxyProtocolError);

  const [partHeader, partBody, partTrailer] = api.formatMjpegPart(jpegUnit, 'b');
  assert.equal(partHeader.toString(), '--b\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\n');
  assert.equal(partBody, jpegUnit.data);
  assert.equal(partTrailer.toString(), '\r\n');
  assert.equal(api.mjpegContentType('b'), 'multipart/x-mixed-replace; boundary=b');
  assert.equal(api.DEFAULT_MJPEG_BOUNDARY, 'appium-mjpeg-frame');
  for (const boundary of ['', 'a\r\nX-Evil: 1', 'has space', 'a;b', 'x'.repeat(71)]) {
    assert.throws(() => api.mjpegContentType(boundary), api.MediaProxyOptionError);
  }

  let sourceOpened = false;
  const throwingSource = {
    [Symbol.asyncIterator]: () => {
      sourceOpened = true;
      throw new Error('should not open');
    },
  };
  await assert.rejects(api.serveMjpeg(throwingSource, { boundary: 'bad boundary' }), api.MediaProxyOptionError);
  assert.equal(sourceOpened, false);

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const streamed = await api.serveMjpeg((async function* frames() {
    await gate;
    for (let index = 0; index < 3; index++) {
      yield { data: jpegUnit.data, sequence: index, timestampMicros: index * 1000 };
      await sleep(10);
    }
  })(), { boundary: 'xyz' });
  try {
    const body = await new Promise((resolve, reject) => {
      get(streamed.url, (response) => {
        assert.equal(response.headers['content-type'], 'multipart/x-mixed-replace; boundary=xyz');
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve(Buffer.concat(chunks)));
        release();
      }).on('error', reject);
    });
    await streamed.done;
    const parts = body.toString('latin1').split('--xyz').filter((part) => part.includes('image/jpeg'));
    assert.ok(parts.length >= 1);
    assert.ok(parts.every((part) => part.includes('Content-Length: 4')));
    const gone = await httpGet(streamed.url);
    assert.equal(gone.status, 410);
  } finally {
    await streamed.close();
  }

  return {
    result: {
      exports: true,
      platformCheck: true,
      loaderRetry: true,
      optionValidation: true,
      h264Encoders: h264Encoders.length,
      capabilities,
      frames: frames.length,
      dimensions: `${WIDTH}x${HEIGHT}`,
      scaling: true,
      quality: true,
      fpsLimit: capped.length,
      rotation: true,
      crop: true,
      liveRotation: true,
      lifecycle: true,
      garbageInput: true,
      apst: true,
      mjpegMultipart: true,
      mjpegHttp: true,
    },
    assets: [],
  };
}
