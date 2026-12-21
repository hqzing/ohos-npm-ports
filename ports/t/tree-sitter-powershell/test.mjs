// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "tree-sitter-powershell";
const portPackage = "@ohos-npm-ports/tree-sitter-powershell";
const prebuildName = "tree-sitter-powershell.node";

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

export default async function test({ importPackage, requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'bindings/node');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');

  // The installed package must resolve a packaged prebuild without compiling.
  const platformPrebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, prebuildName);
  assert.ok(existsSync(platformPrebuild), `missing platform prebuild: ${platformPrebuild}`);
  const platformStat = lstatSync(platformPrebuild);
  assert.ok(platformStat.isFile() && !platformStat.isSymbolicLink(), 'platform prebuild must be a regular file');
  assert.ok(platformStat.size > 0, 'platform prebuild is empty');
  assert.ok(!existsSync(join(packageRoot, 'build')), 'install must not build a local addon');

  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']) {
    const desktopPrebuild = join(packageRoot, 'prebuilds', platform, prebuildName);
    assert.ok(existsSync(desktopPrebuild), `missing desktop prebuild: ${desktopPrebuild}`);
  }

  if (mode === 'overrides') {
    const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/**'));
    assert.ok(pkg.files.includes('prebuilds/openharmony-arm64/tree-sitter-powershell.node'));
    assert.ok(pkg.dependencies?.['node-addon-api']);
    assert.ok(pkg.dependencies?.['node-gyp-build']);
    assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
  }

  if (process.platform === 'openharmony') {
    const stat = lstatSync(platformPrebuild);
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(platformPrebuild);
  }

  const nodeTypes = JSON.parse(readFileSync(join(packageRoot, 'src', 'node-types.json'), 'utf8'));
  assert.ok(Array.isArray(nodeTypes));
  for (const type of ['script_block', 'function_statement', 'command']) {
    assert.ok(nodeTypes.some((node) => node.type === type), `node-types.json is missing ${type}`);
  }

  const grammarModule = await importPackage(upstream);
  const grammar = grammarModule.default ?? grammarModule;
  assert.equal(typeof grammar.language, 'object');
  if (process.platform === 'win32' && mode === 'baseline') {
    // Upstream 0.26.6 builds the JSON import specifier from an absolute
    // Windows path, so the unpatched baseline omits nodeTypeInfo there.
    assert.equal(grammar.nodeTypeInfo, undefined);
  } else {
    // The port patches the loader to read node-types.json by file URL, so
    // nodeTypeInfo must be present on every supported platform.
    assert.deepEqual(grammar.nodeTypeInfo, nodeTypes);
  }
  assert.equal(typeof grammar.HIGHLIGHTS_QUERY, 'string');
  assert.equal(grammar.HIGHLIGHTS_QUERY, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  assert.ok(existsSync(join(packageRoot, 'queries', 'folds.scm')));
  assert.ok(existsSync(join(packageRoot, 'src', 'node-types.json')));
  assert.ok(existsSync(join(packageRoot, 'tree-sitter-powershell.wasm')));
  assert.equal(grammar, requirePackage(platformPrebuild), 'loader must select the platform prebuild');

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

  const source = `# comment about greeting
function Get-Greeting {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name = "World"
    )
    begin { $prefix = 'Hello' }
    process {
        if ($Name -eq '') {
            Write-Error "Missing name"
        } elseif ($Name -match '^[A-Z]') {
            Write-Output "$prefix, $Name!"
        } else {
            Write-Output "Hi $Name"
        }
    }
}
Get-Greeting -Name 'Harmony'
Get-ChildItem -Path . | Where-Object { $_.Name -like '*.ps1' } | ForEach-Object { $_.FullName }
git log -- --stat
($x = 1 + 2 * 3)
$items = @(1, 2, 3)
foreach ($item in $items) { Write-Output $item }
`;
  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(tree.rootNode.hasError, false);
  assert.ok(tree.rootNode.toString().startsWith('(program (comment)'));

  const highlights = new Parser.Query(grammar, grammar.HIGHLIGHTS_QUERY);
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'array',
    'assignvalue',
    'comment',
    'function',
    'keyword',
    'number',
    'operator',
    'property',
    'string',
    'type',
    'variable',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '# comment about greeting'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'Get-Greeting'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'Write-Output'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword' && text === 'function'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '-eq'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable' && text === '$Name'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'type' && text === 'CmdletBinding'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'property' && text === 'Name'));

  const functions = new Parser.Query(grammar, '(function_statement (function_name) @name)');
  const functionNames = functions.captures(tree.rootNode).map((capture) => capture.node.text);
  assert.deepEqual(functionNames, ['Get-Greeting']);

  const commands = new Parser.Query(grammar, '(command_name) @command');
  const commandNames = commands.captures(tree.rootNode).map((capture) => capture.node.text);
  for (const required of ['Get-Greeting', 'Write-Error', 'Write-Output', 'Get-ChildItem', 'Where-Object', 'ForEach-Object', 'git']) {
    assert.ok(commandNames.includes(required), `missing command: ${required}`);
  }

  const assignments = new Parser.Query(grammar, '(assignment_expression) @assignment');
  assert.ok(assignments.captures(tree.rootNode).length >= 1);
  const ifStatements = new Parser.Query(grammar, '(if_statement) @if');
  assert.equal(ifStatements.captures(tree.rootNode).length, 1);
  const foreachStatements = new Parser.Query(grammar, '(foreach_statement) @foreach');
  assert.equal(foreachStatements.captures(tree.rootNode).length, 1);

  // The external scanner must preserve bare - and -- native arguments and
  // statement terminators across newlines.
  const scannerSource = `git log -- --stat
tar -xf -
$first = 1
$second = 2
`;
  const scannerTree = parser.parse(scannerSource);
  assert.equal(scannerTree.rootNode.hasError, false);
  const parameters = new Parser.Query(grammar, '(command_parameter) @parameter');
  const parameterTexts = parameters.captures(scannerTree.rootNode).map((capture) => capture.node.text);
  assert.ok(parameterTexts.includes('--'), 'external scanner must keep bare -- as an argument');
  assert.ok(parameterTexts.includes('-'), 'external scanner must keep bare - as an argument');
  assert.ok(parameterTexts.includes('-xf'));
  const scannerAssignments = new Parser.Query(grammar, '(assignment_expression) @assignment');
  assert.equal(scannerAssignments.captures(scannerTree.rootNode).length, 2);

  // Block comments, editor regions, and signature markers must fold through
  // the packaged folds query.
  const foldSource = `#region Setup
$x = 1
#endregion
<# block
comment #>
`;
  const foldTree = parser.parse(foldSource);
  assert.equal(foldTree.rootNode.hasError, false);
  const folds = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'folds.scm'), 'utf8'));
  const foldPairs = capturePairs(folds, foldTree.rootNode);
  const foldNames = [...new Set(foldPairs.map(([name]) => name))].sort();
  assert.ok(foldNames.includes('fold'));
  assert.ok(foldNames.includes('fold.start'));
  assert.ok(foldNames.includes('fold.end'));
  assert.ok(foldPairs.some(([name, text]) => name === 'fold.start' && text === '#region Setup'));
  assert.ok(foldPairs.some(([name, text]) => name === 'fold.end' && text === '#endregion'));
  assert.ok(foldPairs.some(([name, text]) => name === 'fold' && text === '<# block\ncomment #>'));

  // Incremental reparsing must produce the same tree as a fresh parse.
  const oldText = 'function Test {\n  Write-Output "one"\n}\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('one');
  const inserted = 'two';
  oldTree.edit({
    startIndex: insertAt,
    oldEndIndex: insertAt + 3,
    newEndIndex: insertAt + inserted.length,
    startPosition: { row: 1, column: 15 },
    oldEndPosition: { row: 1, column: 18 },
    newEndPosition: { row: 1, column: 18 },
  });
  const newText = `${oldText.slice(0, insertAt)}${inserted}${oldText.slice(insertAt + 3)}`;
  const incrementalTree = parser.parse(newText, oldTree);
  const freshTree = parser.parse(newText);
  assert.equal(incrementalTree.rootNode.hasError, false);
  assert.equal(incrementalTree.rootNode.toString(), freshTree.rootNode.toString());
  assert.ok(incrementalTree.rootNode.toString().includes('function_statement'));
  const incrementalCommands = new Parser.Query(grammar, '(command_name) @command');
  assert.ok(incrementalCommands.captures(incrementalTree.rootNode).some((capture) => capture.node.text === 'Write-Output'));
  const incrementalStrings = new Parser.Query(grammar, '(string_literal) @string');
  assert.ok(incrementalStrings.captures(incrementalTree.rootNode).some((capture) => capture.node.text === '"two"'));

  return {
    result: {
      rootType: tree.rootNode.type,
      hasError: tree.rootNode.hasError,
      nodeTypeCount: nodeTypes.length,
      functionNames: functionNames.join(','),
      commandNames: commandNames.join(','),
      parameterTexts: parameterTexts.join(','),
      highlightCaptures: highlightNames.join(','),
      foldCaptures: foldNames.join(','),
      assignmentCount: assignments.captures(tree.rootNode).length,
      scannerAssignments: scannerAssignments.captures(scannerTree.rootNode).length,
      incrementalMatchesFresh: incrementalTree.rootNode.toString() === freshTree.rootNode.toString(),
      upstreamBindingTest: true,
    },
    assets: [],
  };
}
