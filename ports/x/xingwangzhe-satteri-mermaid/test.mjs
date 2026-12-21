// @test-setup: true
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@xingwangzhe/satteri-mermaid';
const portPackage = '@ohos-npm-ports/xingwangzhe-satteri-mermaid';
const slotPackage = '@ohos-npm-ports/xingwangzhe-satteri-mermaid-openharmony-arm64';
const satteriAlias = '@bruits/satteri-openharmony-arm64';
const satteriSlotPackage = '@ohos-npm-ports/xingwangzhe-satteri-mermaid-satteri-openharmony-arm64';
const nativeBinary = 'mermaid-rs.openharmony-arm64.node';
const desktopPlatforms = [
  '@xingwangzhe/satteri-mermaid-win32-x64-msvc',
  '@xingwangzhe/satteri-mermaid-darwin-arm64',
  '@xingwangzhe/satteri-mermaid-linux-x64-gnu',
  '@xingwangzhe/satteri-mermaid-linux-arm64-gnu',
];
const themeNames = [
  'default',
  'base',
  'dark',
  'forest',
  'neutral',
  'neo',
  'neo-dark',
  'redux',
  'redux-dark',
  'redux-color',
  'redux-dark-color',
];
const diagrams = {
  flowchart: 'flowchart TD\n A["Start"] --> B["Done"]',
  sequence:
    'sequenceDiagram\n participant Alice\n participant Bob\n Alice->>Bob: Hello\n Note over Bob: Read\n activate Bob\n Bob-->>Alice: Done\n deactivate Bob',
  class: 'classDiagram\n class Account {\n +String name\n +save()\n }',
  state: 'stateDiagram-v2\n [*] --> Ready\n Ready --> Done\n Done --> [*]',
  er: 'erDiagram\n CUSTOMER ||--o{ ORDER : places',
  gantt: 'gantt\n dateFormat YYYY-MM-DD\n title Plan\n section Work\n Build :2026-01-01, 3d',
  pie: 'pie title Shares\n "Alpha": 30\n "Beta": 70',
  gitgraph:
    'gitGraph\n commit\n branch develop\n checkout develop\n commit\n checkout main\n merge develop',
  mindmap: 'mindmap\n root((Plan))\n  Alpha\n  Beta',
  timeline: 'timeline\n title History\n 2024 : Alpha\n 2025 : Beta',
  journey: 'journey\n title Trip\n section Morning\n Coffee: 5: Alice\n Work: 3: Alice',
  requirement:
    'requirementDiagram\n requirement test {\n id: 1\n text: Must work\n risk: low\n verifymethod: test\n }',
  sankey: 'sankey-beta\nSource,Target,10',
  quadrantchart:
    'quadrantChart\n title Priorities\n x-axis Low --> High\n y-axis Low --> High\n Alpha: [0.3, 0.6]',
  block: 'block-beta\n columns 2\n A["Start"] B["Done"]\n A --> B',
  packet: 'packet-beta\n 0-7: "Header"\n 8-15: "Data"',
  architecture:
    'architecture-beta\n service api(server)[API]\n service db(database)[Database]\n api:R -- L:db',
  xychart: 'xychart-beta\n x-axis [Jan, Feb, Mar]\n y-axis "Count" 0 --> 10\n bar [2, 5, 8]',
};

export function setup({ projectDir }) {
  // satteri is a peer dependency of the plugin and is needed by the installed
  // consumer test; pin the upstream-tested version in both consumer modes.
  const manifestPath = join(projectDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dependencies = { ...(manifest.dependencies ?? {}), satteri: '0.10.5' };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const bytes = readFileSync(binaryPath);
  const header = bytes.subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'OpenHarmony binding must be ELF');
  assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')), 'N-API registration symbol is missing');
}

function assertWellFormedSvg(svg) {
  assert.match(svg, /^<svg\b/, 'rendered output must start with an SVG root');
  assert.match(svg, /<\/svg>\s*$/, 'rendered output must close the SVG root');
  assert.ok(!/(?:NaN|Infinity)/.test(svg), 'SVG must not contain non-finite numbers');
  assert.ok(svg.includes('viewBox='), 'SVG must contain a viewBox');
}

function svgIds(svg) {
  return [...svg.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
}

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  let nativeSlotLoaded = false;
  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], `${version}-${revision}`);
    assert.equal(
      pkg.optionalDependencies[satteriAlias],
      `npm:${satteriSlotPackage}@${version}-${revision}`,
      'OpenHarmony consumers must resolve satteri through the WASI binding slot',
    );
    for (const name of desktopPlatforms) {
      assert.equal(pkg.optionalDependencies[name], version, `optionalDependencies["${name}"] drifted`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.publishConfig, undefined, 'publishConfig must not point at the central registry');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('dist'), 'dist must remain published');
    assert.ok(!pkg.files.includes(nativeBinary), 'the native binding must live in the slot package');
    assert.equal(existsSync(join(packageDir, nativeBinary)), false, 'main package must not bundle the native binding');
    const loader = readFileSync(join(packageDir, 'dist', 'index.js'), 'utf8');
    assert.ok(loader.includes('"openharmony-arm64"'));
    assert.ok(loader.includes(`"${slotPackage}"`));
    assert.ok(loader.includes(`"${nativeBinary}"`));
    assert.ok(loader.includes('"linux-arm64"'));

    if (process.platform === 'openharmony') {
      assert.equal(process.arch, 'arm64');
      const slotEntry = resolvePackage(slotPackage);
      assert.equal(basename(slotEntry), nativeBinary, 'slot package main must be the native addon');
      const slotRoot = dirname(slotEntry);
      const slotPkg = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
      assert.equal(slotPkg.name, slotPackage);
      assert.equal(slotPkg.version, `${version}-${revision}`);
      assert.deepEqual(slotPkg.os, ['openharmony']);
      assert.deepEqual(slotPkg.cpu, ['arm64']);
      assert.equal(slotPkg.main, nativeBinary);
      assert.ok(slotPkg.files.includes(nativeBinary));
      assert.ok(slotPkg.files.includes('LICENSE'));
      assert.ok(slotPkg.files.includes('THIRD_PARTY_NOTICES.md'));
      assertAarch64Elf(slotEntry);

      const satteriBindingEntry = resolvePackage(satteriAlias);
      assert.equal(basename(satteriBindingEntry), 'satteri_napi.wasi.cjs');
      const satteriBindingRoot = dirname(satteriBindingEntry);
      const satteriBindingPkg = JSON.parse(readFileSync(join(satteriBindingRoot, 'package.json'), 'utf8'));
      assert.equal(satteriBindingPkg.name, satteriSlotPackage);
      assert.equal(satteriBindingPkg.version, `${version}-${revision}`);
      assert.deepEqual(satteriBindingPkg.os, ['openharmony']);
      assert.deepEqual(satteriBindingPkg.cpu, ['arm64']);
      assert.equal(satteriBindingPkg.main, 'satteri_napi.wasi.cjs');
      for (const file of ['satteri_napi.wasi.cjs', 'satteri_napi.wasm32-wasi.wasm', 'wasi-worker.mjs', 'LICENSE']) {
        assert.ok(satteriBindingPkg.files.includes(file), `satteri slot files must include ${file}`);
        assert.ok(existsSync(join(satteriBindingRoot, file)), `satteri slot is missing ${file}`);
      }
      const wasm = readFileSync(join(satteriBindingRoot, 'satteri_napi.wasm32-wasi.wasm'));
      assert.deepEqual([...wasm.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d]);
    }
  }

  const api = await import(pathToFileURL(join(packageDir, 'dist', 'index.js')).href);
  for (const name of [
    'renderMermaidSVG',
    'supportedDiagrams',
    'createMermaidMdastPlugin',
    'createMermaidHastPlugin',
    'mermaidMdast',
    'mermaidHast',
    'mermaid',
    'popFlags',
  ]) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  assert.equal(typeof api.mermaidPlugin, 'object');
  assert.equal(api.mermaidPlugin.name, 'satteri-mermaid-mdast');

  const catalog = api.supportedDiagrams();
  assert.ok(Array.isArray(catalog));
  assert.ok(catalog.includes('flowchart'));
  assert.ok(catalog.includes('xychart'));
  assert.equal(new Set(catalog).size, catalog.length, 'diagram catalog must not contain duplicates');

  const chart = diagrams.flowchart;
  const fixed = { diagramId: 'port-flowchart' };
  const flowchartSvg = api.renderMermaidSVG(chart, fixed);
  assertWellFormedSvg(flowchartSvg);
  assert.ok(flowchartSvg.includes('Start'));
  assert.ok(flowchartSvg.includes('Done'));
  assert.equal(api.renderMermaidSVG(`  ${chart}  `, fixed), flowchartSvg);
  assert.equal(api.renderMermaidSVG(chart, fixed), flowchartSvg);
  assert.notEqual(
    svgIds(api.renderMermaidSVG(chart, { diagramId: 'first' }))[0],
    svgIds(api.renderMermaidSVG(chart, { diagramId: 'second' }))[0],
  );
  const autoSvgA = api.renderMermaidSVG(chart);
  const autoSvgB = api.renderMermaidSVG(chart);
  assert.notEqual(svgIds(autoSvgA)[0], svgIds(autoSvgB)[0]);

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const slotEntry = realpathSync(resolvePackage(slotPackage));
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(loaded.includes(slotEntry), `OpenHarmony loader did not select ${slotEntry}: ${loaded.join(', ')}`);
    nativeSlotLoaded = true;
  }

  for (const [name, source] of Object.entries(diagrams)) {
    const svg = api.renderMermaidSVG(source, { diagramId: `port-${name}` });
    assertWellFormedSvg(svg);
  }

  const unicodeSvg = api.renderMermaidSVG(
    'erDiagram\n 学生 {\n int 学号 PK\n string 姓名\n }\n 课程 {\n int 课程号 PK\n string 课程名\n }\n 学生 ||--o{ 课程 : 选课',
    { diagramId: 'port-unicode' },
  );
  assertWellFormedSvg(unicodeSvg);
  for (const label of ['学生', '学号', '姓名', '课程', '课程号', '课程名', '选课']) {
    assert.ok(unicodeSvg.includes(label), `missing Unicode label ${label}`);
  }

  for (const theme of themeNames) {
    assertWellFormedSvg(api.renderMermaidSVG(chart, { ...fixed, theme }));
  }
  assert.equal(
    api.renderMermaidSVG(chart, { ...fixed, theme: 'modern' }),
    api.renderMermaidSVG(chart, { ...fixed, theme: 'default' }),
  );
  assert.equal(
    api.renderMermaidSVG(chart, { ...fixed, theme: 'DARK' }),
    api.renderMermaidSVG(chart, { ...fixed, theme: 'dark' }),
  );

  const themeVariablesSvg = api.renderMermaidSVG(chart, {
    theme: 'base',
    primaryColor: '#aaaaaa',
    themeVariables: { primaryColor: '#123abc' },
  });
  assert.ok(themeVariablesSvg.includes('#123abc'));
  const legacySvg = api.renderMermaidSVG(chart, { theme: 'base', primaryColor: '#123abc' });
  assert.ok(legacySvg.includes('#123abc'));
  const cssSvg = api.renderMermaidSVG(chart, {
    themeCSS: '.node rect { stroke-width: 6px; }',
    scopedCSS: '.node rect { stroke-width: 7px; }',
  });
  assert.match(cssSvg, /stroke-width:\s*6px/);
  assert.match(cssSvg, /stroke-width:\s*7px/);
  const fontSvg = api.renderMermaidSVG(chart, { fontFamily: 'Fira Code', fontSize: 18 });
  assert.ok(fontSvg.includes('Fira Code'));
  assert.match(fontSvg, /font-size[:=]\s*["']?18px/);
  const backgroundSvg = api.renderMermaidSVG(chart, { background: '#123abc' });
  assert.ok(backgroundSvg.includes('#123abc'));

  const siteConfig = { theme: 'base', themeVariables: { primaryColor: '#123abc' } };
  const siteConfigBefore = JSON.stringify(siteConfig);
  api.renderMermaidSVG(chart, { siteConfig, primaryBorderColor: '#abc123' });
  assert.equal(JSON.stringify(siteConfig), siteConfigBefore, 'caller siteConfig must not be mutated');

  assert.throws(() => api.renderMermaidSVG('flowchart TD\n A[broken'), /Merman/);
  assert.throws(() => api.renderMermaidSVG(''), /Merman/);
  assert.throws(() => api.renderMermaidSVG(chart, { siteConfig: null }), /object/);
  assert.throws(() => api.renderMermaidSVG(chart, { viewportWidth: 0 }), /positive/);
  assert.throws(() => api.renderMermaidSVG(chart, { preferredAspectRatio: 1.778 }), /not supported/);
  const safeSvg = api.renderMermaidSVG('flowchart TD\n A[Click]\n click A "javascript:alert(1)"');
  assert.ok(!safeSvg.includes('javascript:'), 'strict policy must not emit javascript links');

  const mdast = api.createMermaidMdastPlugin();
  mdast.plugin.yaml({ type: 'yaml', value: '' }, {});
  mdast.plugin.code({ type: 'code', lang: 'mermaid', value: 'graph TD' }, {});
  assert.equal(mdast.popFlags().hasMermaid, true);
  assert.equal(mdast.popFlags().hasMermaid, false);
  const mdastCustom = api.createMermaidMdastPlugin({ langs: ['mmd'] });
  mdastCustom.plugin.yaml({ type: 'yaml', value: '' }, {});
  assert.equal(mdastCustom.plugin.code({ type: 'code', lang: 'mmd', value: 'A' }, {}).rawHtml !== undefined, true);
  assert.equal(mdastCustom.popFlags().hasMermaid, true);
  assert.equal(api.mermaidPlugin.name, 'satteri-mermaid-mdast');

  const satteri = await importPackage('satteri');
  assert.equal(typeof satteri.markdownToHtml, 'function');
  const fence = (code, lang = 'mermaid') => `\`\`\`${lang}\n${code}\n\`\`\``;
  const compiled = await satteri.markdownToHtml(`# Title\n\n${fence(chart)}`, {
    mdastPlugins: [api.mermaidMdast()],
    hastPlugins: [api.mermaidHast({ theme: 'base' })],
  });
  assert.ok(compiled.html.includes('data-mermaid-ssg="true"'));
  assert.ok(compiled.html.includes('<svg'));
  assert.ok(compiled.html.includes('Start'));
  assert.ok(!compiled.html.includes('data-mermaid-id'));
  assert.ok(!compiled.html.includes('<script'));

  const clientFallback = await satteri.markdownToHtml(fence('flowchart TD\n A["<script>alert(1)</script>"]'), {
    mdastPlugins: [api.mermaidMdast()],
    hastPlugins: [api.mermaidHast({ ssg: false })],
  });
  assert.ok(clientFallback.html.includes('<pre class="mermaid">'));
  assert.ok(clientFallback.html.includes('&lt;script&gt;'));
  assert.ok(!clientFallback.html.includes('<svg'));

  const customLang = await satteri.markdownToHtml(fence(chart, 'mmd'), {
    mdastPlugins: [api.mermaidMdast({ langs: ['mmd'] })],
    hastPlugins: [api.mermaidHast({ langs: ['mmd'] })],
  });
  assert.ok(customLang.html.includes('<svg'));

  const preserves = await satteri.markdownToHtml(fence('flowchart TD\n A["你好 {value} & hello"] --> B[Done]'), {
    mdastPlugins: [api.mermaidMdast()],
    hastPlugins: [api.mermaidHast()],
  });
  assert.ok(preserves.html.includes('你好'));
  assert.ok(preserves.html.includes('{value}'));
  assert.ok(preserves.html.includes('&amp;'));

  const multiple = await satteri.markdownToHtml(`${fence(chart)}\n\n${fence(chart)}`, {
    mdastPlugins: [api.mermaidMdast()],
    hastPlugins: [api.mermaidHast()],
  });
  const svgs = multiple.html.match(/<svg\b[\s\S]*?<\/svg>/g) ?? [];
  assert.equal(svgs.length, 2);
  const ids = svgs.flatMap(svgIds);
  assert.equal(new Set(ids).size, ids.length, 'diagram IDs must be unique on a page');

  assert.throws(
    () =>
      satteri.markdownToHtml(fence('flowchart TD\n A[broken'), {
        mdastPlugins: [api.mermaidMdast()],
        hastPlugins: [api.mermaidHast()],
      }),
    /Merman/,
  );
  const codePolicy = await satteri.markdownToHtml(fence('flowchart TD\n A[broken'), {
    mdastPlugins: [api.mermaidMdast()],
    hastPlugins: [api.mermaidHast({ onError: 'code' })],
  });
  assert.ok(codePolicy.html.includes('A[broken'));
  assert.ok(!codePolicy.html.includes('<svg'));
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  let warnPolicy;
  try {
    warnPolicy = await satteri.markdownToHtml(fence('flowchart TD\n A[broken'), {
      mdastPlugins: [api.mermaidMdast()],
      hastPlugins: [api.mermaidHast({ onError: 'warn-and-code' })],
    });
  } finally {
    console.warn = originalWarn;
  }
  assert.ok(warnPolicy.html.includes('A[broken'));
  assert.ok(warnings.some((line) => line.includes('Mermaid rendering failed')));

  const childProbe = run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { renderMermaidSVG, supportedDiagrams } from '${upstream}';
const svg = renderMermaidSVG('flowchart TD\\n A --> B', { diagramId: 'child-probe' });
if (!svg.includes('<svg') || !supportedDiagrams().includes('xychart')) process.exit(1);
console.log('child-render-ok');`,
    ],
    { cwd: projectDir, capture: true },
  );
  assert.equal(childProbe.stdout.trim(), 'child-render-ok');

  const clientProbe = run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { markdownToHtml } from 'satteri';
import { mermaidMdast, mermaidHast } from '${upstream}';
const result = await markdownToHtml('\`\`\`mermaid\\nflowchart TD\\n A --> B\\n\`\`\`', {
  mdastPlugins: [mermaidMdast()],
  hastPlugins: [mermaidHast({ ssg: false })],
});
if (!result.html.includes('<pre class="mermaid">') || result.html.includes('<svg')) process.exit(1);
console.log('client-fallback-ok');`,
    ],
    { cwd: projectDir, capture: true },
  );
  assert.equal(clientProbe.stdout.trim(), 'client-fallback-ok');

  return {
    result: {
      diagrams: catalog.length,
      themes: themeNames.length,
      renderedFixtureFamilies: Object.keys(diagrams).length,
      svgBytes: flowchartSvg.length,
      markdownPlugin: true,
      clientFallback: true,
      errorPolicies: true,
      customLangs: true,
      flags: true,
      multipleDiagrams: true,
      unicodeLabels: true,
      sanitizedLinks: true,
      nativeSlotLoaded,
    },
    assets: [],
  };
}
