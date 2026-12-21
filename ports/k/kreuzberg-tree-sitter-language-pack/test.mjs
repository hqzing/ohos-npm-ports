// @test-setup: true
// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: The upstream Windows binding imports node.dll, which is absent from the official Windows Node.js distribution, so the upstream baseline cannot load on win32.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "@kreuzberg/tree-sitter-language-pack";
const portPackage = "@ohos-npm-ports/kreuzberg-tree-sitter-language-pack";
const missingMuslPackages = [
  '@kreuzberg/tree-sitter-language-pack-linux-arm64-musl',
  '@kreuzberg/tree-sitter-language-pack-linux-x64-musl',
];

export function setup({ projectDir, mode }) {
  if (mode !== 'baseline') return;
  // Upstream 1.10.9 lists two musl optional packages that were never published
  // at that version, which makes npm ci reject the generated lockfile.
  const manifestPath = join(projectDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.overrides = {
    ...manifest.overrides,
    ...Object.fromEntries(missingMuslPackages.map((name) => [name, '0.0.0'])),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const entryPath = resolvePackage(upstream);
  const packageDir = dirname(entryPath);
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const bindingPath = join(packageDir, 'ts-pack-core-node.openharmony-arm64.node');
    assert.ok(existsSync(bindingPath), 'OpenHarmony native binding is missing from the port package');
    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
    const loader = readFileSync(entryPath, 'utf8');
    assert.ok(loader.includes('platform === "openharmony"'));
    assert.ok(loader.includes('./ts-pack-core-node.openharmony-arm64.node'));
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.getParser, 'function');
  assert.equal(typeof api.process, 'function');
  assert.equal(typeof api.detectLanguage, 'function');
  assert.equal(typeof api.hasLanguage, 'function');
  assert.equal(typeof api.availableLanguages, 'function');
  assert.equal(typeof api.getHighlightsQuery, 'function');

  assert.equal(api.detectLanguage('src/main.py'), 'python');
  assert.equal(api.detectLanguageFromExtension('RS'), 'rust');
  assert.equal(api.detectLanguageFromPath('lib/app.tsx'), 'tsx');
  assert.equal(api.detectLanguageFromContent('#!/usr/bin/env python3\npass\n'), 'python');
  assert.equal(api.detectLanguageFromContent('plain text'), null);
  assert.equal(api.hasLanguage('python'), true);
  assert.equal(api.hasLanguage('shell'), true);
  assert.equal(api.hasLanguage('definitely-not-a-language'), false);

  const pythonSource = 'def add(a, b):\n    return a + b\n';
  const pythonTree = api.getParser('python').parse(pythonSource);
  const pythonRoot = pythonTree.rootNode();
  assert.equal(pythonRoot.kind(), 'module');
  assert.equal(pythonRoot.hasError(), false);
  const pythonFunction = pythonRoot.namedChild(0);
  assert.equal(pythonFunction.kind(), 'function_definition');
  const functionName = pythonFunction.childByFieldName('name');
  assert.equal(functionName.kind(), 'identifier');
  assert.equal(pythonSource.slice(functionName.startByte(), functionName.endByte()), 'add');

  const javascriptSource = 'function greet(name) {\n  return `hi ${name}`;\n}\n';
  const javascriptTree = api.getParser('javascript').parse(javascriptSource);
  const javascriptRoot = javascriptTree.rootNode();
  assert.equal(javascriptRoot.kind(), 'program');
  assert.equal(javascriptRoot.hasError(), false);
  assert.equal(javascriptRoot.namedChild(0).kind(), 'function_declaration');

  const rustSource = 'fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n';
  const rustTree = api.getParser('rust').parse(rustSource);
  const rustRoot = rustTree.rootNode();
  assert.equal(rustRoot.kind(), 'source_file');
  assert.equal(rustRoot.hasError(), false);
  assert.ok(rustRoot.toSexp().includes('function_item'));

  const jsonSource = '{"answer": 42, "nested": [true, null]}';
  const jsonTree = api.getParser('json').parse(jsonSource);
  const jsonRoot = jsonTree.rootNode();
  assert.equal(jsonRoot.kind(), 'document');
  assert.equal(jsonRoot.hasError(), false);

  const processed = api.process(pythonSource, { language: 'python' });
  assert.equal(processed.language, 'python');
  assert.equal(processed.metrics.totalLines, 2);
  assert.equal(processed.metrics.errorCount, 0);
  assert.equal(processed.structure.length, 1);
  assert.equal(processed.structure[0].kind, 'Function');
  assert.equal(processed.structure[0].name, 'add');

  const highlights = api.getHighlightsQuery('python');
  assert.equal(typeof highlights, 'string');
  assert.ok(highlights.includes('@variable'));

  const languages = api.availableLanguages();
  for (const language of ['python', 'javascript', 'rust', 'json']) {
    assert.ok(languages.includes(language), `available languages must include ${language}`);
  }
  assert.equal(api.languageCount(), languages.length);

  return {
    result: {
      pythonRoot: pythonRoot.kind(),
      pythonFunction: functionName.kind(),
      javascriptRoot: javascriptRoot.kind(),
      rustRoot: rustRoot.kind(),
      jsonRoot: jsonRoot.kind(),
      processedName: processed.structure[0].name,
      processedLines: processed.metrics.totalLines,
      detectedLanguage: api.detectLanguage('src/main.py'),
      shellAlias: api.hasLanguage('shell'),
      highlightsQuery: highlights.includes('@variable'),
      coreLanguagesAvailable: ['python', 'javascript', 'rust', 'json'].every((language) => languages.includes(language)),
    },
    assets: [],
  };
}
