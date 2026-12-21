// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "@derekstride/tree-sitter-sql";
const portPackage = "@ohos-npm-ports/derekstride-tree-sitter-sql";

export default async function test({ requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const Parser = requirePackage('tree-sitter');
  const pkgPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.peerDependencies?.['tree-sitter'], 'npm:@ohos-npm-ports/tree-sitter@0.25.1-1');
    assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
    assert.equal(pkg.peerDependenciesMeta?.tree_sitter, undefined);
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.ok(pkg.files.includes('prebuilds/openharmony-arm64/tree-sitter-sql.node'));
    const prebuild = join(dirname(pkgPath), 'prebuilds', 'openharmony-arm64', 'tree-sitter-sql.node');
    assert.ok(existsSync(prebuild), 'OpenHarmony prebuild is missing from the published package');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const module = await importPackage(upstream);
  const SQL = module.default;
  assert.equal(SQL.name, 'sql');
  assert.equal(typeof SQL.language, 'object');
  assert.equal(typeof Parser, 'function');
  const nodeTypes = JSON.parse(readFileSync(join(dirname(pkgPath), 'src', 'node-types.json'), 'utf8'));
  assert.ok(Array.isArray(nodeTypes));
  assert.ok(nodeTypes.some((entry) => entry.type === 'select'));
  if (process.platform === 'win32' && mode === 'baseline') {
    // Upstream loads node-types.json with an absolute Windows path, which its
    // ESM loader rejects; the port patch makes the metadata available.
    assert.equal(SQL.nodeTypeInfo, undefined);
  } else {
    assert.ok(Array.isArray(SQL.nodeTypeInfo));
    assert.equal(SQL.nodeTypeInfo.length, nodeTypes.length);
    assert.ok(SQL.nodeTypeInfo.some((entry) => entry.type === 'select'));
  }
  assert.equal(typeof SQL.HIGHLIGHTS_QUERY, 'string');
  assert.ok(SQL.HIGHLIGHTS_QUERY.includes('@keyword'));

  const parser = new Parser();
  parser.setLanguage(SQL);
  const source = `-- create table
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
INSERT INTO users (id, name) VALUES (1, 'Ada');
SELECT id, name FROM users WHERE id = 1 ORDER BY name;
`;
  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(tree.rootNode.hasError, false);
  const [comment, createStatement, insertStatement, selectStatement] = tree.rootNode.namedChildren;
  assert.equal(tree.rootNode.namedChildren.length, 4);
  assert.equal(comment.type, 'comment');
  assert.equal(comment.text, '-- create table');

  assert.equal(createStatement.type, 'statement');
  const createTable = createStatement.namedChild(0);
  assert.equal(createTable.type, 'create_table');
  assert.equal(
    createTable.namedChildren.find((node) => node.type === 'object_reference').childForFieldName('name').text,
    'users',
  );
  const columns = createTable.namedChildren.find((node) => node.type === 'column_definitions');
  assert.deepEqual(
    columns.namedChildren.map((node) => [node.childForFieldName('name').text, node.childForFieldName('type').type]),
    [['id', 'int'], ['name', 'keyword_text']],
  );

  const insert = insertStatement.namedChild(0);
  assert.equal(insert.type, 'insert');
  assert.equal(
    insert.namedChildren.find((node) => node.type === 'object_reference').childForFieldName('name').text,
    'users',
  );
  const insertLists = insert.namedChildren.filter((node) => node.type === 'list');
  assert.equal(insertLists.length, 2);
  assert.deepEqual(insertLists[0].namedChildren.map((node) => node.type), ['column', 'column']);
  assert.deepEqual(insertLists[1].namedChildren.map((node) => node.type), ['literal', 'literal']);

  const select = selectStatement.namedChildren.find((node) => node.type === 'select');
  assert.equal(select.namedChildren.find((node) => node.type === 'keyword_select').text, 'SELECT');
  const selectExpression = select.namedChildren.find((node) => node.type === 'select_expression');
  assert.deepEqual(
    selectExpression.namedChildren.map((term) => term.childForFieldName('value').childForFieldName('name').text),
    ['id', 'name'],
  );
  const from = selectStatement.namedChildren.find((node) => node.type === 'from');
  const relation = from.namedChildren.find((node) => node.type === 'relation');
  assert.equal(relation.namedChild(0).childForFieldName('name').text, 'users');
  const where = from.namedChildren.find((node) => node.type === 'where');
  const predicate = where.childForFieldName('predicate');
  assert.equal(predicate.type, 'binary_expression');
  assert.equal(predicate.childForFieldName('left').type, 'field');
  assert.equal(predicate.childForFieldName('right').type, 'literal');
  const orderBy = from.namedChildren.find((node) => node.type === 'order_by');
  const orderTarget = orderBy.namedChildren.find((node) => node.type === 'order_target');
  assert.equal(orderTarget.namedChild(0).text, 'name');

  const selectQuery = new Parser.Query(SQL, '(select) @select');
  const selectCaptures = selectQuery.captures(tree.rootNode);
  assert.equal(selectCaptures.length, 1);
  assert.equal(selectCaptures[0].name, 'select');
  assert.equal(selectCaptures[0].node.type, 'select');
  assert.equal(selectCaptures[0].node.text, 'SELECT id, name');

  const identifierQuery = new Parser.Query(SQL, '(identifier) @id');
  const identifiers = identifierQuery.captures(tree.rootNode).map((capture) => capture.node.text);
  for (const identifier of ['users', 'id', 'name']) {
    assert.ok(identifiers.includes(identifier), `missing identifier capture: ${identifier}`);
  }

  const highlightQuery = new Parser.Query(SQL, SQL.HIGHLIGHTS_QUERY);
  const highlightCaptures = highlightQuery.captures(tree.rootNode);
  assert.ok(highlightCaptures.length > 0);
  const captureNames = new Set(highlightCaptures.map((capture) => capture.name));
  assert.ok(captureNames.has('keyword'));
  assert.ok(captureNames.has('type'));

  const oldText = 'SELECT id FROM users WHERE id = 1;';
  let editedTree = parser.parse(oldText);
  const insertAt = oldText.indexOf(' FROM');
  const inserted = ', name';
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
  const editedSelect = editedTree.rootNode.namedChild(0);
  assert.equal(editedSelect.type, 'statement');
  assert.equal(editedSelect.namedChild(0).type, 'select');
  const editedExpression = editedSelect.namedChild(0)
    .namedChildren.find((node) => node.type === 'select_expression');
  assert.equal(editedExpression.namedChildren.length, 2);

  const brokenTree = parser.parse('SELEC FROM;');
  assert.equal(brokenTree.rootNode.hasError, true);
  const callbackTree = parser.parse((index) => source.slice(index));
  assert.equal(callbackTree.rootNode.type, 'program');

  return {
    result: {
      grammar: SQL.name,
      statements: tree.rootNode.namedChildren.map((node) => node.type).join(','),
      createTableColumns: columns.namedChildren.map((node) => node.childForFieldName('name').text).join(','),
      selectFields: selectExpression.namedChildren
        .map((term) => term.childForFieldName('value').childForFieldName('name').text)
        .join(','),
      queryCapture: `${selectCaptures[0].name}:${selectCaptures[0].node.type}`,
      highlightCaptures: highlightCaptures.length,
      highlightNames: [...captureNames].sort().join(','),
      incrementalSelectExpressions: editedExpression.namedChildren.length,
      errorRecovery: brokenTree.rootNode.hasError,
      callbackParse: callbackTree.rootNode.type,
    },
    assets: [],
  };
}
