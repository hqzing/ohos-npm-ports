import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

const upstream = '@solidjs/compiler';
const portPackage = '@ohos-npm-ports/solidjs-compiler';
const slotPackage = '@ohos-npm-ports/solidjs-compiler-openharmony-arm64';
const nativeBinary = 'compiler.openharmony-arm64.node';
const apiNames = [
  'transform',
  'transformAsync',
  'projectTsrxForTypecheck',
  'transformDirectives',
  'transformDirectivesAsync',
  'transformLazy',
  'transformLazyAsync',
  'transformRefresh',
  'transformRefreshAsync',
  'transformSourceNames',
  'transformSourceNamesAsync',
];

function loaderTarget(source, platform, arch) {
  let selected;
  const module = { exports: {} };
  runInNewContext(source, {
    process: { platform, arch, env: {} },
    module,
    exports: module.exports,
    require(id) {
      if (id === 'fs' || id === 'node:fs') return { existsSync: () => false };
      if (id === 'path' || id === 'node:path') return path;
      if (
        id.startsWith('@solidjs/compiler-') ||
        id.startsWith('@ohos-npm-ports/solidjs-compiler-')
      ) {
        selected = id;
        return { transform() {} };
      }
      throw new Error(`unexpected require: ${id}`);
    },
    __dirname: '/installed/package',
    console,
  });
  return selected;
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const entry = resolvePackage(upstream);
  const root = dirname(entry);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], expectedVersion);
    for (const platform of [
      'darwin-x64',
      'darwin-arm64',
      'linux-x64-gnu',
      'linux-arm64-gnu',
      'win32-x64-msvc',
      'wasm32-wasi',
    ]) {
      const name = `@solidjs/compiler-${platform}`;
      assert.equal(pkg.optionalDependencies[name], version, `${name} drifted`);
    }
    assert.equal(existsSync(join(root, nativeBinary)), false);
    assert.equal(existsSync(join(root, 'compiler.node')), false);
  }

  const compiler = requirePackage(upstream);
  for (const name of apiNames) {
    assert.equal(typeof compiler[name], 'function', `missing public API ${name}`);
  }
  const esmModule = await importPackage(upstream);
  const esmCompiler = esmModule.default ?? esmModule;
  assert.equal(typeof esmCompiler.transform, 'function');

  const domSource = 'const view = <div id="main">Hello {name}</div>;';
  const domOptions = { filename: 'App.jsx', moduleName: 'r-dom' };
  const dom = compiler.transform(domSource, domOptions);
  assert.ok(dom.code.includes('import { template as _$template } from "r-dom";'));
  assert.ok(dom.code.includes('import { insert as _$insert } from "r-dom";'));
  assert.ok(dom.code.includes('Hello '));
  assert.ok(dom.code.includes('_$insert(_el$, name, null);'));
  assert.equal(dom.map, null);
  assert.deepEqual(await compiler.transformAsync(domSource, domOptions), dom);
  assert.equal(esmCompiler.transform(domSource, domOptions).code, dom.code);

  const hydrate = compiler.transform('const view = <div>{count()}</div>;', {
    filename: 'App.jsx',
    moduleName: 'r-dom',
    generate: 'dom',
    hydratable: true,
    dev: true,
  });
  assert.ok(hydrate.code.includes('_$getNextElement'));
  assert.ok(hydrate.code.includes('_$scope'));

  const ssr = compiler.transform(
    'const view = <section><h1>{title}</h1></section>;',
    {
      filename: 'entry-server.jsx',
      generate: 'ssr',
      hydratable: true,
    },
  );
  assert.ok(ssr.code.includes('from "@solidjs/web"'));
  assert.ok(ssr.code.includes('_$ssr'));
  assert.ok(ssr.code.includes('</h1></section>'));

  const universal = compiler.transform('const view = <box><span>{label()}</span></box>;', {
    filename: 'scene.jsx',
    moduleName: 'renderer',
    generate: 'universal',
  });
  assert.ok(universal.code.includes('from "renderer"'));
  assert.ok(universal.code.includes('_$createElement("box")'));
  assert.ok(universal.code.includes('_$insert(_el$2, label)'));

  const dynamic = compiler.transform('const view = <div><span>{label()}</span></div>;', {
    filename: 'hybrid.jsx',
    moduleName: 'renderer',
    generate: 'dynamic',
    renderers: [{ name: 'dom', moduleName: 'r-dom', elements: ['div', 'span'] }],
  });
  assert.ok(dynamic.code.includes('from "r-dom"'));
  assert.ok(dynamic.code.includes('_$template'));
  assert.ok(dynamic.code.includes('_$insert(_el$2, label)'));

  const sourceMapped = compiler.transform('const view = <div>{value()}</div>;', {
    filename: 'Map.jsx',
    moduleName: 'r-dom',
    generate: 'dom',
    sourceMap: true,
  });
  const map = JSON.parse(sourceMapped.map);
  assert.equal(map.version, 3);
  assert.equal(map.sources[0], 'Map.jsx');
  assert.equal(map.sourcesContent[0], 'const view = <div>{value()}</div>;');

  const cssText = '.card { color: red } .unused { color: blue }';
  const tsrxSource = [
    'export function Card({ label }: { label: string }) @{',
    '  <>',
    `    <style>${cssText}</style>`,
    '    <section class="card">{label}</section>',
    '  </>',
    '}',
    '',
  ].join('\n');
  const tsrx = compiler.transform(tsrxSource, {
    filename: 'Card.tsrx',
    moduleName: 'r-dom',
  });
  assert.match(tsrx.cssHash, /^tsrx-[0-9a-f]{8}$/);
  assert.ok(tsrx.css.includes(`.card.${tsrx.cssHash}`));
  assert.ok(tsrx.css.includes('(unused) .unused'));
  assert.ok(tsrx.code.includes(tsrx.cssHash));
  assert.ok(!tsrx.code.includes('<style'));
  const plain = compiler.transform('export const view = <div />;', {
    filename: 'plain.tsx',
    moduleName: 'r-dom',
  });
  assert.equal(plain.css, undefined);
  assert.equal(plain.cssHash, undefined);
  const emptyTsrx = compiler.transform('export const view = <div />;', {
    filename: 'empty.tsrx',
    moduleName: 'r-dom',
  });
  assert.equal(emptyTsrx.css, '');
  assert.equal(emptyTsrx.cssHash, null);

  const projection = compiler.projectTsrxForTypecheck(tsrxSource, { filename: 'Card.tsrx' });
  assert.match(projection.code, /<section class="card/);
  assert.match(projection.cssHash, /^tsrx-[0-9a-f]{8}$/);
  assert.ok(projection.css.includes(`.card.${projection.cssHash}`));
  assert.ok(projection.mappings.length > 0);
  const projectionMap = JSON.parse(projection.map);
  assert.deepEqual(projectionMap.sources, ['Card.tsrx']);
  assert.equal(projectionMap.sourcesContent[0], tsrxSource);
  const cssRegion = projection.embeddedRegions.find((region) => region.kind === 'css');
  assert.ok(cssRegion);
  assert.equal(cssRegion.content, cssText);
  assert.equal(tsrxSource.slice(cssRegion.start, cssRegion.end), cssText);

  const directiveSource = '"use server";\nexport async function loadUser(id) { return { id }; }\n';
  const directiveOptions = {
    filename: '/project/src/api.ts',
    root: '/project',
    mode: 'server',
  };
  const server = compiler.transformDirectives(directiveSource, directiveOptions);
  assert.equal(server.valid, true);
  assert.deepEqual(server.functions, [
    { id: 'loadUser-9832c6f0', name: 'loadUser', exports: ['loadUser'] },
  ]);
  assert.ok(server.code.includes('registerServerReference_1("loadUser-9832c6f0"'));
  assert.deepEqual(await compiler.transformDirectivesAsync(directiveSource, directiveOptions), server);
  const client = compiler.transformDirectives(directiveSource, {
    ...directiveOptions,
    mode: 'client',
  });
  assert.equal(client.valid, true);
  assert.deepEqual(client.functions, server.functions);
  assert.ok(client.code.includes('createServerReference_1("loadUser-9832c6f0")'));
  assert.ok(!client.code.includes('return { id }'));
  const noDirective = compiler.transformDirectives('export const value = 1;\n', directiveOptions);
  assert.equal(noDirective.valid, false);
  assert.deepEqual(noDirective.functions, []);
  assert.match(noDirective.code, /export const value = 1;/);

  const lazySource =
    'import { lazy } from "solid-js";\nconst Content = lazy(() => import("./Content.tsx"));\n';
  const lazyOptions = { filename: 'src/App.jsx' };
  const lazy = compiler.transformLazy(lazySource, lazyOptions);
  assert.ok(lazy.code.includes('"__SOLID_LAZY_MODULE__:./Content.tsx"'));
  assert.deepEqual(await compiler.transformLazyAsync(lazySource, lazyOptions), lazy);
  assert.equal(compiler.transformLazy(lazySource, {}).code, lazySource);

  const refreshSource = [
    'import { render } from "@solidjs/web";',
    'function App() { return <div>{count()}</div>; }',
    'render(() => <App />, root);',
    '',
  ].join('\n');
  const refreshOptions = { filename: 'src/App.jsx', bundler: 'vite', jsx: false };
  const refresh = compiler.transformRefresh(refreshSource, refreshOptions);
  assert.ok(refresh.code.includes('_$$component(_REGISTRY, "App"'));
  assert.ok(refresh.code.includes('location: "src/App.jsx:2:0"'));
  assert.ok(refresh.code.includes('import.meta.hot.dispose'));
  assert.ok(refresh.code.includes('_$$refresh("vite", import.meta.hot, _REGISTRY)'));
  assert.deepEqual(await compiler.transformRefreshAsync(refreshSource, refreshOptions), refresh);
  const overrideRefresh = compiler.transformRefresh('export const App = () => <div />;\n', {
    ...refreshOptions,
    importSource: 'solid-js/refresh',
  });
  assert.ok(overrideRefresh.code.includes('from "solid-js/refresh"'));
  assert.ok(!overrideRefresh.code.includes('"solid-refresh"'));

  const sourceNamesSource = [
    'import { createSignal, createMemo } from "solid-js";',
    'const [count, setCount] = createSignal(0);',
    'const doubled = createMemo(() => count());',
    '',
  ].join('\n');
  const sourceNamesOptions = { filename: 'src/state.ts', locations: false };
  const names = compiler.transformSourceNames(sourceNamesSource, sourceNamesOptions);
  assert.ok(names.code.includes('createSignal(0, { name: "count" })'));
  assert.ok(names.code.includes('createMemo(() => count(), { name: "doubled" })'));
  assert.deepEqual(
    await compiler.transformSourceNamesAsync(sourceNamesSource, sourceNamesOptions),
    names,
  );

  assert.throws(() => compiler.transform(42), /expects source code as a string/);
  assert.throws(
    () => compiler.transform('const value = 1;', { unsupportedOption: true }),
    /unknown option/,
  );
  assert.throws(
    () =>
      compiler.transformDirectives('const value = 1;', {
        filename: 'api.ts',
        mode: 'invalid',
      }),
    /must be "server" or "client"/,
  );
  assert.throws(
    () => compiler.transformRefresh('const value = 1;', { filename: 'App.jsx', jsx: true }),
    /does not support `jsx: true`/,
  );
  assert.throws(() => compiler.transform('const = ;', { filename: 'bad.jsx' }), /Unexpected token/);
  await assert.rejects(
    () => compiler.transformAsync('const = ;', { filename: 'bad.jsx' }),
    /Unexpected token/,
  );

  if (mode === 'overrides') {
    const loaderSource = readFileSync(entry, 'utf8');
    assert.equal(loaderTarget(loaderSource, 'openharmony', 'arm64'), slotPackage);
    assert.equal(
      loaderTarget(loaderSource, 'linux', 'arm64'),
      '@solidjs/compiler-linux-arm64-gnu',
    );
    assert.equal(loaderTarget(loaderSource, 'linux', 'x64'), '@solidjs/compiler-linux-x64-gnu');
    assert.equal(loaderTarget(loaderSource, 'darwin', 'arm64'), '@solidjs/compiler-darwin-arm64');
    assert.equal(loaderTarget(loaderSource, 'darwin', 'x64'), '@solidjs/compiler-darwin-x64');
    assert.equal(loaderTarget(loaderSource, 'win32', 'x64'), '@solidjs/compiler-win32-x64-msvc');
    assert.equal(
      loaderTarget(loaderSource, 'freebsd', 'x64'),
      '@solidjs/compiler-wasm32-wasi',
    );
  }

  let openharmonySlot = false;
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const slotEntry = resolvePackage(slotPackage);
    const slotRoot = dirname(slotEntry);
    const slotManifest = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, nativeBinary);
    assert.ok(slotManifest.files.includes(nativeBinary));
    assert.ok(slotManifest.files.includes('LICENSE'));
    assert.equal(pkg.optionalDependencies[slotPackage], expectedVersion);
    const binary = join(slotRoot, nativeBinary);
    const stat = lstatSync(binary);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    const bytes = readFileSync(binary);
    assert.deepEqual([...bytes.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
    assert.equal(bytes[4], 2, 'binding is not 64-bit ELF');
    assert.equal(bytes[5], 1, 'binding is not little-endian ELF');
    assert.equal(bytes.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
    assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')), 'N-API symbol missing');
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(realpathSync(binary)),
      `OpenHarmony loader did not load the slot binding: ${loaded.join(', ')}`,
    );
    const slotBinding = requirePackage(slotPackage);
    for (const name of [
      'transform',
      'projectTsrxForTypecheck',
      'transformDirectives',
      'transformLazy',
      'transformRefresh',
      'transformSourceNames',
    ]) {
      assert.equal(typeof slotBinding[name], 'function', `missing slot binding export ${name}`);
    }
    const direct = slotBinding.transform('const view = <div>Hello</div>;', {
      filename: 'Direct.jsx',
      moduleName: 'r-dom',
    });
    assert.match(direct.code, /Hello/);
    assert.equal(statSync(binary).size, stat.size);
    openharmonySlot = true;
  }

  return {
    result: {
      apiCount: apiNames.length,
      dom: true,
      hydratableDev: true,
      ssr: true,
      universal: true,
      dynamic: true,
      sourceMap: map.sources[0] === 'Map.jsx',
      tsrx: tsrx.cssHash.startsWith('tsrx-'),
      projection: projection.mappings.length > 0,
      directivesServer: server.valid,
      directivesClient: client.valid,
      lazy: lazy.code.includes('__SOLID_LAZY_MODULE__'),
      refresh: refresh.code.includes('_$$component'),
      sourceNames: names.code.includes('name: "count"'),
      validation: true,
      openharmonySlot,
    },
    assets: [],
  };
}
