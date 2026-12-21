import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from 'node:zlib';

const upstream = '@medicomind/rolldown-compression';
const portPackage = '@ohos-npm-ports/medicomind-rolldown-compression';

function decompress(algorithm, data) {
  if (algorithm === 'gzip') return gunzipSync(data);
  if (algorithm === 'brotli') return brotliDecompressSync(data);
  return zstdDecompressSync(data);
}

export default async function test({ mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (process.platform === 'openharmony') {
    assert.ok(pkg.files.includes('rolldown-compression.openharmony-arm64.node'));
    const bundled = readFileSync(join(root, 'rolldown-compression.openharmony-arm64.node')).subarray(0, 20);
    assert.equal(bundled.toString('hex', 0, 4), '7f454c46');
    assert.equal(bundled[4], 2);
    assert.equal(bundled[5], 1);
    assert.equal(bundled.readUInt16LE(18), 183);
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.compression, 'function');
  assert.equal(typeof api.defineAlgorithm, 'function');
  const brotliOptions = api.defineAlgorithm('br', { quality: 5, windowBits: 18, sectionSize: 65536 });
  assert.equal(brotliOptions.algorithm, 'brotli');
  assert.equal(brotliOptions.options.quality, 5);
  assert.throws(() => api.compression({ algorithms: ['lz4'] }), /unknown algorithm/);
  assert.throws(() => api.defineAlgorithm('gzip', { level: 10 }), /invalid gzip level/);

  const esm = await import(pathToFileURL(join(root, 'dist', 'index.mjs')).href);
  assert.equal(typeof esm.compression, 'function');
  assert.equal(typeof esm.defineAlgorithm, 'function');

  const binding = requirePackage(join(root, 'index.js'));
  assert.equal(typeof binding.compressBuffers, 'function');
  assert.equal(binding.__napiBindingTarget, 'native');

  const algorithms = [
    { algorithm: 'gzip', level: 6 },
    { algorithm: 'brotli', level: 5, windowBits: 18, sectionSize: 65536 },
    { algorithm: 'zstd', level: 3 },
  ];
  const payload = Buffer.from('OpenHarmony native rolldown compression payload.\n'.repeat(512), 'utf8');
  const results = await binding.compressBuffers(
    [{ fileName: 'bundle.js', data: payload }, { fileName: 'empty.js', data: Buffer.alloc(0) }],
    algorithms,
    { concurrency: 2, skipIfLargerOrEqual: false },
  );
  assert.equal(results.length, algorithms.length * 2);
  for (let fileIndex = 0; fileIndex < 2; fileIndex++) {
    const input = fileIndex === 0 ? payload : Buffer.alloc(0);
    for (let algorithmIndex = 0; algorithmIndex < algorithms.length; algorithmIndex++) {
      const result = results[fileIndex * algorithms.length + algorithmIndex];
      assert.ok(result.error == null, String(result.error));
      assert.equal(result.skipped, false);
      assert.equal(result.originalSize, input.length);
      assert.equal(result.compressedSize, result.data.length);
      assert.deepEqual(decompress(result.algorithm, result.data), input);
    }
  }
  assert.ok(results[0].compressedSize < payload.length);

  const skipped = await binding.compressBuffers(
    [{ fileName: 'tiny.txt', data: Buffer.from('x') }],
    [{ algorithm: 'gzip', level: 6 }],
    { skipIfLargerOrEqual: true },
  );
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].skipped, true);
  assert.equal(skipped[0].data.length, 0);

  const emitted = new Map();
  const logs = [];
  const plugin = api.compression({
    algorithms: [
      'gzip',
      api.defineAlgorithm('brotli', { quality: 4, windowBits: 18, sectionSize: 65536 }),
      api.defineAlgorithm('zstd', { level: 3 }),
    ],
    include: /\.(js|css)$/,
    logLevel: 'info',
  });
  assert.equal(plugin.apply, 'build');
  assert.equal(typeof plugin.generateBundle, 'function');
  const context = {
    meta: {},
    debug: (message) => logs.push(message),
    info: (message) => logs.push(message),
    warn: (message) => logs.push(message),
    error: (message) => {
      throw message instanceof Error ? message : new Error(String(message));
    },
    emitFile: (asset) => {
      assert.equal(asset.type, 'asset');
      emitted.set(asset.fileName, Buffer.from(asset.source));
    },
  };
  const jsCode = `export const marker = "openharmony-compression";\n${'console.log("payload");\n'.repeat(200)}`;
  const cssCode = '.app { color: #ff0000; margin: 0; }\n'.repeat(120);
  const bundle = {
    'assets/app.js': { type: 'chunk', code: jsCode },
    'assets/app.css': { type: 'asset', source: cssCode },
    'assets/skip.bin': { type: 'asset', source: Buffer.alloc(256, 1) },
  };
  plugin.renderStart.call(context);
  await plugin.generateBundle.call(context, {}, bundle);
  const expected = [];
  for (const [fileName, input] of [
    ['assets/app.js', Buffer.from(jsCode)],
    ['assets/app.css', Buffer.from(cssCode)],
  ]) {
    for (const [algorithm, extension] of [['gzip', '.gz'], ['brotli', '.br'], ['zstd', '.zst']]) {
      const outputName = `${fileName}${extension}`;
      expected.push(outputName);
      const compressed = emitted.get(outputName);
      assert.ok(compressed, `missing emitted artifact ${outputName}`);
      assert.deepEqual(decompress(algorithm, compressed), input);
    }
  }
  expected.sort();
  assert.deepEqual([...emitted.keys()].sort(), expected);
  assert.deepEqual([...plugin.api.emittedFileNames()].sort(), expected);
  assert.equal(emitted.has('assets/skip.bin.gz'), false);

  return {
    result: {
      bindingTarget: binding.__napiBindingTarget,
      nativeAlgorithms: algorithms.map((entry) => entry.algorithm),
      batchResults: results.length,
      skippedIncompressible: true,
      pluginArtifacts: expected.length,
    },
    assets: [],
  };
}
