import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@toddynnn/voice-opus';
const portPackage = '@ohos-npm-ports/toddynnn-voice-opus';
const nativeBinary = 'toddy-voice.openharmony-arm64.node';

function createSinePcm(rate, channels, durationMs, offset = 0, frequency = 440, amplitude = 12000) {
  const frames = Math.round((rate * durationMs) / 1000);
  const pcm = Buffer.alloc(frames * channels * 2);
  for (let frame = 0; frame < frames; frame += 1) {
    const sample = Math.round(
      Math.sin((2 * Math.PI * frequency * (frame + offset)) / rate) * amplitude,
    );
    for (let channel = 0; channel < channels; channel += 1) {
      pcm.writeInt16LE(sample, (frame * channels + channel) * 2);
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

function createWav(pcm, rate, channels) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function assertAarch64Elf(file, label) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${label} must be a regular file`);
  assert.ok(stat.size > 0, `${label} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${label} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label} is not ELF`);
  assert.equal(header[4], 2, `${label} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${label} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${label} must target AArch64`);
}

export default async function test({ projectDir, requirePackage, resolvePackage, importPackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const overridden = mode === 'overrides';
  assert.equal(pkg.name, overridden ? portPackage : upstream);
  assert.equal(pkg.version, overridden ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  if (overridden) {
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of [
      'index.js',
      'index.d.ts',
      'README.md',
      'CHANGELOG.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      nativeBinary,
    ]) {
      assert.ok(pkg.files.includes(file), `${file} must be published`);
    }
    assert.equal(pkg.scripts, undefined, 'upstream development scripts must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 14, 'desktop optional bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must keep ${version}`);
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the bundled OpenHarmony binary');
    assert.ok(loader.includes(`${upstream}-openharmony-arm64`), 'upstream OpenHarmony fallback wiring must remain');
    assertAarch64Elf(join(packageRoot, nativeBinary), 'OpenHarmony binding');
  }

  const binding = requirePackage(upstream);
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(
    loadedBindings.some((file) => file.includes('toddy-voice')),
    `native binding was not loaded: ${loadedBindings.join(', ')}`,
  );
  const loadedOpenHarmonyBinding = loadedBindings.includes(join(packageRoot, nativeBinary));
  if (overridden && process.platform === 'openharmony') {
    assert.ok(
      loadedOpenHarmonyBinding,
      `OpenHarmony loader did not select the bundled binding: ${loadedBindings.join(', ')}`,
    );
  }

  assert.equal(binding.__napiBindingTarget, 'native');
  const libopusVersion = binding.getOpusVersion();
  assert.equal(libopusVersion, 'libopus 1.6.1');
  assert.equal(binding.opus_get_version_string(), libopusVersion);
  assert.equal(typeof binding.OpusEncoder, 'function');
  assert.equal(typeof binding.probe, 'function');
  assert.equal(typeof binding.probeSync, 'function');

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.OpusEncoder, 'function');
  assert.equal(esm.getOpusVersion(), libopusVersion);

  const stereoPcm = createSinePcm(48000, 2, 20);
  const stereoEncoder = new binding.OpusEncoder(48000, 2, 'audio');
  assert.equal(stereoEncoder.sampleRate, 48000);
  assert.equal(stereoEncoder.channels, 2);
  assert.equal(stereoEncoder.application, 2049);
  assert.equal(stereoEncoder.getVersion(), libopusVersion);
  const stereoPacket = stereoEncoder.encode(stereoPcm);
  assert.ok(Buffer.isBuffer(stereoPacket) && stereoPacket.length > 0);
  const stereoDecoded = stereoEncoder.decode(stereoPacket);
  assert.ok(Buffer.isBuffer(stereoDecoded));
  assert.equal(stereoDecoded.length, stereoPcm.length);
  assert.ok(pcmRms(stereoDecoded) > 3000, 'decoded stereo signal is unexpectedly quiet');

  const monoPcm = createSinePcm(48000, 1, 20);
  const monoEncoder = binding.OpusEncoder.create(48000, 1, 'voip');
  assert.equal(monoEncoder.application, 2048);
  const monoPacket = monoEncoder.encode(monoPcm);
  const monoDecoded = monoEncoder.decode(monoPacket);
  assert.ok(monoPacket.length > 0);
  assert.equal(monoDecoded.length, monoPcm.length);
  assert.ok(pcmRms(monoDecoded) > 3000, 'decoded mono signal is unexpectedly quiet');

  const defaultApplicationEncoder = new binding.OpusEncoder(48000, 2);
  assert.equal(defaultApplicationEncoder.sampleRate, 48000);
  assert.equal(defaultApplicationEncoder.channels, 2);
  assert.equal(defaultApplicationEncoder.application, 2049);
  const lowDelayEncoders = [new binding.OpusEncoder(16000, 1, 'lowdelay'), new binding.OpusEncoder(16000, 1, 2051)];
  for (const encoder of lowDelayEncoders) assert.equal(encoder.application, 2051);

  const intoEncoder = new binding.OpusEncoder(48000, 2, 'audio');
  const packetBuffer = Buffer.alloc(4000, 0xaa);
  const packetBytes = intoEncoder.encodeInto(stereoPcm, packetBuffer);
  assert.ok(packetBytes > 0);
  assert.deepEqual(packetBuffer.subarray(0, packetBytes), stereoPacket);
  assert.equal(packetBuffer[packetBytes], 0xaa);
  const pcmBuffer = Buffer.alloc(23043, 0xaa);
  const pcmBytes = intoEncoder.decodeInto(packetBuffer.subarray(0, packetBytes), pcmBuffer);
  assert.equal(pcmBytes, stereoPcm.length);
  assert.ok(pcmBuffer.subarray(0, pcmBytes).equals(stereoDecoded));
  assert.equal(pcmBuffer[pcmBytes], 0xaa);

  const unalignedInputStorage = new Uint8Array(stereoPcm.length + 4002);
  unalignedInputStorage.set(stereoPcm, 1);
  const unalignedInput = unalignedInputStorage.subarray(1, stereoPcm.length + 1);
  const unalignedOutput = unalignedInputStorage.subarray(stereoPcm.length + 2);
  const unalignedEncoder = new binding.OpusEncoder(48000, 2);
  const referenceEncoder = new binding.OpusEncoder(48000, 2);
  const unalignedPacketBytes = unalignedEncoder.encodeInto(unalignedInput, unalignedOutput);
  assert.deepEqual(
    Buffer.from(unalignedOutput.subarray(0, unalignedPacketBytes)),
    referenceEncoder.encode(stereoPcm),
  );
  const unalignedDecoded = new Uint8Array(23041).subarray(1);
  const unalignedPcmBytes = unalignedEncoder.decodeInto(
    unalignedOutput.subarray(0, unalignedPacketBytes),
    unalignedDecoded,
  );
  assert.equal(unalignedPcmBytes, stereoPcm.length);
  assert.deepEqual(
    Buffer.from(unalignedDecoded.subarray(0, unalignedPcmBytes)),
    referenceEncoder.decode(Buffer.from(unalignedOutput.subarray(0, unalignedPacketBytes))),
  );

  const statePackets = [
    stereoEncoder.encode(createSinePcm(48000, 2, 20, 0)),
    stereoEncoder.encode(createSinePcm(48000, 2, 20, 900)),
  ];
  const attempted = new binding.OpusEncoder(48000, 2, 'audio');
  const control = new binding.OpusEncoder(48000, 2, 'audio');
  attempted.decode(statePackets[0]);
  control.decode(statePackets[0]);
  assert.throws(() => attempted.decodeInto(statePackets[1], Buffer.alloc(1)), /Output buffer too small/);
  assert.ok(attempted.decode(statePackets[1]).equals(control.decode(statePackets[1])));

  const settingsEncoder = new binding.OpusEncoder(48000, 2, 'audio');
  const resetInput = createSinePcm(48000, 2, 20);
  const resetPacket = settingsEncoder.encode(resetInput);
  const resetDecoded = settingsEncoder.decode(resetPacket);
  settingsEncoder.encode(createSinePcm(48000, 2, 20, 900));
  settingsEncoder.decode(resetPacket);
  settingsEncoder.applyEncoderCTL(4028, 0);
  settingsEncoder.applyDecoderCTL(4028, 0);
  assert.deepEqual(settingsEncoder.encode(resetInput), resetPacket);
  assert.deepEqual(settingsEncoder.decode(resetPacket), resetDecoded);
  settingsEncoder.setBitrate(64000);
  settingsEncoder.setComplexity(6);
  settingsEncoder.setVBR(true);
  settingsEncoder.setConstrainedVBR(false);
  settingsEncoder.setSignal('music');
  settingsEncoder.setDTX(false);
  settingsEncoder.setFEC(true);
  settingsEncoder.setPLP(10);
  settingsEncoder.applyEncoderCTL(4002, 64000);
  settingsEncoder.applyEncoderCtl(4020, 1);
  settingsEncoder.encoderCTL(4020, 1);
  settingsEncoder.applyDecoderCTL(4034, 0);
  assert.ok(settingsEncoder.encode(resetInput).length > 0);

  const plc = settingsEncoder.decode(Buffer.alloc(0));
  assert.equal(plc.length, 23040, 'empty packet must decode 120 ms at 48 kHz stereo');
  assert.throws(() => settingsEncoder.encodeInto(resetInput, resetInput), /overlap/);
  assert.throws(() => settingsEncoder.encode(Buffer.alloc(3)), /divisible by channels \* 2/);
  assert.throws(() => settingsEncoder.encode(Buffer.alloc(8)), /Invalid frame size/);
  assert.throws(() => settingsEncoder.decodeInto(Buffer.from([3]), Buffer.alloc(23040)));
  assert.throws(() => settingsEncoder.applyEncoderCTL(9999, 0), /integer setter/);
  assert.throws(() => settingsEncoder.applyEncoderCTL(4052, 0), /integer setter/);
  assert.throws(() => settingsEncoder.applyDecoderCTL(4052, 0), /integer setter/);
  assert.throws(() => settingsEncoder.setBitrate(0), /bitrate must be > 0/);
  assert.throws(() => settingsEncoder.setPLP(101), /PLP must be 0\.\.100/);
  assert.throws(() => settingsEncoder.setSignal('bogus'), /signal must be music or voice/);
  assert.throws(() => new binding.OpusEncoder(44100, 2), /Unsupported sampleRate/);
  assert.throws(() => new binding.OpusEncoder(48000, 3), /Unsupported channels/);
  assert.throws(() => new binding.OpusEncoder(48000, 2, 'invalid'), /Unsupported application/);

  const wav = createWav(stereoPcm, 48000, 2);
  const syncProbe = binding.probeSync(wav);
  assert.equal(syncProbe.sampleRate, 48000);
  assert.equal(syncProbe.channels, 2);
  assert.equal(syncProbe.codec, 264);
  assert.ok(syncProbe.framesPerBlock > 0);
  assert.ok(syncProbe.nFrames > 0);
  assert.ok(syncProbe.duration >= 0);
  assert.ok(Array.isArray(syncProbe.metadata));
  const pendingProbe = binding.probe(wav);
  wav.fill(0);
  assert.deepEqual(await pendingProbe, syncProbe);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      libopusVersion,
      api: {
        esmNamedExports: true,
        stereoRoundTrip: true,
        monoRoundTrip: true,
        intoRoundTrip: true,
        unalignedViews: true,
        stateReset: true,
        settings: true,
        packetLossConcealmentBytes: plc.length,
        validation: true,
      },
      probe: {
        sampleRate: syncProbe.sampleRate,
        channels: syncProbe.channels,
        codec: syncProbe.codec,
        framesPerBlock: syncProbe.framesPerBlock,
        nFrames: syncProbe.nFrames,
        asyncSnapshot: true,
      },
      nativeBindingLoaded: true,
      openharmonyBundledBinding: overridden && process.platform === 'openharmony' && loadedOpenHarmonyBinding,
    },
    assets: [],
  };
}
