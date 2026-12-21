// @test-prerequisite: ports/d/davisvaughan-tree-sitter-r
// @test-setup: true
import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { types } from 'node:util';

const upstream = 'tree-sitter-compat';
const portPackage = '@ohos-npm-ports/tree-sitter-compat';
const legacyGrammar = 'tree-sitter-javascript';
const legacyGrammarVersion = '0.20.4';

export function setup({ projectDir }) {
  if (process.platform === 'openharmony') return;
  const manifestPath = join(projectDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dependencies = {
    ...manifest.dependencies,
    [legacyGrammar]: legacyGrammarVersion,
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function assertAarch64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon is not ELF');
  assert.equal(header[4], 2, 'addon is not a 64-bit ELF');
  assert.equal(header[5], 1, 'addon is not little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon does not target AArch64');
}

export default function test({ requirePackage, resolvePackage, tools, mode, version, revision }) {
  const entryPath = resolvePackage(upstream);
  const packageDir = dirname(entryPath);
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'commonjs');
  assert.equal(pkg.main, './index.js');
  assert.equal(pkg.types, './index.d.ts');
  assert.equal(pkg.exports?.default, './index.js');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.ok(Array.isArray(pkg.files));
  for (const entry of ['binding.gyp', 'index.js', 'index.d.ts', 'src/**', 'prebuilds']) {
    assert.ok(pkg.files.includes(entry), `missing published file entry: ${entry}`);
  }
  assert.ok(pkg.dependencies?.['node-addon-api']);
  assert.ok(pkg.dependencies?.['node-gyp']);
  assert.ok(pkg.dependencies?.['node-gyp-build']);

  const packageRequire = createRequire(join(packageDir, 'package.json'));
  const addonPath = packageRequire('node-gyp-build').path(packageDir);
  assert.ok(addonPath.endsWith('.node'), `loader did not resolve a native addon: ${addonPath}`);

  if (mode === 'overrides') {
    const openharmonyDir = join(packageDir, 'prebuilds', 'openharmony-arm64');
    const openharmonyFiles = readdirSync(openharmonyDir)
      .filter((name) => /^tree-sitter-compat\.abi\d+\.node$/.test(name));
    assert.equal(openharmonyFiles.length, 1, 'expected one OpenHarmony ABI prebuild');
    const openharmonyPrebuild = join(openharmonyDir, openharmonyFiles[0]);
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
    if (process.platform === 'openharmony') {
      assert.equal(process.arch, 'arm64');
      assert.equal(
        openharmonyFiles[0],
        `tree-sitter-compat.abi${process.versions.modules}.node`,
        'OpenHarmony prebuild ABI must match the runtime',
      );
      assert.equal(addonPath, openharmonyPrebuild, 'loader must select the OpenHarmony prebuild');
    }
  }

  const compat = requirePackage(upstream);
  assert.deepEqual(Object.keys(compat), ['convertLanguage']);
  assert.equal(typeof compat.convertLanguage, 'function');
  assert.equal(compat.convertLanguage, requirePackage(addonPath).convertLanguage);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const openharmonyPrebuild = join(
      packageDir,
      'prebuilds',
      'openharmony-arm64',
      `tree-sitter-compat.abi${process.versions.modules}.node`,
    );
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.includes(openharmonyPrebuild.replaceAll('\\', '/')),
      'OpenHarmony prebuild was not loaded into the process',
    );
  }
  assert.throws(() => compat.convertLanguage(), {
    name: 'TypeError',
    message: /Wrong number of arguments/,
  });
  for (const invalid of [undefined, null, 1, 'language', {}, { language: {} }]) {
    assert.throws(() => compat.convertLanguage(invalid), {
      name: 'TypeError',
      message: /Invalid language object/,
    });
  }

  // A Node-API grammar language must pass through unchanged and remain usable
  // by the tree-sitter runtime on every platform.
  const Parser = tools('tree-sitter');
  const grammar = tools('@davisvaughan/tree-sitter-r');
  assert.equal(typeof grammar.name, 'string');
  assert.equal(typeof grammar.language, 'object');
  assert.equal(compat.convertLanguage(grammar), grammar);

  const parser = new Parser();
  const rSource = 'add <- function(a, b) {\n  a + b\n}\nresult <- add(1, 2)\n';
  parser.setLanguage(grammar);
  assert.equal(parser.getLanguage(), grammar);
  const tree = parser.parse(rSource);
  assert.equal(tree.rootNode.type, 'program');
  assert.equal(tree.rootNode.hasError, false);
  const treeText = tree.rootNode.toString();
  assert.match(treeText, /function_definition/);
  assert.match(treeText, /binary_operator/);
  assert.match(treeText, /call/);

  const query = new Parser.Query(
    grammar,
    '(binary_operator lhs: (identifier) @name rhs: (function_definition)) @definition',
  );
  const captures = query.captures(tree.rootNode)
    .map((capture) => [capture.name, capture.node.text]);
  assert.ok(captures.some(([name, text]) => name === 'name' && text === 'add'));
  assert.ok(captures.some(([name]) => name === 'definition'));

  // Exercise the legacy V8 internal-field conversion path with a real old
  // grammar binding where it can be built without the OpenHarmony toolchain.
  let legacyConverted = false;
  if (process.platform !== 'openharmony') {
    const JavaScript = requirePackage(legacyGrammar);
    assert.equal(JavaScript.language, undefined);
    assert.equal(JavaScript.name, 'javascript');
    const converted = compat.convertLanguage(JavaScript);
    assert.notEqual(converted, JavaScript);
    assert.equal(converted.name, 'javascript');
    assert.equal(types.isExternal(converted.language), true);
    const legacyParser = new Parser();
    assert.throws(() => legacyParser.setLanguage(JavaScript), /Invalid language object/);
    legacyParser.setLanguage(converted);
    const legacyTree = legacyParser.parse('const answer = 42;');
    assert.equal(legacyTree.rootNode.type, 'program');
    assert.equal(legacyTree.rootNode.hasError, false);
    assert.match(legacyTree.rootNode.toString(), /variable_declarator/);
    legacyConverted = true;
  }

  return {
    result: {
      grammarName: grammar.name,
      napiPassthrough: true,
      parsedRoot: tree.rootNode.type,
      parsedNodeTypes: ['function_definition', 'binary_operator', 'call']
        .filter((type) => treeText.includes(type))
        .join(','),
      queryNames: captures
        .filter(([name]) => name === 'name')
        .map(([, text]) => text)
        .join(','),
      legacyConverted,
      invalidInputsRejected: true,
    },
    assets: [],
  };
}
