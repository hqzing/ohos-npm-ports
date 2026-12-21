// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'tree-sitter-elixir';
const portPackage = '@ohos-npm-ports/tree-sitter-elixir';
const prebuildName = 'tree-sitter-elixir.node';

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
    assert.ok(pkg.files.includes('prebuilds/openharmony-arm64/tree-sitter-elixir.node'));
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
  }

  const grammar = requirePackage(upstream);
  assert.equal(grammar, requirePackage(platformPrebuild), 'loader must select the platform prebuild');
  assert.equal(grammar.name, 'elixir');
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  for (const type of ['source', 'call', 'alias', 'sigil', 'binary_operator', 'do_block', 'comment', 'string']) {
    assert.ok(grammar.nodeTypeInfo.some((node) => node.type === type), `missing node type: ${type}`);
  }
  if (process.platform === 'openharmony') {
    const stat = lstatSync(platformPrebuild);
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(platformPrebuild);
  }

  // Run the upstream installed-package binding test against this package.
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

  const source = [
    'defmodule Demo.Greeter do',
    '  @moduledoc """',
    '  Greets people.',
    '  """',
    '',
    '  @doc "Builds a greeting"',
    '  def greet(name) when is_binary(name) do',
    '    {:ok, "Hello, #{String.trim(name)}!"}',
    '  end',
    '',
    '  defp values do',
    '    [1, 2.5, 0x1F, "text", \'chars\', :atom, "key": true]',
    '  end',
    '',
    '  def run(input) do',
    '    input',
    '    |> String.trim()',
    '    |> greet()',
    '    |> case do',
    '      {:ok, message} -> message',
    '      _ -> "fallback"',
    '    end',
    '  end',
    '',
    '  def pattern(list), do: Enum.map(list, fn x -> x * 2 end)',
    '',
    '  def escaped do',
    '    # real comment',
    '    "line\\n\\"quoted\\" #{1 + 2}"',
    '  end',
    '',
    '  def sigils do',
    '    {',
    '      ~r/foo+/i,',
    '      ~s(hello world),',
    '      ~H"<div>hi</div>",',
    '      ~SQL"SELECT * FROM users"',
    '    }',
    '  end',
    'end',
  ].join('\n') + '\n';

  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'source');
  assert.equal(tree.rootNode.hasError, false);

  const highlights = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'attribute',
    'comment',
    'comment.doc',
    'constant',
    'embedded',
    'function',
    'keyword',
    'module',
    'number',
    'operator',
    'punctuation.bracket',
    'punctuation.delimiter',
    'punctuation.special',
    'string',
    'string.escape',
    'string.regex',
    'string.special',
    'string.special.symbol',
    'variable',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '# real comment'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'greet'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'module' && text === 'Demo.Greeter'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '|>'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'punctuation.special' && text === '#{'));

  const tags = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'tags.scm'), 'utf8'));
  const tagMatches = tags.matches(tree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text, capture.node.type]));
  const definitions = tagMatches.flatMap((captures) => {
    const definition = captures.find(([name]) => name.startsWith('definition.'));
    const name = captures.find(([captureName]) => captureName === 'name');
    return definition && name ? [[definition[0], name[1]]] : [];
  });
  assert.ok(definitions.some(([kind, text]) => kind === 'definition.module' && text === 'Demo.Greeter'));
  for (const fn of ['greet', 'values', 'run', 'pattern', 'escaped', 'sigils']) {
    assert.ok(definitions.some(([kind, text]) => kind === 'definition.function' && text === fn), `missing definition: ${fn}`);
  }
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text]) => name === 'reference.call' && text.startsWith('String.trim')) &&
    captures.some(([name, text]) => name === 'name' && text === 'trim')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text]) => name === 'reference.module' && text === 'Enum')));

  const injections = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'injections.scm'), 'utf8'));
  const injectionSummary = injections.matches(tree.rootNode).map((match) => {
    const language = match.setProperties?.['injection.language'];
    const content = match.captures.find((capture) => capture.name === 'injection.content')?.node.text;
    return `${language}:${content}`;
  }).sort();
  assert.deepEqual(injectionSummary, [
    'heex:<div>hi</div>',
    'regex:foo+',
    'sql:SELECT * FROM users',
  ]);

  // External scanner: comments, escapes, heredoc strings, and sigil delimiters.
  const commentQuery = new Parser.Query(grammar, '(comment) @comment');
  const commentTexts = capturePairs(commentQuery, tree.rootNode).map(([, text]) => text);
  assert.deepEqual(commentTexts, ['# real comment']);
  const escapeQuery = new Parser.Query(grammar, '(escape_sequence) @escape');
  const escapeTexts = capturePairs(escapeQuery, tree.rootNode).map(([, text]) => text);
  assert.deepEqual(escapeTexts, ['\\n', '\\"', '\\"']);
  const sigilQuery = new Parser.Query(grammar, '(sigil (sigil_name) @name (quoted_content) @content)');
  const sigilPairs = capturePairs(sigilQuery, tree.rootNode);
  const sigilNames = sigilPairs.filter(([name]) => name === 'name').map(([, text]) => text);
  const sigilContents = sigilPairs.filter(([name]) => name === 'content').map(([, text]) => text);
  assert.deepEqual(sigilNames, ['r', 's', 'H', 'SQL']);
  assert.deepEqual(sigilContents, ['foo+', 'hello world', '<div>hi</div>', 'SELECT * FROM users']);

  // Incremental reparsing must produce the same tree as a fresh parse.
  const oldText = 'greet = fn name -> "Hello, #{name}!" end\n';
  const oldTree = parser.parse(oldText);
  assert.equal(oldTree.rootNode.hasError, false);
  const insertAt = oldText.indexOf('end');
  const inserted = ' <> "!"';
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
      name: pkg.name,
      version: pkg.version,
      grammarName: grammar.name,
      nodeTypeCount: grammar.nodeTypeInfo.length,
      highlightCaptures: highlightNames.join(','),
      definitions: definitions.map(([kind, text]) => `${kind}:${text}`).sort().join(','),
      injectionSummary: injectionSummary.join(','),
      comments: commentTexts.join('|'),
      escapes: escapeTexts.join('|'),
      sigilNames: sigilNames.join(','),
      sigilContents: sigilContents.join('|'),
      incrementalMatchesFresh: true,
      upstreamBindingTest: true,
    },
    assets: [],
  };
}
