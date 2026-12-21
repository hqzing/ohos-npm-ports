// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a macOS Speech framework N-API addon; this port adds a source-built OpenHarmony arm64 binding that reports structured framework unavailability while preserving the provider API, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = '@xsai-apple-speech/transcription-native';
const portPackage = '@ohos-npm-ports/xsai-apple-speech-transcription-native';
const nativeAddon = 'apple-speech-transcription.openharmony-arm64.node';
const expectedExports = [
  'AppleSpeechLocaleError',
  'AppleSpeechUnavailableError',
  'assertSupportedLocale',
  'canonicalizeLocale',
  'canonicalizeLocales',
  'createAbortError',
  'createAppleSpeechProvider',
  'createStreamTranscriptionResult',
  'streamTranscription',
];
const nativeMethods = [
  'cancelLoad',
  'cancelOperation',
  'cancelStream',
  'finishStream',
  'generate',
  'getLocales',
  'isAvailable',
  'load',
  'startStream',
  'writeStream',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function createFakeRawAddon() {
  const calls = {
    cancelLoad: [],
    cancelOperation: [],
    cancelStream: [],
    finishStream: [],
    generate: [],
    getLocales: [],
    isAvailable: [],
    load: [],
    startStream: [],
    writeStream: [],
  };
  let streamState = null;
  const addon = {
    cancelLoad: async (operationId) => {
      calls.cancelLoad.push(operationId);
    },
    cancelOperation: async (operationId) => {
      calls.cancelOperation.push(operationId);
    },
    cancelStream: async (sessionId) => {
      calls.cancelStream.push(sessionId);
    },
    finishStream: async (sessionId) => {
      calls.finishStream.push(sessionId);
      return JSON.stringify({
        locale: 'en-US',
        results: [{
          range: { durationMilliseconds: 1000, isFinal: true, startMilliseconds: 0 },
          text: 'streamed text',
        }],
        text: 'streamed text',
      });
    },
    generate: async (operationId, audio, locale, configurationJson, fileName, mediaType) => {
      calls.generate.push({
        operationId,
        audio: Array.from(audio),
        configurationJson,
        fileName,
        locale,
        mediaType,
      });
      return JSON.stringify({
        locale,
        results: [{
          range: { durationMilliseconds: 250, isFinal: true, startMilliseconds: 0 },
          text: 'batch text',
        }],
        text: 'batch text',
      });
    },
    getLocales: async (transcriber) => {
      calls.getLocales.push(transcriber);
      return JSON.stringify([
        { installed: false, locale: 'zh-cn' },
        { installed: true, locale: 'en-us' },
        { installed: false, locale: 'en-US' },
      ]);
    },
    isAvailable: async (transcriber) => {
      calls.isAvailable.push(transcriber);
      return 'true';
    },
    load: async (operationId, locale, transcriber, onProgress) => {
      calls.load.push({ locale, operationId, transcriber });
      onProgress(JSON.stringify({ locale, progress: 50, status: 'progress' }));
    },
    startStream: async (sessionId, locale, inputSampleRate, configurationJson, onPartial) => {
      calls.startStream.push({ configurationJson, inputSampleRate, locale, sessionId });
      streamState = { onPartial, sessionId };
    },
    writeStream: async (sessionId, samples) => {
      calls.writeStream.push({ samples: Array.from(samples), sessionId });
      assert.ok(streamState, 'stream must be started before writing');
      streamState.onPartial(JSON.stringify({
        locale: 'en-US',
        range: { durationMilliseconds: 500, isFinal: false, startMilliseconds: 0 },
        result: {
          range: { durationMilliseconds: 500, isFinal: false, startMilliseconds: 0 },
          text: 'streamed',
        },
        text: 'streamed',
        type: 'transcript.text.partial',
      }));
    },
  };
  return { addon, calls };
}

async function collect(stream) {
  const items = [];
  for await (const item of stream) items.push(item);
  return items;
}

export default async function test({
  projectDir,
  importPackage,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const addonPath = join(packageRoot, nativeAddon);
  if (mode === 'overrides') {
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.main, './dist/index.mjs');
    assert.equal(pkg.types, './dist/index.d.mts');
    assert.equal(pkg.scripts, undefined, 'upstream development scripts must be removed');
    assert.equal(typeof pkg.dependencies?.['@moeru/std'], 'string');
    assert.equal(typeof pkg.dependencies?.['@xsai-apple-speech/transcription'], 'string');
    for (const name of [
      '@xsai-apple-speech/transcription-native-darwin-arm64',
      '@xsai-apple-speech/transcription-native-darwin-x64',
    ]) {
      assert.equal(pkg.optionalDependencies?.[name], version, `darwin optional dependency ${name} must be preserved`);
    }
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const entry of ['README.md', 'dist', nativeAddon]) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    assert.ok(!existsSync(join(packageRoot, 'node_modules')));
    assert.ok(existsSync(addonPath), 'OpenHarmony addon is missing from the installed package');
    assertAarch64Elf(addonPath);
    const binary = readFileSync(addonPath);
    for (const marker of [
      'napi_register_module_v1',
      'cancelLoad expects an operation identifier.',
      'finishStream expects a session identifier.',
      'unavailable on OpenHarmony',
    ]) {
      assert.ok(binary.includes(Buffer.from(marker)), `OpenHarmony addon is missing ${marker}`);
    }
    const loader = readFileSync(join(packageRoot, 'dist', 'index.mjs'), 'utf8');
    assert.match(loader, /process\.platform === "openharmony"/);
    assert.match(loader, /require\("\.\.\/apple-speech-transcription\.openharmony-arm64\.node"\)/);
    assert.match(loader, /transcription-native-darwin-\$\{arch\}/, 'darwin loader branch must remain');
    assert.match(loader, /unavailable on OpenHarmony/);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedAddons = () => Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => resolve(file));
  const api = await importPackage(join(packageRoot, 'dist', 'index.mjs'));
  assert.deepEqual(Object.keys(api).sort(), expectedExports);

  // Construction and import must stay lazy and must not probe a darwin binary.
  const provider = api.createAppleSpeechProvider();
  if (mode === 'overrides') {
    assert.equal(loadedAddons().includes(resolve(addonPath)), false, 'provider construction must not load the addon');
  }

  const availability = await provider.isAvailable();
  assert.deepEqual(availability, {
    available: false,
    reason: {
      code: 'framework-unavailable',
      message: 'The automatic Apple Speech transcriber is unavailable on OpenHarmony.',
    },
  });
  if (mode === 'overrides') {
    assert.ok(loadedAddons().includes(resolve(addonPath)), 'loader must select the packaged OpenHarmony addon');
    assert.ok(
      process.report.getReport().sharedObjects.some((file) => resolve(file) === resolve(addonPath)),
      'OpenHarmony addon must be loaded into the process',
    );
  }

  for (const transcriber of ['automatic', 'dictation', 'speech']) {
    const result = await provider.isAvailable({ transcriber });
    assert.equal(result.available, false);
    assert.equal(result.reason.code, 'framework-unavailable');
    assert.match(result.reason.message, new RegExp(`The ${transcriber} Apple Speech transcriber is unavailable on OpenHarmony\\.`));
  }

  await assert.rejects(
    provider.getLocales(),
    (error) => error.name === 'AppleSpeechUnavailableError'
      && error.reason.code === 'framework-unavailable'
      && /unavailable on OpenHarmony/.test(error.reason.message),
  );
  await assert.rejects(
    provider.load({ locale: 'en-US', transcriber: 'speech' }),
    (error) => error.name === 'AppleSpeechUnavailableError',
  );
  await assert.rejects(
    provider.load({ locale: 'not_a_locale' }),
    (error) => error.name === 'AppleSpeechLocaleError' && error.reason === 'malformed',
  );

  const batch = provider.transcription({
    analysisContext: { contextualStrings: { general: ['OpenHarmony'] } },
    locale: 'en-us',
    options: {
      attributes: { includeAudioTimeRange: true },
      transcription: { includeEmoji: true },
    },
  });
  const body = new FormData();
  body.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }), 'sample.wav');
  await assert.rejects(
    batch.fetch(batch.baseURL, { body, method: 'POST' }),
    (error) => error.name === 'AppleSpeechUnavailableError',
  );
  assert.throws(
    () => provider.transcription({ locale: 'not_a_locale' }),
    (error) => error.name === 'AppleSpeechLocaleError' && error.reason === 'malformed',
  );

  const live = api.streamTranscription({
    ...provider.transcription({ locale: 'en-US', transcriber: 'speech' }),
    inputSampleRate: 16000,
  });
  await assert.rejects(live.done, (error) => error.name === 'AppleSpeechUnavailableError');
  await live.dispose();

  // Direct raw addon contract and argument validation.
  if (mode === 'overrides') {
    const native = requirePackage(addonPath);
    for (const method of nativeMethods) {
      assert.equal(typeof native[method], 'function', `OpenHarmony addon is missing ${method}`);
    }
    for (const transcriber of ['automatic', 'dictation', 'speech']) {
      assert.equal(await native.isAvailable(transcriber), 'false');
    }
    await assert.rejects(
      native.isAvailable('invalid'),
      (error) => error.message === 'The transcriber must be automatic, dictation, or speech.',
    );
    await assert.rejects(native.getLocales('speech'), /unavailable on OpenHarmony/);
    await assert.rejects(native.load('op', 'en-US', 'speech', () => {}), /unavailable on OpenHarmony/);
    await assert.rejects(
      native.generate('op', new Uint8Array([0]), 'en-US', '{"transcriber":"speech"}', undefined, undefined),
      /unavailable on OpenHarmony/,
    );
    await assert.rejects(
      native.startStream('session', 'en-US', 16000, '{"transcriber":"speech"}', () => {}),
      /unavailable on OpenHarmony/,
    );
    await assert.rejects(native.writeStream('session', new Float32Array([0])), /unavailable on OpenHarmony/);
    await assert.rejects(native.finishStream('session'), /unavailable on OpenHarmony/);
    assert.equal(await native.cancelLoad('op'), undefined);
    assert.equal(await native.cancelOperation('op'), undefined);
    assert.equal(await native.cancelStream('session'), undefined);
    assert.throws(() => native.isAvailable(), /isAvailable expects a transcriber\./);
    assert.throws(() => native.getLocales(1), /getLocales expects a transcriber\./);
    assert.throws(() => native.load('op', 'en-US', 'speech'), /load expects an operation identifier/);
    assert.throws(() => native.generate('op', [], 'en-US', '{}', undefined, undefined), /generate expects an operation identifier/);
    assert.throws(() => native.startStream('session', 'en-US', 16000, '{}'), /startStream expects a session identifier/);
    assert.throws(() => native.writeStream('session', []), /writeStream expects a session identifier/);
    assert.throws(() => native.finishStream(), /finishStream expects a session identifier\./);
    assert.throws(() => native.cancelLoad(), /cancelLoad expects an operation identifier\./);
  }

  // The installed provider adapter remains fully functional with an injected
  // raw addon, covering locale handling, options parsing, batch, load progress,
  // streaming, and cancellation without the Apple Speech framework.
  {
    const { addon, calls } = createFakeRawAddon();
    const injected = api.createAppleSpeechProvider({ addon });

    assert.deepEqual(await injected.isAvailable({ transcriber: 'dictation' }), { available: true });
    assert.deepEqual(calls.isAvailable, ['dictation']);
    assert.deepEqual(await injected.getLocales({ transcriber: 'speech' }), [
      { installed: true, locale: 'en-US' },
      { installed: false, locale: 'zh-CN' },
    ]);
    assert.deepEqual(calls.isAvailable, ['dictation', 'speech']);
    assert.deepEqual(calls.getLocales, ['speech']);

    const progress = [];
    await injected.load({
      locale: 'en-us',
      transcriber: 'automatic',
      onProgress: (value) => progress.push(value),
    });
    assert.deepEqual(progress, [
      { locale: 'en-US', progress: 50, status: 'progress' },
      { locale: 'en-US', status: 'ready' },
    ]);
    assert.equal(calls.load.length, 1);
    assert.equal(calls.load[0].locale, 'en-US');
    assert.equal(calls.load[0].transcriber, 'automatic');

    const fileTranscription = injected.transcription({
      analysisContext: { contextualStrings: { general: ['xsAI'] } },
      locale: 'en-us',
      options: {
        attributes: { includeAudioTimeRange: true, includeTranscriptionConfidence: true },
        contentHints: { farField: true },
        reporting: {
          includeAlternativeTranscriptions: true,
          preferFastResults: true,
          preferFrequentFinalization: true,
        },
        transcription: { includeEmoji: true, includePunctuation: false },
      },
    });
    const fileBody = new FormData();
    fileBody.append('file', new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }), 'sample.wav');
    const response = await fileTranscription.fetch(fileTranscription.baseURL, {
      body: fileBody,
      method: 'POST',
    });
    const batchResult = await response.json();
    assert.equal(batchResult.text, 'batch text');
    assert.equal(batchResult.locale, 'en-US');
    const generateCall = calls.generate.at(-1);
    assert.equal(generateCall.locale, 'en-US');
    assert.equal(generateCall.fileName, 'sample.wav');
    assert.equal(generateCall.mediaType, 'audio/wav');
    assert.deepEqual(generateCall.audio, [1, 2, 3, 4]);
    const fileConfiguration = JSON.parse(generateCall.configurationJson);
    assert.equal(fileConfiguration.transcriber, 'automatic');
    assert.deepEqual(fileConfiguration.analysisContext, {
      contextualStrings: { general: ['xsAI'] },
    });
    assert.deepEqual(fileConfiguration.speech, {
      attributes: { audioTimeRange: true, transcriptionConfidence: true },
      reporting: {
        alternativeTranscriptions: true,
        fastResults: true,
        volatileResults: false,
      },
      transcription: { etiquetteReplacements: false },
    });
    assert.deepEqual(fileConfiguration.dictation, {
      attributes: { audioTimeRange: true, transcriptionConfidence: true },
      contentHints: {
        atypicalSpeech: false,
        farField: true,
        shortForm: false,
      },
      reporting: {
        alternativeTranscriptions: true,
        frequentFinalization: true,
        volatileResults: false,
      },
      transcription: {
        emoji: true,
        etiquetteReplacements: false,
        punctuation: false,
      },
    });

    const streamTranscription = injected.transcription({
      analysisContext: { contextualStrings: { general: ['xsAI'] } },
      locale: 'en-US',
      transcriber: 'speech',
    });
    const stream = api.streamTranscription({
      ...streamTranscription,
      inputSampleRate: 16000,
    });
    const partialsPromise = collect(stream.partialStream);
    const eventsPromise = collect(stream.fullStream);
    const writer = stream.input.getWriter();
    await writer.write(new Float32Array([0, 0.5, -0.5]));
    await writer.close();
    const [partials, events, streamResult] = await Promise.all([
      partialsPromise,
      eventsPromise,
      stream.done,
    ]);
    assert.deepEqual(partials, ['streamed']);
    assert.equal(events.length, 2);
    assert.equal(events[0].type, 'transcript.text.partial');
    assert.equal(events[0].text, 'streamed');
    assert.equal(events[1].type, 'transcript.text.done');
    assert.equal(events[1].text, 'streamed text');
    assert.equal(streamResult.text, 'streamed text');
    assert.equal(await stream.text, 'streamed text');
    assert.equal(calls.startStream.length, 1);
    assert.equal(calls.startStream[0].locale, 'en-US');
    assert.equal(calls.startStream[0].inputSampleRate, 16000);
    assert.deepEqual(JSON.parse(calls.startStream[0].configurationJson), {
      analysisContext: { contextualStrings: { general: ['xsAI'] } },
      speech: {
        attributes: { audioTimeRange: true, transcriptionConfidence: false },
        reporting: {
          alternativeTranscriptions: false,
          fastResults: true,
          volatileResults: true,
        },
        transcription: { etiquetteReplacements: false },
      },
      transcriber: 'speech',
    });
    assert.deepEqual(calls.writeStream.at(-1).samples, [0, 0.5, -0.5]);
    assert.equal(calls.finishStream.length, 1);
  }

  {
    const { addon, calls } = createFakeRawAddon();
    let releaseGenerate;
    let generateStarted;
    const started = new Promise((resolveStarted) => {
      generateStarted = resolveStarted;
    });
    addon.generate = async (operationId, audio, locale, configurationJson) => {
      calls.generate.push({ operationId, audio, configurationJson, locale });
      generateStarted();
      return new Promise((resolveGenerate) => {
        releaseGenerate = resolveGenerate;
      });
    };
    const injected = api.createAppleSpeechProvider({ addon });
    const transcription = injected.transcription({ locale: 'en-US' });
    const abortBody = new FormData();
    abortBody.append('file', new Blob([new Uint8Array([9])], { type: 'audio/wav' }), 'abort.wav');
    const controller = new AbortController();
    const reason = new Error('cancel batch');
    const pending = transcription.fetch(transcription.baseURL, {
      body: abortBody,
      method: 'POST',
      signal: controller.signal,
    });
    await started;
    controller.abort(reason);
    await assert.rejects(pending, (error) => error === reason);
    assert.equal(calls.cancelOperation.length, 1);
    assert.equal(calls.cancelOperation[0], calls.generate[0].operationId);
    releaseGenerate(JSON.stringify({ locale: 'en-US', text: 'late' }));
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      openHarmonyAddon: true,
      frameworkUnavailable: true,
      rawContract: true,
      providerInjection: true,
      batch: true,
      streaming: true,
      cancellation: true,
      exports: expectedExports.length,
    },
    assets: [],
  };
}
