// @test-prerequisite: ports/t/tree-sitter
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = "tree-sitter-requirements";
const portPackage = "@ohos-npm-ports/tree-sitter-requirements";
const prebuildName = "tree-sitter-requirements.node";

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

export default async function test({
  importPackage,
  requirePackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
  projectDir,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'bindings/node');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.ok(Array.isArray(pkg.files));
  assert.ok(pkg.files.includes('prebuilds/**'));
  assert.ok(pkg.files.includes('bindings/node/*'));
  assert.ok(pkg.files.includes('queries/*'));
  assert.ok(pkg.files.includes('src/**'));
  assert.ok(pkg.files.includes('*.wasm'));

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
  }

  const { default: grammar } = await importPackage(upstream);
  const requireFromProject = createRequire(join(projectDir, 'package.json'));
  assert.equal(grammar, requireFromProject(platformPrebuild), 'loader must select the platform prebuild');
  assert.equal(typeof grammar.language, 'object');
  if (process.platform === 'openharmony') {
    const stat = lstatSync(platformPrebuild);
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    assertAarch64Elf(platformPrebuild);
  }

  const highlightSource = readFileSync(join(packageRoot, 'queries', 'highlights.scm'), 'utf8');
  assert.equal(grammar.HIGHLIGHTS_QUERY, highlightSource);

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

  const source = `# Application dependencies
requests[security]>=2.31,<3; python_version >= "3.10" and sys_platform != "win32"
flask==3.0.0 # inline comment
django~=5.0,!=5.0.1; python_version not in "3.9" and extra in 'dev'
urllib3==2.2.1 --hash=sha256:abc --config-settings=--build-option=fast
pkg @ git+https://github.com/example/project.git@v1.2.3#egg=project
https://\${HOST}/simple/pkg-1.0.tar.gz
./local-package
--index-url https://pypi.org/simple
-r requirements-dev.txt
-e ".[dev]"
--no-index
--prefer-binary
--require-hashes
django~=5.0 \\
    --global-option=--no-cache-dir
`;

  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, 'file');
  assert.equal(tree.rootNode.hasError, false);
  const rootChildTypes = tree.rootNode.namedChildren.map((node) => node.type);
  for (const expected of ['comment', 'requirement', 'url', 'path', 'global_opt']) {
    assert.ok(rootChildTypes.includes(expected), `root file is missing ${expected}`);
  }

  const highlights = new Parser.Query(grammar, highlightSource);
  const highlightPairs = capturePairs(highlights, tree.rootNode);
  const highlightNames = [...new Set(highlightPairs.map(([name]) => name))].sort();
  for (const required of [
    'attribute',
    'comment',
    'constant',
    'escape',
    'function',
    'keyword',
    'markup.link',
    'markup.link.url',
    'number',
    'operator',
    'punctuation.bracket',
    'punctuation.delimiter',
    'punctuation.special',
    'string',
    'variable',
    'variable.parameter',
  ]) {
    assert.ok(highlightNames.includes(required), `missing highlight capture: ${required}`);
  }
  for (const [name, text] of [
    ['comment', '# Application dependencies'],
    ['comment', '# inline comment'],
    ['variable', 'requests'],
    ['variable.parameter', 'security'],
    ['operator', '>='],
    ['operator', '~='],
    ['number', '2.31'],
    ['attribute', 'python_version'],
    ['keyword', 'not in'],
    ['string', '"3.10"'],
    ['string', "'dev'"],
    ['function', '--hash'],
    ['function', '--index-url'],
    ['function', '-r'],
    ['markup.link', './local-package'],
    ['markup.link.url', 'git+https://github.com/example/project.git@v1.2.3#egg=project'],
    ['markup.link.url', 'https://${HOST}/simple/pkg-1.0.tar.gz'],
    ['constant', '${HOST}'],
    ['punctuation.special', '${'],
    ['punctuation.bracket', '['],
    ['punctuation.delimiter', '@'],
    ['escape', '\\\n'],
  ]) {
    assert.ok(
      highlightPairs.some(([captureName, captureText]) => captureName === name && captureText === text),
      `missing highlight capture ${name}:${JSON.stringify(text)}`,
    );
  }

  const packages = capturePairs(new Parser.Query(grammar, '(requirement (package) @package)'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(packages, ['requests', 'flask', 'django', 'urllib3', 'pkg', 'django']);
  const extraPackages = capturePairs(new Parser.Query(grammar, '(extras (package) @extra)'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(extraPackages, ['security']);
  const urlSpecs = capturePairs(new Parser.Query(grammar, '(url_spec (url) @url)'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(urlSpecs, ['git+https://github.com/example/project.git@v1.2.3#egg=project']);
  const envVars = capturePairs(new Parser.Query(grammar, '(env_var) @env'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(envVars, ['${HOST}']);
  const quotedStrings = capturePairs(new Parser.Query(grammar, '(quoted_string) @quoted'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(quotedStrings, ['"3.10"', '"win32"', '"3.9"', "'dev'", '".[dev]"']);
  const linebreaks = capturePairs(new Parser.Query(grammar, '(linebreak) @linebreak'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(linebreaks, ['\\\n']);

  const markerVariables = capturePairs(new Parser.Query(grammar, '(marker_var) @marker'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(markerVariables, ['python_version', 'sys_platform', 'python_version', 'extra']);
  const markerOperators = capturePairs(new Parser.Query(grammar, '(marker_op) @op'), tree.rootNode)
    .map(([, text]) => text);
  for (const expected of ['and', 'not in', 'in']) {
    assert.ok(markerOperators.includes(expected), `missing marker operator: ${expected}`);
  }
  const requirementOptions = new Parser.Query(grammar, '(requirement_opt (option) @option (argument) @argument)');
  const optionPairs = requirementOptions.matches(tree.rootNode).map((match) =>
    match.captures.map((capture) => [capture.name, capture.node.text]));
  assert.ok(optionPairs.some((captures) =>
    captures.some(([name, text]) => name === 'option' && text === '--hash') &&
    captures.some(([name, text]) => name === 'argument' && text === 'sha256:abc')));
  assert.ok(optionPairs.some((captures) =>
    captures.some(([name, text]) => name === 'option' && text === '--global-option') &&
    captures.some(([name, text]) => name === 'argument' && text === '--no-cache-dir')));
  const globalOptions = capturePairs(new Parser.Query(grammar, '(global_opt (option) @option)'), tree.rootNode)
    .map(([, text]) => text);
  assert.deepEqual(globalOptions, ['--index-url', '-r', '-e', '--no-index', '--prefer-binary', '--require-hashes']);

  // Parser callback and incremental reparsing must match fresh parsing.
  const callbackTree = parser.parse((index) => source.slice(index));
  assert.equal(callbackTree.rootNode.hasError, false);
  assert.equal(callbackTree.rootNode.toString(), tree.rootNode.toString());

  const oldText = 'flask==3.0.0\n';
  const oldTree = parser.parse(oldText);
  const insertAt = oldText.indexOf('\n');
  const inserted = '; python_version >= "3.10"';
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
  assert.match(incrementalTree.rootNode.toString(), /marker_spec/);
  assert.deepEqual(
    capturePairs(new Parser.Query(grammar, '(marker_var) @marker'), incrementalTree.rootNode).map(([, text]) => text),
    ['python_version'],
  );

  return {
    result: {
      rootType: tree.rootNode.type,
      packages: packages.join(','),
      extras: extraPackages.join(','),
      urlSpec: urlSpecs.join(','),
      envVars: envVars.join(','),
      quotedStrings: quotedStrings.join(','),
      linebreaks: linebreaks.length,
      markerVariables: markerVariables.join(','),
      markerOperators: markerOperators.join(','),
      globalOptions: globalOptions.join(','),
      highlightCaptures: highlightNames.join(','),
      highlightCaptured: highlightPairs.length,
      callbackMatchesDirect: true,
      incrementalMatchesFresh: true,
      upstreamTest: true,
    },
    assets: [],
  };
}
