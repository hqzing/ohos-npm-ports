import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@vue-jsx-vapor/compiler-rs';
const portPackage = '@ohos-npm-ports/vue-jsx-vapor-compiler-rs';
const nativeBinary = 'compiler-rs.openharmony-arm64.node';

function hostSuffix() {
  if (process.platform === 'darwin') return `darwin-${process.arch}`;
  if (process.platform === 'win32') return `win32-${process.arch}-msvc`;
  if (process.platform === 'linux') {
    const glibc = process.report?.getReport?.()?.header?.glibcVersionRuntime;
    return `linux-${process.arch}-${glibc ? 'gnu' : 'musl'}`;
  }
  return `${process.platform}-${process.arch}`;
}

export default async function test({ importPackage, requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length > 0, 'platform optionalDependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith('@vue-jsx-vapor/compiler-rs-'), `unexpected optionalDependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the port manifest');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed from the port manifest');
    const binaryPath = join(root, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    const header = Buffer.alloc(20);
    const fd = openSync(binaryPath, 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'OpenHarmony binding must be an ELF file');
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const compiler = requirePackage(upstream);
  const esmModule = await importPackage(upstream);
  const esmCompiler = esmModule.default ?? esmModule;
  assert.equal(typeof compiler.transform, 'function');
  assert.equal(typeof esmCompiler.transform, 'function');
  assert.equal(compiler.ErrorCodes.VIfNoExpression, 28);
  assert.equal(compiler.ErrorCodes.VModelMalformedExpression, 42);
  assert.equal(esmCompiler.ErrorCodes.VShowNoExpression, 61);

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = `${realpathSync(root).replaceAll('\\', '/')}/${nativeBinary}`;
    assert.ok(loadedBindings.includes(expected), `OpenHarmony loader did not load the packaged binding: ${loadedBindings.join(', ')}`);
  } else {
    const expected = `compiler-rs.${hostSuffix()}.node`;
    assert.ok(
      loadedBindings.some((file) => file.endsWith(`/${expected}`)),
      `native binding for ${expected} was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  const basic = compiler.transform('const Comp = () => <div class="box">{message()}</div>;', { filename: 'App.jsx' });
  assert.deepEqual(basic.errors, []);
  assert.deepEqual(basic.warnings, []);
  assert.equal(basic.map, undefined);
  assert.ok(basic.code.includes('from "/vue-jsx-vapor/vapor"'));
  assert.ok(basic.code.includes('_template("<div class=box> ", 1)'));
  assert.ok(basic.code.includes('_setNodes(_x0, () => message())'));
  assert.equal(esmCompiler.transform('const Comp = () => <div class="box">{message()}</div>;', { filename: 'App.jsx' }).code, basic.code);

  const runtime = compiler.transform('<div>{foo}</div>', { runtimeModuleName: 'vue-jsx-vapor' });
  assert.ok(runtime.code.includes('from "vue-jsx-vapor"'));
  assert.ok(!runtime.code.includes('/vue-jsx-vapor/vapor'));

  const vdom = compiler.transform('<div v-if={ok}/>', { interop: true, filename: 'View.jsx' });
  assert.deepEqual(vdom.errors, []);
  assert.ok(vdom.code.includes('from "vue"'));
  assert.ok(vdom.code.includes('ok ? (_openBlock(), _createElementBlock("div", _hoisted_1)) : _createCommentVNode("", true);'));

  const spread = compiler.transform('<Comp {...foo} onClick={() => {}} />', {
    interop: true,
    optimize: false,
    mergeProps: false,
  });
  assert.ok(spread.code.includes('_createVNode(Comp, Object.assign({}, foo, { onClick: () => {} }));'));

  const list = compiler.transform('const list = () => <ul><li v-for={item in items}>{item}</li></ul>;', { filename: 'List.jsx' });
  assert.deepEqual(list.errors, []);
  assert.ok(list.code.includes('_createFor(() => items, (_for_item0) => {'));
  assert.ok(list.code.includes('_setNodes(_x2, () => _for_item0.value);'));

  const input = compiler.transform('const _c = () => <input v-model={value} />', { filename: 'Input.jsx' });
  assert.deepEqual(input.errors, []);
  assert.ok(input.code.includes('_applyTextModel(_n0, () => value, (_value) => value = _value);'));

  const ssr = compiler.transform('export const foo = () => {}', { ssr: true, filename: 'server.jsx' });
  assert.ok(ssr.code.includes('import { ssrRegisterHelper } from "/vue-jsx-vapor/ssr";'));
  assert.ok(ssr.code.includes('const __moduleId = "server.jsx";'));
  assert.ok(ssr.code.includes('ssrRegisterHelper(foo, __moduleId);'));

  const hmr = compiler.transform('export default () => {}', { hmr: true });
  assert.ok(hmr.code.includes('_defineVaporHmrComponent(() => {})'));
  assert.ok(hmr.code.includes('__VUE_HMR_RUNTIME__.createRecord(__default__.__hmrId = "52164bac249078a3", __default__);'));
  const hmrCustom = compiler.transform('export const Comp = createTemplate(() => {})\nexport default createTemplate(() => {})', {
    hmr: { defineComponentName: ['createTemplate'] },
  });
  assert.ok(hmrCustom.code.includes('const __default__ = createTemplate(() => {});'));
  assert.ok(hmrCustom.code.includes('__VUE_HMR_RUNTIME__.createRecord(Comp.__hmrId = "8ed58763ca2bbfd5", Comp);'));

  const mapped = compiler.transform('const view = <div>{value}</div>;', { filename: 'Map.jsx', sourceMap: true });
  assert.equal(typeof mapped.map, 'string');
  const map = JSON.parse(mapped.map);
  assert.equal(map.version, 3);
  assert.equal(map.sources[0], 'Map.jsx');
  assert.equal(map.sourcesContent[0], 'const view = <div>{value}</div>;');

  const parseErrors = [];
  const parse = compiler.transform('<div><b></div>', {
    filename: 'Bad.jsx',
    onError(diagnostic) {
      parseErrors.push(diagnostic);
    },
  });
  assert.equal(parse.errors.length, 2);
  assert.equal(parseErrors.length, 2);
  assert.equal(parse.errors[0].message, "Expected corresponding JSX closing tag for 'b'.");
  assert.equal(parse.errors[0].id, 'Bad.jsx');
  assert.equal(parse.errors[0].loc.file, 'Bad.jsx');
  assert.equal(parse.errors[0].loc.line, 1);
  assert.equal(parse.errors[0].loc.column, 10);
  assert.equal(parseErrors[0].message, parse.errors[0].message);

  const model = compiler.transform('const _c = () => <input v-model={a + b} />', { filename: 'Model.jsx' });
  assert.equal(model.errors.length, 1);
  assert.equal(model.errors[0].message, 'v-model value must be a valid JavaScript member expression.');
  assert.equal(model.errors[0].loc.file, 'Model.jsx');
  assert.equal(model.errors[0].loc.line, 1);
  assert.equal(model.errors[0].loc.column, 33);

  const warnings = [];
  const memo = compiler.transform('<div v-memo={[foo]}>{bar}</div>', {
    filename: 'Memo.jsx',
    onWarn(warning) {
      warnings.push(warning);
    },
  });
  assert.deepEqual(memo.errors, []);
  assert.equal(memo.warnings.length, 1);
  assert.equal(memo.warnings[0].message, 'v-memo is not supported in Vapor mode and will be ignored.');
  assert.equal(memo.warnings[0].id, 'Memo.jsx');
  assert.equal(memo.warnings[0].loc.line, 1);
  assert.equal(memo.warnings[0].loc.column, 5);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].message, memo.warnings[0].message);

  return {
    result: {
      exports: ['ErrorCodes', 'transform'],
      errorCodes: {
        VIfNoExpression: compiler.ErrorCodes.VIfNoExpression,
        VModelMalformedExpression: compiler.ErrorCodes.VModelMalformedExpression,
        VShowNoExpression: compiler.ErrorCodes.VShowNoExpression,
      },
      transforms: {
        vapor: true,
        runtimeModuleName: true,
        vdomInterop: true,
        mergeProps: true,
        vFor: true,
        vModel: true,
        ssr: true,
        hmr: true,
        hmrCustom: true,
        sourceMap: map.sources[0] === 'Map.jsx',
      },
      diagnostics: {
        parseErrors: parse.errors.length,
        parseErrorColumn: parse.errors[0].loc.column,
        modelErrors: model.errors.length,
        vMemoWarnings: memo.warnings.length,
        errorCallbacks: parseErrors.length,
        warningCallbacks: warnings.length,
      },
      esmMatchesCjs: true,
    },
    assets: [],
  };
}
