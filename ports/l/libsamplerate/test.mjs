import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';

const upstream = 'libsamplerate';
const portPackage = '@ohos-npm-ports/libsamplerate';

function int16Sine({ frames, channels = 1, frequency = 1000, rate = 48000, amplitude = 12000 }) {
  const buffer = Buffer.alloc(frames * channels * 2);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const value = Math.round(
        Math.sin((2 * Math.PI * frequency * frame) / rate + channel * 0.4) * amplitude,
      );
      buffer.writeInt16LE(value, (frame * channels + channel) * 2);
    }
  }
  return buffer;
}

function resample(SampleRate, chunks, options, configure) {
  return new Promise((resolve, reject) => {
    const resampler = new SampleRate(options);
    const output = [];
    resampler.on('data', (chunk) => output.push(chunk));
    resampler.on('error', reject);
    resampler.on('end', () => resolve(Buffer.concat(output)));
    if (configure) configure(resampler);
    const input = Readable.from(chunks.map((chunk) => Buffer.from(chunk)));
    input.on('error', reject);
    input.pipe(resampler);
  });
}

function peak16(buffer) {
  let peak = 0;
  for (let offset = 0; offset < buffer.length; offset += 2) {
    peak = Math.max(peak, Math.abs(buffer.readInt16LE(offset)));
  }
  return peak;
}

function interiorZeroCrossings(buffer, rate, marginFrames) {
  const frames = buffer.length / 2;
  let crossings = 0;
  for (let frame = marginFrames + 1; frame < frames - marginFrames; frame += 1) {
    const previous = buffer.readInt16LE((frame - 1) * 2);
    const current = buffer.readInt16LE(frame * 2);
    if ((previous < 0 && current >= 0) || (previous >= 0 && current < 0)) crossings += 1;
  }
  return { crossings, seconds: (frames - 2 * marginFrames - 1) / rate };
}

function assertToneRatio(actualFrames, inputFrames, fromRate, toRate, label) {
  const expected = (inputFrames * toRate) / fromRate;
  const error = Math.abs(actualFrames - expected) / expected;
  assert.ok(error < 0.05, `${label}: expected ~${expected} frames, got ${actualFrames}`);
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRequire = createRequire(manifestPath);
  const bindingOptions = packageRequire('./binding-options.js');
  assert.equal(bindingOptions.name, 'libsamplerate');
  assert.deepEqual(bindingOptions.napi_versions, [10]);

  const loadBinding = packageRequire('pkg-prebuilds');
  const resolvedBindings = loadBinding.resolve(packageDir, bindingOptions);
  const expectedPrebuild = join(
    'prebuilds',
    `libsamplerate-${process.platform}-${process.arch}`,
    'node-napi-v10.node',
  );
  assert.equal(
    relative(packageDir, resolvedBindings).split(sep).join('/'),
    expectedPrebuild.split(sep).join('/'),
  );
  assert.ok(existsSync(resolvedBindings), 'the loader resolved a missing prebuild');

  const { SampleRate, Interpolation } = requirePackage(upstream);
  assert.equal(typeof SampleRate, 'function');
  assert.deepEqual(Interpolation, {
    SINC_BEST_QUALITY: 0,
    SINC_MEDIUM_QUALITY: 1,
    SINC_FASTEST: 2,
    ZERO_ORDER_HOLD: 3,
    LINEAR: 4,
  });

  const native = loadBinding(packageDir, bindingOptions);
  assert.equal(typeof native.SampleRateStream, 'function');
  assert.match(Function.prototype.toString.call(native.SampleRateStream), /\[native code\]/);

  const sharedObjects = process.report.getReport().sharedObjects
    .map((file) => file.replaceAll('\\', '/').toLowerCase());
  const expectedSuffix = `/${expectedPrebuild.split(sep).join('/').toLowerCase()}`;
  assert.ok(
    sharedObjects.some((file) => file.endsWith(expectedSuffix)),
    `native addon was not loaded from ${expectedPrebuild}`,
  );

  // Default options (48 kHz stereo S16 to 44.1 kHz S16) and basic stream wiring.
  const defaultInput = int16Sine({ frames: 4800, channels: 2, frequency: 1000, rate: 48000 });
  const defaultOutput = await resample(SampleRate, [defaultInput]);
  assert.equal(defaultOutput.length % 4, 0);
  assertToneRatio(defaultOutput.length / 4, 4800, 48000, 44100, 'default options');
  assert.ok(peak16(defaultOutput) > 9000, 'default resampling produced a silent signal');

  // Every enabled converter type must resample and preserve a 1 kHz tone.
  const converterTypes = [
    ['SINC_MEDIUM_QUALITY', Interpolation.SINC_MEDIUM_QUALITY],
    ['SINC_FASTEST', Interpolation.SINC_FASTEST],
    ['ZERO_ORDER_HOLD', Interpolation.ZERO_ORDER_HOLD],
    ['LINEAR', Interpolation.LINEAR],
  ];
  let checkChunking = null;
  for (const [name, type] of converterTypes) {
    const input = int16Sine({ frames: 4800, channels: 1, frequency: 1000, rate: 48000 });
    const options = {
      type,
      channels: 1,
      fromRate: 48000,
      fromDepth: 16,
      toRate: 24000,
      toDepth: 16,
    };
    const output = await resample(SampleRate, [input], options);
    const outputFrames = output.length / 2;
    assertToneRatio(outputFrames, 4800, 48000, 24000, name);
    const peak = peak16(output);
    assert.ok(peak > 9000 && peak < 14000, `${name}: unexpected peak ${peak}`);
    if (name === 'SINC_MEDIUM_QUALITY') {
      const { crossings, seconds } = interiorZeroCrossings(output, 24000, 400);
      const expectedCrossings = 2 * 1000 * seconds;
      assert.ok(
        Math.abs(crossings - expectedCrossings) / expectedCrossings < 0.15,
        `${name}: expected ~${expectedCrossings} zero crossings, got ${crossings}`,
      );
      checkChunking = { input, options, output };
    }
  }

  // Splitting the input across many stream chunks must keep the same output.
  {
    const chunks = [];
    for (let offset = 0; offset < checkChunking.input.length; offset += 400) {
      chunks.push(checkChunking.input.subarray(offset, offset + 400));
    }
    const chunked = await resample(SampleRate, chunks, checkChunking.options);
    assert.ok(chunked.equals(checkChunking.output), 'chunked stream output differs from a single chunk');
  }

  // setRatio adjusts the conversion ratio before processing.
  {
    const input = int16Sine({ frames: 4800, channels: 1, frequency: 1000, rate: 48000 });
    const output = await resample(
      SampleRate,
      [input],
      {
        type: Interpolation.LINEAR,
        channels: 1,
        fromRate: 48000,
        fromDepth: 16,
        toRate: 48000,
        toDepth: 16,
      },
      (resampler) => resampler.setRatio(0.5),
    );
    assertToneRatio(output.length / 2, 4800, 48000, 24000, 'setRatio(0.5)');
  }

  // S16 to S32 conversion and S32 to S16 conversion preserve sample values.
  {
    const input16 = int16Sine({ frames: 1000, channels: 2, frequency: 1000, rate: 48000 });
    const output32 = await resample(SampleRate, [input16], {
      type: Interpolation.LINEAR,
      channels: 2,
      fromRate: 48000,
      fromDepth: 16,
      toRate: 48000,
      toDepth: 32,
    });
    assert.equal(output32.length, input16.length * 2);
    for (let frame = 1; frame < 1000; frame += 1) {
      for (let channel = 0; channel < 2; channel += 1) {
        const expected = input16.readInt16LE(((frame - 1) * 2 + channel) * 2) * 65536;
        assert.equal(output32.readInt32LE((frame * 2 + channel) * 4), expected);
      }
    }

    const output16 = await resample(SampleRate, [output32], {
      type: Interpolation.LINEAR,
      channels: 2,
      fromRate: 48000,
      fromDepth: 32,
      toRate: 48000,
      toDepth: 16,
    });
    assert.equal(output16.length, input16.length);
    for (let frame = 2; frame < 1000; frame += 1) {
      for (let channel = 0; channel < 2; channel += 1) {
        assert.equal(
          output16.readInt16LE((frame * 2 + channel) * 2),
          input16.readInt16LE(((frame - 2) * 2 + channel) * 2),
        );
      }
    }
  }

  // The upstream package disables SINC_BEST_QUALITY by default; either the
  // documented error or a working converter is acceptable.
  let sincBestAvailable = false;
  try {
    const probe = new SampleRate({
      type: Interpolation.SINC_BEST_QUALITY,
      channels: 1,
      fromRate: 48000,
      fromDepth: 16,
      toRate: 24000,
      toDepth: 16,
    });
    probe.destroy();
    sincBestAvailable = true;
  } catch (error) {
    assert.match(
      error.message,
      /SINC_BEST_QUALITY is not available|Bad converter number/,
      `unexpected SINC_BEST_QUALITY error: ${error.message}`,
    );
  }
  if (sincBestAvailable) {
    const input = int16Sine({ frames: 2400, channels: 1, frequency: 1000, rate: 48000 });
    const output = await resample(SampleRate, [input], {
      type: Interpolation.SINC_BEST_QUALITY,
      channels: 1,
      fromRate: 48000,
      fromDepth: 16,
      toRate: 24000,
      toDepth: 16,
    });
    assertToneRatio(output.length / 2, 2400, 48000, 24000, 'SINC_BEST_QUALITY');
  }

  // Manifest and conversion validation errors.
  const validOptions = {
    type: Interpolation.LINEAR,
    channels: 1,
    fromRate: 48000,
    fromDepth: 16,
    toRate: 48000,
    toDepth: 16,
  };
  assert.throws(() => new SampleRate({ ...validOptions, fromDepth: 24 }), /Invalid source bit depth/);
  assert.throws(() => new SampleRate({ ...validOptions, toDepth: 8 }), /Invalid target bit depth/);
  assert.throws(() => new SampleRate({ ...validOptions, type: 99 }), /Bad converter number/);

  if (mode === 'overrides') {
    assert.ok(!existsSync(join(packageDir, 'build')), 'port package must not contain a build directory');
    assert.equal(pkg.scripts?.install, undefined, 'install-time build fallback must be removed');
    assert.equal(pkg.dependencies?.['cmake-js'], undefined, 'cmake-js build dependency must be removed');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined, 'node-addon-api build dependency must be removed');
    assert.ok(pkg.dependencies?.['pkg-prebuilds'], 'pkg-prebuilds runtime dependency is missing');
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes('prebuilds/**'),
      'prebuilds must be included in the published files',
    );

    const openharmonyAddon = join(
      packageDir,
      'prebuilds',
      'libsamplerate-openharmony-arm64',
      'node-napi-v10.node',
    );
    assert.ok(existsSync(openharmonyAddon), 'OpenHarmony arm64 prebuild is missing from the port package');
    const stat = lstatSync(openharmonyAddon);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    const header = readFileSync(openharmonyAddon).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      resampling: true,
      converters: converterTypes.length,
      bitDepths: '16/32',
      chunkedStreaming: true,
      ratioControl: true,
      validation: true,
      nativeLoading: true,
      sincBestAvailable,
    },
    assets: [],
  };
}
