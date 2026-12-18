// @test-setup: true
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "tree-sitter";
const portPackage = "@ohos-npm-ports/tree-sitter";
const grammar = "tree-sitter-javascript";
const grammarVersion = "0.25.0";

export function setup({ projectDir }) {
  const manifestPath = join(projectDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dependencies = { ...manifest.dependencies, [grammar]: grammarVersion };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const Parser = requirePackage(upstream);
  const JavaScript = requirePackage(grammar);
  const pkgPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const prebuild = join(dirname(pkgPath), 'prebuilds', 'openharmony-arm64', 'tree-sitter.node');
    assert.ok(existsSync(prebuild), 'OpenHarmony prebuild is missing from the published package');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  assert.equal(typeof Parser, 'function');
  assert.equal(typeof Parser.Query, 'function');
  assert.equal(typeof Parser.Tree, 'function');
  assert.equal(typeof Parser.TreeCursor, 'function');
  assert.equal(typeof Parser.LookaheadIterator, 'function');
  assert.equal(typeof Parser.SyntaxNode, 'function');

  const parser = new Parser();
  assert.equal(parser.getLanguage(), null);
  assert.equal(parser.parse('const x = 1;'), null);
  assert.throws(() => parser.setLanguage({}), /Invalid language/);
  assert.throws(() => parser.setLanguage(undefined), /Invalid language/);

  const loggerMessages = [];
  parser.setLanguage(JavaScript);
  assert.equal(parser.getLanguage(), JavaScript);
  parser.setLogger((message) => loggerMessages.push(message));
  assert.equal(typeof parser.getLogger(), 'function');

  const source = 'function add(a, b) {\n  return a + b;\n}\n';
  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(
    tree.rootNode.toString(),
    '(program (function_declaration name: (identifier) parameters: (formal_parameters (identifier) (identifier)) body: (statement_block (return_statement (binary_expression left: (identifier) right: (identifier))))))',
  );
  assert.ok(loggerMessages.includes('reduce'));
  assert.ok(loggerMessages.includes('shift'));
  parser.setLogger(false);
  assert.equal(parser.getLogger(), null);

  const fnNode = tree.rootNode.namedChild(0);
  assert.equal(fnNode.type, 'function_declaration');
  assert.equal(fnNode.constructor.name, 'FunctionDeclarationNode');
  assert.ok(fnNode.fields.includes('nameNode'));
  const nameNode = fnNode.childForFieldName('name');
  assert.equal(nameNode.text, 'add');
  assert.equal(fnNode.startPosition.row, 0);
  assert.equal(fnNode.endPosition.row, 2);
  assert.equal(tree.getText(nameNode), 'add');

  const cursor = tree.walk();
  assert.equal(cursor.nodeType, 'program');
  assert.equal(cursor.gotoFirstChild(), true);
  assert.equal(cursor.nodeType, 'function_declaration');
  assert.equal(cursor.gotoLastChild(), true);
  assert.equal(cursor.nodeType, 'statement_block');
  assert.equal(cursor.gotoParent(), true);
  assert.equal(cursor.nodeType, 'function_declaration');

  const query = new Parser.Query(JavaScript, '(function_declaration name: (identifier) @name)');
  const matches = query.matches(tree.rootNode);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].pattern, 0);
  assert.equal(matches[0].captures.length, 1);
  assert.equal(matches[0].captures[0].name, 'name');
  assert.equal(matches[0].captures[0].node.text, 'add');
  const captures = query.captures(tree.rootNode);
  assert.deepEqual(captures.map((capture) => capture.name), ['name']);
  assert.deepEqual(captures.map((capture) => capture.node.text), ['add']);

  const nextState = nameNode.nextParseState;
  assert.notEqual(nextState, 0);
  const lookahead = new Parser.LookaheadIterator(JavaScript, nextState);
  const symbols = Array.from(lookahead);
  assert.ok(symbols.length > 0);
  assert.equal(lookahead.resetState(nextState), true);
  assert.equal(lookahead.reset(JavaScript, nextState), true);

  const callbackSource = 'const total = 1 + 2;';
  const callbackTree = parser.parse((index) => callbackSource.slice(index));
  assert.equal(callbackTree.rootNode.type, 'program');
  assert.equal(callbackTree.rootNode.namedChild(0).type, 'lexical_declaration');

  const oldText = 'const a = 1;';
  let editedTree = parser.parse(oldText);
  const insertAt = oldText.indexOf(';');
  const inserted = ' + 2';
  editedTree.edit({
    startIndex: insertAt,
    oldEndIndex: insertAt,
    newEndIndex: insertAt + inserted.length,
    startPosition: { row: 0, column: insertAt },
    oldEndPosition: { row: 0, column: insertAt },
    newEndPosition: { row: 0, column: insertAt + inserted.length },
  });
  const newText = `${oldText.slice(0, insertAt)}${inserted}${oldText.slice(insertAt)}`;
  editedTree = parser.parse(newText, editedTree);
  const declaration = editedTree.rootNode.namedChild(0);
  assert.equal(declaration.type, 'lexical_declaration');
  const declarator = declaration.namedChild(0);
  assert.equal(declarator.type, 'variable_declarator');
  const valueNode = declarator.childForFieldName('value');
  assert.equal(valueNode.type, 'binary_expression');

  return {
    result: {
      parsed: tree.rootNode.type,
      functionName: nameNode.text,
      queryCaptures: captures.map((capture) => `${capture.name}:${capture.node.text}`).join(','),
      incrementalValue: valueNode.type,
      lookaheadSymbols: symbols.slice().sort().join(','),
      loggerEvents: loggerMessages.includes('reduce') && loggerMessages.includes('shift'),
      subclass: fnNode.constructor.name,
    },
    assets: [],
  };
}
