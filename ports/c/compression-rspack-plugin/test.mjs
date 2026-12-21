// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 0.2.0 publishes native bindings only for darwin-arm64, darwin-x64, linux-arm64-gnu, linux-x64-gnu, and linux-x64-musl, so its eager index.cjs loader cannot load the plugin on win32 in either baseline or override mode.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  brotliDecompressSync,
  constants as zlibConstants,
  deflateRaw as zlibDeflateRaw,
  gunzipSync,
  inflateRawSync,
  inflateSync,
} from 'node:zlib';

const upstream = 'compression-rspack-plugin';
const portPackage = '@ohos-npm-ports/compression-rspack-plugin';
const nativeBinary = 'compression-rspack-plugin.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

async function executePlugin(plugin, files) {
  const assets = new Map();
  for (const [name, data] of Object.entries(files)) {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    assets.set(name, {
      name,
      source: { buffer: () => buffer, source: () => buffer },
      info: {},
    });
  }
  const emitted = new Map();
  const warnings = [];
  const errors = [];
  const printTaps = new Map();
  let processAssets;
  const compilation = {
    warnings,
    errors,
    hooks: {
      processAssets: {
        tapPromise(options, callback) {
          assert.equal(typeof options.name, 'string');
          assert.equal(typeof options.stage, 'number');
          assert.equal(options.additionalAssets, true);
          processAssets = callback;
        },
      },
      statsPrinter: {
        tap(name, callback) {
          assert.equal(typeof name, 'string');
          callback({
            hooks: {
              print: {
                for(key) {
                  return {
                    tap(tapName, fn) {
                      assert.equal(typeof tapName, 'string');
                      printTaps.set(key, fn);
                    },
                  };
                },
              },
            },
          });
        },
      },
    },
    getAssets() {
      return [...assets.values()];
    },
    getAsset(name) {
      return assets.get(name);
    },
    updateAsset(name, updateSource, updateInfo) {
      const asset = assets.get(name);
      assert.ok(asset, `missing asset ${name}`);
      const source = updateSource(asset.source);
      if (source !== undefined) asset.source = source;
      if (updateInfo) {
        const info = updateInfo(asset.info);
        if (info !== undefined) asset.info = info;
      }
    },
    emitAsset(name, source, info = {}) {
      assert.ok(!emitted.has(name), `duplicate emitted asset ${name}`);
      assert.ok(!assets.has(name), `emitted asset collides with original ${name}`);
      emitted.set(name, { source, info });
    },
    deleteAsset(name) {
      assets.delete(name);
    },
    getPath(template, data) {
      assert.equal(typeof template, 'string');
      const filename = data.filename;
      const slash = filename.lastIndexOf('/');
      const dir = slash === -1 ? '' : filename.slice(0, slash + 1);
      const base = slash === -1 ? filename : filename.slice(slash + 1);
      const dot = base.lastIndexOf('.');
      const name = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : '';
      return template
        .replace(/\[path\]/g, dir)
        .replace(/\[base\]/g, base)
        .replace(/\[name\]/g, name)
        .replace(/\[ext\]/g, ext);
    },
  };
  const compiler = {
    rspack: {
      Compilation: { PROCESS_ASSETS_STAGE_OPTIMIZE_TRANSFER: 700 },
      ModuleFilenameHelpers: {
        matchObject(options, filename) {
          const matchRule = (rule) => {
            if (rule instanceof RegExp) return rule.test(filename);
            if (typeof rule === 'string') return filename.includes(rule);
            if (Array.isArray(rule)) return rule.some(matchRule);
            throw new Error(`unsupported rule ${String(rule)}`);
          };
          if (options.test !== undefined && !matchRule(options.test)) return false;
          if (options.include !== undefined && !matchRule(options.include)) return false;
          if (options.exclude !== undefined && matchRule(options.exclude)) return false;
          return true;
        },
      },
      sources: {
        RawSource: class RawSource {
          constructor(source, convertToBuffer) {
            this._buffer = Buffer.isBuffer(source) ? source : Buffer.from(source);
            this._convert = convertToBuffer;
          }
          source() {
            return this._buffer;
          }
          buffer() {
            return this._buffer;
          }
          size() {
            return this._buffer.length;
          }
        },
      },
    },
    hooks: {
      thisCompilation: {
        tap(name, callback) {
          assert.equal(typeof name, 'string');
          callback(compilation);
        },
      },
    },
  };
  plugin.apply(compiler);
  assert.equal(typeof processAssets, 'function');
  assert.equal(typeof printTaps.get('asset.info.compressed'), 'function');
  const flag = printTaps.get('asset.info.compressed');
  const green = (value) => `<green>${value}</green>`;
  const formatFlag = (value) => `[${value}]`;
  assert.equal(flag(true, { green, formatFlag }), '<green>[compressed]</green>');
  assert.equal(flag(false, { green, formatFlag }), undefined);
  await processAssets();
  const output = new Map();
  for (const [name, { source, info }] of emitted) {
    assert.equal(info.compressed, true, `${name} must be marked compressed`);
    output.set(name, Buffer.from(source.source()));
  }
  return { assets, emitted: output, warnings, errors };
}

export default async function test({
  projectDir,
  importPackage,
  requirePackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  assert.ok(existsSync(manifestPath), `missing installed manifest: ${manifestPath}`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published manifest must declare files');
    assert.ok(pkg.files.includes(nativeBinary), `published files must include ${nativeBinary}`);
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    const optional = Object.entries(pkg.optionalDependencies ?? {});
    assert.ok(optional.length > 0, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of optional) {
      assert.equal(range, version, `optionalDependencies["${name}"] must track ${version}`);
    }
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.cjs'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
  }

  const entryScript = `
import { CompressionRspackPlugin } from 'compression-rspack-plugin';
const plugin = new CompressionRspackPlugin({ test: /\\.js$/ });
console.log(JSON.stringify({
  pluginName: CompressionRspackPlugin.PLUGIN_NAME,
  hasApply: typeof plugin.apply === 'function',
  defaultAlgorithm: plugin.opts.algorithm,
  defaultFilename: plugin.opts.filename,
}));
`;
  const entry = run(process.execPath, ['--input-type=module', '-e', entryScript], {
    cwd: projectDir,
    capture: true,
  });
  const entryInfo = JSON.parse(entry.stdout.trim());
  assert.equal(entryInfo.pluginName, 'CompressionRspackPlugin');
  assert.equal(entryInfo.hasApply, true);
  assert.equal(entryInfo.defaultAlgorithm, 'gzip');
  assert.equal(entryInfo.defaultFilename, '[path][base].gz');

  const { CompressionRspackPlugin } = await importPackage(join(packageRoot, 'dist', 'index.js'));
  assert.equal(CompressionRspackPlugin.PLUGIN_NAME, 'CompressionRspackPlugin');
  assert.throws(() => new CompressionRspackPlugin({ algorithm: 'missing-algorithm' }), /is not found in "zlib"/);
  assert.throws(() => new CompressionRspackPlugin({ unsupportedOption: true }));

  const binding = requirePackage(join(packageRoot, 'index.cjs'));
  assert.equal(typeof binding.compressAssets, 'function');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith(`/${nativeBinary}`));
    assert.ok(
      loadedBindings.length > 0,
      `OpenHarmony loader did not select the packaged binding: ${Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node')).join(', ')}`,
    );
  }
  const payload = Buffer.from('OpenHarmony native compression payload with repeated content.\n'.repeat(512), 'utf8');
  const algorithms = [
    { algorithm: 'gzip', level: 6, filename: 'a.txt', decompress: gunzipSync },
    { algorithm: 'brotliCompress', level: 5, filename: 'b.txt', decompress: brotliDecompressSync },
    { algorithm: 'deflate', level: 6, filename: 'c.txt', decompress: inflateSync },
    { algorithm: 'deflateRaw', level: 6, filename: 'd.txt', decompress: inflateRawSync },
  ];
  for (const entry of algorithms) {
    const results = binding.compressAssets(
      [{ name: entry.filename, buffer: payload }],
      { algorithm: entry.algorithm, level: entry.level },
    );
    assert.ok(Array.isArray(results));
    assert.equal(results.length, 1);
    const [result] = results;
    assert.equal(result.name, entry.filename);
    assert.equal(result.algorithm, entry.algorithm);
    assert.equal(result.originalSize, payload.length);
    assert.equal(result.compressedSize, result.buffer.length);
    assert.ok(result.compressedSize < payload.length, `${entry.algorithm} must reduce the payload size`);
    assert.deepEqual(Buffer.from(entry.decompress(result.buffer)), payload);
  }
  const batch = binding.compressAssets(
    [
      { name: 'first.txt', buffer: payload },
      { name: 'second.txt', buffer: Buffer.from('second parallel input\n'.repeat(256), 'utf8') },
    ],
    { algorithm: 'gzip', level: 1 },
  );
  assert.deepEqual(batch.map((result) => result.name), ['first.txt', 'second.txt']);
  for (const result of batch) {
    assert.deepEqual(gunzipSync(result.buffer), result.name === 'first.txt'
      ? payload
      : Buffer.from('second parallel input\n'.repeat(256), 'utf8'));
  }
  assert.throws(
    () => binding.compressAssets([{ name: 'bad.txt', buffer: payload }], { algorithm: 'gzip', level: 10 }),
    /out of range/,
  );
  assert.throws(
    () => binding.compressAssets([{ name: 'bad.txt', buffer: payload }], { algorithm: 'lzma' }),
    /unsupported algorithm/,
  );

  const jsPayload = Buffer.from('export const marker = "openharmony-compression";\n'.repeat(200), 'utf8');
  const incompressible = Buffer.alloc(1024);
  for (let index = 0; index < 32; index += 1) {
    createHash('sha256').update(`incompressible-${index}`).digest().copy(incompressible, index * 32);
  }
  const gzipPlugin = new CompressionRspackPlugin({
    test: /\.(js|txt)$/,
    threshold: 16,
    minRatio: 0.8,
    deleteOriginalAssets: false,
  });
  const gzipRun = await executePlugin(gzipPlugin, {
    'assets/app.js': jsPayload,
    'assets/tiny.txt': Buffer.from('tiny'),
    'assets/random.txt': incompressible,
    'assets/image.png': Buffer.alloc(2048, 1),
  });
  assert.deepEqual([...gzipRun.emitted.keys()], ['assets/app.js.gz']);
  assert.deepEqual(gunzipSync(gzipRun.emitted.get('assets/app.js.gz')), jsPayload);
  assert.equal(gzipRun.assets.has('assets/app.js'), true);
  assert.equal(gzipRun.assets.get('assets/app.js').info.related?.gzipped, 'assets/app.js.gz');
  assert.equal(gzipRun.assets.has('assets/image.png'), true);
  assert.equal(gzipRun.assets.has('assets/tiny.txt'), true);
  assert.deepEqual(gzipRun.warnings, []);
  assert.deepEqual(gzipRun.errors, []);

  const brotliPlugin = new CompressionRspackPlugin({
    algorithm: 'brotliCompress',
    test: /\.js$/,
    threshold: 16,
    deleteOriginalAssets: true,
    compressionOptions: {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
    },
  });
  const brotliRun = await executePlugin(brotliPlugin, { 'assets/app.js': jsPayload });
  assert.deepEqual([...brotliRun.emitted.keys()], ['assets/app.js.br']);
  assert.deepEqual(brotliDecompressSync(brotliRun.emitted.get('assets/app.js.br')), jsPayload);
  assert.equal(brotliRun.assets.has('assets/app.js'), false);

  const customPlugin = new CompressionRspackPlugin({
    algorithm: zlibDeflateRaw,
    filename: '[path][base].zz',
    test: /\.js$/,
    threshold: 16,
    minRatio: 0.8,
    deleteOriginalAssets: false,
  });
  const customRun = await executePlugin(customPlugin, { 'assets/app.js': jsPayload });
  assert.deepEqual([...customRun.emitted.keys()], ['assets/app.js.zz']);
  assert.deepEqual(inflateRawSync(customRun.emitted.get('assets/app.js.zz')), jsPayload);
  assert.equal(customRun.assets.has('assets/app.js'), true);
  assert.equal(customRun.assets.get('assets/app.js').info.related?.zzed, 'assets/app.js.zz');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      pluginName: CompressionRspackPlugin.PLUGIN_NAME,
      packageEntry: entryInfo.pluginName,
      nativeAlgorithms: algorithms.map((entry) => entry.algorithm),
      nativeBatch: batch.length,
      gzipArtifacts: gzipRun.emitted.size,
      brotliArtifacts: brotliRun.emitted.size,
      customArtifacts: customRun.emitted.size,
      thresholdEnforced: true,
      minRatioEnforced: true,
      deleteOriginal: true,
      relatedNames: true,
    },
    assets: [],
  };
}
