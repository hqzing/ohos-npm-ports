// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'tree-sitter-bynk';
const portPackage = '@ohos-npm-ports/tree-sitter-bynk';
const prebuildName = 'tree-sitter-bynk.node';

const sampleSource = `---
Bynk counter module.
---
--- One-line doc
// Counter example
context Demo {
  uses lib.util as U
  type Point = { x: Int, y: Int }
  type Status = | Pending | Active(owner: String)
  const Origin: Point = Point { x: 0, y: 0 }
  capability Logger {
    fn log(message: String) -> Unit
  }
  fn add(a: Int, b: Int) -> Int requires positive: a > 0 {
    let total: Int = a + b
    let greeting = "hello \\(a)"
    let ok = true
    if total > 10 {
      Ok(total)
    } else {
      Err("small")
    }
  }
  fn render(name: String) -> String {
    let query = """sql
SELECT * FROM users WHERE id = 1
"""
    let markup = html"<p>Hello \\(name)</p>"
    let point = Point { x: 1, y: 2 }
    let status = match point.x {
      0 => "zero",
      _ => "other",
    }
    let x = point.x
    markup
  }
}
`;

function readElfHeader(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  return header;
}

function assertAarch64Elf(file) {
  const header = readElfHeader(file);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon is not ELF');
  assert.equal(header[4], 2, 'addon is not a 64-bit ELF');
  assert.equal(header[5], 1, 'addon is not little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon does not target AArch64');
}

function capturePairs(query, root) {
  return query.captures(root).map((capture) => [capture.name, capture.node.text]);
}

function positionAt(text, index) {
  const prefix = text.slice(0, index);
  const lines = prefix.split('\n');
  return { row: lines.length - 1, column: lines.at(-1).length };
}

export default function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'bindings/node');
  assert.equal(pkg.types, 'bindings/node');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.ok(Array.isArray(pkg.files));
  for (const entry of ['grammar.js', 'tree-sitter.json', 'binding.gyp', 'prebuilds/**', 'bindings/node/*', 'queries/*', 'src/**']) {
    assert.ok(pkg.files.includes(entry), `missing published file entry: ${entry}`);
  }
  assert.ok(pkg.dependencies?.['node-addon-api']);
  assert.ok(pkg.dependencies?.['node-gyp-build']);
  assert.ok(pkg.peerDependencies?.['tree-sitter']);
  assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
  assert.ok(existsSync(join(packageRoot, 'src', 'node-types.json')));
  assert.ok(existsSync(join(packageRoot, 'queries', 'highlights.scm')));
  assert.ok(existsSync(join(packageRoot, 'queries', 'injections.scm')));

  const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
  if (mode === 'overrides') {
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
  }

  // The loader must resolve an installed native addon without using the source
  // tree. OpenHarmony uses the packaged prebuild; desktop platforms either use
  // a packaged prebuild or the source build produced by the install script.
  const packageRequire = createRequire(join(packageRoot, 'package.json'));
  const loadedAddonPath = packageRequire('node-gyp-build').path(packageRoot);
  const platformPrebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, prebuildName);
  if (process.platform === 'openharmony') {
    assert.equal(loadedAddonPath, openharmonyPrebuild, 'loader must select the OpenHarmony prebuild');
    assert.ok(!existsSync(join(packageRoot, 'build')), 'OpenHarmony install must not build a local addon');
  } else if (existsSync(platformPrebuild)) {
    assert.equal(loadedAddonPath, platformPrebuild, 'loader must select the platform prebuild');
  } else {
    assert.match(loadedAddonPath, /[\\/]build[\\/]Release[\\/][^\\/]+\.node$/);
  }
  assert.ok(existsSync(loadedAddonPath), `missing native addon: ${loadedAddonPath}`);

  const grammar = requirePackage(upstream);
  assert.equal(grammar, requirePackage(loadedAddonPath), 'loader must select the resolved addon');
  assert.equal(grammar.name, 'bynk');
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  assert.ok(grammar.nodeTypeInfo.length > 300);
  for (const type of ['source_file', 'context_decl', 'fn_decl', 'type_decl', 'string_literal', 'html_string']) {
    assert.ok(grammar.nodeTypeInfo.some((node) => node.type === type), `nodeTypeInfo is missing ${type}`);
  }

  // Run the upstream installed-package test against this package.
  const upstreamTestPath = join(packageRoot, 'bindings', 'node', 'binding_test.js');
  assert.ok(existsSync(upstreamTestPath), 'upstream binding test is missing');
  const upstreamTest = run(process.execPath, ['--test', upstreamTestPath], { cwd: packageRoot, capture: true });
  assert.match(upstreamTest.stdout, /can load grammar/);

  const Parser = requirePackage('tree-sitter');
  assert.equal(typeof Parser, 'function');
  assert.equal(typeof Parser.Query, 'function');
  const parser = new Parser();
  parser.setLanguage(grammar);
  assert.equal(parser.getLanguage(), grammar);

  const tree = parser.parse(sampleSource);
  assert.equal(tree.rootNode.type, 'source_file');
  assert.equal(tree.rootNode.hasError, false);
  assert.deepEqual(
    tree.rootNode.namedChildren.map((node) => node.type),
    ['doc_block', 'doc_line', 'line_comment', 'context_decl'],
  );
  const contextNode = tree.rootNode.namedChild(3);
  assert.equal(contextNode.childForFieldName('name').text, 'Demo');
  assert.equal(contextNode.constructor.name, 'ContextDeclNode');

  const functionQuery = new Parser.Query(grammar, '(fn_decl name: (identifier) @function.name)');
  assert.deepEqual(capturePairs(functionQuery, tree.rootNode), [
    ['function.name', 'add'],
    ['function.name', 'render'],
  ]);
  const fieldQuery = new Parser.Query(grammar, '(field_access field: (identifier) @field.name)');
  assert.deepEqual(capturePairs(fieldQuery, tree.rootNode), [
    ['field.name', 'x'],
    ['field.name', 'x'],
  ]);
  const typeQuery = new Parser.Query(grammar, '(type_decl name: (identifier) @type.name)');
  assert.deepEqual(capturePairs(typeQuery, tree.rootNode), [
    ['type.name', 'Point'],
    ['type.name', 'Status'],
  ]);

  const highlights = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'attribute',
    'comment',
    'comment.documentation',
    'constant',
    'constant.builtin',
    'field',
    'function',
    'function.builtin',
    'function.method',
    'keyword',
    'keyword.declaration',
    'keyword.import',
    'module',
    'number',
    'operator',
    'punctuation.bracket',
    'punctuation.delimiter',
    'punctuation.special',
    'string',
    'type',
    'type.builtin',
    'variable',
    'variable.parameter',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '// Counter example'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment.documentation' && text === '--- One-line doc'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant' && text === 'Pending'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant.builtin' && text === 'true'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'add'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function.method' && text === 'log'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword' && text === 'match'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '+'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string' && text === '"small"'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'number' && text === '10'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'field' && text === 'owner'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'type' && text === 'Point'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'type.builtin' && text === 'Int'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable' && text === 'total'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable.parameter' && text === 'message'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'attribute' && text === 'sql'));

  // Injections query: multiline language tags and typed HTML fragments.
  const injections = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'injections.scm'), 'utf8'));
  const injectionMatches = injections.matches(tree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text]));
  assert.ok(injectionMatches.some((captures) =>
    captures.some(([name, text]) => name === 'injection.language' && text === 'sql') &&
    captures.some(([name, text]) => name === 'injection.content' && text === 'SELECT * FROM users WHERE id = 1\n')));
  const htmlContent = injectionMatches
    .flatMap((captures) => captures)
    .filter(([name]) => name === 'injection.content')
    .map(([, text]) => text);
  assert.ok(htmlContent.includes('<p>Hello '));
  assert.ok(htmlContent.includes('</p>'));

  // Callback parsing and incremental reparsing must match fresh parsing.
  const callbackTree = parser.parse((index) => sampleSource.slice(index));
  assert.equal(callbackTree.rootNode.hasError, false);
  assert.equal(callbackTree.rootNode.toString(), tree.rootNode.toString());

  const oldText = 'context Demo {\n  fn add(a: Int) -> Int {\n    let total = a + 1\n    total\n  }\n}\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('1') + 1;
  const inserted = ' + 2';
  const start = positionAt(oldText, insertAt);
  const end = { row: start.row, column: start.column + inserted.length };
  oldTree.edit({
    startIndex: insertAt,
    oldEndIndex: insertAt,
    newEndIndex: insertAt + inserted.length,
    startPosition: start,
    oldEndPosition: start,
    newEndPosition: end,
  });
  const newText = `${oldText.slice(0, insertAt)}${inserted}${oldText.slice(insertAt)}`;
  const incrementalTree = parser.parse(newText, oldTree);
  const freshTree = parser.parse(newText);
  assert.equal(incrementalTree.rootNode.hasError, false);
  assert.equal(incrementalTree.rootNode.toString(), freshTree.rootNode.toString());
  assert.ok(incrementalTree.rootNode.toString().includes('binary_expr'));

  return {
    result: {
      grammarName: grammar.name,
      nodeTypeCount: grammar.nodeTypeInfo.length,
      highlightCaptures: highlightNames.join(','),
      functionNames: ['add', 'render'].join(','),
      contextName: contextNode.childForFieldName('name').text,
      injectionLanguage: 'sql',
      htmlInjectionChunks: htmlContent.length,
      callbackMatchesDirect: true,
      incrementalMatchesFresh: true,
      upstreamTest: true,
    },
    assets: [],
  };
}
