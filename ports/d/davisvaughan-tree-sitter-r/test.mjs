// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@davisvaughan/tree-sitter-r';
const portPackage = '@ohos-npm-ports/davisvaughan-tree-sitter-r';
const prebuildName = '@davisvaughan+tree-sitter-r.node';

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

  // The loader must resolve the platform prebuild without compiling on install.
  const platformPrebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, prebuildName);
  assert.ok(existsSync(platformPrebuild), `missing platform prebuild: ${platformPrebuild}`);
  const platformStat = lstatSync(platformPrebuild);
  assert.ok(platformStat.isFile() && !platformStat.isSymbolicLink(), 'platform prebuild must be a regular file');
  assert.ok(!existsSync(join(packageRoot, 'build')), 'install must not build a local addon');

  if (mode === 'overrides') {
    const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/**'));
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
  }

  const grammar = requirePackage(upstream);
  assert.equal(grammar, requirePackage(platformPrebuild), 'loader must select the platform prebuild');
  assert.equal(grammar.name, 'r');
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'function_definition'));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'raw_string' || node.type === 'string'));
  if (process.platform === 'openharmony') {
    const stat = lstatSync(platformPrebuild);
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(platformPrebuild);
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

  const source = `# add two values
add <- function(a, b = 1L) {
  if (a > b) {
    a + b
  } else {
    a - b
  }
}
result <- add(1, 2)
`;
  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(tree.rootNode.hasError, false);

  const highlights = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'comment',
    'conditional',
    'function',
    'keyword.function',
    'number',
    'operator',
    'punctuation.bracket',
    'punctuation.delimiter',
    'variable',
    'variable.parameter',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '# add two values'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'add'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '<-'));

  const definitionSource = 'f <- function(x) x\nf(1)\n';
  const definitionTree = parser.parse(definitionSource);
  assert.equal(definitionTree.rootNode.hasError, false);
  const tags = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'tags.scm'), 'utf8'));
  const tagMatches = tags.matches(definitionTree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text, capture.node.type]));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text, type]) => name === 'definition.function' && type === 'binary_operator' && text.startsWith('f <- function')) &&
    captures.some(([name, text]) => name === 'name' && text === 'f')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, , type]) => name === 'reference.call' && type === 'call') &&
    captures.some(([name, text]) => name === 'name' && text === 'f')));

  // External scanner: raw strings, [[/]] subsetting, Unicode identifiers, and else.
  const rawSource = 'msg <- r"--(hello ) world)--"\nx[["a"]]\n';
  const rawTree = parser.parse(rawSource);
  assert.equal(rawTree.rootNode.hasError, false);
  const stringQuery = new Parser.Query(grammar, '(string_content) @content');
  const stringContents = capturePairs(stringQuery, rawTree.rootNode).map(([, text]) => text);
  assert.deepEqual(stringContents, ['hello ) world', 'a']);
  const subset2 = new Parser.Query(grammar, '(subset2) @subset2');
  assert.equal(subset2.captures(rawTree.rootNode).length, 1);

  const unicodeSource = '{\n  if (TRUE) 1\n  elseμ <- 2\n}\n';
  const unicodeTree = parser.parse(unicodeSource);
  assert.equal(unicodeTree.rootNode.hasError, false);
  const identifierQuery = new Parser.Query(grammar, '(identifier) @identifier');
  assert.ok(capturePairs(identifierQuery, unicodeTree.rootNode).some(([, text]) => text === 'elseμ'));

  const elseSource = '{\n  if (flag) {\n    1\n  }\n  # comment\n  else {\n    2\n  }\n}\n';
  const elseTree = parser.parse(elseSource);
  assert.equal(elseTree.rootNode.hasError, false);
  assert.match(elseTree.rootNode.toString(), /if_statement/);
  assert.match(elseTree.rootNode.toString(), /alternative:/);

  // Incremental reparsing must produce the same tree as a fresh parse.
  let oldText = 'f <- function(x) x + 1\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('1');
  const inserted = ' + 3';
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
  assert.ok(incrementalTree.rootNode.toString().includes('binary_operator'));

  return {
    result: {
      grammarName: grammar.name,
      nodeTypeCount: grammar.nodeTypeInfo.length,
      highlightCaptures: highlightNames.join(','),
      functionDefinitionCaptured: true,
      callReferenceCaptured: true,
      rawStringContent: stringContents.join('|'),
      unicodeIdentifier: 'elseμ',
      contextualElse: true,
      incrementalMatchesFresh: true,
      upstreamTest: true,
    },
    assets: [],
  };
}
