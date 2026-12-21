import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'node-av';
const portPackage = '@ohos-npm-ports/node-av';
const platformPackage = '@ohos-npm-ports/node-av-openharmony-arm64';

function audioFrame({ Frame, Rational, constants }, pts) {
  const frame = new Frame();
  frame.alloc();
  frame.nbSamples = 1024;
  frame.sampleRate = 44100;
  frame.format = constants.AV_SAMPLE_FMT_FLTP;
  frame.channelLayout = constants.AV_CHANNEL_LAYOUT_STEREO;
  frame.pts = pts;
  frame.timeBase = new Rational(1, 44100);
  assert.equal(frame.getBuffer(), 0, 'audio frame buffer allocation');
  const planes = frame.data ?? [];
  assert.ok(planes.length >= 2, 'stereo audio frame should have two planes');
  for (const plane of planes) {
    plane.fill(0);
  }
  return frame;
}

export default async function test({ projectDir, importPackage, requirePackage, resolvePackage, run, mode, version, revision }) {
  const packageRoot = dirname(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const check = readFileSync(join(packageRoot, 'install', 'check.js'), 'utf8');
    assert.match(check, /const packagePrefix = '@seydx\/node-av';/);
    assert.equal(
      pkg.optionalDependencies?.['@seydx/node-av-openharmony-arm64'],
      `npm:${platformPackage}@${version}-${revision}`,
      'OpenHarmony platform package alias',
    );
  }

  const installCheck = run(process.execPath, [join(packageRoot, 'install', 'check.js')], { cwd: packageRoot, capture: true });
  assert.match(`${installCheck.stdout}${installCheck.stderr}`, /Using prebuilt binary from @seydx\/node-av-/);

  const root = await importPackage(upstream);
  const api = await importPackage(`${upstream}/api`);
  const lib = await importPackage(`${upstream}/lib`);
  const constants = await importPackage(`${upstream}/constants`);

  assert.equal(typeof root.Codec, 'function');
  assert.equal(typeof root.Encoder, 'function');
  assert.equal(typeof api.Encoder?.create, 'function');
  assert.equal(typeof lib.FormatContext, 'function');
  assert.equal(typeof constants.AV_PIX_FMT_YUV420P, 'number');

  const info = lib.getFFmpegInfo();
  assert.match(info.version, /^\d+\.\d+\.\d+/);
  for (const library of ['avutil', 'avcodec', 'avformat', 'avfilter', 'avdevice', 'swscale', 'swresample']) {
    assert.match(info.libraries[library], /^\d+\.\d+\.\d+$/, `FFmpeg ${library} version`);
  }

  const h264Decoder = lib.Codec.findDecoderByName('h264');
  assert.ok(h264Decoder, 'h264 decoder must be available');
  assert.equal(h264Decoder.name, 'h264');
  assert.ok(lib.Codec.findEncoderByName('mjpeg'), 'mjpeg encoder must be available');
  assert.ok(lib.Codec.findEncoderByName('aac'), 'aac encoder must be available');
  const codecCount = lib.Codec.getCodecList().length;
  assert.ok(codecCount > 100, `unexpected codec count: ${codecCount}`);

  const h264File = join(packageRoot, 'dist', 'api', 'data', 'test_h264.h264');
  assert.ok(existsSync(h264File), `missing bundled H.264 sample: ${h264File}`);
  const probed = api.probeSync(h264File, { format: 'h264' });
  assert.equal(probed.format, 'h264');
  assert.equal(probed.video?.codec, 'h264');
  assert.equal(probed.video?.width, 320);
  assert.equal(probed.video?.height, 240);
  assert.equal(probed.video?.pixelFormat, 'yuv420p');
  const probedAsync = await api.probe(h264File, { format: 'h264' });
  assert.equal(probedAsync.video?.codec, 'h264');
  assert.equal(probedAsync.video?.width, 320);

  let decodedSampleFrames = 0;
  {
    const input = await api.Demuxer.open(h264File, { format: 'h264' });
    try {
      const video = input.video();
      assert.ok(video, 'H.264 sample has a video stream');
      assert.match(lib.avGetCodecString(video.codecpar), /^avc1\.[0-9a-f]+$/i);
      assert.equal(lib.avGetMediaTypeString(constants.AVMEDIA_TYPE_VIDEO), 'video');
      const decoder = await api.Decoder.create(video);
      try {
        for await (const frame of decoder.frames(input.packets())) {
          if (!frame) break;
          decodedSampleFrames += 1;
          assert.equal(frame.width, 320);
          assert.equal(frame.height, 240);
          frame.free();
        }
      } finally {
        decoder.close();
      }
    } finally {
      await input.close();
    }
  }
  assert.ok(decodedSampleFrames > 0, 'bundled H.264 sample should decode');

  let mutexFrames = 0;
  let encodedPackets = 0;
  const workDir = mkdtempSync(join(tmpdir(), 'node-av-test-'));
  const outputFile = join(workDir, 'roundtrip.mkv');
  try {
    const encoder = await api.Encoder.create('mjpeg', {});
    const output = await api.Muxer.open(outputFile, { format: 'matroska' });
    try {
      const streamIndex = output.addStream(encoder);
      for (let i = 0; i < 5; i += 1) {
        const frame = new lib.Frame();
        frame.alloc();
        frame.width = 160;
        frame.height = 120;
        frame.format = constants.AV_PIX_FMT_YUV420P;
        frame.colorRange = constants.AVCOL_RANGE_JPEG;
        frame.pts = BigInt(i);
        frame.timeBase = new lib.Rational(1, 25);
        frame.getBuffer();
        const planes = frame.data;
        planes[0].fill(64 + i * 16);
        planes[1].fill(128);
        planes[2].fill(128);
        const packets = encoder.encodeAllSync(frame);
        assert.ok(packets.length > 0, `frame ${i} should encode`);
        for (const packet of packets) {
          encodedPackets += 1;
          await output.writePacket(packet, streamIndex);
          packet.free();
        }
        frame.free();
      }
      for (const packet of encoder.encodeAllSync(null)) {
        encodedPackets += 1;
        await output.writePacket(packet, streamIndex);
        packet.free();
      }
      await output.writePacket(null, streamIndex);
    } finally {
      await output.close();
      encoder.close();
    }

    assert.ok(statSync(outputFile).size > 500, 'muxed Matroska file is unexpectedly small');
    const outputProbe = api.probeSync(outputFile);
    assert.match(outputProbe.format, /matroska/);
    assert.equal(outputProbe.video?.codec, 'mjpeg');
    assert.equal(outputProbe.video?.width, 160);
    assert.equal(outputProbe.video?.height, 120);
    assert.equal(outputProbe.video?.pixelFormat, 'yuvj420p');

    const input = await api.Demuxer.open(outputFile);
    try {
      const decoder = await api.Decoder.create(input.video());
      try {
        for await (const frame of decoder.frames(input.packets())) {
          if (!frame) break;
          mutexFrames += 1;
          assert.equal(frame.width, 160);
          assert.equal(frame.height, 120);
          frame.free();
        }
      } finally {
        decoder.close();
      }
    } finally {
      await input.close();
    }
    assert.equal(mutexFrames, 5, 'all encoded frames should decode');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  let audioPackets = 0;
  {
    const encoder = await api.Encoder.create('aac', { bitrate: '128k' });
    try {
      for (let i = 0; i < 3; i += 1) {
        const frame = audioFrame({ Frame: lib.Frame, Rational: lib.Rational, constants }, BigInt(i * 1024));
        for (const packet of encoder.encodeAllSync(frame)) {
          audioPackets += 1;
          packet.free();
        }
        frame.free();
      }
      for (const packet of encoder.encodeAllSync(null)) {
        audioPackets += 1;
        packet.free();
      }
    } finally {
      encoder.close();
    }
  }
  assert.ok(audioPackets > 0, 'AAC encoder should produce packets');

  const result = {
    nativeLoaded: true,
    ffmpegVersion: info.version,
    codecs: codecCount,
    decodedSampleFrames,
    encodedPackets,
    mutexFrames,
    audioPackets,
    openharmonyPlatformPackage: false,
  };

  if (process.platform === 'openharmony') {
    const slotManifestFile = resolvePackage('@seydx/node-av-openharmony-arm64/package.json');
    const slotRootDir = dirname(slotManifestFile);
    const slotPkg = JSON.parse(readFileSync(slotManifestFile, 'utf8'));
    assert.equal(slotPkg.name, platformPackage);
    assert.equal(slotPkg.version, `${version}-${revision}`);
    assert.ok(slotPkg.os?.includes('openharmony'));
    assert.ok(slotPkg.cpu?.includes('arm64'));
    const nativePath = join(slotRootDir, 'node-av.node');
    const stat = lstatSync(nativePath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'native addon must be a regular file');
    const header = readFileSync(nativePath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
    const loaded = requirePackage(nativePath);
    assert.ok(loaded.Codec.findDecoderByName('h264'));
    const sharedObjects = process.report.getReport().sharedObjects;
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/node-av-openharmony-arm64/node-av.node')),
      `OpenHarmony native addon was not loaded: ${sharedObjects.join(', ')}`,
    );
    result.openharmonyPlatformPackage = true;
  }

  return { result, assets: [] };
}
