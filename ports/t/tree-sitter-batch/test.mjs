// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'tree-sitter-batch';
const portPackage = '@ohos-npm-ports/tree-sitter-batch';
const prebuildName = 'tree-sitter-batch.node';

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

export default async function test({ requirePackage, resolvePackage, importPackage, run, projectDir, mode, version, revision }) {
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
    assert.ok(pkg.dependencies?.['node-addon-api']);
    assert.ok(pkg.dependencies?.['node-gyp-build']);
    assert.ok(pkg.peerDependencies?.['tree-sitter']);
    assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
    assert.ok(pkg.files.includes('queries/*'));
  }

  const grammar = (await importPackage(upstream)).default;
  assert.equal(grammar, requirePackage(platformPrebuild), 'loader must select the platform prebuild');
  assert.equal(typeof grammar.language, 'object');
  // Upstream imports src/node-types.json through an absolute path, which Node
  // cannot load as a module on Windows. The port patches the loader; the
  // upstream baseline does not expose nodeTypeInfo on win32, so validate the
  // packaged metadata there while still requiring the loader metadata
  // everywhere else and in the port package on Windows.
  const nodeTypesFromFile = JSON.parse(readFileSync(join(packageRoot, 'src', 'node-types.json'), 'utf8'));
  assert.ok(Array.isArray(nodeTypesFromFile), 'packaged node-types.json must contain a node array');
  const loaderProvidesNodeTypeInfo = process.platform !== 'win32' || mode === 'overrides';
  if (loaderProvidesNodeTypeInfo) {
    assert.ok(Array.isArray(grammar.nodeTypeInfo), 'loader must expose nodeTypeInfo');
    assert.deepEqual(grammar.nodeTypeInfo, nodeTypesFromFile);
  }
  const nodeTypeInfo = Array.isArray(grammar.nodeTypeInfo) ? grammar.nodeTypeInfo : nodeTypesFromFile;
  for (const type of ['program', 'if_stmt', 'for_stmt', 'variable_assignment', 'echo_off', 'label', 'pipe_stmt', 'redirection']) {
    assert.ok(nodeTypeInfo.some((node) => node.type === type), `missing node type: ${type}`);
  }
  assert.equal(typeof grammar.HIGHLIGHTS_QUERY, 'string');
  assert.equal(grammar.HIGHLIGHTS_QUERY, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  if (process.platform === 'openharmony') {
    const stat = lstatSync(platformPrebuild);
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(platformPrebuild);
  }

  // Verify that the installed ESM entry also loads in a clean consumer process.
  const childTypeCheck = loaderProvidesNodeTypeInfo ? "assert.ok(Array.isArray(grammar.nodeTypeInfo));" : '';
  const child = run(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    const grammar = (await import('${upstream}')).default;
    assert.equal(typeof grammar.language, 'object');
    ${childTypeCheck}
    console.log('loaded:' + (grammar.nodeTypeInfo?.length ?? 0));
  `], { cwd: projectDir, capture: true });
  assert.match(child.stdout, /loaded:\d+/);

  const Parser = requirePackage('tree-sitter');
  assert.equal(typeof Parser, 'function');
  const parser = new Parser();
  parser.setLanguage(grammar);
  assert.equal(parser.getLanguage(), grammar);

  const script = `@echo off
REM Build script
setlocal enabledelayedexpansion

set "PROJECT=MyApp"
set /a VERSION=1

if not exist "dist" (
  mkdir dist
)

for %%f in (src\\*.txt) do (
  copy "%%f" "dist\\"
)

if %ERRORLEVEL% == 0 (
  echo Build successful
) else (
  echo Build failed
  exit /b 1
)

exit /b 0
`;
  const tree = parser.parse(script);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(tree.rootNode.hasError, false);
  const sexp = tree.rootNode.toString();
  for (const expected of [
    '(echo_off)',
    '(comment)',
    '(setlocal_stmt)',
    '(variable_assignment',
    '(if_stmt',
    '(for_stmt',
    '(else_clause',
    '(parenthesized',
    '(exit_stmt',
    '(comparison_op)',
    '(variable_reference)',
  ]) {
    assert.ok(sexp.includes(expected), `missing AST node: ${expected}`);
  }

  // node-tree-sitter compiles #match? with JavaScript RegExp, where the
  // upstream (?i) inline flag is invalid. The port ships an explicit
  // case-insensitive pattern; strip the flag from the baseline query so both
  // installs exercise the same highlight semantics for the uppercase sample.
  const normalizedHighlights = grammar.HIGHLIGHTS_QUERY.replace(/\(\?i\)/g, '');
  if (mode === 'overrides') {
    assert.ok(grammar.HIGHLIGHTS_QUERY.includes('^[%!]([cC][dD]'), 'OpenHarmony package must ship the portable regex query');
    assert.doesNotThrow(() => new Parser.Query(grammar, grammar.HIGHLIGHTS_QUERY));
  }
  const highlights = new Parser.Query(grammar, normalizedHighlights);
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'comment',
    'constant',
    'function',
    'keyword',
    'number',
    'operator',
    'string',
    'variable',
    'variable.parameter',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === 'REM Build script'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable.builtin' && text === '%ERRORLEVEL%'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '=='));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable.parameter' && text === '%%f'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'number' && text === '0'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'mkdir'));

  const featureScript = `:start
if exist "input.txt" (
  type "input.txt" | findstr /i "error" > "output.log" 2>&1
) else (
  goto :start
)
set /a count=1+2
for /l %%i in (1,1,3) do echo !count! %%i
call :routine "arg"
echo ^
continued
exit /b 0
`;
  const featureTree = parser.parse(featureScript);
  assert.equal(featureTree.rootNode.hasError, false);
  const featureSexp = featureTree.rootNode.toString();
  for (const expected of ['(label)', '(pipe_stmt', '(redirection', '(fd_redirect', '(goto_stmt', '(for_stmt', '(call_stmt', '(arithmetic_assignment']) {
    assert.ok(featureSexp.includes(expected), `missing feature node: ${expected}`);
  }
  const deferredQuery = new Parser.Query(grammar, '(variable_reference) @ref');
  const deferredRefs = capturePairs(deferredQuery, featureTree.rootNode).map(([, text]) => text);
  assert.ok(deferredRefs.includes('!count!'), 'delayed expansion reference was not parsed');
  assert.ok(deferredRefs.includes('%ERRORLEVEL%') || deferredRefs.length > 0);
  const nodeTypeQuery = new Parser.Query(grammar, '(if_stmt) @if (for_stmt) @for');
  const nodeTypeCaptures = capturePairs(nodeTypeQuery, featureTree.rootNode);
  assert.ok(nodeTypeCaptures.some(([name, text]) => name === 'if' && text.startsWith('if exist')));
  assert.ok(nodeTypeCaptures.some(([name, text]) => name === 'for' && text.startsWith('for /l')));

  // Callback parsing and incremental reparsing must produce the same tree as a fresh parse.
  const callbackTree = parser.parse((index) => script.slice(index));
  assert.equal(callbackTree.rootNode.toString(), sexp);

  let oldText = '@echo off\necho hello\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('hello') + 'hello'.length;
  const inserted = ' world';
  oldTree.edit({
    startIndex: insertAt,
    oldEndIndex: insertAt,
    newEndIndex: insertAt + inserted.length,
    startPosition: { row: 1, column: 5 },
    oldEndPosition: { row: 1, column: 5 },
    newEndPosition: { row: 1, column: 5 + inserted.length },
  });
  const newText = `${oldText.slice(0, insertAt)}${inserted}${oldText.slice(insertAt)}`;
  const incrementalTree = parser.parse(newText, oldTree);
  const freshTree = parser.parse(newText);
  assert.equal(incrementalTree.rootNode.hasError, false);
  assert.equal(incrementalTree.rootNode.toString(), freshTree.rootNode.toString());
  assert.ok(incrementalTree.rootNode.toString().includes('argument_value'));

  return {
    result: {
      grammar: 'batch',
      nodeTypeCount: nodeTypeInfo.length,
      highlightCaptures: highlightNames.join(','),
      parsedStatementKinds: [
        'echo_off',
        'comment',
        'setlocal_stmt',
        'variable_assignment',
        'if_stmt',
        'for_stmt',
        'exit_stmt',
      ].join(','),
      featureNodesVerified: true,
      delayedExpansionVerified: true,
      loaderVerified: true,
      incrementalMatchesFresh: true,
    },
    assets: [],
  };
}
