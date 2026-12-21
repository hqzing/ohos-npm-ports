// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "tree-sitter-nginx";
const portPackage = "@ohos-npm-ports/tree-sitter-nginx";
const prebuildName = "tree-sitter-nginx.node";

const nginxConfig = `# Nginx port smoke config
env PATH;
worker_processes auto;
worker_connections 1024;
events {
  use epoll;
  multi_accept on;
}
http {
  include conf.d/*.conf;
  error_log /var/log/nginx/error.log warn;
  default_type application/octet-stream;
  keepalive_timeout 65s;
  client_max_body_size 10m;
  map $http_upgrade $connection_upgrade {
    default upgrade;
  }
  server {
    listen 8080;
    location = /health {
      return 200 "ok";
    }
    location ~ ^/api/(.*)$ {
      if ($request_method = POST) {
        return 204;
      }
    }
  }
}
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
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.ok(Array.isArray(pkg.files));
  for (const entry of ['prebuilds/**', 'bindings/node/*', 'queries/*', 'src/**']) {
    assert.ok(pkg.files.includes(entry), `missing published file entry: ${entry}`);
  }

  // The loader must resolve the platform prebuild without compiling on install.
  const platformPrebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, prebuildName);
  assert.ok(existsSync(platformPrebuild), `missing platform prebuild: ${platformPrebuild}`);
  const platformStat = lstatSync(platformPrebuild);
  assert.ok(platformStat.isFile() && !platformStat.isSymbolicLink(), 'platform prebuild must be a regular file');
  assert.ok(!existsSync(join(packageRoot, 'build')), 'install must not build a local addon');

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'bindings/node');
    assert.equal(pkg.peerDependenciesMeta?.['tree-sitter']?.optional, true);
    assert.equal(pkg.peerDependenciesMeta?.tree_sitter, undefined);
    const openharmonyPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName);
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
  }

  // Upstream 1.0.1 omits the root index.js named by main from its npm tarball,
  // so load the shipped bindings/node entry point in both baseline and port
  // packages and separately verify the repaired package root on the port.
  const grammar = requirePackage(`${upstream}/bindings/node`);
  assert.equal(grammar, requirePackage(platformPrebuild), 'loader must select the platform prebuild');
  if (mode === 'overrides') {
    assert.equal(requirePackage(upstream), grammar, 'package main must resolve the grammar loader');
  }
  assert.equal(typeof grammar.language, 'object');
  assert.ok(Array.isArray(grammar.nodeTypeInfo));
  for (const type of ['source_file', 'directive', 'location', 'map', 'if']) {
    assert.ok(grammar.nodeTypeInfo.some((node) => node.type === type), `nodeTypeInfo is missing ${type}`);
  }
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

  const tree = parser.parse(nginxConfig);
  assert.equal(tree.rootNode.type, 'source_file');
  assert.equal(tree.rootNode.hasError, false);
  const treeText = tree.rootNode.toString();
  for (const nodeType of [
    'comment',
    'directive',
    'keyword',
    'variable',
    'constant',
    'boolean',
    'attribute',
    'block',
    'map',
    'location',
    'location_modifier',
    'location_route',
    'if',
    'condition',
    'numeric_literal',
    'time',
    'value',
  ]) {
    assert.ok(treeText.includes(nodeType), `parsed tree is missing ${nodeType}`);
  }

  const highlights = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8'));
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'attribute',
    'boolean',
    'comment',
    'constant',
    'keyword',
    'keyword.conditional',
    'number',
    'operator',
    'punctuation.bracket',
    'punctuation.delimiter',
    'string',
    'string.special',
    'variable',
    'variable.builtin',
    'variable.parameter',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  assert.ok(highlightPairs.some(([name, text]) => name === 'comment' && text === '# Nginx port smoke config'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword' && text === 'location'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'keyword.conditional' && text === 'map'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'constant' && text === 'worker_processes'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable.builtin' && text === 'auto'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'boolean' && text === 'on'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string' && text === 'conf.d/*.conf'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable.parameter' && text === 'PATH'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'number' && text === '1024'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'operator' && text === '='));
  assert.ok(highlightPairs.some(([name, text]) => name === 'string.special' && text.trim() === '/health'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'attribute' && text === 'http'));
  assert.ok(highlightPairs.some(([name, text]) => name === 'variable' && text === 'application/octet-stream'));

  const injections = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'injections.scm'), 'utf8'));
  const injectionMatches = injections.matches(tree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text]));
  assert.ok(injectionMatches.some((captures) =>
    captures.some(([name, text]) => name === 'injection.content' && text === '# Nginx port smoke config')));

  const folds = new Parser.Query(grammar, readFileSync(join(packageRoot, 'queries', 'folds.scm'), 'utf8'));
  const foldBlocks = capturePairs(folds, tree.rootNode);
  assert.ok(foldBlocks.length >= 5, 'expected fold captures for every nginx block');
  assert.ok(foldBlocks.some(([, text]) => text.includes('multi_accept on;')));
  assert.ok(foldBlocks.some(([, text]) => text.includes('location = /health')));

  // External scanner: indentation-sensitive nested blocks and a map block.
  const mapTree = parser.parse('map $scheme $backend {\n  default http;\n  https https;\n}\n');
  assert.equal(mapTree.rootNode.hasError, false);
  const mapQuery = new Parser.Query(grammar, '(map (var) @variable (block (attribute (keyword) @keyword) @attribute))');
  const mapCaptures = capturePairs(mapQuery, mapTree.rootNode);
  assert.ok(mapCaptures.some(([name, text]) => name === 'variable' && text === '$scheme'));
  assert.ok(mapCaptures.some(([name, text]) => name === 'keyword' && text === 'default'));
  assert.ok(mapCaptures.some(([name, text]) => name === 'attribute' && text.includes('https https;')));

  // Incremental reparsing must produce the same tree as a fresh parse.
  const oldText = 'worker_connections 1024;\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('1024') + 4;
  const inserted = '0';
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
  const numberQuery = new Parser.Query(grammar, '(numeric_literal) @number');
  assert.deepEqual(capturePairs(numberQuery, incrementalTree.rootNode), [['number', '10240']]);

  return {
    result: {
      rootNode: tree.rootNode.type,
      nodeTypeCount: grammar.nodeTypeInfo.length,
      highlightCaptures: highlightNames.join(','),
      highlightCaptureCount: highlightPairs.length,
      blockFolds: foldBlocks.length,
      commentInjection: true,
      incrementalMatchesFresh: true,
      upstreamTest: true,
    },
    assets: [],
  };
}
