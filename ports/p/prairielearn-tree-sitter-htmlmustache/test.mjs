// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@prairielearn/tree-sitter-htmlmustache';
const portPackage = '@ohos-npm-ports/prairielearn-tree-sitter-htmlmustache';
const prebuildName = 'tree-sitter-htmlmustache.node';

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

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision, projectDir }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'bindings/node');
  assert.equal(pkg.bin?.htmlmustache, 'dist/cli/main.js');
  assert.equal(pkg.scripts?.install, 'node-gyp-build || exit 0');
  assert.ok(Array.isArray(pkg.files));
  for (const entry of ['prebuilds/**', 'bindings/node/*', 'queries/*', 'dist/**', '*.wasm', 'src/node-types.json']) {
    assert.ok(pkg.files.includes(entry), `missing published file entry: ${entry}`);
  }

  const wasmPath = join(packageRoot, 'tree-sitter-htmlmustache.wasm');
  const highlightsPath = join(packageRoot, 'queries', 'highlights.scm');
  assert.ok(existsSync(wasmPath), 'grammar wasm is missing');
  assert.ok(existsSync(highlightsPath), 'highlights query is missing');
  assert.ok(existsSync(join(packageRoot, 'queries', 'injections.scm')), 'injections query is missing');

  const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
  if (mode === 'overrides') {
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
    assert.ok(pkg.dependencies?.['node-addon-api']);
    assert.ok(pkg.dependencies?.['node-gyp-build']);
    assert.ok(pkg.peerDependencies?.['tree-sitter']);
    assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
  }

  // Exercise the installed WASM parser/linter/formatter subpath exports.
  const { createParser, walk } = await import(pathToFileURL(join(packageRoot, 'dist', 'parser', 'index.mjs')).href);
  const parser = await createParser({ locateWasm: wasmPath });
  const template = '<div class="card">{{! note }}<h1>{{title}}</h1>{{#items}}<li data-id={{id}}>{{{html}}}</li>{{/items}}{{^items}}<p>empty</p>{{/items}}{{> partial}}</div>';
  const { rootNode, hasError } = parser.parse(template);
  assert.equal(hasError, false);
  assert.equal(rootNode.type, 'document');
  const nodeTypes = new Set();
  const identifiers = [];
  walk(rootNode, (node) => {
    nodeTypes.add(node.type);
    if (node.type === 'mustache_identifier') identifiers.push(node.text);
  });
  for (const type of [
    'document',
    'html_element',
    'html_start_tag',
    'html_attribute',
    'html_quoted_attribute_value',
    'mustache_section',
    'mustache_inverted_section',
    'mustache_interpolation',
    'mustache_triple',
    'mustache_comment',
    'mustache_partial',
    'mustache_identifier',
  ]) {
    assert.ok(nodeTypes.has(type), `parsed tree is missing ${type}`);
  }
  assert.deepEqual(identifiers, ['title', 'id', 'html']);

  const { createLinter, DEFAULT_CONFIG } = await import(pathToFileURL(join(packageRoot, 'dist', 'linter', 'index.mjs')).href);
  const linter = await createLinter({ locateWasm: wasmPath });
  assert.deepEqual(linter.lint('<div class="card">{{#items}}<p>{{name}}</p>{{/items}}</div>', DEFAULT_CONFIG), []);
  const diagnostics = linter.lint('<a href={{url}}></a>', DEFAULT_CONFIG);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].ruleName, 'unquotedMustacheAttributes');
  assert.equal(diagnostics[0].severity, 'error');
  assert.match(diagnostics[0].message, /Unquoted mustache attribute value/);

  const { createFormatter } = await import(pathToFileURL(join(packageRoot, 'dist', 'formatter', 'index.mjs')).href);
  const formatter = await createFormatter({ locateWasm: wasmPath });
  const formatted = await formatter.format('<div><p>{{name}}</p></div>', { indentSize: 2 });
  assert.equal(formatted, '<div>\n  <p>{{name}}</p>\n</div>\n');

  // Exercise the installed CLI against real template files.
  const cliPath = join(packageRoot, pkg.bin.htmlmustache);
  assert.ok(existsSync(cliPath), 'CLI entry point is missing');
  const fixtureDir = mkdtempSync(join(projectDir, '.htmlmustache-fixture-'));
  try {
    writeFileSync(join(fixtureDir, 'valid.mustache'), '<div><p>{{name}}</p></div>\n');
    writeFileSync(join(fixtureDir, 'bad.mustache'), '{{#items}}\n<p>{{name}}</p>\n{{/wrong}}\n');
    writeFileSync(join(fixtureDir, 'unformatted.mustache'), '<div><p>{{name}}</p></div>\n');

    const stdinResult = run(process.execPath, [cliPath, 'format', '--stdin'], {
      cwd: fixtureDir,
      input: '<div><p>{{name}}</p></div>',
      capture: true,
    });
    assert.equal(stdinResult.stdout, formatted);

    const checkOk = run(process.execPath, [cliPath, 'check', 'valid.mustache'], { cwd: fixtureDir, capture: true });
    assert.match(checkOk.stdout, /No errors found \(1 file checked\)/);

    const checkBad = run(process.execPath, [cliPath, 'check', 'bad.mustache'], {
      cwd: fixtureDir,
      capture: true,
      allowExitCodes: [1],
    });
    assert.equal(checkBad.code, 1);
    const checkBadOutput = checkBad.stdout + checkBad.stderr;
    assert.match(checkBadOutput, /Mismatched mustache section: \{\{\/wrong\}\}/);
    assert.match(checkBadOutput, /1 error in 1 file/);

    const formatCheck = run(process.execPath, [cliPath, 'format', '--check', 'unformatted.mustache'], {
      cwd: fixtureDir,
      capture: true,
      allowExitCodes: [1],
    });
    assert.equal(formatCheck.code, 1);
    assert.match(formatCheck.stdout + formatCheck.stderr, /1 file would be reformatted/);

    run(process.execPath, [cliPath, 'format', '--write', 'unformatted.mustache'], { cwd: fixtureDir, capture: true });
    assert.equal(readFileSync(join(fixtureDir, 'unformatted.mustache'), 'utf8'), formatted);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }

  // Exercise the native addon against the tree-sitter runtime on OpenHarmony.
  let nativeResult = null;
  if (process.platform === 'openharmony') {
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the installed package');
    const grammar = requirePackage(upstream);
    assert.equal(grammar, requirePackage(openharmonyPrebuild), 'loader must select the OpenHarmony prebuild');
    assert.equal(typeof grammar.language, 'object');
    assert.ok(Array.isArray(grammar.nodeTypeInfo));
    for (const type of ['html_element', 'html_attribute', 'mustache_section', 'mustache_interpolation', 'mustache_triple', 'mustache_partial']) {
      assert.ok(grammar.nodeTypeInfo.some((node) => node.type === type), `nodeTypeInfo is missing ${type}`);
    }

    const Parser = requirePackage('tree-sitter');
    assert.equal(typeof Parser, 'function');
    const nativeParser = new Parser();
    nativeParser.setLanguage(grammar);
    assert.equal(nativeParser.getLanguage(), grammar);
    const nativeSource = '<div class="card">{{#items}}<li>{{name}}</li>{{/items}}</div>';
    const tree = nativeParser.parse(nativeSource);
    assert.equal(tree.rootNode.hasError, false);
    const treeText = tree.rootNode.toString();
    for (const type of ['html_element', 'html_start_tag', 'html_attribute', 'mustache_section', 'mustache_interpolation', 'mustache_identifier']) {
      assert.ok(treeText.includes(type), `native parse is missing ${type}`);
    }

    const highlights = new Parser.Query(grammar, readFileSync(highlightsPath, 'utf8'));
    const captures = highlights.captures(tree.rootNode).map((capture) => [capture.name, capture.node.text]);
    assert.ok(captures.some(([name, text]) => name === 'tag' && text === 'div'));
    assert.ok(captures.some(([name, text]) => name === 'attribute' && text === 'class'));
    assert.ok(captures.some(([name, text]) => name === 'variable' && text === 'name'));

    const oldText = '{{#items}}<p>{{name}}</p>{{/items}}';
    const oldTree = nativeParser.parse(oldText);
    const insertAt = oldText.indexOf('name');
    const inserted = 'full';
    oldTree.edit({
      startIndex: insertAt,
      oldEndIndex: insertAt,
      newEndIndex: insertAt + inserted.length,
      startPosition: { row: 0, column: insertAt },
      oldEndPosition: { row: 0, column: insertAt },
      newEndPosition: { row: 0, column: insertAt + inserted.length },
    });
    const newText = `${oldText.slice(0, insertAt)}${inserted}${oldText.slice(insertAt)}`;
    const incrementalTree = nativeParser.parse(newText, oldTree);
    const freshTree = nativeParser.parse(newText);
    assert.equal(incrementalTree.rootNode.hasError, false);
    assert.equal(incrementalTree.rootNode.toString(), freshTree.rootNode.toString());

    const upstreamTestPath = join(packageRoot, 'bindings', 'node', 'binding_test.js');
    assert.ok(existsSync(upstreamTestPath), 'upstream binding test is missing');
    const upstreamTest = run(process.execPath, ['--test', upstreamTestPath], { cwd: packageRoot, capture: true });
    assert.match(upstreamTest.stdout, /can load grammar and parse HTML with Mustache/);

    nativeResult = {
      nodeTypeCount: grammar.nodeTypeInfo.length,
      queryCaptures: captures.length,
      incrementalMatchesFresh: true,
      upstreamTest: true,
    };
  }

  return {
    result: {
      parserNodeTypes: [...nodeTypes].sort().join(','),
      mustacheIdentifiers: identifiers.join(','),
      linterRule: diagnostics[0].ruleName,
      formatterOutput: formatted,
      cliChecks: true,
      native: nativeResult,
    },
    assets: [],
  };
}
