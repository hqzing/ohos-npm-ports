// @test-platforms: openharmony
// @test-platform-reason: The OpenHarmony native addon is built and shipped by this port; desktop packages have no matching prebuild and upstream falls back to an install-time/source build.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'nodejs-whisper';
const portPackage = '@ohos-npm-ports/nodejs-whisper';
const modelName = 'tiny.en-q5_1';
const modelFile = `ggml-${modelName}.bin`;
const modelUrl = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${modelFile}`;
const modelSha256 = 'c77c5766f1cef09b6b7d47f21b546cbddd4157886b3b5d6d4f709e91e66c7c2b';
const sampleUrl = 'https://github.com/ggml-org/whisper.cpp/raw/master/samples/jfk.wav';
const sampleSha256 = '59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e';

async function download(url, destination, expectedSha256) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: 'follow' });
      if (!response.ok) throw new Error(`HTTP ${response.status} while downloading ${url}`);
      const data = Buffer.from(await response.arrayBuffer());
      const digest = createHash('sha256').update(data).digest('hex');
      if (digest !== expectedSha256) {
        throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${digest}`);
      }
      writeFileSync(destination, data);
      return data.length;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
  throw lastError;
}

export default async function test({ projectDir, requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const prebuildPath = join(packageDir, 'prebuilds', 'openharmony-arm64', 'default', 'nodejs_whisper.node');
  assert.ok(existsSync(prebuildPath), 'OpenHarmony native prebuild is missing from the installed package');
  assert.ok(lstatSync(prebuildPath).isFile(), 'OpenHarmony native prebuild must be a regular file');
  assert.equal(lstatSync(prebuildPath).isSymbolicLink(), false);
  assert.equal(existsSync(join(packageDir, 'build')), false, 'installed package must not contain a local build directory');
  for (const platform of ['darwin-arm64', 'linux-x64-glibc', 'win32-x64']) {
    assert.ok(
      existsSync(join(packageDir, 'prebuilds', platform, 'default', 'nodejs_whisper.node')),
      `upstream ${platform} prebuild was not preserved`
    );
  }

  const addonCheck = [
    "const assert = require('node:assert/strict');",
    `const addon = require(${JSON.stringify(prebuildPath)});`,
    "assert.equal(addon.apiVersion, 2);",
    "assert.equal(addon.cuda, false);",
    "assert.equal(typeof addon.Context, 'function');",
    "assert.equal(typeof addon.takeLogs, 'function');",
    `assert.throws(() => new addon.Context(${JSON.stringify(join(projectDir, 'missing.bin'))}, false), /Failed to load Whisper model/);`,
  ].join('\n');
  run(process.execPath, ['-e', addonCheck], { cwd: projectDir });

  const api = requirePackage(upstream);
  assert.equal(typeof api.nodewhisper, 'function');
  assert.equal(typeof api.transcribeDetailed, 'function');
  assert.equal(typeof api.configureWhisper, 'function');
  assert.equal(typeof api.disposeWhisper, 'function');
  assert.equal(typeof api.getWhisperStatus, 'function');
  assert.equal(typeof api.WhisperRuntimeError, 'function');

  const native = requirePackage(join(packageDir, 'dist', 'native.js'));
  assert.equal(native.findNativeAddon(), prebuildPath);
  const audio = requirePackage(join(packageDir, 'dist', 'audio.js'));

  const tmp = mkdtempSync(join(tmpdir(), 'nodejs-whisper-port-'));
  try {
    const modelPath = join(tmp, modelFile);
    const samplePath = join(tmp, 'jfk.wav');
    const modelBytes = await download(modelUrl, modelPath, modelSha256);
    assert.ok(modelBytes > 10_000_000);
    const sampleBytes = await download(sampleUrl, samplePath, sampleSha256);
    assert.ok(sampleBytes > 100_000);
    const wavMagic = readFileSync(modelPath).subarray(0, 4);
    assert.equal(wavMagic.readUInt32LE(0), 0x67676d6c);

    const samples = audio.readWav(samplePath);
    assert.ok(samples instanceof Float32Array);
    assert.ok(samples.length > 100_000);
    assert.ok(samples.some((sample) => sample !== 0));

    const helper = requirePackage(join(packageDir, 'dist', 'WhisperHelper.js'));
    helper.validateWhisperOptions({
      modelName,
      modelRootPath: tmp,
      whisperOptions: { language: 'en', threads: 2, outputInSrt: true },
    });
    assert.throws(
      () => helper.validateWhisperOptions({ modelName, whisperOptions: { language: 'english!' } }),
      /Invalid language/
    );
    assert.throws(
      () => helper.resolveModelPath({ modelName: 'not-a-model', modelRootPath: tmp }),
      /valid model name/
    );
    const cliArgs = helper.constructArguments(samplePath, {
      modelName,
      modelRootPath: tmp,
      whisperOptions: { language: 'en', threads: 2, outputInSrt: true, wordTimestamps: true },
    });
    assert.ok(cliArgs.includes('-osrt'));
    assert.ok(cliArgs.includes('-ml'));
    assert.equal(cliArgs[cliArgs.indexOf('-m') + 1], modelPath);
    assert.equal(cliArgs[cliArgs.indexOf('-f') + 1], samplePath);

    await api.configureWhisper({ maxConcurrency: 1, maxQueue: 4, threadsPerWorker: 2, idleTimeoutMs: 0 });
    let configured = api.getWhisperStatus();
    assert.equal(configured.maxConcurrency, 1);
    assert.equal(configured.maxQueue, 4);
    assert.equal(configured.threadsPerWorker, 2);
    assert.equal(configured.active, 0);
    assert.equal(configured.queued, 0);
    await assert.rejects(api.configureWhisper({ backend: 'invalid' }), /backend must be auto, native or cli/);

    const progress = [];
    const callbackSegments = [];
    const diagnostics = [];
    const result = await api.transcribeDetailed(samplePath, {
      modelName,
      modelRootPath: tmp,
      backend: 'native',
      includeTokens: true,
      onProgress: (value) => progress.push(value),
      onSegment: (segment) => callbackSegments.push(segment),
      logger: {
        debug: (...args) => diagnostics.push(args.join(' ')),
        info: () => {},
        error: (...args) => diagnostics.push(args.join(' ')),
      },
      whisperOptions: {
        language: 'en',
        threads: 2,
        noGpu: true,
        outputInText: true,
        outputInSrt: true,
        outputInVtt: true,
        outputInCsv: true,
        outputInLrc: true,
        outputInJson: true,
      },
    });
    assert.equal(result.language, 'en');
    assert.match(result.text, /ask not what your country can do for you/i);
    assert.ok(result.segments.length > 0);
    assert.equal(callbackSegments.length, result.segments.length);
    for (const segment of result.segments) {
      assert.equal(typeof segment.text, 'string');
      assert.ok(Number.isFinite(segment.start));
      assert.ok(Number.isFinite(segment.end));
      assert.ok(segment.end >= segment.start);
    }
    const tokens = result.segments.flatMap((segment) => segment.tokens ?? []);
    assert.ok(tokens.length > 0);
    assert.ok(tokens.every((token) => typeof token.text === 'string' && Number.isFinite(token.probability)));
    assert.ok(progress.length > 0);
    assert.equal(progress.at(-1), 1);
    assert.ok(progress.every((value) => value >= 0 && value <= 1));
    assert.ok(diagnostics.length > 0, 'logger must receive backend diagnostics');

    const textOutput = readFileSync(`${samplePath}.txt`, 'utf8');
    assert.match(textOutput, /ask not what your country can do for you/i);
    assert.match(readFileSync(`${samplePath}.srt`, 'utf8'), /-->/);
    assert.match(readFileSync(`${samplePath}.vtt`, 'utf8'), /^WEBVTT/);
    assert.match(readFileSync(`${samplePath}.csv`, 'utf8'), /^start,end,text/);
    assert.match(readFileSync(`${samplePath}.lrc`, 'utf8'), /^\[by:whisper\.cpp\]/);
    const jsonOutput = JSON.parse(readFileSync(`${samplePath}.json`, 'utf8'));
    assert.equal(jsonOutput.result.language, 'en');
    assert.ok(Array.isArray(jsonOutput.transcription) && jsonOutput.transcription.length > 0);

    const statusDuringRetention = api.getWhisperStatus();
    assert.equal(statusDuringRetention.active, 0);
    assert.equal(statusDuringRetention.queued, 0);
    await api.disposeWhisper();

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        prebuild: 'prebuilds/openharmony-arm64/default/nodejs_whisper.node',
        apiVersion: 2,
        transcription: true,
        tokens: tokens.length,
        outputs: ['txt', 'srt', 'vtt', 'csv', 'lrc', 'json'],
        progressEvents: progress.length,
        diagnostics: diagnostics.length,
      },
      assets: [],
    };
  } finally {
    await api.disposeWhisper().catch(() => {});
    rmSync(tmp, { recursive: true, force: true });
  }
}
