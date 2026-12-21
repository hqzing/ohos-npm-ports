import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@lzehrung/codegraph-native';
const portPackage = '@ohos-npm-ports/lzehrung-codegraph-native';
const nativeBinary = 'index.openharmony-arm64.node';
const expectedLanguages = [
  'c', 'cpp', 'css', 'csharp', 'go', 'html', 'java', 'js', 'kotlin', 'less', 'php',
  'python', 'ruby', 'rust', 'scss', 'sql', 'swift', 'terraform', 'ts', 'tsx', 'zig',
];
const languageSamples = {
  c: 'typedef struct Utility { int value; } Utility;',
  cpp: 'struct UtilityClass { int value; };',
  css: '@import "base.css";',
  csharp: 'class Program { void Helper() {} }',
  go: 'package main\nfunc Helper() {}',
  html: '<script src="./app.js"></script>',
  java: 'class Main { void helper() {} }',
  js: 'function helper() {}',
  kotlin: 'fun helper() {}',
  less: '@import "base.css";',
  php: '<?php function helper() {}',
  python: 'def helper():\n    pass\n',
  ruby: 'def helper; end',
  rust: 'fn helper() {}',
  scss: '@import "base.css";',
  sql: 'CREATE TABLE users (id integer);',
  swift: 'func helper() {}',
  terraform: 'variable "region" {}',
  ts: 'export const value = 1;',
  tsx: 'export function Button() { return <div />; }',
  zig: 'pub fn helper() void {}',
};
const expectedExports = [
  'extractLanguage', 'parseSyntaxTree', 'querySetCompileCount', 'registerQuerySet',
  'runImportsQueryCompact', 'runLanguageQueries', 'runQuery', 'supportedLanguageIds',
  'tokenizeDuplicateSource', 'tryLockExclusive', 'NativeExclusiveLock',
];

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  // The package exports map intentionally hides package.json, so derive the
  // package root from the resolved entry point instead of resolving ./package.json.
  const packageDir = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, './index.js');
  assert.equal(pkg.types, './index.d.ts');

  const optional = pkg.optionalDependencies ?? {};
  assert.equal(Object.keys(optional).length, 8, 'desktop optional dependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency: ${name}`);
    assert.equal(range, version, `${name} must stay at the upstream version`);
  }

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must not be published');
    assert.equal(pkg.publishConfig, undefined, 'upstream publish registry must be removed');
    for (const file of ['index.js', 'index.d.ts', 'platform.js', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    const platformSource = readFileSync(join(packageDir, 'platform.js'), 'utf8');
    assert.match(platformSource, /platform === "openharmony"/);
    assert.match(platformSource, /return "openharmony-arm64"/);
    const addonPath = join(packageDir, nativeBinary);
    const stat = lstatSync(addonPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    const header = readFileSync(addonPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
  }

  const api = await importPackage(upstream);
  assert.equal(typeof api.default, 'object');
  for (const name of expectedExports) {
    assert.ok(name in api, `missing export: ${name}`);
    assert.equal(typeof api[name], 'function', `${name} must be a function`);
  }

  const languages = api.supportedLanguageIds();
  assert.deepEqual(languages, expectedLanguages);
  assert.deepEqual(api.supportedLanguageIds(), languages);

  let parsedLanguages = 0;
  for (const language of expectedLanguages) {
    const tree = api.parseSyntaxTree(languageSamples[language], language);
    assert.ok(Number.isInteger(tree.rootId) && tree.rootId >= 0, `${language}: invalid rootId`);
    assert.ok(tree.nodeCount > 0, `${language}: projection is empty`);
    assert.equal(tree.kindIds.length, tree.nodeCount, `${language}: kindIds length`);
    assert.equal(tree.parentIds.length, tree.nodeCount, `${language}: parentIds length`);
    assert.equal(tree.parentIds[tree.rootId], -1, `${language}: root must have parent -1`);
    assert.equal(tree.childOffsets.length, tree.nodeCount + 1, `${language}: childOffsets length`);
    assert.equal(tree.childFieldNameIds.length, tree.childIds.length, `${language}: field name ids`);
    assert.equal(tree.namedChildOffsets.length, tree.nodeCount + 1, `${language}: namedChildOffsets length`);
    assert.ok(tree.kinds.length > 0, `${language}: kinds table is empty`);
    assert.equal(tree.fieldNames[0], '', `${language}: field name zero must be empty`);
    for (const array of [tree.kindIds, tree.parentIds, tree.startIndex, tree.endIndex, tree.childOffsets]) {
      assert.ok(ArrayBuffer.isView(array), `${language}: projection columns must be typed arrays`);
    }
    parsedLanguages += 1;
  }

  const syntaxSource = 'const value = 1;\n';
  const tree = api.parseSyntaxTree(syntaxSource, 'js');
  assert.equal(tree.rootId, 0);
  assert.equal(tree.kinds[tree.kindIds[0]], 'program');
  assert.equal(tree.named[0], 1);
  assert.equal(tree.startIndex[0], 0);
  assert.ok(tree.endIndex[0] >= syntaxSource.length);
  assert.equal(tree.childOffsets[0], 0);
  assert.equal(tree.childIds.length, tree.childOffsets[tree.nodeCount]);
  assert.throws(() => api.parseSyntaxTree('x', 'brainfuck'), /Unsupported language: brainfuck/);

  const querySource = 'const value = 1;';
  const queryText = '(variable_declarator name: (identifier) @name) @declaration';
  const full = api.runQuery(querySource, 'js', queryText);
  assert.equal(full.matches.length, 1);
  const captures = Object.fromEntries(full.matches[0].captures.map((capture) => [capture.name, capture]));
  assert.equal(captures.name.text, 'value');
  assert.equal(captures.name.nodeType, 'identifier');
  assert.deepEqual(captures.name.start, { row: 0, column: 6, index: 6 });
  assert.deepEqual(captures.name.end, { row: 0, column: 11, index: 11 });
  assert.equal(captures.declaration.text, 'value = 1');
  assert.equal(captures.declaration.nodeType, 'variable_declarator');
  assert.deepEqual(captures.declaration.start, { row: 0, column: 6, index: 6 });
  assert.deepEqual(captures.declaration.end, { row: 0, column: 15, index: 15 });

  const selectedText = api.runQuery(querySource, 'js', queryText, ['name']);
  assert.equal(selectedText.matches.length, 1);
  const selected = Object.fromEntries(selectedText.matches[0].captures.map((capture) => [capture.name, capture]));
  assert.equal(selected.name.text, 'value');
  assert.equal(selected.declaration.text, '');
  assert.deepEqual(api.runQuery(querySource, 'js', '   ').matches, []);
  assert.throws(() => api.runQuery('x', 'brainfuck', '(identifier) @x'), /Unsupported language: brainfuck/);
  assert.throws(() => api.runQuery('x', 'js', '(not_a_node) @x'), /Failed to compile query/);

  const querySetTexts = [
    'ts',
    "(import_statement source: (string) @source) @import",
    '(export_statement) @export',
    '(function_declaration name: (identifier) @name) @function',
    '(import_specifier name: (identifier) @binding)',
  ];
  const querySetId = api.registerQuerySet(...querySetTexts);
  assert.ok(Number.isInteger(querySetId) && querySetId > 0);
  assert.equal(api.registerQuerySet(...querySetTexts), querySetId);
  assert.equal(api.querySetCompileCount(querySetId), 0, 'query sets compile lazily');

  const extractionSource = "import { helper } from './dep';\nexport function greet() { return helper(); }";
  const queryResults = api.runLanguageQueries(extractionSource, querySetId);
  assert.equal(queryResults.imports.length, 1);
  assert.equal(queryResults.exports.length, 1);
  assert.equal(queryResults.locals.length, 1);
  assert.equal(queryResults.importBindings.length, 1);
  assert.equal(queryResults.importBindings[0].captures[0].text, 'helper');
  assert.equal(api.querySetCompileCount(querySetId), 1, 'merged query set must compile once');

  const extraction = api.extractLanguage(extractionSource, querySetId);
  assert.deepEqual(extraction.results, queryResults);
  assert.ok(extraction.syntaxTree.nodeCount > 0);
  assert.equal(extraction.syntaxTree.parentIds[extraction.syntaxTree.rootId], -1);
  assert.equal(api.querySetCompileCount(querySetId), 1, 'extraction must reuse the compiled query set');

  const compact = api.runImportsQueryCompact(extractionSource, querySetId);
  assert.equal(compact.imports.length, 1);
  const compactCaptures = Object.fromEntries(
    compact.imports[0].captures.map((capture) => [capture.name, capture]),
  );
  assert.equal(compactCaptures.import.text, "import { helper } from './dep';");
  assert.equal(compactCaptures.import.startIndex, 0);
  assert.equal(compactCaptures.source.text, "'./dep'");
  assert.equal(compactCaptures.source.startIndex, extractionSource.indexOf("'./dep'"));
  assert.throws(() => api.registerQuerySet('brainfuck', '', '', '', ''), /Unsupported language: brainfuck/);
  assert.throws(() => api.runLanguageQueries('x', 0), /Unknown query set id: 0/);
  assert.throws(() => api.querySetCompileCount(0), /Unknown query set id: 0/);

  const tokens = api.tokenizeDuplicateSource('function add(a, 1) { return a + "x"; }').normalizedTokens;
  assert.deepEqual(tokens, [
    'function', '<identifier>', '(', '<identifier>', ',', '<literal>', ')', '{',
    'return', '<identifier>', '+', '<literal>', ';', '}',
  ]);

  const lockDir = mkdtempSync(join(tmpdir(), 'codegraph-lock-'));
  try {
    const lockPath = join(lockDir, 'lock');
    const first = api.tryLockExclusive(lockPath);
    assert.ok(first && typeof first.unlock === 'function');
    assert.equal(api.tryLockExclusive(lockPath), null, 'lock must be exclusive');
    first.unlock();
    const second = api.tryLockExclusive(lockPath);
    assert.ok(second, 'unlock must release the lock');
    assert.equal(api.tryLockExclusive(lockPath), null);
    second.unlock();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }

  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony addon was not loaded: ${loaded.join(', ')}`,
    );
  }

  return {
    result: {
      languages: languages.length,
      parsedLanguages,
      queryMatches: full.matches.length,
      querySetCompiles: 1,
      compactImports: compact.imports.length,
      duplicateTokens: tokens.length,
      fileLock: true,
    },
    assets: [],
  };
}
