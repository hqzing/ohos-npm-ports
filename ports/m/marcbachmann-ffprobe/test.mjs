import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

const upstream = '@marcbachmann/ffprobe';
const portPackage = '@ohos-npm-ports/marcbachmann-ffprobe';
const mediaFixture = Buffer.from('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', 'base64');

function padMp4BeforeMoov(mp4, minimumSize) {
  let offset = 0;
  let moovOffset = -1;
  while (offset + 8 <= mp4.length) {
    const size = mp4.readUInt32BE(offset);
    const type = mp4.toString('ascii', offset + 4, offset + 8);
    if (size < 8) break;
    if (type === 'moov') {
      moovOffset = offset;
      break;
    }
    offset += size;
  }
  assert.ok(moovOffset > 0, 'fixture must have a trailing moov atom');
  const freeSize = Math.max(8, (minimumSize - mp4.length + 7) & ~7);
  const free = Buffer.alloc(freeSize);
  free.writeUInt32BE(freeSize, 0);
  free.write('free', 4);
  return Buffer.concat([mp4.subarray(0, moovOffset), free, mp4.subarray(moovOffset)]);
}

function checkVideoResult(result) {
  assert.ok(Array.isArray(result.streams));
  assert.equal(result.streams.length, 2);
  const video = result.streams.find((stream) => stream.codec_type === 'video');
  const audio = result.streams.find((stream) => stream.codec_type === 'audio');
  assert.ok(video, 'video stream missing');
  assert.ok(audio, 'audio stream missing');
  assert.equal(video.codec_name, 'h264');
  assert.equal(video.width, 64);
  assert.equal(video.height, 64);
  assert.equal(audio.codec_name, 'aac');
  assert.equal(result.format.nb_streams, 2);
  assert.equal(result.format.format_name.includes('mp4'), true);
  assert.ok(Array.isArray(result.chapters));
  const duration = Number.parseFloat(result.format.duration);
  assert.ok(duration > 0.5 && duration < 2, `unexpected duration ${duration}`);
  return { videoCodec: video.codec_name, audioCodec: audio.codec_name };
}

export default async function test({ projectDir, mode, version, revision, requirePackage }) {
  const pkgPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (process.platform === 'openharmony' && mode !== 'baseline') {
    const binding = join(projectDir, 'node_modules', ...upstream.split('/'), 'ffprobe.openharmony-arm64.node');
    assert.ok(existsSync(binding), 'OpenHarmony binding is missing from the installed package');
    const header = readFileSync(binding).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const ffprobe = requirePackage(upstream);
  assert.equal(typeof ffprobe, 'function');

  if (process.platform === 'openharmony' && mode !== 'baseline') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/ffprobe.openharmony-arm64.node')),
      `OpenHarmony binding was not loaded: ${JSON.stringify(loaded)}`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'ffprobe-port-'));
  try {
    const mediaPath = join(workDir, 'test.mp4');
    writeFileSync(mediaPath, mediaFixture);

    const fileResult = checkVideoResult(await ffprobe(mediaPath));
    const bufferResult = checkVideoResult(await ffprobe(mediaFixture));
    const uint8Result = checkVideoResult(
      await ffprobe(new Uint8Array(mediaFixture.buffer, mediaFixture.byteOffset, mediaFixture.byteLength)),
    );
    assert.deepEqual(bufferResult.streams, fileResult.streams);
    assert.deepEqual(uint8Result.streams, fileResult.streams);

    const readableResult = checkVideoResult(await ffprobe(Readable.from([mediaFixture], { objectMode: false })));
    assert.deepEqual(readableResult.streams, fileResult.streams);

    const webStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(mediaFixture));
        controller.close();
      },
    });
    const webResult = checkVideoResult(await ffprobe(webStream));
    assert.deepEqual(webResult.streams, fileResult.streams);

    let ticks = 0;
    let active = true;
    const tick = () => {
      if (active) {
        ticks += 1;
        setImmediate(tick);
      }
    };
    setImmediate(tick);
    try {
      await ffprobe(mediaPath);
    } finally {
      active = false;
    }
    assert.ok(ticks > 0, 'ffprobe blocked the event loop');

    assert.throws(() => ffprobe(42), TypeError);
    await assert.rejects(ffprobe(Buffer.alloc(0)), /Invalid data found when processing input/);
    await assert.rejects(ffprobe('/nonexistent/ffprobe-port-missing.mp4'), /No such file or directory/);

    const spillDir = join(workDir, 'spill');
    const padded = padMp4BeforeMoov(mediaFixture, 640 * 1024);
    assert.ok(padded.length > 512 * 1024);
    process.env.FFPROBE_TMPDIR = spillDir;
    rmSync(spillDir, { recursive: true, force: true });
    mkdirSync(spillDir);
    let spillResult;
    try {
      const chunks = [];
      for (let offset = 0; offset < padded.length; offset += 16 * 1024) {
        chunks.push(padded.subarray(offset, offset + 16 * 1024));
      }
      spillResult = await ffprobe(Readable.from(chunks, { objectMode: false }));
    } finally {
      delete process.env.FFPROBE_TMPDIR;
    }
    checkVideoResult(spillResult);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(readdirSync(spillDir), []);

    return {
      result: {
        videoCodec: fileResult.videoCodec,
        audioCodec: fileResult.audioCodec,
        inputModes: ['path', 'buffer', 'uint8array', 'readable', 'web-stream'],
        spillThresholdExceeded: true,
        eventLoopResponsive: true,
        errorHandling: true,
      },
      assets: [],
    };
  } finally {
    delete process.env.FFPROBE_TMPDIR;
    rmSync(workDir, { recursive: true, force: true });
  }
}
