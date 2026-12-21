import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const upstream = 'decibri';
const portPackage = '@ohos-npm-ports/decibri';
const goldenWav = fileURLToPath(new URL('./fixtures/vad-golden-tts-speech-16k.wav', import.meta.url));
const speechFlac = fileURLToPath(new URL('./fixtures/libflac-speech-clip-16k.flac', import.meta.url));

function assertThrows(fn, errorType, messagePart) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof errorType, `expected ${errorType.name}, got ${error.constructor.name}: ${error.message}`);
    assert.ok(error.message.includes(messagePart), `expected message containing ${JSON.stringify(messagePart)}, got ${JSON.stringify(error.message)}`);
    return error;
  }
  throw new Error(`expected ${errorType.name} containing ${JSON.stringify(messagePart)}`);
}

async function assertRejects(fn, errorType, messagePart) {
  try {
    await fn();
  } catch (error) {
    assert.ok(error instanceof errorType, `expected rejection ${errorType.name}, got ${error.constructor.name}: ${error.message}`);
    assert.ok(error.message.includes(messagePart), `expected rejection containing ${JSON.stringify(messagePart)}, got ${JSON.stringify(error.message)}`);
    return error;
  }
  throw new Error(`expected rejection ${errorType.name} containing ${JSON.stringify(messagePart)}`);
}

function sineSamples(rate, seconds, amplitude = 0.5) {
  const count = Math.floor(rate * seconds);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    samples[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / rate);
  }
  return samples;
}

function writeWav(filePath, samples, rate) {
  const payload = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
    payload.writeInt16LE(value, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + payload.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(payload.length, 40);
  writeFileSync(filePath, Buffer.concat([header, payload]));
  return payload;
}

async function readAll(file) {
  const chunks = [];
  for await (const chunk of file) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} is not 64-bit`);
  assert.equal(header[5], 1, `${file} is not little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} is not AArch64`);
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision, projectDir }) {
  const packageRoot = dirname(dirname(resolvePackage('decibri')));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const decibri = requirePackage('decibri');
  const { Microphone, Speaker, File, AudioWriter, inputDevices, outputDevices, version: packageVersion, DecibriError, DeviceError, OrtError } = decibri;

  const info = packageVersion();
  assert.equal(info.binding, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.match(info.decibri, /^\d+\.\d+\.\d+/);
  assert.match(info.audioBackend, /^cpal \d/);
  assert.deepEqual(Microphone.version(), info);
  assert.deepEqual(Speaker.version(), info);
  assert.ok(Array.isArray(Microphone.devices()));
  assert.ok(Array.isArray(Speaker.devices()));
  assert.deepEqual(inputDevices(), Microphone.devices());
  assert.deepEqual(outputDevices(), Speaker.devices());

  assertThrows(() => new Microphone({ sampleRate: 999 }), RangeError, 'sample rate must be between 1000 and 384000');
  assertThrows(() => new Microphone({ channels: 0 }), RangeError, 'channels must be at least 1');
  assertThrows(() => new Microphone({ framesPerBuffer: 63 }), RangeError, 'frames per buffer must be between 64 and 65536');
  assertThrows(() => new Microphone({ dtype: 'wav' }), TypeError, "dtype must be 'int16' or 'float32'");
  assertThrows(() => new Speaker({ sampleRate: 384001 }), RangeError, 'sample rate must be between 1000 and 384000');
  assertThrows(() => new Speaker({ channels: 0 }), RangeError, 'channels must be at least 1');
  assertThrows(() => new Microphone({ device: 99999 }), RangeError, 'device index out of range');
  const missingMic = assertThrows(() => new Microphone({ device: '__nonexistent__' }), DeviceError, 'No microphone found matching "__nonexistent__"');
  assert.equal(missingMic.code, 'MICROPHONE_NOT_FOUND');
  const missingSpk = assertThrows(() => new Speaker({ device: '__nonexistent__' }), DeviceError, 'No speaker found matching "__nonexistent__"');
  assert.equal(missingSpk.code, 'SPEAKER_NOT_FOUND');
  assertThrows(() => new Microphone({ vad: true }), TypeError, 'vad: true is no longer supported');
  assertThrows(() => new Microphone({ vad: 'loud' }), TypeError, 'Invalid vad value');
  const missingModel = assertThrows(
    () => new Microphone({ vad: { model: 'silero' }, modelPath: '/nonexistent/decibri-model.onnx' }),
    OrtError,
    'Silero VAD model not found',
  );
  assert.equal(missingModel.code, 'VAD_MODEL_LOAD_FAILED');

  if (mode !== 'baseline') {
    assert.ok(pkg.os.includes('openharmony'), 'main package must declare OpenHarmony in os');
    for (const file of ['decibri.openharmony-arm64.node', 'libonnxruntime.so', 'libonnxruntime_providers_shared.so', 'THIRD-PARTY-NOTICES.md']) {
      assert.ok(pkg.files.includes(file), `${file} must be published`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    assertAarch64Elf(join(packageRoot, 'decibri.openharmony-arm64.node'));
    assertAarch64Elf(join(packageRoot, 'libonnxruntime.so'));
    assertAarch64Elf(join(packageRoot, 'libonnxruntime_providers_shared.so'));
    const addonBytes = readFileSync(join(packageRoot, 'decibri.openharmony-arm64.node'));
    assert.ok(addonBytes.includes(Buffer.from('napi_register_module_v1')));
    assert.ok(!addonBytes.includes(Buffer.from('libasound.so')));
    const ortBytes = readFileSync(join(packageRoot, 'libonnxruntime.so'));
    assert.ok(ortBytes.includes(Buffer.from('OrtGetApiBase')));
    if (process.platform === 'openharmony') {
      const native = requirePackage(join(packageRoot, 'decibri.openharmony-arm64.node'));
      assert.equal(typeof native.DecibriBridge, 'function');
      assert.equal(typeof native.DecibriOutputBridge, 'function');
      assert.equal(typeof native.FileHandle, 'function');
    }
  }

  const tmp = mkdtempSync(join(tmpdir(), 'decibri-port-test-'));
  let result;
  try {
    const wavPath = join(tmp, 'tone.wav');
    const samples = sineSamples(16000, 0.25);
    const originalPcm = writeWav(wavPath, samples, 16000);
    const passthrough = await readAll(new File(wavPath));
    assert.equal(passthrough.length, originalPcm.length);
    assert.ok(passthrough.equals(originalPcm), 'no-conditioning File output must match source PCM');

    const resampled = await readAll(File.buffer(sineSamples(48000, 0.25), { inputRate: 48000, sampleRate: 16000 }));
    const resampledSamples = resampled.length / 2;
    assert.ok(resampledSamples >= 4000 && resampledSamples <= 4512, `unexpected resampled sample count ${resampledSamples}`);
    const float32 = await readAll(new File(wavPath, { dtype: 'float32' }));
    assert.equal(float32.length, samples.length * 4);

    const offset = new Float32Array(8000).fill(0.25);
    const conditioned = await readAll(File.buffer(offset, { inputRate: 16000, dcRemoval: true }));
    let meanSum = 0;
    for (let i = 0; i < conditioned.length; i += 2) meanSum += conditioned.readInt16LE(i);
    const conditionedMean = meanSum / (conditioned.length / 2) / 32768;
    assert.ok(Math.abs(conditionedMean) < 0.05, `dcRemoval did not converge (mean ${conditionedMean})`);

    assertThrows(() => File.buffer(Buffer.from([0, 0, 0, 0]), { inputRate: 16000 }), TypeError, 'not a Buffer of bytes');
    assertThrows(() => File.buffer([0, 0.1], { inputRate: 16000 }), TypeError, 'requires a Float32Array');
    assertThrows(() => File.buffer(new Float32Array(16), {}), TypeError, 'inputRate is required');
    assertThrows(() => new File(42), TypeError, 'path must be a string');

    const flacOut = await readAll(new File(speechFlac));
    assert.ok(flacOut.length > 0, 'FLAC fixture must decode');

    const saveWav = join(tmp, 'saved.wav');
    const saveReport = await File.buffer(samples, { inputRate: 16000 }).save(saveWav);
    assert.equal(saveReport.clippedSamples, 0);
    assert.equal(saveReport.nonFiniteSamples, 0);
    assert.equal(readFileSync(saveWav).subarray(0, 4).toString('latin1'), 'RIFF');
    const savedPcm = await readAll(new File(saveWav));
    assert.equal(savedPcm.length, originalPcm.length);
    const saveFlac = join(tmp, 'saved.flac');
    await File.buffer(samples, { inputRate: 16000 }).save(saveFlac, { compression: 5 });
    const savedFlacBytes = readFileSync(saveFlac);
    assert.equal(savedFlacBytes.subarray(0, 4).toString('latin1'), 'fLaC');
    const savedFlacPcm = await readAll(new File(saveFlac));
    assert.equal(savedFlacPcm.length, originalPcm.length);

    const pipedWav = join(tmp, 'piped.wav');
    const writer = new AudioWriter(pipedWav, { sampleRate: 16000 });
    await pipeline(File.buffer(samples, { inputRate: 16000 }), writer);
    assert.ok(writer.report !== null);
    assert.ok(readFileSync(pipedWav).equals(readFileSync(saveWav)), 'AudioWriter output must match save()');

    const loud = sineSamples(16000, 0.5);
    const speech = new Float32Array(loud.length + 9600);
    speech.set(loud, 0);
    const vadFile = File.buffer(speech, { inputRate: 16000, vad: 'energy' });
    const events = [];
    vadFile.on('speech', () => events.push('speech'));
    vadFile.on('silence', () => events.push('silence'));
    let sawScore = 0;
    for await (const chunk of vadFile) sawScore = Math.max(sawScore, vadFile.vadScore);
    assert.deepEqual(events, ['speech', 'silence']);
    assert.ok(sawScore > 0.01, `energy vadScore too low: ${sawScore}`);

    await assertRejects(() => File.buffer(speech, { inputRate: 16000 }).analyze(), RangeError, 'analysis requires VAD');
    await assertRejects(() => File.buffer(speech, { inputRate: 16000, vad: 'energy' }).analyze(), RangeError, "analyze() requires vad: 'silero'");

    assert.ok(existsSync(goldenWav), 'golden speech fixture is required');
    const report = await (await File.open(goldenWav, { vad: 'silero' })).analyze();
    assert.ok(report.scores.length > 0, 'Silero analysis returned no score windows');
    assert.ok(report.segments.length > 0, 'Silero analysis returned no speech segments');
    let maxScore = 0;
    let tiled = true;
    for (let i = 0; i < report.scores.length; i += 1) {
      const window = report.scores[i];
      if (Math.abs(window.start - (i * 512) / 16000) > 1e-9) tiled = false;
      if (window.isSpeech !== window.vadScore >= 0.5) tiled = false;
      maxScore = Math.max(maxScore, window.vadScore);
    }
    assert.ok(tiled, 'Silero analysis windows must tile file time consistently');
    assert.ok(maxScore >= 0.5, `golden speech did not cross the Silero threshold (max ${maxScore})`);
    const analysed = await (await File.open(goldenWav, { vad: 'silero' })).analyse();
    assert.deepEqual(analysed, report);

    const denoised = await readAll(new File(wavPath, { denoise: 'fastenhancer-t' }));
    assert.ok(denoised.length > 0, 'denoise path returned no audio');

    result = {
      exported: true,
      validation: true,
      versionInfo: { decibri: info.decibri, audioBackend: info.audioBackend },
      file: {
        passthroughBytes: passthrough.length,
        resampledSamples,
        float32Bytes: float32.length,
        dcRemoved: true,
        flacBytes: flacOut.length,
        savedWavBytes: savedPcm.length,
        savedFlacBytes: savedFlacPcm.length,
        audioWriterMatchesSave: true,
      },
      vad: {
        energyEvents: events,
        goldenScores: report.scores.length,
        goldenSegments: report.segments.length,
        goldenThresholdReached: true,
      },
      denoiseRan: denoised.length > 0,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { result, assets: [] };
}
