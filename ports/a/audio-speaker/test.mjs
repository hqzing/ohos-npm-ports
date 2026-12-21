import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@audio/speaker';
const portPackage = '@ohos-npm-ports/audio-speaker';
const addonRelativePath = 'prebuilds/openharmony-arm64/audio-speaker.node';

function int16Sine(frames, { sampleRate = 16000, channels = 1, frequency = 440, amplitude = 8000 } = {}) {
  const buffer = Buffer.alloc(frames * channels * 2);
  for (let frame = 0; frame < frames; frame += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * frequency * frame) / sampleRate) * amplitude);
    for (let channel = 0; channel < channels; channel += 1) {
      buffer.writeInt16LE(value, (frame * channels + channel) * 2);
    }
  }
  return buffer;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function writeAndWait(write, chunk) {
  return new Promise((resolve, reject) => {
    write(chunk, (error, frames) => {
      if (error) reject(error);
      else resolve(frames);
    });
  });
}

function endAndWait(write) {
  return new Promise((resolve, reject) => {
    write(null, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export default async function test({ projectDir, importPackage, mode, version, revision }) {
  const overridden = mode === 'overrides';
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, overridden ? portPackage : upstream);
  assert.equal(pkg.version, overridden ? `${version}-${revision}` : version);

  if (overridden) {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(addonRelativePath), 'OpenHarmony addon must be published');
    for (const name of [
      '@audio/speaker-darwin-arm64',
      '@audio/speaker-darwin-x64',
      '@audio/speaker-linux-arm64',
      '@audio/speaker-linux-x64',
      '@audio/speaker-win32-x64',
    ]) {
      assert.ok(pkg.optionalDependencies?.[name], `desktop platform dependency ${name} must be preserved`);
    }
  }

  const speakerModule = await importPackage(upstream);
  const speaker = speakerModule.default;
  assert.equal(typeof speaker, 'function');
  assert.equal(typeof speaker.from, 'function');
  assert.equal(typeof speakerModule.devices, 'function');
  assert.equal(typeof speakerModule.pick, 'function');

  const listedDevices = await speakerModule.devices();
  assert.ok(Array.isArray(listedDevices), 'devices() must resolve to an array');

  const candidates = [
    { id: 'builtin', name: 'Built-in Speaker', default: true },
    { id: 'usb', name: 'USB Headphones', default: false },
    { id: 'hdmi', name: 'HDMI Output', default: false },
  ];
  assert.equal(speakerModule.pick(candidates, 'usb'), 'usb');
  assert.equal(speakerModule.pick(candidates, 'Built-in Speaker'), 'builtin');
  assert.equal(speakerModule.pick(candidates, 'headphones'), 'usb');
  assert.equal(speakerModule.pick(candidates, 'absent'), 'absent');
  assert.equal(speakerModule.pick(candidates, 's'), 's');
  assert.equal(speakerModule.pick(candidates, ''), undefined);
  assert.equal(speakerModule.pick(candidates, undefined), undefined);

  const nullWrite = speaker({ backend: 'null', sampleRate: 8000, channels: 1, bitDepth: 16, bufferSize: 10 });
  assert.equal(nullWrite.backend, 'null');
  const nullFrames = await writeAndWait(nullWrite, Buffer.alloc(1600));
  assert.equal(nullFrames, 800);
  await endAndWait(nullWrite);
  const closedError = await new Promise((resolve) => nullWrite(Buffer.alloc(2), resolve));
  assert.ok(closedError instanceof Error && closedError.message === 'closed');
  nullWrite.close();
  nullWrite.close();

  let yielded = 0;
  await speaker.from(
    (async function* chunks() {
      for (let index = 0; index < 2; index += 1) {
        yielded += 1;
        yield Buffer.alloc(320);
      }
    })(),
    { backend: 'null', sampleRate: 8000, channels: 1, bitDepth: 16, bufferSize: 10 },
  );
  assert.equal(yielded, 2);

  const audioBuffer = {
    numberOfChannels: 2,
    length: 128,
    sampleRate: 8000,
    getChannelData(channel) {
      return new Float32Array(128).fill(channel === 0 ? 0.25 : -0.25);
    },
  };
  const audioBufferWrite = speaker({ backend: 'null', sampleRate: 8000, channels: 2, bitDepth: 16, bufferSize: 10 });
  assert.equal(await writeAndWait(audioBufferWrite, audioBuffer), 128);
  await endAndWait(audioBufferWrite);

  const streamModule = await importPackage(`${upstream}/stream`);
  const SpeakerWritable = streamModule.default;
  assert.equal(typeof SpeakerWritable, 'function');
  await new Promise((resolve, reject) => {
    const stream = SpeakerWritable({ backend: 'null', sampleRate: 8000, channels: 1, bitDepth: 16, bufferSize: 10 });
    assert.equal(stream.writableHighWaterMark, 160);
    stream.once('error', reject);
    stream.once('finish', resolve);
    stream.end(Buffer.alloc(320));
  });

  const result = {
    nullBackend: true,
    nullCallbackFrames: nullFrames,
    closedWriteRejected: true,
    asyncIterableChunks: yielded,
    audioBufferFrames: 128,
    devicePicking: true,
    writableHighWaterMark: 160,
    devicesArray: true,
  };

  if (process.platform === 'openharmony') {
    const addonPath = join(packageDir, addonRelativePath);
    assert.ok(existsSync(addonPath), 'installed package is missing the OpenHarmony addon');
    assertAarch64Elf(addonPath);
    const binary = readFileSync(addonPath);
    assert.ok(binary.includes(Buffer.from('napi_register_module_v1')), 'N-API registration symbol is missing');
    assert.ok(binary.includes(Buffer.from('libohaudio.so')), 'OHAudio dynamic library marker is missing');
    assert.ok(binary.includes(Buffer.from('OH_AudioStreamBuilder_Create')), 'OHAudio builder symbol is missing');
    assert.ok(binary.includes(Buffer.from('OH_AudioRenderer_Start')), 'OHAudio renderer symbol is missing');
    assert.ok(!binary.includes(Buffer.from('libasound.so')), 'addon must not probe ALSA');
    assert.ok(!binary.includes(Buffer.from('snd_pcm_open')), 'addon must not reference ALSA functions');
    assert.ok(!binary.includes(Buffer.from('libpulse.so')), 'addon must not probe PulseAudio');

    const packageRequire = createRequire(manifestPath);
    const native = packageRequire(addonPath);
    for (const name of ['open', 'devices', 'writeSync', 'writeAsync', 'read', 'flush', 'close']) {
      assert.equal(typeof native[name], 'function', `missing native export ${name}`);
    }
    const nativeDevices = native.devices();
    assert.ok(Array.isArray(nativeDevices), 'native devices() must return an array');
    for (const device of nativeDevices) {
      assert.equal(typeof device.id, 'string');
      assert.equal(typeof device.name, 'string');
      assert.equal(typeof device.default, 'boolean');
    }

    assert.throws(
      () => speaker({ backend: 'miniaudio', device: '__missing_device__' }),
      (error) => error?.code === 'ENODEVICE',
      'missing device must raise ENODEVICE instead of falling back to another backend',
    );

    for (const bitDepth of [8, 16, 24, 32]) {
      const handle = native.open(8000, 1, bitDepth, 10, false, '');
      assert.ok(handle);
      assert.ok(native.writeSync(handle, Buffer.alloc(480)) > 0, `writeSync failed for bitDepth ${bitDepth}`);
      native.close(handle);
    }
    assert.throws(() => native.open(8000, 1, 12, 10, false, ''), /Unsupported bitDepth/);

    const nativeWrite = speaker({
      backend: 'miniaudio',
      sampleRate: 16000,
      channels: 1,
      bitDepth: 16,
      bufferSize: 20,
    });
    assert.equal(nativeWrite.backend, 'miniaudio');
    const nativeFrames = 1280;
    const startedAt = performance.now();
    const written = await writeAndWait(nativeWrite, int16Sine(nativeFrames));
    const nativeElapsed = performance.now() - startedAt;
    assert.equal(written, nativeFrames);
    assert.ok(nativeElapsed >= 25, `miniaudio write pacing was too fast (${nativeElapsed.toFixed(1)}ms)`);
    assert.ok(nativeElapsed < 5000, `miniaudio write pacing timed out (${nativeElapsed.toFixed(1)}ms)`);
    await endAndWait(nativeWrite);
    nativeWrite.close();

    const miniaudioModule = await import(pathToFileURL(join(packageDir, 'src/backends/miniaudio.js')).href);
    assert.equal(typeof miniaudioModule.open, 'function');
    assert.equal(typeof miniaudioModule.devices, 'function');
    const capture = miniaudioModule.open({ sampleRate: 16000, channels: 1, bitDepth: 16, bufferSize: 20, capture: true });
    const captureInput = int16Sine(nativeFrames);
    let captureWritten = 0;
    await new Promise((resolve, reject) => {
      let offset = 0;
      function next() {
        if (offset >= captureInput.length) {
          resolve();
          return;
        }
        const chunk = captureInput.subarray(offset, offset + 320);
        offset += chunk.length;
        capture.write(chunk, (error, frames) => {
          if (error) {
            reject(error);
            return;
          }
          captureWritten += frames;
          next();
        });
      }
      next();
    });
    await new Promise((resolve) => capture.flush(() => resolve()));
    const captured = Buffer.alloc(nativeFrames * 2);
    const capturedFrames = capture.read(captured);
    capture.close();
    assert.equal(captureWritten, nativeFrames);
    assert.ok(capturedFrames > nativeFrames / 2, `captured too few frames (${capturedFrames})`);
    let peak = 0;
    for (let offset = 0; offset < capturedFrames * 2; offset += 2) {
      peak = Math.max(peak, Math.abs(captured.readInt16LE(offset)));
    }
    assert.ok(peak > 1000, `captured signal peak too low (${peak})`);

    result.openHarmony = {
      addonLoaded: true,
      addonExports: true,
      ohaudioMarkers: true,
      noAlsaReferences: true,
      declaredDevices: nativeDevices.length,
      deviceNotFoundCode: 'ENODEVICE',
      supportedBitDepths: [8, 16, 24, 32],
      nativeBackend: 'miniaudio',
      nativePacingMs: Math.round(nativeElapsed),
      capturedFrames,
      capturedPeak: peak,
    };
  }

  return { result, assets: [] };
}
