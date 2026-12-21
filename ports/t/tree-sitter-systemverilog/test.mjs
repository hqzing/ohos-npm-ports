// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "tree-sitter-systemverilog";
const portPackage = "@ohos-npm-ports/tree-sitter-systemverilog";
const prebuildName = "tree-sitter-systemverilog.node";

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
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'module_declaration'));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'package_declaration'));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'class_declaration'));
  assert.ok(grammar.nodeTypeInfo.some((node) => node.type === 'always_construct'));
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

  const source = `// Counter module
package demo_pkg;
  typedef enum logic [1:0] { IDLE, RUN, DONE } state_t;
  function automatic int add(int a, int b);
    return a + b;
  endfunction
endpackage

interface bus_if (input logic clk);
  logic valid;
  logic [7:0] data;
  modport master (input clk, output valid, data);
endinterface

class counter #(int MAX = 4);
  int count;
  function new();
    count = 0;
  endfunction
  function void inc();
    count = (count + 1) % MAX;
  endfunction
endclass

module top #(parameter int WIDTH = 8) (
  input  logic clk,
  input  logic rst_n,
  output logic [WIDTH-1:0] q
);
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) q <= '0;
    else q <= q + 1'b1;
  end
endmodule
`;
  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'source_file');
  assert.equal(tree.rootNode.hasError, false);
  const topLevelTypes = tree.rootNode.namedChildren.map((node) => node.type);
  assert.deepEqual(
    topLevelTypes,
    ['one_line_comment', 'package_declaration', 'interface_declaration', 'class_declaration', 'module_declaration'],
  );
  const declarationTypes = topLevelTypes.filter((type) => type.endsWith('_declaration'));
  assert.deepEqual(declarationTypes, ['package_declaration', 'interface_declaration', 'class_declaration', 'module_declaration']);
  const moduleNode = tree.rootNode.namedChildren.find((node) => node.type === 'module_declaration');
  assert.ok(moduleNode);
  assert.equal(moduleNode.constructor.name, 'ModuleDeclarationNode');
  const headerNode = moduleNode.namedChild(0);
  assert.equal(headerNode.type, 'module_ansi_header');
  const moduleNameNode = headerNode.childForFieldName('name');
  assert.equal(moduleNameNode.type, 'simple_identifier');
  assert.equal(moduleNameNode.text, 'top');

  const highlightSource = readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8');
  const highlights = new Parser.Query(grammar, highlightSource);
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'comment',
    'constant',
    'constant.builtin',
    'function',
    'keyword',
    'number',
    'operator',
    'punctuation.bracket',
    'punctuation.delimiter',
    'type',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '// Counter module'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'demo_pkg'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'add'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'top'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword' && text === 'always_ff'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword' && text === 'posedge'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant.builtin' && text === 'IDLE'));

  const moduleQuery = new Parser.Query(
    grammar,
    '(module_declaration (module_ansi_header name: (simple_identifier) @module.name))',
  );
  const moduleMatches = moduleQuery.matches(tree.rootNode);
  assert.equal(moduleMatches.length, 1);
  assert.deepEqual(
    moduleMatches[0].captures.map((capture) => [capture.name, capture.node.text]),
    [['module.name', 'top']],
  );
  assert.deepEqual(
    moduleQuery.captures(tree.rootNode).map((capture) => capture.node.text),
    ['top'],
  );

  // Parser callback and incremental reparsing must match fresh parsing.
  const callbackTree = parser.parse((index) => source.slice(index));
  assert.equal(callbackTree.rootNode.hasError, false);
  assert.equal(callbackTree.rootNode.toString(), tree.rootNode.toString());

  const oldText = 'module m; assign y = a + b; endmodule\n';
  let oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('+');
  const inserted = ' + c ';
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
  const identifierQuery = new Parser.Query(grammar, '(simple_identifier) @identifier');
  const identifiers = identifierQuery.captures(incrementalTree.rootNode).map((capture) => capture.node.text);
  for (const expected of ['m', 'y', 'a', 'b', 'c']) {
    assert.ok(identifiers.includes(expected), `incremental tree is missing identifier: ${expected}`);
  }

  return {
    result: {
      rootType: tree.rootNode.type,
      topLevelDeclarations: declarationTypes.join(','),
      moduleName: moduleNameNode.text,
      moduleConstructor: moduleNode.constructor.name,
      highlightCaptures: highlightNames.join(','),
      moduleQueryCaptures: moduleMatches[0].captures.length,
      callbackMatchesDirect: true,
      incrementalMatchesFresh: true,
      incrementalIdentifiers: [...new Set(identifiers)].sort().join(','),
      nodeTypeCount: grammar.nodeTypeInfo.length,
      upstreamTest: true,
    },
    assets: [],
  };
}
