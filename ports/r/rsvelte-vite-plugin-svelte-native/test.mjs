import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@rsvelte/vite-plugin-svelte-native';
const portPackage = '@ohos-npm-ports/rsvelte-vite-plugin-svelte-native';
const nativeBindingName = 'rsvelte.openharmony-arm64.node';

const componentSource = `<script>
  let { name = 'world', count = $bindable(0) } = $props();
</script>
<h1 class="greeting">Hello {name}!</h1>
<button onclick={() => count += 1}>Clicks: {count}</button>
<style>
  .greeting { color: red; }
</style>`;

const moduleSource = `let count = $state(0);
export function increment() {
  count += 1;
}
export function current() {
  return count;
}`;

function assertArm64SharedObject(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(16), 3, 'binding must be a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function decodeDataUrl(url) {
  assert.match(url, /^data:application\/json;charset=utf-8;base64,/);
  return JSON.parse(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString('utf8'));
}

export default async function test({
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, './index.cjs');
  assert.equal(pkg.types, './index.d.ts');
  const packageRoot = dirname(manifestPath);
  for (const entry of [
    'envelope.js',
    'parse-envelope.js',
    'platform.cjs',
    'lib/bounds-check.js',
    'lib/source-map.js',
    'index.cjs',
    'index.d.ts',
  ]) {
    assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBindingName), 'published port must include the OpenHarmony binding');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.equal(range, version, `optionalDependencies["${name}"] must track ${version}`);
    }
    const binaryPath = join(packageRoot, nativeBindingName);
    assert.ok(existsSync(binaryPath), 'installed port is missing the OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertArm64SharedObject(binaryPath);
  }

  const platform = requirePackage(`${upstream}/platform.cjs`);
  if (mode === 'overrides') {
    assert.equal(platform.resolveTriple({ platform: 'openharmony', arch: 'arm64' }), 'openharmony-arm64');
  }
  assert.equal(
    platform.resolveTriple({
      platform: 'linux',
      arch: 'arm64',
      report: { getReport: () => ({ header: { glibcVersionRuntime: '2.35' } }) },
    }),
    'linux-arm64-gnu',
  );
  assert.equal(platform.resolveTriple({ platform: 'darwin', arch: 'x64' }), 'darwin-x64');
  assert.equal(platform.resolveTriple({ platform: 'win32', arch: 'x64' }), 'win32-x64-msvc');

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(typeof esm.compile, 'function');
  assert.equal(typeof esm.default.compile, 'function');
  for (const name of [
    'compile',
    'compileModule',
    'compileLegacy',
    'compileModuleLegacy',
    'compileEnvelope',
    'compileModuleEnvelope',
    'compileEnvelopeZeroCopy',
    'compileModuleEnvelopeZeroCopy',
    'compileBuffers',
    'compileModuleBuffers',
    'compileBatch',
    'compileBatchRaw',
    'compileAsync',
    'compileWithCssHash',
    'compileBatchAsync',
    'compileEnvelopeAsync',
    'compileBatchAsyncRaw',
    'decodeEnvelope',
    'decodeBatch',
    'preprocess',
    'svelte2tsx',
    'hmrDiff',
    'resolveId',
    'buildInfo',
    'parse',
    'parseEnvelope',
    'decodeParseEnvelope',
  ]) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  assert.match(api.VERSION, /^\d+\.\d+\.\d+/);

  if (process.platform === 'openharmony') {
    assert.equal(process.arch, 'arm64');
    assert.equal(mode, 'overrides');
    const binaryPath = join(packageRoot, nativeBindingName);
    const projectRequire = createRequire(join(packageRoot, 'package.json'));
    const projectLoaded = Object.keys(projectRequire.cache);
    assert.ok(
      projectLoaded.some((file) => resolve(file) === resolve(binaryPath)),
      `loader did not select ${nativeBindingName}: ${projectLoaded.filter((file) => file.endsWith('.node')).join(', ')}`,
    );
  }

  const build = api.buildInfo();
  assert.equal(typeof build.commit, 'string');
  assert.equal(typeof build.dirty, 'boolean');

  const client = api.compile(componentSource, {
    filename: 'App.svelte',
    generate: 'client',
  });
  assert.ok(client.js.code.includes('Hello'));
  assert.equal(client.metadata.runes, true);
  assert.ok(Array.isArray(client.warnings));
  assert.ok(client.css && client.css.code.includes('greeting'));
  assert.equal(typeof client.js.map.toUrl, 'function');
  const jsMap = JSON.parse(client.js.map.toString());
  assert.equal(jsMap.version, 3);
  assert.ok(jsMap.sources.some((source) => source.includes('App.svelte')));
  assert.equal(decodeDataUrl(client.js.map.toUrl()).version, 3);
  assert.ok(client.css.map.toUrl().startsWith('data:application/json;charset=utf-8;base64,'));

  const server = api.compile(componentSource, {
    filename: 'App.svelte',
    generate: 'server',
  });
  assert.ok(server.js.code.length > 0);
  assert.notEqual(server.js.code, client.js.code);

  let customElementCalls = 0;
  let cssOptionCalls = 0;
  let runesOptionCalls = 0;
  const custom = api.compile('<svelte:options customElement="ohos-widget" /><p>Custom</p>', {
    filename: 'Widget.svelte',
    generate: 'client',
    customElement: ({ filename }) => {
      customElementCalls += 1;
      assert.equal(filename, 'Widget.svelte');
      return true;
    },
    css: ({ filename }) => {
      cssOptionCalls += 1;
      assert.equal(filename, 'Widget.svelte');
      return 'injected';
    },
    runes: ({ filename }) => {
      runesOptionCalls += 1;
      assert.equal(filename, 'Widget.svelte');
      return true;
    },
  });
  assert.equal(customElementCalls, 1);
  assert.equal(cssOptionCalls, 1);
  assert.equal(runesOptionCalls, 1);
  assert.ok(custom.js.code.includes('ohos-widget'));

  const warningSource = '<img src="photo.png">';
  const warningResult = api.compile(warningSource, { filename: 'Image.svelte' });
  assert.ok(warningResult.warnings.length > 0, 'expected a warning for an img without alt');
  const seenWarnings = [];
  const filtered = api.compile(warningSource, {
    filename: 'Image.svelte',
    warningFilter: (warning) => {
      seenWarnings.push(warning);
      return false;
    },
  });
  assert.equal(filtered.warnings.length, 0);
  assert.equal(seenWarnings.length, warningResult.warnings.length);
  assert.equal(typeof seenWarnings[0].code, 'string');
  assert.equal(typeof seenWarnings[0].message, 'string');

  const modern = api.compile(componentSource, {
    filename: 'Modern.svelte',
    generate: 'client',
    modernAst: true,
  });
  assert.ok(modern.ast && typeof modern.ast === 'object');
  assert.ok(modern.js.code.includes('Hello'));
  assert.ok(modern.js.map.toUrl().startsWith('data:application/json;charset=utf-8;base64,'));

  assert.throws(
    () => api.compile(componentSource, { filename: 'Sync.svelte', cssHash: () => 'x' }),
    /compileAsync/,
  );
  assert.throws(
    () =>
      api.compileBatch([
        { source: componentSource, options: { filename: 'Sync.svelte', cssHash: () => 'x' } },
      ]),
    /compileBatch/,
  );

  let cssHashCalls = 0;
  const asyncClient = await api.compileAsync(componentSource, {
    filename: 'Async.svelte',
    generate: 'client',
    cssHash: ({ hash, css, name, filename }) => {
      cssHashCalls += 1;
      assert.equal(typeof hash, 'function');
      assert.equal(typeof css, 'string');
      assert.equal(typeof name, 'string');
      assert.ok(filename.endsWith('Async.svelte'));
      assert.equal(hash(css), hash(css));
      return 'ohos-scope';
    },
  });
  assert.equal(cssHashCalls, 1);
  assert.ok(asyncClient.js.code.includes('Hello'));
  assert.ok(asyncClient.css && asyncClient.css.code.includes('ohos-scope'));
  assert.ok(asyncClient.js.map.toUrl().startsWith('data:application/json;charset=utf-8;base64,'));

  const directScoped = await api.compileWithCssHash(
    '<p>Scoped</p><style>p { color: purple; }</style>',
    { filename: 'Scoped.svelte', generate: 'client' },
    ({ hash, css }) => {
      assert.equal(typeof hash(css), 'string');
      return 'direct-scope';
    },
  );
  assert.ok(directScoped.css.code.includes('direct-scope'));

  const moduleResult = api.compileModule(moduleSource, {
    filename: 'counter.svelte.js',
    generate: 'client',
  });
  assert.ok(moduleResult.js.code.includes('count'));
  assert.ok(moduleResult.js.map.toUrl().startsWith('data:application/json;charset=utf-8;base64,'));

  const batch = api.compileBatch([
    { source: componentSource, options: { filename: 'One.svelte', generate: 'client' } },
    { source: '<div>{#if}</div>', options: { filename: 'Broken.svelte' } },
    { source: componentSource, options: { filename: 'Two.svelte', generate: 'server' } },
  ]);
  assert.equal(batch.length, 3);
  assert.ok(batch[0].js.code.includes('Hello'));
  assert.ok(batch[1] instanceof Error);
  assert.ok(batch[2].js.code.length > 0);

  const modernBatch = api.compileBatch([
    { source: componentSource, options: { filename: 'ModernBatch.svelte', modernAst: true } },
  ]);
  assert.ok(modernBatch[0].js.map.toUrl().startsWith('data:application/json;charset=utf-8;base64,'));

  const batchAsync = await api.compileBatchAsync([
    { source: componentSource, options: { filename: 'AsyncOne.svelte' } },
    { source: '<p>Async two</p>', options: { filename: 'AsyncTwo.svelte' } },
  ]);
  assert.equal(batchAsync.length, 2);
  assert.ok(batchAsync[0].js.code.includes('Hello'));
  assert.ok(batchAsync[1].js.code.includes('Async two'));

  const envelope = api.compileEnvelope(componentSource, {
    filename: 'Envelope.svelte',
    generate: 'client',
  });
  assert.ok(envelope instanceof Uint8Array);
  const decoded = api.decodeEnvelope(envelope, componentSource);
  assert.ok(decoded.js.code.includes('Hello'));
  assert.ok(decoded.js.map.toUrl().startsWith('data:application/json;charset=utf-8;base64,'));

  const zeroCopy = api.compileEnvelopeZeroCopy(componentSource, {
    filename: 'Zero.svelte',
    generate: 'client',
  });
  assert.ok(api.decodeEnvelope(zeroCopy, componentSource).js.code.includes('Hello'));

  const moduleEnvelope = api.compileModuleEnvelope(moduleSource, {
    filename: 'counter.svelte.js',
  });
  assert.ok(api.decodeEnvelope(moduleEnvelope).js.code.includes('count'));

  const zeroModuleEnvelope = api.compileModuleEnvelopeZeroCopy(moduleSource, {
    filename: 'zero.svelte.js',
  });
  assert.ok(api.decodeEnvelope(zeroModuleEnvelope).js.code.includes('count'));

  const buffers = api.compileBuffers(componentSource, {
    filename: 'Buffers.svelte',
    generate: 'client',
  });
  assert.ok(buffers.js.code instanceof Uint8Array);
  assert.ok(Buffer.from(buffers.js.code).toString('utf8').includes('Hello'));
  assert.ok(Buffer.from(buffers.js.map).toString('utf8').includes('mappings'));
  const moduleBuffers = api.compileModuleBuffers(moduleSource, {
    filename: 'buffers.svelte.js',
  });
  assert.ok(Buffer.from(moduleBuffers.js.code).toString('utf8').includes('count'));

  const legacy = api.compileLegacy(componentSource, {
    filename: 'Legacy.svelte',
    generate: 'client',
  });
  assert.ok(legacy.js.code.includes('Hello'));
  const legacyModule = api.compileModuleLegacy(moduleSource, {
    filename: 'legacy.svelte.js',
  });
  assert.ok(legacyModule.js.code.includes('count'));

  const rawBatch = api.compileBatchRaw([
    { source: componentSource, options: { filename: 'RawOne.svelte' } },
    { source: '<p>Raw two</p>', options: { filename: 'RawTwo.svelte' } },
  ]);
  const decodedRawBatch = api.decodeBatch(rawBatch, [componentSource, '<p>Raw two</p>']);
  assert.equal(decodedRawBatch.length, 2);
  assert.ok(decodedRawBatch[0].js.code.includes('Hello'));
  assert.ok(decodedRawBatch[1].js.code.includes('Raw two'));

  const asyncEnvelope = await api.compileEnvelopeAsync(componentSource, {
    filename: 'AsyncEnvelope.svelte',
    generate: 'client',
  });
  assert.ok(api.decodeEnvelope(asyncEnvelope, componentSource).js.code.includes('Hello'));

  const asyncRawBatch = await api.compileBatchAsyncRaw([
    { source: '<p>Async raw</p>', options: { filename: 'AsyncRaw.svelte' } },
  ]);
  const decodedAsyncRawBatch = api.decodeBatch(asyncRawBatch, ['<p>Async raw</p>']);
  assert.equal(decodedAsyncRawBatch.length, 1);
  assert.ok(decodedAsyncRawBatch[0].js.code.includes('Async raw'));

  const modernAstJson = api.parse(componentSource, { modern: true });
  assert.equal(typeof modernAstJson, 'string');
  const modernAst = JSON.parse(modernAstJson);
  assert.equal(modernAst.type, 'Root');
  const legacyAst = JSON.parse(api.parse(componentSource));
  assert.notEqual(legacyAst.type, 'Root');
  const decodedAst = api.decodeParseEnvelope(api.parseEnvelope(componentSource, { modern: true }));
  assert.equal(decodedAst.type, 'Root');
  assert.equal(decodedAst.fragment.type, modernAst.fragment.type);
  assert.equal(decodedAst.fragment.nodes.length, modernAst.fragment.nodes.length);
  assert.equal(decodedAst.instance.type, 'Script');
  assert.equal(decodedAst.css.type, 'StyleSheet');

  const tsx = api.svelte2tsx(
    `<script lang="ts">
  let { name = 'world' }: { name?: string } = $props();
</script>
<h1>Hello {name}</h1>`,
    { filename: 'App.svelte' },
  );
  assert.equal(typeof tsx.code, 'string');
  assert.ok(tsx.code.includes('name'));
  assert.ok(Array.isArray(tsx.exportedNames.props));
  assert.ok(tsx.exportedNames.props.includes('name'));
  assert.ok(typeof tsx.map === 'object');

  const processed = await api.preprocess(
    '<script>let value = 1;</script>\n<p>{value}</p>\n<style>p { color: red; }</style>',
    [
      {
        name: 'port-test',
        markup: async ({ content }) => ({ code: content.replace('{value}', '{value + 1}') }),
        script: ({ content }) => ({ code: content.replace('let value = 1;', 'let value = 2;') }),
        style: ({ content }) => ({ code: content.replace('red', 'blue') }),
      },
    ],
    { filename: 'Pre.svelte' },
  );
  assert.ok(processed.code.includes('{value + 1}'));
  assert.ok(processed.code.includes('let value = 2;'));
  assert.ok(processed.code.includes('blue'));
  assert.ok(Array.isArray(processed.dependencies));

  const hmrSource = `<script module>export const MODE = 1;</script>
<script>let value = $state(0);</script>
<p>{value}</p>`;
  assert.deepEqual(api.hmrDiff(hmrSource, hmrSource), {
    change: 'unchanged',
    instanceChanged: false,
    moduleChanged: false,
  });
  assert.deepEqual(api.hmrDiff(hmrSource, hmrSource.replace('<p>{value}</p>', '<p>{value}!</p>')), {
    change: 'hot-update',
    instanceChanged: false,
    moduleChanged: false,
  });
  assert.deepEqual(api.hmrDiff(hmrSource, hmrSource.replace('$state(0)', '$state(1)')), {
    change: 'full-reload',
    instanceChanged: true,
    moduleChanged: false,
  });
  assert.deepEqual(api.hmrDiff(hmrSource, hmrSource.replace('MODE = 1', 'MODE = 2')), {
    change: 'full-reload',
    instanceChanged: false,
    moduleChanged: true,
  });

  const scratch = mkdtempSync(join(tmpdir(), 'rsvelte-port-test-'));
  try {
    const importer = join(scratch, 'App.svelte');
    const child = join(scratch, 'Child.svelte');
    writeFileSync(importer, '<p>App</p>');
    writeFileSync(child, '<p>Child</p>');
    const expectedChild = child.replace(/\\/g, '/');
    assert.deepEqual(api.resolveId(importer, './Child.svelte'), { resolved: expectedChild });
    assert.deepEqual(api.resolveId(importer, './Child'), { resolved: expectedChild });
    assert.deepEqual(api.resolveId(importer, './Child.svelte?raw'), { resolved: `${expectedChild}?raw` });
    assert.equal(api.resolveId(importer, 'some-package'), null);
    assert.equal(api.resolveId(importer, './Missing.svelte'), null);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      svelteVersion: api.VERSION,
      platform: process.platform,
      arch: process.arch,
      nativeBinding: true,
      exports: true,
      compileClient: true,
      compileServer: true,
      sourceMaps: true,
      dynamicOptions: true,
      warningFilter: true,
      modernAst: true,
      cssHash: true,
      compileModule: true,
      compileBatch: true,
      envelopes: true,
      parse: true,
      svelte2tsx: true,
      preprocess: true,
      hmrDiff: true,
      resolveId: true,
    },
    assets: [],
  };
}
