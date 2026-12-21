import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@weapp-vite/ast-native';
const portPackage = '@ohos-npm-ports/weapp-vite-ast-native';
const nativeBinary = 'weapp_vite_ast_native.openharmony-arm64.node';
const exportNames = [
  'analyzeCompilerScriptsNative',
  'analyzeNpmChunksNative',
  'analyzeScriptNative',
  'analyzeScriptsNative',
  'collectFeatureFlagsNative',
  'collectOnPageScrollDiagnosticsNative',
  'getVueSfcSignaturePayloadNative',
  'mayContainPlatformApiAccessNative',
  'mayContainStaticRequireLiteralNative',
];
const optionalPlatformPackages = [
  '@weapp-vite/ast-native-darwin-arm64',
  '@weapp-vite/ast-native-darwin-x64',
  '@weapp-vite/ast-native-linux-arm64-gnu',
  '@weapp-vite/ast-native-linux-x64-gnu',
  '@weapp-vite/ast-native-win32-arm64-msvc',
  '@weapp-vite/ast-native-win32-x64-msvc',
];

function hostBindingSuffix() {
  if (process.platform === 'linux') return `linux-${process.arch}-gnu`;
  if (process.platform === 'darwin') return `darwin-${process.arch}`;
  if (process.platform === 'win32') return `win32-${process.arch}-msvc`;
  return `${process.platform}-${process.arch}`;
}

function assertAarch64SharedObject(binaryPath) {
  assert.ok(existsSync(binaryPath), `missing OpenHarmony binding: ${binaryPath}`);
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(16), 3, 'binding must be a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function verifyScriptAnalysis(api) {
  assert.equal(api.mayContainStaticRequireLiteralNative("const dep = require('./dep')"), true);
  assert.equal(api.mayContainStaticRequireLiteralNative('const dep = require(name)'), false);
  assert.equal(api.mayContainStaticRequireLiteralNative('const dep = import("./dep")'), false);
  assert.equal(api.mayContainStaticRequireLiteralNative('const dep = require(`pkg`)'), true);
  for (const code of [
    String.raw`require('\uD800')`,
    String.raw`require('\uDC00')`,
    String.raw`require('\uD83D\uDE00')`,
    "require('中文-😀')",
    "require('')",
  ]) {
    assert.equal(api.mayContainStaticRequireLiteralNative(code), true, code);
  }
  for (const code of [
    'require(`pkg/${name}`)',
    'require(42)',
    'require(tag`pkg`)',
  ]) {
    assert.equal(api.mayContainStaticRequireLiteralNative(code), false, code);
  }

  assert.equal(api.mayContainPlatformApiAccessNative('const value = wx.getStorageSync("k")'), true);
  assert.equal(api.mayContainPlatformApiAccessNative('const value = localStorage.getItem("k")'), false);
  assert.equal(api.mayContainPlatformApiAccessNative("/* wx. */ wx['request']()"), true);
  assert.equal(api.mayContainPlatformApiAccessNative("/* wx. */ wx[name]()"), false);
  assert.equal(api.mayContainPlatformApiAccessNative(String.raw`/* wx. */ wx['\uD800']()`), true);

  const source = `import { onLoad as useLoad } from 'wevu'
import * as wevuNs from 'wevu'
const dep = require('./dep')
wx.getStorageSync('k')
useLoad(() => {})
wevuNs.onShow?.(() => {})
`;
  const hookJson = JSON.stringify({ onLoad: 'enableLoad', onShow: 'enableShow' });
  const expected = {
    featureFlags: ['enableLoad', 'enableShow'],
    hasPlatformApiAccess: true,
    hasStaticRequireLiteral: true,
  };
  const empty = {
    featureFlags: [],
    hasPlatformApiAccess: false,
    hasStaticRequireLiteral: false,
  };
  assert.deepEqual(api.collectFeatureFlagsNative(source, 'wevu', hookJson), ['enableLoad', 'enableShow']);
  assert.deepEqual(api.collectFeatureFlagsNative(source, 'other-module', hookJson), []);
  assert.deepEqual(api.collectFeatureFlagsNative(source, 'wevu', '{invalid'), []);
  assert.deepEqual(api.analyzeScriptNative(source, 'wevu', hookJson), expected);
  assert.deepEqual(api.analyzeScriptNative('const value = 1'), empty);
  assert.deepEqual(api.analyzeScriptsNative([
    { code: source, moduleId: 'wevu', hookToFeatureJson: hookJson },
    { code: 'const value = 1' },
    { code: 'const =' },
  ]), [expected, empty, empty]);
}

function verifyOnPageScroll(api) {
  const source = `import { onPageScroll as onScroll } from 'wevu'
import * as wevu from 'wevu'

const page = {
  onPageScroll() {
    this.setData({ top: 1 })
    wx.getStorageSync('k')
  },
}

onScroll(() => {
  function run() {
    this.setData({ nested: true })
    wx.getStorageSync('nested')
  }

  wx.getSystemInfoSync()
})

wevu.onPageScroll?.(() => {})`;
  const diagnostics = api.collectOnPageScrollDiagnosticsNative(source);
  assert.deepEqual(diagnostics, [
    { column: 3, kind: 'setData', line: 5, sourceLabel: 'onPageScroll' },
    { column: 3, kind: 'syncApi', line: 5, sourceLabel: 'onPageScroll', syncApi: 'wx.getStorageSync' },
    { column: 10, kind: 'syncApi', line: 11, sourceLabel: 'onPageScroll(...)', syncApi: 'wx.getSystemInfoSync' },
    { column: 21, kind: 'empty', line: 20, sourceLabel: 'onPageScroll(...)' },
  ]);

  const utf16Source = 'const title = "首页😀"; onPageScroll(() => { wx.getSystemInfoSync(); wx.getStorageSync("k") })';
  const callbackColumn = utf16Source.indexOf('() =>') + 1;
  assert.deepEqual(api.collectOnPageScrollDiagnosticsNative(utf16Source), [
    {
      kind: 'syncApi',
      line: 1,
      column: callbackColumn,
      sourceLabel: 'onPageScroll(...)',
      syncApi: 'wx.getSystemInfoSync',
    },
    {
      kind: 'syncApi',
      line: 1,
      column: callbackColumn,
      sourceLabel: 'onPageScroll(...)',
      syncApi: 'wx.getStorageSync',
    },
  ]);
  assert.deepEqual(
    api.collectOnPageScrollDiagnosticsNative('const title = 1;\r\nonPageScroll(() => wx.getStorageSync("k"))'),
    [{
      kind: 'syncApi',
      line: 2,
      column: 14,
      sourceLabel: 'onPageScroll(...)',
      syncApi: 'wx.getStorageSync',
    }],
  );

  for (const [caseSource, kinds] of [
    ['onPageScroll(() => wx.getStorageSync("k"))', ['syncApi']],
    ['onPageScroll(() => this.setData({ top: 1 }))', ['setData']],
    ['const page = { onPageScroll: () => wx.getStorageSync("k") }', ['syncApi']],
    ['const page = { ["onPageScroll"]: () => wx.getStorageSync("k") }', []],
    ['onPageScroll(() => {})', ['empty']],
    ['onPageScroll(() => () => wx.getStorageSync("nested"))', []],
    ['onPageScroll(() => function nested() { wx.getStorageSync("nested") })', []],
    ['onPageScroll(() => { const nested = () => wx.getStorageSync("nested"); return nested })', []],
    ['onPageScroll(() => ({ nested: () => wx.getStorageSync("nested") }))', []],
  ]) {
    const caseDiagnostics = api.collectOnPageScrollDiagnosticsNative(caseSource);
    assert.deepEqual(caseDiagnostics.map((diagnostic) => diagnostic.kind), kinds, caseSource);
    for (const diagnostic of caseDiagnostics) {
      assert.equal(diagnostic.line, 1, caseSource);
      if (diagnostic.kind === 'syncApi') {
        assert.equal(diagnostic.syncApi, 'wx.getStorageSync', caseSource);
      }
    }
  }
  return diagnostics.length;
}

function verifyVueSfcSignature(api) {
  const source = `<json>
{ "navigationBarTitleText": "首页" }
</json>

<script setup lang="ts">
const count = 1
</script>
<i18n locale="zh-CN">
{ "title": "首页" }
</i18n>

<style scoped lang="scss">
.count { color: red; }
</style>`;
  assert.deepEqual(JSON.parse(api.getVueSfcSignaturePayloadNative(source)), {
    config: {
      customBlocks: [{
        attrs: {},
        content: '\n{ "navigationBarTitleText": "首页" }\n',
        type: 'json',
      }],
    },
    hasTemplate: false,
    script: {
      script: null,
      scriptSetup: {
        attrs: { lang: 'ts', setup: true },
        content: '\nconst count = 1\n',
        type: 'script',
      },
    },
    style: {
      styles: [{
        attrs: { lang: 'scss', scoped: true },
        content: '\n.count { color: red; }\n',
        type: 'style',
      }],
    },
    template: {
      customBlocks: [{
        attrs: { locale: 'zh-CN' },
        content: '\n{ "title": "首页" }\n',
        type: 'i18n',
      }],
      template: null,
    },
  });

  const simple = JSON.parse(api.getVueSfcSignaturePayloadNative('<script setup lang="ts">const value = 1</script>'));
  assert.deepEqual(simple.script.scriptSetup.attrs, { lang: 'ts', setup: true });
  assert.equal(simple.script.scriptSetup.content, 'const value = 1');
  assert.equal(simple.hasTemplate, false);

  const crlf = JSON.parse(api.getVueSfcSignaturePayloadNative(
    '\uFEFF<script setup lang="ts">\r\nconst value = 1\r\n</script>\r\n<style>\r\n.page{}\r\n</style>',
  ));
  assert.equal(crlf.script.scriptSetup.content, '\r\nconst value = 1\r\n');
  assert.equal(crlf.style.styles.length, 1);

  for (const rejected of [
    '<template><view /></template>',
    '<script lang="js" lang="ts">export default {}</script>',
    '<script>export default {}</script></view>',
    '<script setup src="./x.ts"></script>',
    '<?xml version="1.0"?><script>export default {}</script>',
    '<script a=pre"mid"post>export default {}</script>',
  ]) {
    assert.equal(api.getVueSfcSignaturePayloadNative(rejected), undefined, rejected);
  }
}

function verifyCompilerAnalysis(api) {
  const summaryCode = "import Card from './card.vue'; defineOptions({ name: 'Page' }); export default { components: { Card } }";
  const [summary] = api.analyzeCompilerScriptsNative([{ code: summaryCode, filename: 'page.ts' }]);
  assert.ok(summary, 'compiler summary must be available');
  assert.deepEqual(summary.imports, [
    { local: 'Card', imported: 'default', source: './card.vue', kind: 'default', typeOnly: false },
  ]);
  assert.equal(summary.hasDefaultExport, true);
  assert.deepEqual(
    summary.defineOptionsStatements.map((span) => summaryCode.slice(span.start, span.end)),
    ["defineOptions({ name: 'Page' });"],
  );
  assert.deepEqual(summary.registeredComponents, [{ name: 'Card', local: 'Card' }]);
  assert.deepEqual(summary.reservedPropsDiagnostic, {});

  const [importsSummary] = api.analyzeCompilerScriptsNative([{
    code: "import Default, { named as local, type TypeOnly } from './mod'; import * as ns from 'pkg';",
    filename: 'component.ts',
  }]);
  assert.deepEqual(importsSummary.imports, [
    { local: 'Default', imported: 'default', source: './mod', kind: 'default', typeOnly: false },
    { local: 'local', imported: 'named', source: './mod', kind: 'named', typeOnly: false },
    { local: 'TypeOnly', imported: 'TypeOnly', source: './mod', kind: 'named', typeOnly: true },
    { local: 'ns', source: 'pkg', kind: 'namespace', typeOnly: false },
  ]);

  const [componentsSummary] = api.analyzeCompilerScriptsNative([{
    code: "export default { components: { Card, Named: Other, 'custom-card': Card } }",
    filename: 'page.ts',
  }]);
  assert.deepEqual(componentsSummary.registeredComponents, [
    { name: 'Card', local: 'Card' },
    { name: 'Named', local: 'Other' },
    { name: 'custom-card', local: 'Card' },
  ]);
  for (const fallbackCode of [
    'export default defineComponent({ components: { Card } })',
    'const options = { components: { Card } }; export default options',
    'export default Object.assign({}, { components: { Card } })',
    'export default { ...options, components: { Card } }',
    'export default { [key]: true, components: { Card } }',
    'export default { components: {}, components: { Card } }',
    'export default { get components() { return { Card } } }',
    'export default { components: { Card: import("./card") } }',
  ]) {
    const [fallback] = api.analyzeCompilerScriptsNative([{ code: fallbackCode, filename: 'page.ts' }]);
    assert.ok(fallback, fallbackCode);
    assert.equal(fallback.registeredComponents, undefined, fallbackCode);
  }

  const statements = ["(defineOptions({ name: '😀' }));", "defineOptions({ name: '后续' })"];
  const spanCode = `// 中文 😀\r\nconst emoji = '🌞';\r\n${statements[0]}\r\n${statements[1]}\n`
    + "function nested() { defineOptions({ name: 'nested' }) }\n"
    + 'defineOptions?.({});\nwrapper(defineOptions({}));\n'
    + '(defineOptions({}) as object);\nvoid defineOptions({});\n';
  const [spanSummary] = api.analyzeCompilerScriptsNative([{ code: spanCode, filename: 'page.ts' }]);
  assert.deepEqual(
    spanSummary.defineOptionsStatements.map((span) => spanCode.slice(span.start, span.end)),
    statements,
  );

  const featureCode = `
import { onResize as resize, onPageScroll } from 'wevu/router'
import * as router from 'wevu/dev/router'
import { onPullDownRefresh as refresh } from 'another-router'
resize(() => {})
router.onShareTimeline?.(() => {})
onPageScroll(() => {})
refresh(() => {})
`;
  const [featureSummary] = api.analyzeCompilerScriptsNative([{
    code: featureCode,
    filename: 'page.ts',
    pageFeatureModules: ['wevu', 'wevu/router', 'wevu/dev/router'],
    pageFeatureHookToFeatureJson: JSON.stringify({
      onResize: 'enableOnResize',
      onPageScroll: 'enableOnPageScroll',
      usePageScrollRestoration: 'enableOnPageScroll',
      onPullDownRefresh: 'enableOnPullDownRefresh',
      onReachBottom: 'enableOnReachBottom',
      onRouteDone: 'enableOnRouteDone',
      onTabItemTap: 'enableOnTabItemTap',
      onShareAppMessage: 'enableOnShareAppMessage',
      onShareTimeline: 'enableOnShareTimeline',
      onAddToFavorites: 'enableOnAddToFavorites',
      onSaveExitState: 'enableOnSaveExitState',
    }),
  }]);
  assert.deepEqual(featureSummary.pageFeatureFlags, [
    'enableOnResize',
    'enableOnShareTimeline',
    'enableOnPageScroll',
  ]);

  const [scrollSummary] = api.analyzeCompilerScriptsNative([{
    code: `import { onPageScroll } from 'wevu'
onPageScroll(() => {
  this.setData({ top: 1 })
})`,
    filename: 'page.ts',
    pageFeatureModules: ['wevu'],
    pageFeatureHookToFeatureJson: JSON.stringify({ onPageScroll: 'enableOnPageScroll' }),
    collectOnPageScrollDiagnostics: true,
  }]);
  assert.deepEqual(scrollSummary.pageFeatureFlags, ['enableOnPageScroll']);
  assert.deepEqual(scrollSummary.onPageScrollDiagnostics, [{
    kind: 'setData',
    line: 2,
    column: 14,
    sourceLabel: 'onPageScroll(...)',
  }]);

  const [invalidBatch] = [api.analyzeCompilerScriptsNative([
    { code: 'export default <view />', filename: 'page.tsx' },
    { code: 'export default <view />', filename: 'page.ts' },
    { code: 'const =', filename: 'invalid.ts' },
    { code: 'export default {}', filename: 'other.ts' },
    { code: 'export default <view />', filename: 'page.tsx' },
  ])];
  assert.ok(invalidBatch[0]);
  assert.equal(invalidBatch[1], null);
  assert.equal(invalidBatch[2], null);
  assert.deepEqual(invalidBatch[3].registeredComponents, []);
  assert.deepEqual(invalidBatch[4], invalidBatch[0]);

  const validSurrogateCode = String.raw`import Card from './中文-\uD83D\uDE00.vue'; defineOptions({ name: '😀' }); export default { components: { '😀': Card } }`;
  for (const rejectedCode of [
    String.raw`import Card from './\uD800.vue'`,
    String.raw`import { '\uDC00' as Card } from './card'`,
    String.raw`export { Card as '\uD800' } from './card'`,
    String.raw`export default { components: { '\uD800': Card } }`,
    String.raw`defineOptions({ name: '\uDC00' })`,
    String.raw`defineOptions({ '\uD800': 'value' })`,
  ]) {
    const results = api.analyzeCompilerScriptsNative([
      { code: rejectedCode, filename: 'page.ts' },
      { code: validSurrogateCode, filename: 'page.ts' },
    ]);
    assert.equal(results[0], null, rejectedCode);
    assert.ok(results[1], rejectedCode);
    assert.equal(results[1].imports[0].source, './中文-😀.vue');
    assert.deepEqual(
      results[1].defineOptionsStatements.map((span) => validSurrogateCode.slice(span.start, span.end)),
      ["defineOptions({ name: '😀' });"],
    );
    assert.deepEqual(results[1].registeredComponents, [{ name: '😀', local: 'Card' }]);
  }

  const reservedShiftCode = 'const emoji = "😀";\r\n  defineProps({ slot: String })';
  const reserved = api.analyzeCompilerScriptsNative([
    { code: 'defineProps({ id: String })', filename: 'component.ts' },
    { code: 'defineProps(["id"])', filename: 'component.ts' },
    { code: 'defineProps({ title: String })', filename: 'component.ts' },
    { code: reservedShiftCode, filename: 'component.ts' },
    { code: 'defineProps<{ id: string }>()', filename: 'component.ts' },
    { code: 'const value; defineProps({ id: String })', filename: 'component.ts' },
  ]);
  assert.deepEqual(reserved[0].reservedPropsDiagnostic, { warningOffset: 0 });
  assert.deepEqual(reserved[1].reservedPropsDiagnostic, { warningOffset: 0 });
  assert.deepEqual(reserved[2].reservedPropsDiagnostic, {});
  assert.deepEqual(reserved[3].reservedPropsDiagnostic, {
    warningOffset: reservedShiftCode.indexOf('defineProps'),
  });
  assert.equal(reserved[4].reservedPropsDiagnostic, undefined);
  assert.equal(reserved[5], null);
}

function verifyNpmChunks(api) {
  const basicCode = "const value = require('pkg'); wx.request();";
  const [basic] = api.analyzeNpmChunksNative([{ code: basicCode, filename: 'chunk.js' }]);
  assert.deepEqual(basic, {
    requires: [{ start: 22, end: 27, importee: 'pkg' }],
    platformApiRanges: [{ start: 30, end: 32 }],
    localRootFacts: [
      { kind: 'alias', bindingName: 'value', importee: 'pkg' },
      { kind: 'require', requireIndex: 0, bindingName: 'value' },
    ],
  });
  assert.equal(basicCode.slice(22, 27), "'pkg'");
  assert.equal(basicCode.slice(30, 32), 'wx');

  const scopedCode = "require('before'); function shadow(require, wx) { require('local'); wx.request() } wx.request();";
  const [scoped] = api.analyzeNpmChunksNative([{ code: scopedCode, filename: 'chunk.js' }]);
  assert.deepEqual(scoped.requires.map((fact) => fact.importee), ['before']);
  assert.equal(scoped.platformApiRanges.length, 1);
  assert.equal(
    scopedCode.slice(scoped.platformApiRanges[0].start, scoped.platformApiRanges[0].end),
    'wx',
  );

  const interopCode = "var dep = require('pkg'); var alias = dep; helper.__toESM(alias, 1); __toESM(require('./miniprogram_npm/pkg/index'), 1);";
  const [interop] = api.analyzeNpmChunksNative([{ code: interopCode, filename: 'chunk.js' }]);
  assert.deepEqual(interop.localRootFacts.map((fact) => [
    fact.kind,
    fact.bindingName ?? null,
    fact.referenceName ?? null,
    fact.importee ?? null,
    fact.requireIndex ?? null,
  ]), [
    ['alias', 'dep', null, 'pkg', null],
    ['require', 'dep', null, null, 0],
    ['alias', 'alias', 'dep', null, null],
    ['interop', null, 'alias', null, null],
    ['interop', null, null, './miniprogram_npm/pkg/index', null],
    ['require', null, null, null, 1],
  ]);
  for (const fact of interop.localRootFacts.filter((entry) => entry.kind === 'interop')) {
    assert.equal(interopCode.slice(fact.secondArgumentStart, fact.secondArgumentEnd), '1');
  }

  const unicodeCode = "const emoji = '中é😀'; wx['request'](); my?.getStorage(); tt.value = 1;";
  const [unicode] = api.analyzeNpmChunksNative([{ code: unicodeCode, filename: 'chunk.js' }]);
  assert.equal(unicode.platformApiRanges.length, 3);
  assert.deepEqual(
    unicode.platformApiRanges.map((range) => unicodeCode.slice(range.start, range.end)),
    ['wx', 'my', 'tt'],
  );

  const plain = "require('pkg'); wx.request();";
  const results = api.analyzeNpmChunksNative([
    { code: plain },
    { code: 'const =' },
    { code: String.raw`require('\uD800')` },
    { code: plain },
  ]);
  assert.ok(results[0]);
  assert.equal(results[1], null);
  assert.equal(results[2], null);
  assert.deepEqual(results[3], results[0]);

  for (const unsupported of [
    "const dep = require('pkg'); __toESM(dep, (1));",
    "const dep = require?.('pkg');",
    'helper?.__toESM(dep, 1);',
  ]) {
    assert.deepEqual(api.analyzeNpmChunksNative([{ code: unsupported }]), [null], unsupported);
  }
}

export default async function test({ resolvePackage, projectDir, mode, version, revision, run }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, './index.js');
  assert.equal(pkg.module, './index.js');
  assert.equal(pkg.types, './index.d.ts');
  assert.deepEqual(pkg.exports, {
    '.': {
      types: './index.d.ts',
      import: './index.js',
    },
    './package.json': './package.json',
  });
  assert.deepEqual(pkg.optionalDependencies, Object.fromEntries(
    optionalPlatformPackages.map((name) => [name, version]),
  ));

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published files must be declared');
    for (const file of ['index.js', 'index.d.ts', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the port manifest');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed from the port manifest');
    assertAarch64SharedObject(join(packageRoot, nativeBinary));

    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must select OpenHarmony');
    assert.ok(loader.includes(`'./${nativeBinary}'`), 'loader must reference the packaged OpenHarmony binding');
    for (const packageName of optionalPlatformPackages) {
      assert.ok(loader.includes(packageName), `loader must preserve desktop binding ${packageName}`);
    }
  }

  const api = await import(pathToFileURL(join(packageRoot, 'index.js')).href);
  for (const name of exportNames) {
    assert.equal(typeof api[name], 'function', `missing native export ${name}`);
  }
  const probe = run(process.execPath, [
    '--input-type=module',
    '--eval',
    "import { analyzeScriptNative } from '@weapp-vite/ast-native'; process.stdout.write(JSON.stringify(analyzeScriptNative('const value = 1')));",
  ], { cwd: projectDir, capture: true });
  assert.deepEqual(JSON.parse(probe.stdout), {
    featureFlags: [],
    hasPlatformApiAccess: false,
    hasStaticRequireLiteral: false,
  });

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = `${realpathSync(packageRoot).replaceAll('\\', '/')}/${nativeBinary}`;
    assert.ok(
      loadedBindings.includes(expected),
      `OpenHarmony loader did not load the packaged binding: ${loadedBindings.join(', ')}`,
    );
  } else {
    const expected = `weapp_vite_ast_native.${hostBindingSuffix()}.node`;
    assert.ok(
      loadedBindings.some((file) => basename(file) === expected),
      `native binding for ${expected} was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  verifyScriptAnalysis(api);
  const diagnostics = verifyOnPageScroll(api);
  verifyVueSfcSignature(api);
  verifyCompilerAnalysis(api);
  verifyNpmChunks(api);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: exportNames.length,
      scriptFacts: true,
      featureFlags: ['enableLoad', 'enableShow'],
      onPageScrollDiagnostics: diagnostics,
      vueSfcSignature: true,
      compilerAnalysis: true,
      reservedProps: true,
      npmChunkAnalysis: true,
      bareImport: true,
      nativeBinding: process.platform === 'openharmony'
        ? nativeBinary
        : `weapp_vite_ast_native.${hostBindingSuffix()}.node`,
    },
    assets: [],
  };
}
