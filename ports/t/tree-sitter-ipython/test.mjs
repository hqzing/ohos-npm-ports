// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "tree-sitter-ipython";
const portPackage = "@ohos-npm-ports/tree-sitter-ipython";
const prebuildName = "tree-sitter-ipython.node";

const ipythonSource = `# IPython notebook example
%load_ext autoreload
%autoreload 2
!ls -la | grep ".py"

values = [i * 2 for i in range(10)]

def add(a, b):
    """Add two numbers."""
    return a + b

class Counter:
    def __init__(self, start=0):
        self.value = start

    def increment(self, step=1):
        self.value += step
        return self.value

for value in values:
    if value > 10:
        print(f"value = {value}")
    else:
        print(f"{add(value, 1)=}")

%%time
total = sum(values)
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
  assert.equal(pkg.exports?.['.']?.require, './bindings/node/index.js');
  assert.equal(pkg.exports?.['./grammar'], './grammar.js');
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

  const grammar = requirePackage(upstream);
  assert.equal(grammar, requirePackage(platformPrebuild), 'loader must select the platform prebuild');
  assert.equal(grammar.name, 'ipython');
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  for (const type of ['cell_magic', 'line_magic', 'shell_escape', 'function_definition', 'class_definition', 'comment']) {
    assert.ok(grammar.nodeTypeInfo.some((node) => node.type === type), `missing node type: ${type}`);
  }
  if (process.platform === 'openharmony') {
    const stat = lstatSync(platformPrebuild);
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(platformPrebuild);
  }

  const Parser = requirePackage('tree-sitter');
  assert.equal(typeof Parser, 'function');
  assert.equal(typeof Parser.Query, 'function');
  const parser = new Parser();
  parser.setLanguage(grammar);
  assert.equal(parser.getLanguage(), grammar);

  const tree = parser.parse(ipythonSource);
  assert.equal(tree.rootNode.type, 'module');
  assert.equal(tree.rootNode.hasError, false);
  const topLevelTypes = tree.rootNode.namedChildren.map((node) => node.type);
  assert.deepEqual(topLevelTypes, [
    'comment',
    'line_magic',
    'line_magic',
    'shell_escape',
    'expression_statement',
    'function_definition',
    'class_definition',
    'for_statement',
    'cell_magic',
    'expression_statement',
  ]);

  const lineMagics = tree.rootNode.namedChildren.filter((node) => node.type === 'line_magic');
  assert.equal(lineMagics[0].constructor.name, 'LineMagicNode');
  assert.equal(lineMagics[0].namedChild(0).type, 'magic_operator');
  assert.equal(lineMagics[0].namedChild(0).text, '%');
  assert.equal(lineMagics[0].childForFieldName('name').text, 'load_ext');
  assert.equal(lineMagics[0].childForFieldName('arguments').text, 'autoreload');
  assert.equal(lineMagics[1].childForFieldName('name').text, 'autoreload');
  assert.equal(lineMagics[1].childForFieldName('arguments').text, '2');

  const shellEscape = tree.rootNode.namedChildren.find((node) => node.type === 'shell_escape');
  assert.equal(shellEscape.constructor.name, 'ShellEscapeNode');
  assert.equal(shellEscape.namedChild(0).type, 'shell_operator');
  assert.equal(shellEscape.namedChild(0).text, '!');
  assert.equal(shellEscape.childForFieldName('command').text, 'ls -la | grep ".py"');

  const cellMagic = tree.rootNode.namedChildren.find((node) => node.type === 'cell_magic');
  assert.equal(cellMagic.constructor.name, 'CellMagicNode');
  assert.equal(cellMagic.namedChild(0).type, 'cell_magic_operator');
  assert.equal(cellMagic.namedChild(0).text, '%%');
  assert.equal(cellMagic.childForFieldName('name').text, 'time');

  const functionNode = tree.rootNode.namedChildren.find((node) => node.type === 'function_definition');
  assert.equal(functionNode.constructor.name, 'FunctionDefinitionNode');
  assert.equal(functionNode.childForFieldName('name').text, 'add');
  const classNode = tree.rootNode.namedChildren.find((node) => node.type === 'class_definition');
  assert.equal(classNode.constructor.name, 'ClassDefinitionNode');
  assert.equal(classNode.childForFieldName('name').text, 'Counter');
  const forNode = tree.rootNode.namedChildren.find((node) => node.type === 'for_statement');
  assert.equal(forNode.childForFieldName('left').text, 'value');
  assert.equal(forNode.childForFieldName('right').text, 'values');

  const lineMagicQuery = new Parser.Query(grammar, '(line_magic name: (magic_name) @magic)');
  assert.deepEqual(
    lineMagicQuery.captures(tree.rootNode).map((capture) => capture.node.text),
    ['load_ext', 'autoreload'],
  );
  const cellMagicQuery = new Parser.Query(grammar, '(cell_magic name: (magic_name) @magic)');
  assert.deepEqual(
    cellMagicQuery.captures(tree.rootNode).map((capture) => capture.node.text),
    ['time'],
  );

  const highlights = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  assert.deepEqual(highlightNames, ['function.macro', 'keyword.directive', 'string', 'string.special']);
  for (const expected of [
    ['keyword.directive', '%'],
    ['function.macro', 'load_ext'],
    ['string', 'autoreload'],
    ['function.macro', 'autoreload'],
    ['string', '2'],
    ['keyword.directive', '!'],
    ['string.special', 'ls -la | grep ".py"'],
    ['keyword.directive', '%%'],
    ['function.macro', 'time'],
  ]) {
    assert.ok(highlightPairs.some(([name, text]) => name === expected[0] && text === expected[1]), `missing highlight capture: ${expected.join(' ')}`);
  }

  const injections = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'injections.scm'), 'utf8'));
  const injectionPairs = capturePairs(injections, tree.rootNode);
  assert.deepEqual(injectionPairs, [['injection.content', 'ls -la | grep ".py"']]);

  // Parser callback and incremental reparsing must match fresh parsing.
  const callbackTree = parser.parse((index) => ipythonSource.slice(index));
  assert.equal(callbackTree.rootNode.hasError, false);
  assert.equal(callbackTree.rootNode.toString(), tree.rootNode.toString());

  const oldText = 'x = 1\n';
  let oldTree = parser.parse(oldText);
  const inserted = '%timeit ';
  oldTree.edit({
    startIndex: 0,
    oldEndIndex: 0,
    newEndIndex: inserted.length,
    startPosition: { row: 0, column: 0 },
    oldEndPosition: { row: 0, column: 0 },
    newEndPosition: { row: 0, column: inserted.length },
  });
  const newText = `${inserted}${oldText}`;
  const incrementalTree = parser.parse(newText, oldTree);
  const freshTree = parser.parse(newText);
  assert.equal(incrementalTree.rootNode.hasError, false);
  assert.equal(incrementalTree.rootNode.toString(), freshTree.rootNode.toString());
  const incrementalMagic = incrementalTree.rootNode.namedChild(0);
  assert.equal(incrementalMagic.type, 'line_magic');
  assert.equal(incrementalMagic.childForFieldName('name').text, 'timeit');
  assert.equal(incrementalMagic.childForFieldName('arguments').text, 'x = 1');

  // The package must remain self-contained without remote build downloads.
  assert.ok(existsSync(join(packageRoot, 'src', 'parser.c')));
  assert.ok(existsSync(join(packageRoot, 'src', 'scanner.c')));
  assert.ok(existsSync(join(packageRoot, 'src', 'node-types.json')));
  assert.ok(existsSync(join(packageRoot, 'grammar.js')));
  assert.ok(existsSync(join(packageRoot, 'tree-sitter.json')));
  const upstreamTest = run(process.execPath, ['--check', join(packageRoot, 'bindings', 'node', 'index.js')], { cwd: packageRoot, capture: true });
  assert.equal(upstreamTest.code, 0);

  return {
    result: {
      rootType: tree.rootNode.type,
      topLevelTypes: topLevelTypes.join(','),
      magicNames: ['load_ext', 'autoreload', 'time'].join(','),
      lineMagicConstructor: lineMagics[0].constructor.name,
      cellMagicConstructor: cellMagic.constructor.name,
      shellEscapeConstructor: shellEscape.constructor.name,
      shellCommand: shellEscape.childForFieldName('command').text,
      functionName: functionNode.childForFieldName('name').text,
      className: classNode.childForFieldName('name').text,
      forVariable: forNode.childForFieldName('left').text,
      highlightCaptures: highlightPairs.length,
      highlightNames: highlightNames.join(','),
      injectionContent: injectionPairs[0][1],
      callbackMatchesDirect: true,
      incrementalMatchesFresh: true,
      nodeTypeCount: grammar.nodeTypeInfo.length,
    },
    assets: [],
  };
}
