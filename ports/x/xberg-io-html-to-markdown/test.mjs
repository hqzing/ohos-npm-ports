import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@xberg-io/html-to-markdown';
const portPackage = '@ohos-npm-ports/xberg-io-html-to-markdown';
const slotPackage = '@ohos-npm-ports/xberg-io-html-to-markdown-openharmony-arm64';
const nativeBinary = 'html-to-markdown-node.openharmony-arm64.node';

export default async function test({ requirePackage, importPackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = join(dirname(resolvePackage(upstream)), 'package.json');
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], `${version}-${revision}`);
    for (const [name, range] of Object.entries(pkg.optionalDependencies)) {
      if (name.startsWith('@xberg-io/html-to-markdown-')) assert.equal(range, version, name);
    }
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(join(root, 'index.mjs'));
  assert.equal(typeof (await importPackage(upstream)).convert, 'function');
  for (const api of [cjs, esm]) {
    assert.equal(typeof api.convert, 'function');
    assert.equal(typeof api.convertWithAccessibleNames, 'function');
    assert.equal(typeof api.conversionOptionsDefault, 'function');
    assert.equal(typeof api.preprocessingOptionsDefault, 'function');
  }
  assert.equal(esm.default, cjs);

  const html = [
    '<html><head>',
    '<title>OpenHarmony HTML to Markdown</title>',
    '<meta name="description" content="Native converter smoke test">',
    '</head><body>',
    '<h1>Hello OpenHarmony</h1>',
    '<p>Parse <strong>bold</strong> and <em>italic</em> with <a href="https://example.com/docs">a link</a>.</p>',
    '<ul><li>first</li><li>second</li></ul>',
    '<pre><code class="language-rust">fn main() {}</code></pre>',
    '<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>alpha</td><td>1</td></tr></tbody></table>',
    '</body></html>',
  ].join('');

  const converted = cjs.convert(html);
  for (const expected of [
    '# Hello OpenHarmony',
    'Parse **bold** and *italic* with [a link](https://example.com/docs).',
    '- first\n- second',
    '```rust\nfn main() {}\n```',
    '| Name  | Value |',
    '| alpha | 1     |',
  ]) {
    assert.ok(converted.content.includes(expected), `missing converted content: ${expected}`);
  }
  assert.deepEqual(converted.warnings, []);
  assert.equal(converted.metadata.document.title, 'OpenHarmony HTML to Markdown');
  assert.equal(converted.metadata.document.description, 'Native converter smoke test');
  assert.deepEqual(converted.metadata.headers.map((header) => [header.level, header.text]), [[1, 'Hello OpenHarmony']]);
  assert.deepEqual(converted.metadata.links.map((link) => [link.href, link.text, link.linkType]), [
    ['https://example.com/docs', 'a link', 'external'],
  ]);

  const underlined = cjs.convert('<h2>Setext</h2><p>Paragraph</p>', { headingStyle: cjs.HeadingStyle.Underlined });
  assert.equal(underlined.content, 'Setext\n------\n\nParagraph\n');
  const plain = cjs.convert('<h1>Title</h1><p>Body <strong>bold</strong></p>', { outputFormat: cjs.OutputFormat.Plain });
  assert.equal(plain.content, 'Title\n\nBody bold\n');
  const compact = esm.convert('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>', { compactTables: true });
  assert.equal(compact.content, '| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  const structured = cjs.convert('<h1>Tree</h1><p>Node</p>', { includeDocumentStructure: true });
  assert.equal(structured.document.sourceFormat, 'html');
  assert.deepEqual(structured.document.nodes.map((node) => node.content.node_type), ['group', 'heading', 'paragraph']);
  const accessible = cjs.convertWithAccessibleNames('<p>Accessible <strong>name</strong></p>', false);
  assert.equal(accessible.content, 'Accessible **name**\n');
  assert.equal(cjs.conversionOptionsDefault().headingStyle, 'Atx');
  assert.equal(cjs.preprocessingOptionsDefault().preset, 'Standard');
  assert.throws(() => cjs.convert(null), /Failed to convert/);

  let nativeLoaded = false;
  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    const slotRoot = dirname(resolvePackage(slotPackage));
    const slotManifestPath = join(slotRoot, 'package.json');
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, `${version}-${revision}`);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    const binaryPath = join(dirname(slotManifestPath), nativeBinary);
    assert.ok(statSync(binaryPath).size > 0);
    assert.equal(readFileSync(binaryPath).subarray(0, 4).toString('hex'), '7f454c46');
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loadedBindings.includes(binaryPath), `OpenHarmony loader did not load ${binaryPath}: ${loadedBindings.join(', ')}`);
    const slot = requirePackage(slotPackage);
    assert.equal(slot.convert('<h1>slot</h1>').content, '# slot\n');
    nativeLoaded = true;
  }

  return {
    result: {
      heading: 'Hello OpenHarmony',
      metadataTitle: converted.metadata.document.title,
      metadataDescription: converted.metadata.document.description,
      headingStyle: 'Underlined',
      outputFormat: 'Plain',
      compactTable: true,
      documentNodes: structured.document.nodes.map((node) => node.content.node_type),
      accessibleNames: true,
      nativeSlotLoaded: nativeLoaded,
    },
    assets: [],
  };
}
