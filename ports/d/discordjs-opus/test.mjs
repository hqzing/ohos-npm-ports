import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@discordjs/opus';
const portPackage = '@ohos-npm-ports/discordjs-opus';

function createSinePcm(rate, channels, samples, frequency = 440, amplitude = 12000) {
  const pcm = Buffer.alloc(samples * channels * 2);
  for (let index = 0; index < samples; index += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequency * index) / rate) * amplitude);
    for (let channel = 0; channel < channels; channel += 1) {
      pcm.writeInt16LE(sample, (index * channels + channel) * 2);
    }
  }
  return pcm;
}

function pcmRms(buffer) {
  const view = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length / 2);
  let sum = 0;
  for (const sample of view) sum += sample * sample;
  return Math.sqrt(sum / view.length);
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/index.js');

  const { OpusEncoder } = requirePackage(upstream);
  assert.equal(typeof OpusEncoder, 'function');

  const stereoEncoder = new OpusEncoder(48000, 2);
  const stereoPcm = createSinePcm(48000, 2, 960);
  const stereoEncoded = stereoEncoder.encode(stereoPcm);
  assert.ok(Buffer.isBuffer(stereoEncoded));
  assert.ok(stereoEncoded.length > 0);
  const stereoDecoded = stereoEncoder.decode(stereoEncoded);
  assert.ok(Buffer.isBuffer(stereoDecoded));
  assert.equal(stereoDecoded.length, stereoPcm.length);
  assert.ok(pcmRms(stereoDecoded) > 3000, 'decoded stereo signal is unexpectedly quiet');
  assert.ok(stereoEncoder.encode(stereoDecoded).length > 0);

  stereoEncoder.setBitrate(32000);
  assert.equal(stereoEncoder.getBitrate(), 32000);
  stereoEncoder.setBitrate(64000);
  assert.equal(stereoEncoder.getBitrate(), 64000);
  stereoEncoder.applyEncoderCTL(4010, 5);
  stereoEncoder.applyDecoderCTL(4034, 0);

  const monoEncoder = new OpusEncoder(48000, 1);
  const monoPcm = createSinePcm(48000, 1, 960);
  const monoEncoded = monoEncoder.encode(monoPcm);
  assert.ok(monoEncoded.length > 0);
  const monoDecoded = monoEncoder.decode(monoEncoded);
  assert.equal(monoDecoded.length, monoPcm.length);
  assert.ok(pcmRms(monoDecoded) > 3000, 'decoded mono signal is unexpectedly quiet');

  const defaultEncoder = new OpusEncoder();
  assert.ok(defaultEncoder.encode(createSinePcm(48000, 2, 960)).length > 0);
  assert.ok(new OpusEncoder(undefined, undefined).encode(createSinePcm(48000, 2, 960)).length > 0);

  assert.throws(() => new OpusEncoder('48000', 2), /Expected rate to be a number/);
  assert.throws(() => new OpusEncoder(48000, '2'), /Expected channels to be a number/);
  assert.throws(
    () => stereoEncoder.encode(new DataView(new ArrayBuffer(3840))),
    /Provided input needs to be a buffer/,
  );
  assert.throws(
    () => stereoEncoder.decode(new DataView(new ArrayBuffer(0))),
    /Provided input needs to be a buffer/,
  );
  assert.throws(() => stereoEncoder.applyEncoderCTL(4010, '5'), /Expected ctl and value to be numbers/);
  assert.throws(() => stereoEncoder.setBitrate('32000'), /Expected bitrate to be a number/);

  const invalidEncoder = new OpusEncoder(48000, -1);
  assert.throws(() => invalidEncoder.encode(Buffer.alloc(960 * 2)), /Could not create encoder/);
  assert.throws(() => invalidEncoder.decode(Buffer.alloc(3)), /Could not create decoder/);

  const strictEncoder = new OpusEncoder(48000, 2);
  assert.throws(
    () => strictEncoder.encode(Buffer.alloc(10)),
    /One or more invalid\/out of range arguments/,
  );
  assert.ok(strictEncoder.encode(Buffer.alloc(960 * 2 * 2)).length > 0);

  const result = {
    stereoRoundTrip: true,
    monoRoundTrip: true,
    stereoDecodedBytes: stereoDecoded.length,
    monoDecodedBytes: monoDecoded.length,
    bitrateControl: true,
    encoderCtl: true,
    decoderCtl: true,
    typeValidation: true,
    errorRecovery: true,
    openharmonyNativePrebuild: false,
  };

  if (process.platform === 'openharmony') {
    const prebuild = join(dirname(manifestPath), 'prebuild', 'openharmony-arm64', 'napi-v3', 'opus.node');
    assert.ok(existsSync(prebuild), `missing OpenHarmony prebuild: ${prebuild}`);
    const addon = requirePackage(`${upstream}/prebuild/openharmony-arm64/napi-v3/opus.node`);
    assert.equal(typeof addon.OpusEncoder, 'function');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/prebuild/openharmony-arm64/napi-v3/opus.node')),
      `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
    result.openharmonyNativePrebuild = true;
  }

  return { result, assets: [] };
}
