// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: The upstream Windows native binding panics while converting valid Flow input, so the upstream baseline cannot run on win32.
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const upstream = 'fast-flow-transform';
const portPackage = '@ohos-npm-ports/fast-flow-transform';
const nativeBinary = 'binding/fast-flow-transform.openharmony-arm64.node';

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
}) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.notEqual(pkg.publishConfig?.provenance, true, 'npm provenance must be disabled');
    assert.equal(pkg.publishConfig?.registry, undefined, 'upstream publish registry must be removed');
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'prepack'), false);
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'postpack'), false);
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), false);

    const binaryPath = join(packageRoot, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');

    const loader = readFileSync(join(packageRoot, 'binding', 'bindings.cjs'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes("require('./fast-flow-transform.openharmony-arm64.node')"));
  }

  const api = await importPackage(upstream);
  assert.equal(typeof api.default, 'function');
  assert.equal(api.transform, api.default);
  assert.equal(api.fft, api.default);
  const transform = api.default;

  const scratch = mkdtempSync(join(tmpdir(), 'fft-port-test-'));
  try {
    const flowSource = [
      '// @flow',
      "import type { Node } from './types.js';",
      "import {type Config} from './config.js';",
      "import DefaultThing, {type Bar} from './mixed.js';",
      'const value: Node = { id: 1 };',
      'export function read(node: Node): number {',
      '  return node.id + value.id;',
      '}',
      'export default value.id;',
      '',
    ].join('\n');
    const compact = await transform({
      filename: '/tmp/flow-input.js',
      source: flowSource,
      sourcemap: true,
    });
    assert.equal(
      compact.code,
      "import DefaultThing from './mixed.js';const value={id:1};export function read(node){return node.id+value.id;}export default value.id;\n",
    );
    assert.equal(compact.map.version, 3);
    assert.deepEqual(compact.map.sources, ['/tmp/flow-input.js']);
    assert.equal(compact.code.includes('./types.js'), false);
    assert.equal(compact.code.includes('./config.js'), false);
    assert.equal(compact.code.includes(': Node'), false);

    const outputPath = join(scratch, 'compact-output.mjs');
    writeFileSync(outputPath, compact.code);
    run(process.execPath, ['--check', outputPath], { cwd: projectDir, capture: true });

    const pretty = await transform({
      filename: 'pretty.js',
      source: '// @flow\nconst value: number = 1;\nexport default value;\n',
      format: 'pretty',
      sourcemap: false,
    });
    assert.equal(pretty.code, 'const value = 1;\nexport default value;\n');
    assert.equal(Object.hasOwn(pretty, 'map'), false);

    const preserve = await transform({
      filename: 'preserve.js',
      source:
        'const value: number = 1;\n\n// keep me\nexport function read(node: number): number {\n  return node + value;\n}\n',
      format: 'preserve',
      comments: true,
      sourcemap: true,
    });
    assert.equal(
      preserve.code,
      'const value = 1;\n\n// keep me\nexport function read(node) {\n  return node + value;\n}\n',
    );
    assert.equal(preserve.map.version, 3);

    const withComments = await transform({
      filename: 'comments.js',
      source: 'const value: number = 1; // trailing keep\nexport default value;\n',
      format: 'pretty',
      comments: true,
      sourcemap: false,
    });
    assert.equal(withComments.code, 'const value = 1; // trailing keep\nexport default value;\n');

    const buffered = await transform({
      source: Buffer.from('const answer: number = 42;\n'),
      sourcemap: false,
    });
    assert.equal(buffered.code, 'const answer=42;\n');

    const detected = await transform({
      source: "import type { Foo } from './foo.js';\nconst x: Foo = null;\n",
      dialect: 'flow-detect',
      sourcemap: false,
    });
    assert.equal(detected.code, 'const x=null;\n');

    const merged = await transform({
      filename: '/tmp/input.js',
      source: 'const value: number = 1;\n',
      sourcemap: true,
      inputSourceMap: {
        version: 3,
        sources: ['original.js'],
        names: [],
        mappings: 'AAAA',
        sourcesContent: ['const value = 1;\n'],
      },
    });
    assert.deepEqual(merged.map.sources, ['original.js']);
    assert.deepEqual(merged.map.sourcesContent, ['const value = 1;\n']);

    const componentSource =
      '// @flow\ncomponent View(ref?: React.RefSetter<mixed>, foo: number, ...props: ViewProps) {\n  return [ref, foo, props];\n}\n';
    const target19 = await transform({
      filename: '/tmp/View.jsx',
      source: componentSource,
      reactRuntimeTarget: '19',
      sourcemap: false,
    });
    assert.equal(target19.code, 'function View({ref,foo,...props}){return [ref,foo,props];}\n');
    const target18 = await transform({
      filename: '/tmp/View.jsx',
      source: componentSource,
      reactRuntimeTarget: 18,
      sourcemap: false,
    });
    assert.equal(
      target18.code,
      'const View=React.forwardRef(View_withRef);function View_withRef({foo,...props},ref){return [ref,foo,props];}\n',
    );

    await assert.rejects(
      () => transform({ source: 'const x = 1;', dialect: 'javascript' }),
      /Invalid fast-flow-transform option `dialect`: javascript/,
    );
    await assert.rejects(
      () =>
        transform({
          filename: 'broken.js',
          source: '// @flow\nconst = ;\n',
          sourcemap: false,
        }),
      /fast-flow-transform native transform failed \(broken\.js:\d+:\d+\)/,
    );

    if (process.platform === 'openharmony' && mode === 'overrides') {
      const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
        `the OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
      );
    }

    const vite = await importPackage(`${upstream}/vite`);
    const vitePlugin = vite.default({ dialect: 'flow-detect' });
    assert.equal(vitePlugin.name, 'fast-flow-transform:vite');
    assert.equal(vitePlugin.enforce, 'pre');
    const viteResult = await vitePlugin.transform('const a: number = 1;\n', '/tmp/adapter.js');
    assert.equal(viteResult.code, 'const a=1;\n');
    assert.equal(viteResult.map.version, 3);
    assert.equal(await vitePlugin.transform('const a = 1;\n', '/tmp/adapter.css'), null);

    const rollup = await importPackage(`${upstream}/rollup`);
    const rollupPlugin = rollup.default({ format: 'compact' });
    const rollupResult = await rollupPlugin.transform('export const x: string = "a";\n', '/tmp/rollup.js');
    assert.equal(rollupResult.code, "export const x='a';\n");

    const rolldown = await importPackage(`${upstream}/rolldown`);
    assert.equal(rolldown.default, rollup.default);
    assert.equal(typeof rolldown.createFastFlowTransformRolldown, 'function');

    const esbuild = await importPackage(`${upstream}/esbuild`);
    const esbuildPlugin = esbuild.default({ dialect: 'flow' });
    assert.equal(esbuildPlugin.name, 'fast-flow-transform:esbuild');
    let esbuildOnLoad;
    esbuildPlugin.setup({
      onLoad(options, callback) {
        assert.ok(options.filter.test('/tmp/entry.jsx'));
        esbuildOnLoad = callback;
      },
    });
    const esbuildInput = join(scratch, 'entry.jsx');
    writeFileSync(esbuildInput, 'const element: number = 7;\nexport default element;\n');
    const esbuildResult = await esbuildOnLoad({ path: esbuildInput });
    assert.equal(esbuildResult.contents, 'const element=7;export default element;\n');
    assert.equal(esbuildResult.loader, 'jsx');

    const rsbuild = await importPackage(`${upstream}/rsbuild`);
    assert.equal(rsbuild.default().name, 'rsbuild:fast-flow-transform');
    const rsbuildRequire = requirePackage(`${upstream}/rsbuild`);
    assert.equal(typeof rsbuildRequire.applyFastFlowTransformRsbuild, 'function');

    const webpackLoader = requirePackage(`${upstream}/webpack`);
    assert.equal(typeof webpackLoader, 'function');
    const rspackLoader = requirePackage(`${upstream}/rspack`);
    assert.equal(typeof rspackLoader, 'function');
    const webpackInput = join(scratch, 'webpack-entry.js');
    writeFileSync(webpackInput, 'const webpackValue: number = 3;\n');
    const webpackResult = await new Promise((resolve, reject) => {
      const context = {
        resourcePath: webpackInput,
        sourceMap: true,
        getOptions() {
          return { dialect: 'flow-detect' };
        },
        cacheable() {},
        async() {
          return (error, code, map) => {
            if (error) reject(error);
            else resolve({ code, map });
          };
        },
      };
      webpackLoader.call(context, 'const webpackValue: number = 3;\n', null, {});
    });
    assert.equal(webpackResult.code, 'const webpackValue=3;\n');
    assert.equal(webpackResult.map.version, 3);

    const parcelPath = resolvePackage(`${upstream}/parcel`);
    assert.match(parcelPath.replaceAll('\\', '/'), /dist\/adapters\/parcel\.js$/);

    const cliPath = join(packageRoot, pkg.bin['fast-flow-transform']);
    const help = run(process.execPath, [cliPath, '--help'], { cwd: projectDir, capture: true });
    assert.match(help.stdout, /Usage: fast-flow-transform <input-file>/);

    const cliInput = join(scratch, 'cli-input.js');
    writeFileSync(
      cliInput,
      '// @flow\nconst cliValue: number = 5;\nexport default cliValue;\n',
    );
    const cliStdout = run(process.execPath, [cliPath, cliInput], {
      cwd: scratch,
      capture: true,
    });
    assert.equal(cliStdout.stdout, 'const cliValue=5;export default cliValue;\n');

    const cliOutput = join(scratch, 'cli-output.js');
    const cliMap = `${cliOutput}.map`;
    run(process.execPath, [cliPath, cliInput, '--out-file', cliOutput, '--source-map-file', cliMap], {
      cwd: scratch,
      capture: true,
    });
    const cliCode = readFileSync(cliOutput, 'utf8');
    assert.match(cliCode, /const cliValue=5;/);
    assert.match(cliCode, /sourceMappingURL=cli-output\.js\.map/);
    const cliMapJson = JSON.parse(readFileSync(cliMap, 'utf8'));
    assert.equal(cliMapJson.version, 3);
    assert.ok(cliMapJson.sources.some((source) => source.replaceAll('\\', '/').endsWith('/cli-input.js')));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  return {
    result: {
      exports: true,
      compactTransform: true,
      prettyFormat: true,
      preserveFormat: true,
      comments: true,
      componentTargets: true,
      sourceMapMerge: true,
      errorHandling: true,
      adapters: {
        vite: true,
        rollup: true,
        rolldown: true,
        esbuild: true,
        rsbuild: true,
        webpack: true,
        rspack: true,
        parcelResolved: true,
      },
      cli: {
        help: true,
        stdout: true,
        files: true,
        sourceMap: true,
      },
      nativeBinding: true,
    },
    assets: [],
  };
}
