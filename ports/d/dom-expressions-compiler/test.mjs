import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

const upstream = '@dom-expressions/compiler';
const portPackage = '@ohos-npm-ports/dom-expressions-compiler';
const slotPackage = '@ohos-npm-ports/dom-expressions-compiler-openharmony-arm64';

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
      if (id.startsWith('@dom-expressions/compiler-') || id.startsWith('@ohos-npm-ports/dom-expressions-compiler-')) {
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

export default async function test({ projectDir, mode, version, revision, requirePackage, importPackage, resolvePackage }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const entry = resolvePackage(upstream);
  const root = dirname(entry);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  const compiler = requirePackage(upstream);
  const apiNames = [
    'transform',
    'transformAsync',
    'transformDirectives',
    'transformDirectivesAsync',
    'transformLazy',
    'transformLazyAsync',
    'transformRefresh',
    'transformRefreshAsync',
  ];
  for (const name of apiNames) assert.equal(typeof compiler[name], 'function', `missing public API ${name}`);
  const esmModule = await importPackage(upstream);
  const esmCompiler = esmModule.default ?? esmModule;
  assert.equal(typeof esmCompiler.transform, 'function');

  const domSource = 'const view = <div class="box" onClick={() => setCount(count() + 1)}>Hello {name()}</div>;';
  const domOptions = {
    filename: 'App.jsx',
    moduleName: 'dom',
    generate: 'dom',
    delegateEvents: true,
    delegatedEvents: ['click'],
  };
  const dom = compiler.transform(domSource, domOptions);
  assert.ok(dom.code.includes('import { template as _$template } from "dom";'));
  assert.ok(dom.code.includes('delegateEvents'));
  assert.ok(dom.code.includes('Hello '));
  assert.equal(dom.map, null);
  assert.deepEqual(await compiler.transformAsync(domSource, domOptions), dom);
  assert.equal(esmCompiler.transform(domSource, domOptions).code, dom.code);

  const hydrate = compiler.transform('const view = <div>{count()}</div>;', {
    filename: 'App.jsx',
    moduleName: 'dom',
    generate: 'dom',
    hydratable: true,
    dev: true,
  });
  assert.ok(hydrate.code.includes('_$getNextElement'));
  assert.ok(hydrate.code.includes('_$scope'));

  const ssr = compiler.transform('const view = <section><h1>{title}</h1><p>Body</p></section>;', {
    filename: 'entry-server.jsx',
    moduleName: 'dom/server',
    generate: 'ssr',
    hydratable: true,
  });
  assert.ok(ssr.code.includes('from "dom/server"'));
  assert.ok(ssr.code.includes('_$ssr'));
  assert.ok(ssr.code.includes('</h1><p>Body</p></section>'));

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
    renderers: [{ name: 'dom', moduleName: 'dom', elements: ['div', 'span'] }],
  });
  assert.ok(dynamic.code.includes('from "dom"'));
  assert.ok(dynamic.code.includes('_$template'));
  assert.ok(dynamic.code.includes('_$insert(_el$2, label)'));

  const sourceMapped = compiler.transform('const view = <div>{value()}</div>;', {
    filename: 'Map.jsx',
    moduleName: 'dom',
    generate: 'dom',
    sourceMap: true,
  });
  const map = JSON.parse(sourceMapped.map);
  assert.equal(map.version, 3);
  assert.equal(map.sources[0], 'Map.jsx');
  assert.equal(map.sourcesContent[0], 'const view = <div>{value()}</div>;');

  const directiveSource = '"use server";\nexport async function loadUser(id) { return { id }; }\n';
  const directiveOptions = { filename: '/project/src/api.ts', root: '/project', mode: 'server' };
  const server = compiler.transformDirectives(directiveSource, directiveOptions);
  assert.equal(server.valid, true);
  assert.deepEqual(server.functions, [{ id: '9832c6f0-0', name: 'loadUser', exports: ['loadUser'] }]);
  assert.ok(server.code.includes('registerServerReference_1("9832c6f0-0"'));
  assert.ok(server.code.includes('createServerReference_1'));
  assert.deepEqual(await compiler.transformDirectivesAsync(directiveSource, directiveOptions), server);
  const client = compiler.transformDirectives(directiveSource, { ...directiveOptions, mode: 'client' });
  assert.equal(client.valid, true);
  assert.deepEqual(client.functions, [{ id: '9832c6f0-0', name: 'loadUser', exports: ['loadUser'] }]);
  assert.ok(client.code.includes('createServerReference_1("9832c6f0-0")'));
  assert.ok(!client.code.includes('return { id }'));
  const noDirective = compiler.transformDirectives('export const value = 1;\n', directiveOptions);
  assert.equal(noDirective.valid, false);
  assert.deepEqual(noDirective.functions, []);
  assert.match(noDirective.code, /export const value = 1;/);

  const lazySource = 'import { lazy } from "solid-js";\nconst Content = lazy(() => import("./Content.tsx"));\n';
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
  const refreshOptions = { filename: 'src/App.jsx', bundler: 'esm', jsx: false };
  const refresh = compiler.transformRefresh(refreshSource, refreshOptions);
  assert.ok(refresh.code.includes('_$$component(_REGISTRY, "App"'));
  assert.ok(refresh.code.includes('location: "src/App.jsx:2:0"'));
  assert.ok(refresh.code.includes('import.meta.hot.dispose'));
  assert.ok(refresh.code.includes('_$$refresh("esm", import.meta.hot, _REGISTRY)'));
  assert.deepEqual(await compiler.transformRefreshAsync(refreshSource, refreshOptions), refresh);

  assert.throws(() => compiler.transform(42), /expects source code as a string/);
  assert.throws(() => compiler.transform('const value = 1;', { unsupportedOption: true }), /unknown option/);
  assert.throws(
    () => compiler.transformDirectives('const value = 1;', { filename: 'api.ts', mode: 'invalid' }),
    /must be "server" or "client"/,
  );
  assert.throws(
    () => compiler.transformRefresh('const value = 1;', { filename: 'App.jsx', jsx: true }),
    /does not support `jsx: true`/,
  );
  assert.throws(() => compiler.transform('const = ;', { filename: 'bad.jsx' }), /Unexpected token/);
  await assert.rejects(() => compiler.transformAsync('const = ;', { filename: 'bad.jsx' }), /Unexpected token/);

  if (mode === 'overrides') {
    const loaderSource = readFileSync(entry, 'utf8');
    assert.equal(
      loaderTarget(loaderSource, 'openharmony', 'arm64'),
      '@ohos-npm-ports/dom-expressions-compiler-openharmony-arm64',
    );
    assert.equal(loaderTarget(loaderSource, 'linux', 'arm64'), '@dom-expressions/compiler-linux-arm64-gnu');
    assert.equal(loaderTarget(loaderSource, 'linux', 'x64'), '@dom-expressions/compiler-linux-x64-gnu');
    assert.equal(loaderTarget(loaderSource, 'darwin', 'arm64'), '@dom-expressions/compiler-darwin-arm64');
    assert.equal(loaderTarget(loaderSource, 'win32', 'x64'), '@dom-expressions/compiler-win32-x64-msvc');
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const slotEntry = resolvePackage(slotPackage);
    const slotRoot = dirname(slotEntry);
    const slotManifest = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, 'compiler.openharmony-arm64.node');
    assert.ok(slotManifest.files.includes(slotManifest.main));
    assert.equal(pkg.optionalDependencies[slotPackage], expectedVersion);
    const binary = join(slotRoot, slotManifest.main);
    assert.ok(lstatSync(binary).isFile(), 'OpenHarmony binding must be a regular file');
    assert.ok(statSync(binary).size > 0, 'OpenHarmony binding is empty');
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => realpathSync(file) === realpathSync(binary)),
      `OpenHarmony loader did not load the slot binding: ${loaded.join(', ')}`,
    );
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
      directivesServer: server.valid,
      directivesClient: client.valid,
      lazy: lazy.code.includes('__SOLID_LAZY_MODULE__'),
      refresh: refresh.code.includes('_$$component'),
      validation: true,
    },
    assets: [],
  };
}
