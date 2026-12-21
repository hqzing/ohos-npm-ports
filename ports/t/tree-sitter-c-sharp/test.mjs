// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'tree-sitter-c-sharp';
const portPackage = '@ohos-npm-ports/tree-sitter-c-sharp';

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
  assert.equal(pkg.main, 'bindings/node/index.js');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/**'));
  assert.ok(pkg.files.includes('bindings/node/*'));
  assert.ok(pkg.files.includes('queries/*'));
  assert.equal(pkg.peerDependencies?.['tree-sitter'], '^0.25.0');
  assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
  assert.ok(!existsSync(join(packageRoot, 'build')), 'install must not build a local addon');

  const platformPrebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'tree-sitter-c-sharp.node');
  assert.ok(existsSync(platformPrebuild), `missing platform prebuild: ${platformPrebuild}`);
  const platformStat = lstatSync(platformPrebuild);
  assert.ok(platformStat.isFile() && !platformStat.isSymbolicLink(), 'platform prebuild must be a regular file');

  if (mode === 'overrides') {
    const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'tree-sitter-c-sharp.node');
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
  }

  const grammar = await importPackage(upstream);
  const language = grammar.default;
  assert.equal(typeof language.language, 'object');
  const nodeTypesPath = join(packageRoot, 'src', 'node-types.json');
  assert.ok(existsSync(nodeTypesPath), 'node-types.json is missing');
  const nodeTypes = JSON.parse(readFileSync(nodeTypesPath, 'utf8'));
  // Upstream 0.25.0 imports node-types.json from an absolute path instead of a
  // file URL, which fails silently on Windows. The port patch repairs that
  // loader; the unmodified upstream baseline retains the upstream limitation
  // on win32 while still exercising the installed native addon and queries.
  if (mode === 'overrides' || process.platform !== 'win32') {
    assert.ok(Array.isArray(language.nodeTypeInfo));
    assert.deepEqual(language.nodeTypeInfo, nodeTypes);
  }
  for (const type of ['class_declaration', 'method_declaration', 'raw_string_literal']) {
    assert.ok(nodeTypes.some((node) => node.type === type), `missing node type: ${type}`);
  }
  assert.equal(typeof language.HIGHLIGHTS_QUERY, 'string');
  assert.equal(typeof language.INJECTIONS_QUERY, 'string');
  assert.equal(typeof language.LOCALS_QUERY, 'string');
  assert.equal(typeof language.TAGS_QUERY, 'string');
  assert.match(language.HIGHLIGHTS_QUERY, /\(method_declaration/);
  assert.match(language.INJECTIONS_QUERY, /injection\.language/);
  assert.equal(language, requirePackage(`${upstream}/prebuilds/${process.platform}-${process.arch}/tree-sitter-c-sharp.node`), 'loader must select the platform prebuild');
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
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);

  const source = `using System;

namespace Demo;

/// <summary>Adds values.</summary>
public sealed class Calculator
{
    public const int Answer = 42;
    public string Label = "calc";
    public int Total { get; private set; }

    public int Add(int left, int right)
    {
        // sum two values
        var result = left + right;
        Total += result;
        return result;
    }
}
`;
  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'compilation_unit');
  assert.equal(tree.rootNode.hasError, false);
  assert.match(tree.rootNode.toString(), /file_scoped_namespace_declaration/);
  assert.match(tree.rootNode.toString(), /class_declaration/);
  assert.match(tree.rootNode.toString(), /method_declaration/);

  const classNodes = tree.rootNode.descendantsOfType('class_declaration');
  assert.equal(classNodes.length, 1);
  const classNode = classNodes[0];
  const classNameNode = classNode.childForFieldName('name');
  assert.equal(classNameNode.text, 'Calculator');
  const methodNodes = classNode.descendantsOfType('method_declaration');
  assert.equal(methodNodes.length, 1);
  const methodNode = methodNodes[0];
  const methodNameNode = methodNode.childForFieldName('name');
  assert.equal(methodNameNode.text, 'Add');
  assert.equal(methodNode.childForFieldName('body').type, 'block');

  const cursor = tree.walk();
  assert.equal(cursor.nodeType, 'compilation_unit');
  assert.equal(cursor.gotoFirstChild(), true);
  assert.equal(cursor.nodeType, 'using_directive');
  assert.equal(cursor.gotoNextSibling(), true);
  assert.equal(cursor.nodeType, 'file_scoped_namespace_declaration');
  assert.equal(cursor.gotoParent(), true);
  assert.equal(cursor.nodeType, 'compilation_unit');

  const highlights = new Parser.Query(language, language.HIGHLIGHTS_QUERY);
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'comment.documentation',
    'function',
    'keyword',
    'number',
    'operator',
    'property',
    'string',
    'type',
    'variable.parameter',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'type' && text === 'Calculator'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'function' && text === 'Add'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment.documentation' && text.startsWith('/// <summary>Adds values.</summary>')));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '+'));

  const tags = new Parser.Query(language, language.TAGS_QUERY);
  const tagMatches = tags.matches(tree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text]));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text]) => name === 'definition.class' && text.startsWith('public sealed class Calculator')) &&
    captures.some(([name, text]) => name === 'name' && text === 'Calculator')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text]) => name === 'definition.method' && text.includes('public int Add')) &&
    captures.some(([name, text]) => name === 'name' && text === 'Add')));
  assert.ok(tagMatches.some((captures) =>
    captures.some(([name, text]) => name === 'definition.module' && text.startsWith('namespace Demo;'))));

  const locals = new Parser.Query(language, language.LOCALS_QUERY);
  const localPairs = capturePairs(locals, tree.rootNode);
  assert.ok(localPairs.some(([name, text]) => name === 'local.definition' && text === 'left'));
  assert.ok(localPairs.some(([name, text]) => name === 'local.definition' && text === 'result'));
  assert.ok(localPairs.some(([name, text]) => name === 'local.reference' && text === 'left'));

  // External scanner: raw strings, verbatim strings, interpolated strings, and preprocessor directives.
  const stringSource = `using System.Text.RegularExpressions;

class Patterns
{
    const string Raw = """raw "quoted" content""";
    const string Verbatim = @"line ""quoted"" text";
    string Interpolated(int value) => $"total={value}";

    bool Match(string input)
    {
        return Regex.IsMatch(input, @"^a.b$");
    }
}
`;
  const stringTree = parser.parse(stringSource);
  assert.equal(stringTree.rootNode.hasError, false);
  const rawQuery = new Parser.Query(language, '(raw_string_literal) @raw');
  assert.equal(capturePairs(rawQuery, stringTree.rootNode).length, 1);
  const verbatimQuery = new Parser.Query(language, '(verbatim_string_literal) @verbatim');
  assert.equal(capturePairs(verbatimQuery, stringTree.rootNode).length, 2);
  const interpolatedQuery = new Parser.Query(language, '(interpolated_string_expression) @interpolated');
  assert.equal(capturePairs(interpolatedQuery, stringTree.rootNode).length, 1);

  const injectionQuery = new Parser.Query(language, language.INJECTIONS_QUERY);
  const injections = [];
  for (const match of injectionQuery.matches(stringTree.rootNode)) {
    const injectionLanguage = match.setProperties?.['injection.language'];
    if (injectionLanguage === 'comment' || injectionLanguage === 'xml') continue;
    for (const capture of match.captures) {
      if (capture.name === 'injection.content') injections.push([injectionLanguage, capture.node.text]);
    }
  }
  assert.deepEqual(injections, [['regex', '^a.b$']]);

  const preprocessorSource = `#if DEBUG
class DebugOnly { }
#else
class ReleaseOnly { }
#endif
`;
  const preprocessorTree = parser.parse(preprocessorSource);
  assert.equal(preprocessorTree.rootNode.hasError, false);
  const preprocQuery = new Parser.Query(language, '(preproc_if) @if (preproc_else) @else (preproc_endif) @endif');
  const preprocPairs = capturePairs(preprocQuery, preprocessorTree.rootNode).map(([name]) => name);
  assert.deepEqual(preprocPairs.sort(), ['else', 'endif', 'if']);

  // Incremental reparsing must produce the same tree as a fresh parse.
  let oldText = 'class C { int F(int x) { return x + 1; } }\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('1');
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
      grammarMain: pkg.main,
      nodeTypeCount: nodeTypes.length,
      highlightCaptures: highlightNames.join(','),
      className: classNameNode.text,
      methodName: methodNameNode.text,
      tagMatches: tagMatches.length,
      localDefinitions: localPairs.filter(([name]) => name === 'local.definition').length,
      rawStrings: 1,
      verbatimStrings: 2,
      interpolatedStrings: 1,
      injectedRegex: injections[0][1],
      preprocessorDirectives: preprocPairs.length,
      incrementalMatchesFresh: true,
      upstreamTest: true,
    },
    assets: [],
  };
}
