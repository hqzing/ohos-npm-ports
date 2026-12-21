// @test-prerequisite: ports/t/tree-sitter
// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream imports node-types.json through an absolute Windows path instead of a file URL, so its baseline silently loses nodeTypeInfo on win32.
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@tree-sitter-grammars/tree-sitter-lua';
const portPackage = '@ohos-npm-ports/tree-sitter-grammars-tree-sitter-lua';
const prebuildName = '@tree-sitter-grammars+tree-sitter-lua.node';

const luaSource = `-- Lua module example
local M = {}

local function add(a, b, ...)
  local total = a + b
  if total > 10 then
    return total * 2
  elseif total == 10 then
    return total
  else
    return total - 1
  end
end

function M.greet(name)
  local message = "hello, " .. name
  print(message)
  return message
end

function M:method(value)
  self.value = value
  return self.value
end

local config = {
  enabled = true,
  threshold = 10,
  [1] = "first";
  nested = { a = 0x2A, b = 3.14, c = nil },
  callback = function(x) return x * 2 end,
}

local text = [=[
Long
string
]=]

for i = 1, 10, 2 do
  if i == 5 then break end
end

for key, value in pairs(config) do
  print(key, value)
end

goto done
::done::

return add(1, 2)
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

export default async function test({ importPackage, requirePackage, resolvePackage, run, mode, version, revision, projectDir }) {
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

  const { default: grammar } = await importPackage(upstream);
  const requireFromProject = createRequire(join(projectDir, 'package.json'));
  assert.equal(grammar, requireFromProject(platformPrebuild), 'loader must select the platform prebuild');
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'function_declaration'));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'table_constructor'));
  for (const queryProperty of ['HIGHLIGHTS_QUERY', 'INJECTIONS_QUERY', 'LOCALS_QUERY', 'TAGS_QUERY']) {
    assert.equal(typeof grammar[queryProperty], 'string', `missing ${queryProperty}`);
  }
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

  const tree = parser.parse(luaSource);
  assert.equal(tree.rootNode.type, 'chunk');
  assert.equal(tree.rootNode.hasError, false);
  const treeText = tree.rootNode.toString();
  for (const nodeType of [
    'variable_declaration',
    'function_declaration',
    'if_statement',
    'elseif_statement',
    'else_statement',
    'for_numeric_clause',
    'for_generic_clause',
    'table_constructor',
    'function_call',
    'goto_statement',
    'label_statement',
    'return_statement',
  ]) {
    assert.ok(treeText.includes(nodeType), `parsed tree is missing ${nodeType}`);
  }

  const highlights = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'boolean',
    'comment',
    'conditional',
    'constant',
    'constructor',
    'field',
    'function',
    'function.builtin',
    'function.call',
    'keyword.function',
    'keyword.return',
    'label',
    'method',
    'number',
    'operator',
    'parameter',
    'punctuation.bracket',
    'punctuation.delimiter',
    'repeat',
    'string',
    'variable',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '-- Lua module example'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'add'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'method' && text === 'method'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword.function' && text === 'function'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'conditional' && text === 'if'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '+'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'number' && text === '0x2A'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string' && text === '"hello, "'));

  const tags = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'tags.scm'), 'utf8'));
  const tagMatches = tags.matches(tree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text, capture.node.type]));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text, type]) => name === 'definition.function' && type === 'function_declaration' && text.startsWith('local function add')) &&
    captures.some(([name, text]) => name === 'name' && text === 'add')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, , type]) => name === 'definition.method' && type === 'function_declaration') &&
    captures.some(([name, text]) => name === 'name' && text === 'method')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text, type]) => name === 'definition.function' && type === 'table_constructor' && text.includes('callback = function')) &&
    captures.some(([name, text]) => name === 'name' && text === 'callback')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, , type]) => name === 'reference.call' && type === 'function_call') &&
    captures.some(([name, text]) => name === 'name' && text === 'print')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, , type]) => name === 'reference.call' && type === 'function_call') &&
    captures.some(([name, text]) => name === 'name' && text === 'add')));

  const locals = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'locals.scm'), 'utf8'));
  const localNames = [...new Set(locals.captures(tree.rootNode).map((capture) => capture.name))].sort();
  assert.deepEqual(localNames, ['local.definition', 'local.reference', 'local.scope']);

  // External scanner: long bracket strings, labels, and Lua 5.4 attributes.
  const stringQuery = new Parser.Query(grammar, '(string_content) @content');
  const stringContents = capturePairs(stringQuery, tree.rootNode).map(([, text]) => text);
  assert.deepEqual(stringContents, ['hello, ', 'first', '\nLong\nstring\n']);
  const labelQuery = new Parser.Query(grammar, '(label_statement) @label');
  assert.deepEqual(capturePairs(labelQuery, tree.rootNode), [['label', '::done::']]);
  const methodQuery = new Parser.Query(grammar, '(function_declaration name: (method_index_expression method: (identifier) @method))');
  assert.deepEqual(capturePairs(methodQuery, tree.rootNode), [['method', 'method']]);

  const functionQuery = new Parser.Query(grammar, '[(function_declaration) (function_definition)] @function');
  const functionCount = functionQuery.captures(tree.rootNode).length;

  const attributeTree = parser.parse('local limit <const> = 42\nprint(limit)\n');
  assert.equal(attributeTree.rootNode.hasError, false);
  assert.match(attributeTree.rootNode.toString(), /attribute:/);
  const attributeQuery = new Parser.Query(grammar, '(attribute (identifier) @attribute)');
  assert.deepEqual(capturePairs(attributeQuery, attributeTree.rootNode), [['attribute', 'const']]);

  // Injections query: C code passed to LuaJIT cdef().
  const injectionTree = parser.parse('cdef[[int answer = 42;]]\n');
  assert.equal(injectionTree.rootNode.hasError, false);
  const injections = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'injections.scm'), 'utf8'));
  const injectionMatches = injections.matches(injectionTree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text]));
  const injectionContent = injectionMatches
    .flatMap((captures) => captures)
    .find(([name]) => name === 'injection.content')?.[1] ?? '';
  assert.ok(injectionMatches.some((captures) =>
    captures.some(([name, text]) => name === '_cdef_identifier' && text === 'cdef') &&
    captures.some(([name, text]) => name === 'injection.content' && text === 'int answer = 42;')));

  // Incremental reparsing must produce the same tree as a fresh parse.
  const oldText = 'local x = 1\n';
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

  return {
    result: {
      grammarName: 'lua',
      nodeTypeCount: grammar.nodeTypeInfo.length,
      highlightCaptures: highlightNames.join(','),
      functionDeclarations: functionCount,
      methodCaptured: true,
      callReferences: tagMatches.filter((captures) => captures.some(([name]) => name === 'reference.call')).length,
      rawStringContent: stringContents.join('|'),
      attributeCaptured: true,
      injectionContent,
      incrementalMatchesFresh: true,
      upstreamTest: true,
    },
    assets: [],
  };
}
