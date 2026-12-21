// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'tree-sitter-tql';
const portPackage = '@ohos-npm-ports/tree-sitter-tql';
const prebuildName = 'tree-sitter-tql.node';

const tqlSource = `---
title: demo
owner: tenzir
---
// TQL pipeline example
let $limit = 10
let $threshold = 2.5
let $nothing = null
let $operator = "from"
let $raw = r#"a "quote" value"#
let $tags = ["alpha", "beta"]
let $config = {name: "alice", active: true, count: 3}
let $meta = @source
let $ip = 192.168.0.1
let $subnet = 10.0.0.0/8
let $time = 2024-01-02T03:04:05Z
let $duration = 5m
let $lambda = (x, y) => x + y
let $call = foo(1)
let $method = $config.keys()
$counter = $limit + 1
if $limit > 5 {
  let $size = $limit * 2
} else {
  let $size = $limit - 1
}
match $limit {
  1 | 2 => { foo }
  _ => { bar }
}
cron "* * * * *" { head 5 }
from $config
where count >= 2 and active == true
select name, count, total = count * 2
sort -count
head $limit
let $format = f"value is {$limit} and {name}"
let $block = { foo | bar 1 }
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
  for (const entry of ['grammar.js', 'tree-sitter.json', 'binding.gyp', 'prebuilds/**', 'bindings/node/*', 'queries/**', 'languages/**', 'src/**', '*.wasm']) {
    assert.ok(pkg.files.includes(entry), `missing published file entry: ${entry}`);
  }
  assert.ok(pkg.dependencies?.['node-addon-api']);
  assert.ok(pkg.dependencies?.['node-gyp-build']);
  assert.ok(pkg.peerDependencies?.['tree-sitter']);
  assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);

  const wasmPath = join(packageRoot, 'tree-sitter-tql.wasm');
  assert.ok(existsSync(wasmPath), 'grammar wasm is missing');
  assert.deepEqual([...readFileSync(wasmPath).subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d], 'grammar wasm has an invalid header');
  const queryRoot = join(packageRoot, 'queries', 'tql');
  for (const name of ['highlights', 'indents', 'folds', 'injections', 'locals', 'brackets']) {
    assert.ok(existsSync(join(queryRoot, `${name}.scm`)), `missing TQL query: ${name}`);
  }

  // The port package must carry a regular, executable-free AArch64 prebuild for
  // node-gyp-build's openharmony-arm64 slot.
  const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
  if (mode === 'overrides') {
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
  }

  // The loader must resolve a native addon for this platform. Upstream ships
  // desktop prebuilds for darwin-arm64, linux-x64, and win32-x64; on
  // linux-arm64 node-gyp-build compiles the binding during installation.
  const platformPrebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, prebuildName);
  const builtReleaseDir = join(packageRoot, 'build', 'Release');
  const builtAddons = existsSync(builtReleaseDir)
    ? readdirSync(builtReleaseDir).filter((entry) => entry.endsWith('.node'))
    : [];
  assert.ok(builtAddons.length <= 1, `ambiguous native addons in build/Release: ${builtAddons.join(', ')}`);
  const builtAddon = builtAddons[0] ? join(builtReleaseDir, builtAddons[0]) : '';
  const hasPlatformPrebuild = existsSync(platformPrebuild);
  const hasBuiltAddon = builtAddon !== '';
  if (hasPlatformPrebuild) {
    const stat = lstatSync(platformPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'platform prebuild must be a regular file');
  }
  if (hasBuiltAddon) {
    const stat = lstatSync(builtAddon);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'built addon must be a regular file');
  }
  if (process.platform === 'openharmony') {
    assert.equal(process.arch, 'arm64');
    assert.ok(hasPlatformPrebuild, 'OpenHarmony prebuild is missing from the installed package');
    assert.ok(!hasBuiltAddon, 'install must not build a local addon on OpenHarmony');
    const stat = lstatSync(platformPrebuild);
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(platformPrebuild);
  }
  assert.ok(hasPlatformPrebuild || hasBuiltAddon, `no loadable native addon for ${process.platform}-${process.arch}`);
  const addonPath = hasPlatformPrebuild ? platformPrebuild : builtAddon;

  const grammar = requirePackage(upstream);
  assert.equal(grammar, requirePackage(addonPath), 'loader must select the expected native addon');
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  for (const type of ['program', 'pipeline', 'let_statement', 'match_statement', 'format_expr', 'lambda_expression']) {
    assert.ok(grammar.nodeTypeInfo.some((node) => node.type === type), `nodeTypeInfo is missing ${type}`);
  }

  // Run the complete upstream installed-package test suite.
  const bindingTestPath = join(packageRoot, 'bindings', 'node', 'binding_test.js');
  const queriesTestPath = join(packageRoot, 'bindings', 'node', 'queries_test.js');
  assert.ok(existsSync(bindingTestPath), 'upstream binding test is missing');
  assert.ok(existsSync(queriesTestPath), 'upstream queries test is missing');
  const upstreamTest = run(process.execPath, ['--test', bindingTestPath, queriesTestPath], { cwd: packageRoot, capture: true });
  assert.match(upstreamTest.stdout, /can load grammar/);
  assert.match(upstreamTest.stdout, /unterminated literals run to the end of the input/);

  const Parser = requirePackage('tree-sitter');
  assert.equal(typeof Parser, 'function');
  assert.equal(typeof Parser.Query, 'function');
  const parser = new Parser();
  parser.setLanguage(grammar);
  assert.equal(parser.getLanguage(), grammar);

  const tree = parser.parse(tqlSource);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(tree.rootNode.hasError, false);
  const treeText = tree.rootNode.toString();
  for (const nodeType of [
    'frontmatter',
    'pipeline',
    'let_statement',
    'assignment',
    'if_statement',
    'then_block',
    'else_block',
    'match_statement',
    'match_arm',
    'invocation',
    'pipeline_block',
    'binary_expression',
    'call_expression',
    'lambda_expression',
    'format_expr',
    'format_text',
    'format_replacement',
    'record',
    'list',
  ]) {
    assert.ok(treeText.includes(nodeType), `parsed tree is missing ${nodeType}`);
  }

  // Direct syntax queries must expose named fields and format replacements.
  const letQuery = new Parser.Query(grammar, '(let_statement name: (dollar_var) @name)');
  const letNames = letQuery.captures(tree.rootNode).map((capture) => capture.node.text);
  for (const expected of ['$limit', '$config', '$format', '$lambda']) {
    assert.ok(letNames.includes(expected), `let query is missing ${expected}`);
  }
  const formatQuery = new Parser.Query(grammar, '(format_replacement (expression (primary_expression (dollar_var) @format.var)))');
  assert.deepEqual(
    formatQuery.captures(tree.rootNode).map((capture) => capture.node.text),
    ['$limit'],
  );

  const highlights = new Parser.Query(grammar, readFileSync(join(queryRoot, 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'attribute',
    'boolean',
    'comment',
    'constant.builtin',
    'constant.ip',
    'constant.subnet',
    'function.call',
    'function.method',
    'function.operator',
    'keyword',
    'number',
    'number.duration',
    'number.time',
    'operator',
    'punctuation.bracket',
    'punctuation.delimiter',
    'punctuation.special',
    'string',
    'variable.builtin',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '// TQL pipeline example'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function.operator' && text === 'from'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function.call' && text === 'foo'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function.method' && text === 'keys'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string' && text === 'r#"a "quote" value"#'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'number.duration' && text === '5m'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant.ip' && text === '192.168.0.1'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant.subnet' && text === '10.0.0.0/8'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'attribute' && text === '@source'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant.builtin' && text === 'null'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'boolean' && text === 'true'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '=>'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable.builtin' && text === '$limit'));

  const folds = new Parser.Query(grammar, readFileSync(join(queryRoot, 'folds.scm'), 'utf8'));
  const foldTypes = [...new Set(folds.captures(tree.rootNode).map((capture) => capture.node.type))].sort();
  for (const required of ['frontmatter', 'then_block', 'match_statement', 'list', 'record']) {
    assert.ok(foldTypes.includes(required), `missing fold node: ${required}`);
  }

  const indents = new Parser.Query(grammar, readFileSync(join(queryRoot, 'indents.scm'), 'utf8'));
  const indentNames = [...new Set(indents.captures(tree.rootNode).map((capture) => capture.name))].sort();
  assert.deepEqual(indentNames, ['indent', 'indent.auto', 'outdent']);

  const brackets = new Parser.Query(grammar, readFileSync(join(queryRoot, 'brackets.scm'), 'utf8'));
  const bracketPairs = capturePairs(brackets, tree.rootNode);
  const bracketOpens = bracketPairs.filter(([name]) => name === 'open');
  const bracketCloses = bracketPairs.filter(([name]) => name === 'close');
  assert.ok(bracketOpens.length > 0);
  assert.equal(bracketOpens.length, bracketCloses.length);
  for (const token of ['(', '[', '{']) {
    assert.ok(bracketOpens.some(([, text]) => text === token), `bracket query is missing ${token}`);
  }

  const locals = new Parser.Query(grammar, readFileSync(join(queryRoot, 'locals.scm'), 'utf8'));
  const localCaptures = locals.captures(tree.rootNode);
  const localNames = [...new Set(localCaptures.map((capture) => capture.name))].sort();
  assert.deepEqual(localNames, ['local.definition', 'local.scope']);
  const localDefinitions = localCaptures
    .filter((capture) => capture.name === 'local.definition')
    .map((capture) => capture.node.text)
    .sort();
  assert.deepEqual(localDefinitions, ['x', 'y']);

  const injections = new Parser.Query(grammar, readFileSync(join(queryRoot, 'injections.scm'), 'utf8'));
  const injectionCaptures = injections.captures(tree.rootNode);
  assert.ok(injectionCaptures.some((capture) => capture.name === 'injection.content' && capture.node.text.includes('owner: tenzir')));

  // Parser callbacks and incremental reparsing must match fresh parsing.
  const callbackTree = parser.parse((index) => tqlSource.slice(index));
  assert.equal(callbackTree.rootNode.hasError, false);
  assert.equal(callbackTree.rootNode.toString(), tree.rootNode.toString());

  const oldText = 'let $x = 1\nfoo($x)\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('1') + 1;
  const inserted = ' + 2';
  oldTree.edit({
    startIndex: insertAt,
    oldEndIndex: insertAt,
    newEndIndex: insertAt + inserted.length,
    startPosition: { row: 0, column: insertAt },
    oldEndPosition: { row: 0, column: insertAt },
    newEndPosition: { row: 0, column: insertAt + inserted.length },
  });
  const newText = `${oldText.slice(0, insertAt)}${inserted}${oldText.slice(insertAt)}`;
  const incrementalTree = parser.parse(newText, oldTree);
  const freshTree = parser.parse(newText);
  assert.equal(incrementalTree.rootNode.hasError, false);
  assert.equal(incrementalTree.rootNode.toString(), freshTree.rootNode.toString());
  assert.ok(incrementalTree.rootNode.toString().includes('binary_expression'));

  const errorTree = parser.parse('let = {\n');
  assert.equal(errorTree.rootNode.hasError, true);

  return {
    result: {
      grammarName: 'tql',
      rootType: tree.rootNode.type,
      nodeTypeCount: grammar.nodeTypeInfo.length,
      letNames: letNames.join(','),
      highlightCaptures: highlightNames.join(','),
      foldNodes: foldTypes.join(','),
      indentCaptures: indentNames.join(','),
      bracketPairs: bracketOpens.length,
      localDefinitions: localDefinitions.join(','),
      incrementalMatchesFresh: true,
      callbackMatchesDirect: true,
      errorDetected: true,
      upstreamTests: true,
    },
    assets: [],
  };
}
