// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = "tree-sitter-vba";
const portPackage = "@ohos-npm-ports/tree-sitter-vba";
const prebuildName = "tree-sitter-vba.node";

const vbaSource = `Attribute VB_Name = "Module1"
Option Explicit

#If VBA7 Then
Private Declare PtrSafe Function GetTickCount Lib "kernel32" () As Long
#End If

Public Enum Status
    Idle = 0
    Busy = 1
End Enum

Public Type Point
    X As Long
    Y As Long
End Type

Public Property Get Value() As Long
    Value = Add(1, 2)
End Property

Public Property Let Value(ByVal v As Long)
    Dim current As Long
    current = v
End Property

Private Function Add(ByVal a As Long, ByVal b As Long) As Long
    Add = a + b
End Function

Sub Hello(ByVal name As String)
    ' greet the user
    Dim total As Long
    Dim i As Long
    Dim ready As Boolean
    ready = True
    total = Add(1, 2)
    If total > 2 Then
        Debug.Print "Hello " & name & total
    Else
        MsgBox "small"
    End If
    For i = 1 To 3
        total = total + i
    Next i
    Select Case total
        Case 1
            total = 0
        Case Else
            total = -1
    End Select
End Sub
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
  assert.equal(pkg.scripts?.install, 'node scripts/install.mjs');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('bindings/node/*'));

  // The packaged port must ship the OpenHarmony prebuild as a regular file on
  // every host; on OpenHarmony the loader must select it without compiling.
  if (mode === 'overrides') {
    const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(`prebuilds/openharmony-arm64/${prebuildName}`));
  }

  const grammar = requirePackage(upstream);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
    assert.ok(!existsSync(join(packageRoot, 'build')), 'install must not build a local addon');
    const packageRequire = createRequire(join(packageRoot, 'package.json'));
    const resolved = packageRequire('node-gyp-build').path(packageRoot);
    assert.equal(resolve(resolved), openharmonyPrebuild, 'node-gyp-build must select the OpenHarmony prebuild');
    assert.equal(grammar, packageRequire(openharmonyPrebuild), 'loader must select the OpenHarmony prebuild');
  }

  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  for (const nodeType of [
    'sub_declaration',
    'function_declaration',
    'property_get_declaration',
    'property_let_declaration',
    'type_declaration',
    'enum_declaration',
    'declare_function_statement',
    'call_statement',
    'frm_blob_reference',
  ]) {
    assert.ok(grammar.nodeTypeInfo.some((node) => node.type === nodeType), `missing node type: ${nodeType}`);
  }

  // Run the upstream installed-package binding test suite.
  const upstreamTestPath = join(packageRoot, 'bindings', 'node', 'binding_test.js');
  assert.ok(existsSync(upstreamTestPath), 'upstream binding test is missing');
  const upstreamTest = run(process.execPath, ['--test', upstreamTestPath], { cwd: packageRoot, capture: true });
  assert.match(`${upstreamTest.stdout}\n${upstreamTest.stderr}`, /can load and parse VBA/);

  const Parser = requirePackage('tree-sitter');
  assert.equal(typeof Parser, 'function');
  assert.equal(typeof Parser.Query, 'function');
  const parser = new Parser();
  parser.setLanguage(grammar);
  assert.equal(parser.getLanguage(), grammar);

  const tree = parser.parse(vbaSource);
  assert.equal(tree.rootNode.type, 'source_file');
  assert.equal(tree.rootNode.hasError, false);
  const topLevelTypes = tree.rootNode.namedChildren
    .map((node) => node.type)
    .filter((type) => type !== 'newline');
  assert.deepEqual(topLevelTypes, [
    'attribute_statement',
    'option_statement',
    'preprocessor_if',
    'enum_declaration',
    'type_declaration',
    'property_get_declaration',
    'property_let_declaration',
    'function_declaration',
    'sub_declaration',
  ]);
  const subNode = tree.rootNode.descendantsOfType('sub_declaration')[0];
  assert.equal(subNode.childForFieldName('name').text, 'Hello');
  assert.deepEqual(
    subNode.descendantsOfType('call_statement').map((node) => node.childForFieldName('callee').text),
    ['Debug.Print', 'MsgBox'],
  );
  assert.equal(tree.rootNode.descendantsOfType('function_declaration')[0].childForFieldName('name').text, 'Add');
  assert.equal(tree.rootNode.descendantsOfType('type_declaration')[0].childForFieldName('name').text, 'Point');
  assert.equal(tree.rootNode.descendantsOfType('enum_declaration')[0].childForFieldName('name').text, 'Status');

  const highlights = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  assert.deepEqual(highlightNames, [
    'comment',
    'constant',
    'constant.builtin',
    'function',
    'function.call',
    'function.method.call',
    'keyword',
    'number',
    'operator',
    'property',
    'string',
    'type',
    'variable',
    'variable.parameter',
  ]);
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === "' greet the user"));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'Add'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'Hello'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function.call' && text === 'Add'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function.method.call' && text === 'Print'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'property' && text === 'VB_Name'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'type' && text === 'Point'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable' && text === 'total'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable.parameter' && text === 'name'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant.builtin' && text === 'True'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '>'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string' && text === '"Hello "'));

  const tags = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'tags.scm'), 'utf8'));
  const tagPairs = capturePairs(tags, tree.rootNode);
  const tagNames = [...new Set(tagPairs.map(([name]) => name))].sort();
  assert.deepEqual(tagNames, ['definition.enum', 'definition.function', 'definition.method', 'definition.type', 'definition.var', 'name']);
  for (const definition of ['GetTickCount', 'Status', 'Point', 'Value', 'Add', 'Hello', 'total']) {
    assert.ok(tagPairs.some(([name, text]) => name === 'name' && text === definition), `missing tag name: ${definition}`);
  }
  assert.ok(tagPairs.some(([name, text]) => name === 'definition.function' && text.startsWith('Private Function Add')));
  assert.ok(tagPairs.some(([name, text]) => name === 'definition.method' && text.startsWith('Public Property Get Value')));
  assert.ok(tagPairs.some(([name, text]) => name === 'definition.enum' && text.startsWith('Public Enum Status')));
  assert.ok(tagPairs.some(([name, text]) => name === 'definition.type' && text.startsWith('Public Type Point')));

  const folds = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'folds.scm'), 'utf8'));
  const foldPairs = capturePairs(folds, tree.rootNode);
  assert.equal(foldPairs.length, 9);
  assert.ok(foldPairs.some(([name, text]) => name === 'fold' && text.startsWith('#If VBA7 Then')));
  assert.ok(foldPairs.some(([name, text]) => name === 'fold' && text.startsWith('Public Enum Status')));
  assert.ok(foldPairs.some(([name, text]) => name === 'fold' && text.includes('Select Case total')));

  const symbols = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'symbols.scm'), 'utf8'));
  const symbolNames = [...new Set(capturePairs(symbols, tree.rootNode).map(([name]) => name))].sort();
  assert.deepEqual(symbolNames, [
    'symbol.declare_function',
    'symbol.enum',
    'symbol.function',
    'symbol.name',
    'symbol.parameter',
    'symbol.property_get',
    'symbol.property_let',
    'symbol.sub',
    'symbol.type',
    'symbol.variable',
  ]);

  const calls = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'calls.scm'), 'utf8'));
  const callPairs = capturePairs(calls, tree.rootNode);
  const callCallees = callPairs.filter(([name]) => name === 'call.callee').map(([, text]) => text);
  assert.deepEqual(callCallees, ['Add', 'Add', 'Debug.Print', 'MsgBox']);
  assert.equal(callPairs.filter(([name]) => name === 'call.site').length, 4);

  // Parser callbacks and incremental reparsing must match a fresh parse.
  const callbackTree = parser.parse((index) => vbaSource.slice(index));
  assert.equal(callbackTree.rootNode.hasError, false);
  assert.equal(callbackTree.rootNode.toString(), tree.rootNode.toString());

  const oldText = 'Sub Test()\n    total = 1\nEnd Sub\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('1') + 1;
  const inserted = ' + 2';
  const before = oldText.slice(0, insertAt);
  const startRow = before.split('\n').length - 1;
  const startColumn = before.length - (before.lastIndexOf('\n') + 1);
  oldTree.edit({
    startIndex: insertAt,
    oldEndIndex: insertAt,
    newEndIndex: insertAt + inserted.length,
    startPosition: { row: startRow, column: startColumn },
    oldEndPosition: { row: startRow, column: startColumn },
    newEndPosition: { row: startRow, column: startColumn + inserted.length },
  });
  const newText = `${oldText.slice(0, insertAt)}${inserted}${oldText.slice(insertAt)}`;
  const incrementalTree = parser.parse(newText, oldTree);
  const freshTree = parser.parse(newText);
  assert.equal(incrementalTree.rootNode.hasError, false);
  assert.equal(incrementalTree.rootNode.toString(), freshTree.rootNode.toString());
  assert.ok(incrementalTree.rootNode.toString().includes('binary_expression'));

  const unicodeTree = parser.parse('Sub 日本語()\n    Dim 値 As String\n    値 = "𠮷"\nEnd Sub\n');
  assert.equal(unicodeTree.rootNode.hasError, false);
  assert.equal(unicodeTree.rootNode.descendantsOfType('sub_declaration')[0].childForFieldName('name').text, '日本語');

  return {
    result: {
      rootType: tree.rootNode.type,
      topLevelTypes: topLevelTypes.join(','),
      nodeTypeCount: grammar.nodeTypeInfo.length,
      highlightCaptures: highlightNames.join(','),
      tagNames: tagNames.join(','),
      foldCount: foldPairs.length,
      symbolCaptures: symbolNames.join(','),
      callCallees: callCallees.join(','),
      incrementalMatchesFresh: true,
      callbackMatchesDirect: true,
      unicodeIdentifier: '日本語',
      upstreamTest: true,
    },
    assets: [],
  };
}
