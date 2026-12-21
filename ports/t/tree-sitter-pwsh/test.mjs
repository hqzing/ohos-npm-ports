// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = "tree-sitter-pwsh";
const portPackage = "@ohos-npm-ports/tree-sitter-pwsh";
const prebuildName = "tree-sitter-pwsh.node";

const sampleSource = `# PowerShell sample
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$Path = "."
)

function Get-Summary {
    param([int]$A, [int]$B = 2)
    $total = $A + $B * 3
    if ($total -gt 10) {
        Write-Output "large: $total"
    } else {
        Write-Output 'small'
    }
    foreach ($item in 1..3) {
        $total += $item
    }
    return $total
}

$result = Get-Summary -A 4 -B 5
Get-ChildItem -Path $Path | Where-Object { $_.Length -gt 0 }
try { throw "boom" } catch [System.Exception] { Write-Error $_ }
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
  assert.equal(pkg.scripts?.install, 'node-gyp-build');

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
  }

  const { default: grammar } = await importPackage(upstream);
  const requireFromProject = createRequire(join(projectDir, 'package.json'));
  assert.equal(grammar, requireFromProject(platformPrebuild), 'loader must select the platform prebuild');
  assert.equal(typeof grammar.language, 'object');
  // Upstream index.js loads src/node-types.json with a raw path specifier, which
  // Node's ESM loader rejects on Windows because the drive letter parses as a
  // URL scheme. The port patches the loader; validate the shipped metadata file
  // directly on every platform, require the runtime export except for the
  // unpatched upstream baseline on Windows, and verify both cases explicitly.
  const nodeTypeInfo = JSON.parse(readFileSync(join(packageRoot, 'src', 'node-types.json'), 'utf8'));
  assert.ok(Array.isArray(nodeTypeInfo));
  const loaderProvidesNodeTypeInfo = process.platform !== 'win32' || mode === 'overrides';
  if (loaderProvidesNodeTypeInfo) {
    assert.ok(Array.isArray(grammar.nodeTypeInfo), 'loader must expose nodeTypeInfo');
    assert.deepEqual(grammar.nodeTypeInfo, nodeTypeInfo);
  } else {
    assert.equal(grammar.nodeTypeInfo, undefined);
  }
  const nodeTypes = new Set(nodeTypeInfo.map((node) => node.type));
  for (const required of ['program', 'param_block', 'function_statement', 'if_statement', 'try_statement', 'catch_clause', 'command', 'variable']) {
    assert.ok(nodeTypes.has(required), `missing node type: ${required}`);
  }
  assert.equal(typeof grammar.HIGHLIGHTS_QUERY, 'string');
  assert.match(grammar.HIGHLIGHTS_QUERY, /@keyword/);
  assert.match(grammar.HIGHLIGHTS_QUERY, /@variable/);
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

  const tree = parser.parse(sampleSource);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(tree.rootNode.hasError, false);
  assert.deepEqual(
    tree.rootNode.namedChildren.map((node) => node.type),
    ['comment', 'param_block', 'statement_list'],
  );
  assert.equal(tree.rootNode.namedChild(0).text, '# PowerShell sample');
  const treeText = tree.rootNode.toString();
  for (const nodeType of [
    'function_statement',
    'script_block_body',
    'assignment_expression',
    'if_statement',
    'else_clause',
    'foreach_statement',
    'try_statement',
    'catch_clause',
    'comparison_expression',
    'member_access',
    'expandable_string_literal',
    'verbatim_string_characters',
    'script_block_expression',
  ]) {
    assert.ok(treeText.includes(nodeType), `parsed tree is missing ${nodeType}`);
  }

  const functionQuery = new Parser.Query(grammar, '(function_statement (function_name) @name)');
  const functionCaptures = capturePairs(functionQuery, tree.rootNode);
  assert.deepEqual(functionCaptures, [['name', 'Get-Summary']]);
  const functionNode = tree.rootNode.descendantsOfType('function_statement')[0];
  assert.ok(functionNode);
  // node-tree-sitter generates typed node classes from grammar.nodeTypeInfo.
  assert.equal(
    functionNode.constructor.name,
    loaderProvidesNodeTypeInfo ? 'FunctionStatementNode' : 'SyntaxNode',
  );
  assert.equal(functionNode.namedChild(0).type, 'function_name');
  assert.equal(functionNode.namedChild(0).text, 'Get-Summary');

  const commandQuery = new Parser.Query(grammar, '(command command_name: (command_name) @command)');
  const commandNames = [...new Set(commandQuery.captures(tree.rootNode).map((capture) => capture.node.text))].sort();
  for (const expected of ['Get-ChildItem', 'Get-Summary', 'Where-Object', 'Write-Error', 'Write-Output']) {
    assert.ok(commandNames.includes(expected), `missing command capture: ${expected}`);
  }

  const interpolationQuery = new Parser.Query(grammar, '(expandable_string_literal (variable) @variable)');
  const interpolationCaptures = capturePairs(interpolationQuery, tree.rootNode);
  assert.ok(interpolationCaptures.some(([name, text]) => name === 'variable' && text === '$total'));

  const highlights = new Parser.Query(grammar, grammar.HIGHLIGHTS_QUERY);
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'comment',
    'function',
    'keyword',
    'number',
    'operator',
    'parameter',
    'property',
    'string',
    'type',
    'variable',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '# PowerShell sample'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'Get-Summary'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'Get-ChildItem'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword' && text === 'function'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword' && text === 'foreach'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '-gt'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '+'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'parameter' && text === '-Path'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'property' && text === 'Length'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string' && text === '"large: $total"'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string' && text === "'small'"));
  assert.ok(highlightPairs.some(([name, text]) => name === 'type' && text === 'System.Exception'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable' && text === '$result'));

  // External scanner: here-strings and block comments must parse without errors.
  const hereStringSource = "$text = @'\nline one\nline two\n'@\nWrite-Output $text\n";
  const hereStringTree = parser.parse(hereStringSource);
  assert.equal(hereStringTree.rootNode.hasError, false);
  const hereStringNodes = hereStringTree.rootNode.descendantsOfType('verbatim_here_string_characters');
  assert.equal(hereStringNodes.length, 1);
  assert.ok(hereStringNodes[0].text.includes('line one'));
  assert.ok(hereStringNodes[0].text.includes('line two'));
  const hereHighlightPairs = capturePairs(new Parser.Query(grammar, grammar.HIGHLIGHTS_QUERY), hereStringTree.rootNode);
  assert.ok(hereHighlightPairs.some(([name, text]) => name === 'string' && text.includes('line one')));

  const blockCommentTree = parser.parse("<# block\ncomment #>\nGet-Item .\n");
  assert.equal(blockCommentTree.rootNode.hasError, false);
  const blockComments = blockCommentTree.rootNode.descendantsOfType('comment');
  assert.equal(blockComments.length, 1);
  assert.equal(blockComments[0].text, '<# block\ncomment #>');

  // Parser callback and incremental reparsing must match fresh parsing.
  const callbackSource = '$value = Get-Item -Path "./file" | Where-Object { $_.Length -gt 10 }\n';
  const callbackTree = parser.parse((index) => callbackSource.slice(index));
  assert.equal(callbackTree.rootNode.hasError, false);
  assert.equal(callbackTree.rootNode.toString(), parser.parse(callbackSource).rootNode.toString());

  const oldText = callbackSource;
  let editedTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('10') + 2;
  editedTree.edit({
    startIndex: insertAt,
    oldEndIndex: insertAt,
    newEndIndex: insertAt + 1,
    startPosition: { row: 0, column: insertAt },
    oldEndPosition: { row: 0, column: insertAt },
    newEndPosition: { row: 0, column: insertAt + 1 },
  });
  const newText = `${oldText.slice(0, insertAt)}0${oldText.slice(insertAt)}`;
  editedTree = parser.parse(newText, editedTree);
  const freshTree = parser.parse(newText);
  assert.equal(editedTree.rootNode.hasError, false);
  assert.equal(editedTree.rootNode.toString(), freshTree.rootNode.toString());
  const incrementNumbers = editedTree.rootNode.descendantsOfType('decimal_integer_literal').map((node) => node.text);
  assert.deepEqual(incrementNumbers, ['100']);

  return {
    result: {
      rootType: tree.rootNode.type,
      topLevelTypes: tree.rootNode.namedChildren.map((node) => node.type).join(','),
      functionName: functionNode.namedChild(0).text,
      commandNames: commandNames.join(','),
      highlightCaptures: highlightNames.join(','),
      interpolationCaptured: true,
      hereStringContent: hereStringNodes[0].text.includes('line one') && hereStringNodes[0].text.includes('line two'),
      blockCommentText: blockComments[0].text,
      callbackMatchesDirect: true,
      incrementalMatchesFresh: true,
      incrementalNumbers: incrementNumbers.join(','),
      nodeTypeCount: nodeTypeInfo.length,
      upstreamTest: true,
    },
    assets: [],
  };
}
