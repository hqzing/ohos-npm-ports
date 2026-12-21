import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = '@hyper-light/vorpal-node';
const portPackage = '@ohos-npm-ports/hyper-light-vorpal-node';
const nativeBinary = 'vorpal-napi.openharmony-arm64.node';

async function waitForFiles(invoke, onResult) {
  let count = 0;
  let wake = () => {};
  const total = await invoke((error, value) => {
    assert.equal(error, null);
    onResult(value);
    count += 1;
    wake();
  });
  while (count < total) {
    await new Promise((done) => {
      wake = done;
      if (count >= total) done();
    });
  }
  return total;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'native addon must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('index.js'), 'published manifest must include the loader');
    assert.ok(pkg.files.includes('index.d.ts'), 'published manifest must include declarations');
    assert.equal(pkg.scripts?.prepublishOnly, undefined,
      'prepublishOnly must not require the upstream NAPI-RS CLI');
    assert.equal(pkg.publishConfig?.registry, undefined,
      'upstream publish registry must be removed');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `${name} must remain pinned to upstream ${version}`);
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`./${nativeBinary}`));
    assertAarch64Elf(join(packageRoot, nativeBinary));
  }

  const api = requirePackage(upstream);
  for (const name of [
    'parse',
    'parseAsync',
    'parseFiles',
    'findInFiles',
    'pattern',
    'kind',
    'registerDynamicLanguage',
    'indexBuild',
    'indexBuildAsync',
    'indexBuildReport',
    'indexBuildReportAsync',
    'indexSearch',
    'indexSearchAsync',
    'indexSearchRanked',
    'indexSearchRankedAsync',
    'indexGraph',
    'indexGraphAsync',
    'indexNode',
    'indexNodeAsync',
    'indexTune',
    'indexTuneAsync',
    'semanticInstall',
    'semanticInstallAsync',
    'semanticEnable',
    'semanticEnableAsync',
    'semanticDisable',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  for (const name of ['css', 'html', 'js', 'jsx', 'ts', 'tsx']) {
    assert.equal(typeof api[name], 'object', `missing language module ${name}`);
    assert.equal(typeof api[name].parse, 'function', `missing ${name}.parse`);
    assert.equal(typeof api[name].findInFiles, 'function', `missing ${name}.findInFiles`);
  }
  assert.equal(api.Lang.JavaScript, 'JavaScript');
  assert.equal(api.Lang.TypeScript, 'TypeScript');
  assert.equal(api.Lang.Tsx, 'Tsx');
  assert.equal(api.Lang.Html, 'Html');
  assert.equal(api.Lang.Css, 'Css');
  assert.equal(typeof api.Index, 'function');

  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  assert.equal(typeof esmApi.parse, 'function');
  assert.equal(esmApi.Lang.JavaScript, 'JavaScript');

  // Parsing, patterns, captures, ranges, and source positions.
  const jsSource = 'console.log("Hello, 世界")\nconst answer = 40 + 2;';
  const parsed = api.parse(api.Lang.JavaScript, jsSource);
  assert.equal(parsed.filename(), 'anonymous');
  const root = parsed.root();
  const call = root.find('console.log($_)');
  assert.ok(call);
  assert.equal(call.kind(), 'call_expression');
  assert.deepEqual(call.range(), {
    start: { line: 0, column: 0, index: 0 },
    end: { line: 0, column: 24, index: 24 },
  });
  const match = root.find('const $NAME = $A + $B');
  assert.ok(match);
  assert.equal(match.getMatch('NAME').text(), 'answer');
  assert.equal(match.getMatch('A').text(), '40');
  assert.equal(match.getMatch('B').text(), '2');
  assert.equal(match.is('const'), false);
  assert.equal(match.is('lexical_declaration'), true);
  assert.equal(match.isNamed(), true);
  assert.equal(match.matches('const $X = $Y + $Z'), true);
  assert.equal(match.matches('let $X = $Y + $Z'), false);
  assert.equal(match.isNamedLeaf(), false);
  assert.equal(typeof match.id(), 'number');
  assert.equal(match.getRoot().filename(), 'anonymous');

  const numbers = root.findAll(api.kind(api.Lang.JavaScript, 'number'));
  assert.equal(numbers.length, 2);
  assert.deepEqual(numbers.map((node) => node.text()), ['40', '2']);
  const viaPatternConfig = root.find(api.pattern(api.Lang.JavaScript, 'console.log($ARG)'));
  assert.ok(viaPatternConfig);
  assert.equal(viaPatternConfig.getMatch('ARG').text(), '"Hello, 世界"');
  assert.equal(root.find('notExist'), null);

  const multiple = api.parse(api.Lang.JavaScript, 'a(1, 2, 3)').root().find('a($$$B)');
  assert.ok(multiple);
  assert.deepEqual(
    multiple.getMultipleMatches('B').filter((node) => node.isNamed()).map((node) => node.text()),
    ['1', '2', '3'],
  );

  const transformed = root.find({
    rule: { pattern: 'console.log($A)' },
    transform: {
      INNER: { substring: { source: '$A', startChar: 1, endChar: -1 } },
    },
  });
  assert.ok(transformed);
  assert.equal(transformed.getTransformed('INNER'), 'Hello, 世界');

  // Tree navigation and relational rules.
  const block = root.find({
    rule: { pattern: 'const $N = $A + $B', inside: { kind: 'program', stopBy: 'end' } },
  });
  assert.ok(block);
  assert.ok(block.inside({ rule: { kind: 'program' } }));
  assert.ok(root.has({ rule: { pattern: 'const $N = $A + $B' } }));
  const first = api.parse(api.Lang.JavaScript, 'const a = 1; const b = 2;').root().find('const a = 1');
  const second = api.parse(api.Lang.JavaScript, 'const a = 1; const b = 2;').root().find('const b = 2');
  const statements = api.parse(api.Lang.JavaScript, 'const a = 1; const b = 2;').root();
  assert.ok(statements.find('const a = 1').precedes('const b = 2'));
  assert.ok(statements.find('const b = 2').follows('const a = 1'));
  assert.equal(first.parent().kind(), 'program');
  assert.ok(first.next() && first.next().text() === 'const b = 2;');
  assert.ok(second.prev() && second.prev().text() === 'const a = 1;');
  assert.ok(first.ancestors().length >= 1);
  assert.ok(first.getRoot() !== null);

  // Structural rewrite and edit commits, including unicode offsets.
  const rewriteTree = api.parse(api.Lang.JavaScript, 'console.log(123)');
  const rewriteMatch = rewriteTree.root().find('console.log');
  assert.ok(rewriteMatch);
  const edit = rewriteMatch.replace('console.error');
  assert.equal(edit.insertedText, 'console.error');
  assert.equal(edit.startPos, 0);
  assert.equal(edit.endPos, 11);
  assert.equal(rewriteTree.root().commitEdits([edit]), 'console.error(123)');
  const unicodeSource = 'いいよ = log(123) + log(456)';
  const unicodeTree = api.parse(api.Lang.JavaScript, unicodeSource);
  const unicodeEdits = unicodeTree.root()
    .findAll('log($ARG)')
    .map((node) => node.replace(`trace(${node.getMatch('ARG').text()})`))
    .sort((a, b) => b.startPos - a.startPos);
  assert.equal(unicodeTree.root().commitEdits(unicodeEdits), 'いいよ = trace(123) + trace(456)');

  // Other bundled frontend languages.
  const htmlRoot = api.html.parse('<div class="card"><h1>{{ greeting }}</h1></div>');
  const heading = htmlRoot.root().find('<h1>$TEXT</h1>');
  assert.ok(heading);
  assert.equal(heading.getMatch('TEXT').text(), '{{ greeting }}');
  const cssRoot = api.css.parse('.button { color: red; }').root();
  const declaration = cssRoot.find(api.css.kind('declaration'));
  assert.ok(declaration);
  assert.equal(declaration.text(), 'color: red;');
  const tsRoot = api.ts.parse('function greet(name: string): string { return name }').root();
  const fn = tsRoot.find('function greet($PARAM: string): string { return $PARAM }');
  assert.ok(fn);
  assert.equal(fn.getMatch('PARAM').text(), 'name');
  const tsxRoot = api.tsx.parse('const element = <div id="foo" className="bar" />').root();
  const element = tsxRoot.find(api.tsx.kind('jsx_self_closing_element'));
  assert.ok(element);
  assert.deepEqual(element.fieldChildren('attribute').map((attribute) => attribute.text()),
    ['id="foo"', 'className="bar"']);

  // Async parsing.
  const asyncTree = await api.parseAsync(api.Lang.TypeScript, 'const total: number = 1 + 2');
  assert.ok(asyncTree.root().find('const total: number = 1 + 2'));
  const asyncJsTree = await api.js.parseAsync('console.log(123)');
  assert.ok(asyncJsTree.root().find('console.log(123)'));

  // Invalid matchers surface native errors.
  assert.throws(
    () => parsed.root().find({ rule: { regex: '(' } }),
    /Rule contains invalid regex matcher/,
  );
  assert.throws(
    () => parsed.root().find({ rule: { all: [{ any: [{ kind: '33' }] }] } }),
    /Rule contains invalid kind matcher/,
  );
  assert.throws(
    () => api.semanticInstall('bogus', join(projectDir, '.port-tests-models')),
    /unknown variant/,
  );

  const temporary = mkdtempSync(join(projectDir, '.vorpal-port-test-'));
  try {
    const scanDir = join(temporary, 'scan');
    mkdirSync(scanDir, { recursive: true });
    writeFileSync(join(scanDir, 'app.js'), 'console.log("first")\nconst total = 1 + 2\n');
    writeFileSync(join(scanDir, 'util.ts'), 'export function double(value: number) {\n  console.log("ts")\n  return value * 2\n}\n');
    writeFileSync(join(scanDir, 'view.vue'), '<template><h1>{{ greeting }}</h1></template>\n');

    const parsedFiles = [];
    const parseCount = await waitForFiles(
      (callback) => api.parseFiles(
        { paths: [scanDir], languageGlobs: { html: ['*.vue'] } },
        callback,
      ),
      (sgRoot) => parsedFiles.push(sgRoot),
    );
    assert.equal(parseCount, 3);
    assert.equal(parsedFiles.length, 3);
    const vueTree = parsedFiles.find((sgRoot) => sgRoot.filename().endsWith('.vue'));
    assert.ok(vueTree, 'parseFiles must discover configured language globs');
    assert.equal(vueTree.root().find('<h1>$A</h1>').getMatch('A').text(), '{{ greeting }}');

    const found = [];
    const foundFiles = await waitForFiles(
      (callback) => api.ts.findInFiles(
        {
          paths: [scanDir],
          matcher: { rule: { pattern: 'console.log($ARG)' } },
        },
        callback,
      ),
      (nodes) => found.push(...nodes),
    );
    assert.equal(foundFiles, 1);
    assert.equal(found.length, 1);
    assert.equal(found[0].getMatch('ARG').text(), '"ts"');
    assert.ok(found[0].getRoot().filename().endsWith('util.ts'));

    const globFound = [];
    const globFiles = await waitForFiles(
      (callback) => api.tsx.findInFiles(
        {
          paths: [scanDir],
          matcher: { rule: { pattern: 'console.log($ARG)' } },
          languageGlobs: ['*.ts'],
        },
        callback,
      ),
      (nodes) => globFound.push(...nodes),
    );
    assert.equal(globFiles, 1);
    assert.equal(globFound.length, 1);
    assert.equal(globFound[0].getMatch('ARG').text(), '"ts"');

    const indexSource = join(temporary, 'project', 'src');
    mkdirSync(indexSource, { recursive: true });
    writeFileSync(
      join(indexSource, 'math.ts'),
      'export function target(): number {\n  return 1\n}\n\nexport function caller(): number {\n  return target()\n}\n',
    );
    writeFileSync(
      join(indexSource, 'other.ts'),
      'export function helper(): number {\n  return 2\n}\n',
    );
    const indexDir = join(temporary, 'index');

    const report = api.indexBuildReport(indexSource, indexDir);
    assert.ok(report.indexed >= 2, `expected indexed files, got ${report.indexed}`);
    assert.ok(report.nodes >= 3, `expected graph nodes, got ${report.nodes}`);
    assert.equal(report.reused, false);
    const reused = api.indexBuildReport(indexSource, indexDir);
    assert.equal(reused.reused, true);
    assert.equal(reused.indexed, 0);
    assert.equal(reused.nodes, report.nodes);
    const buildLine = api.indexBuild(indexSource, indexDir);
    assert.match(buildLine, /reused|unchanged/i);

    const searchText = api.indexSearch(indexDir, 'target', 5);
    assert.match(searchText, /target/);
    const ranked = api.indexSearchRanked(indexDir, 'target', 5);
    assert.ok(Array.isArray(ranked.fused));
    assert.equal(ranked.encoderStatus, null);

    const index = api.Index.open(indexDir);
    assert.equal(typeof index.generation, 'string');
    assert.ok(index.generation.length > 0);
    const listing = index.nodes('target');
    assert.ok(Array.isArray(listing));
    const targetRecord = listing.find((record) => record.name === 'target');
    assert.ok(targetRecord, 'Index.nodes must find the target definition');
    assert.equal(typeof targetRecord.id, 'number');
    const callers = index.related('callers', 'target');
    assert.equal(callers.outcome, 'hits');
    assert.ok(callers.records.some((record) => record.name === 'caller'));
    const reach = index.reachable('target', 'in', { maxDepth: 2 });
    assert.equal(reach.outcome, 'hits');
    assert.ok(reach.records.some((record) => record.name === 'caller'));
    const nodeInfo = api.indexNode(indexDir, targetRecord.id);
    assert.equal(nodeInfo.name, 'target');
    assert.equal(typeof nodeInfo.kind, 'string');
    assert.ok(nodeInfo.path.endsWith('math.ts'));
    assert.equal(typeof nodeInfo.exported, 'boolean');
    const graphText = api.indexGraph(indexDir, 'callers', 'target');
    assert.match(graphText, /caller/);
    const searchHits = index.search('target', 5);
    assert.ok(Array.isArray(searchHits) && searchHits.some((hit) => hit.name === 'target'));
    assert.throws(() => index.why(targetRecord.id), /pass toId/);

    const asyncListing = await index.nodesAsync('target');
    assert.ok(Array.isArray(asyncListing) && asyncListing.some((record) => record.name === 'target'));
    const asyncCallers = await index.relatedAsync('callers', 'target');
    assert.equal(asyncCallers.outcome, 'hits');
    const asyncReach = await index.reachableAsync('target', 'in', { maxDepth: 2 });
    assert.equal(asyncReach.outcome, 'hits');
    const asyncNode = await index.nodeAsync(targetRecord.id);
    assert.equal(asyncNode.name, 'target');
    const asyncSearch = await index.searchAsync('target', 5);
    assert.ok(Array.isArray(asyncSearch) && asyncSearch.some((hit) => hit.name === 'target'));
    const asyncReport = await api.indexBuildReportAsync(indexSource, indexDir);
    assert.equal(asyncReport.reused, true);
    const asyncIndexDir = join(temporary, 'async-index');
    const asyncBuildLine = await api.indexBuildAsync(indexSource, asyncIndexDir);
    assert.match(asyncBuildLine, /nodes/);
    const asyncSearchText = await api.indexSearchAsync(asyncIndexDir, 'target', 5);
    assert.match(asyncSearchText, /target/);
    const asyncGraphText = await api.indexGraphAsync(asyncIndexDir, 'callers', 'target');
    assert.match(asyncGraphText, /caller/);
    const asyncNodeInfo = await api.indexNodeAsync(indexDir, targetRecord.id);
    assert.equal(asyncNodeInfo.name, 'target');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const bindingPath = resolve(packageRoot, nativeBinary);
    assert.ok(existsSync(bindingPath));
    const packageRequire = createRequire(manifestPath);
    const loaded = Object.keys(packageRequire.cache).map((file) => resolve(file));
    assert.ok(loaded.includes(bindingPath),
      `loader did not select the installed OpenHarmony binding: ${loaded.join(', ')}`);
    const direct = requirePackage(bindingPath);
    assert.equal(typeof direct.parse, 'function');
    assert.equal(direct.Lang.JavaScript, 'JavaScript');
  }

  return {
    result: {
      manifest: true,
      exports: true,
      esm: true,
      parse: true,
      pattern: true,
      navigation: true,
      rewrite: true,
      unicode: true,
      languages: true,
      asyncParse: true,
      parseFiles: true,
      findInFiles: true,
      indexBuild: true,
      indexSearch: true,
      indexGraph: true,
      indexSession: true,
      asyncRepo: true,
      errors: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
