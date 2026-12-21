// @test-platforms: openharmony
// @test-platform-reason: Upstream 3.7.2 declares musl optional dependencies at an unpublished version, so the upstream baseline cannot complete npm ci on desktop.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const upstream = '@kreuzberg/html-to-markdown-node';
const portPackage = '@ohos-npm-ports/kreuzberg-html-to-markdown-node';

function verifyOpenHarmonyLoader(root) {
  const source = readFileSync(resolve(root, 'index.js'), 'utf8');
  const native = { convert() {} };
  let selected;
  const module = { exports: {} };
  runInNewContext(source, {
    process: { platform: 'openharmony', arch: 'arm64' },
    module,
    exports: module.exports,
    require(id) {
      if (id === './html-to-markdown-node.openharmony-arm64.node') {
        selected = id;
        return native;
      }
      throw new Error(`unexpected require: ${id}`);
    },
  });
  assert.equal(selected, './html-to-markdown-node.openharmony-arm64.node');
  assert.equal(module.exports, native);
}

export default async function test({ requirePackage, importPackage, projectDir, mode, version, revision }) {
  const packageJson = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(packageJson, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes('html-to-markdown-node.openharmony-arm64.node'));
    verifyOpenHarmonyLoader(dirname(packageJson));
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  const esmConvert = esm.convert ?? esm.default?.convert;
  assert.equal(typeof cjs.convert, 'function');
  assert.equal(typeof esmConvert, 'function');

  const document = [
    '<html><head>',
    '<title>Port Smoke</title>',
    '<meta name="description" content="Installed package check">',
    '</head><body>',
    '<h1>Heading</h1>',
    '<p>Hello <strong>OHOS</strong> and <a href="https://example.com/docs">docs</a>.</p>',
    '<ul><li>First</li><li>Second</li></ul>',
    '<pre><code class="language-rust">fn main() {}</code></pre>',
    '<table><thead><tr><th>Name</th><th>Score</th></tr></thead>',
    '<tbody><tr><td>Alice</td><td>100</td></tr></tbody></table>',
    '</body></html>',
  ].join('');

  const result = cjs.convert(document);
  assert.equal(typeof result, 'object');
  assert.match(result.content, /# Heading/);
  assert.match(result.content, /\*\*OHOS\*\*/);
  assert.match(result.content, /\[docs\]\(https:\/\/example\.com\/docs\)/);
  assert.match(result.content, /- First/);
  assert.match(result.content, /```rust\nfn main\(\) \{\}\n```/);
  assert.match(result.content, /\| Name/);
  assert.equal(result.metadata.document.title, 'Port Smoke');
  assert.equal(result.metadata.document.description, 'Installed package check');
  assert.ok(Array.isArray(result.warnings));

  const compact = cjs.convert(
    '<table><thead><tr><th>Name</th><th>Score</th></tr></thead><tbody><tr><td>Alice</td><td>100</td></tr></tbody></table>',
    { compactTables: true },
  );
  assert.match(compact.content, /\| --- \|/);
  assert.doesNotMatch(compact.content, /\| ----- \|/);

  const structured = esmConvert(
    '<h2>Section</h2><p>Text <em>emphasis</em></p><table><tr><th>A</th></tr><tr><td>B</td></tr></table>',
    { includeDocumentStructure: true },
  );
  assert.equal(structured.tables.length, 1);
  assert.equal(structured.tables[0].markdown.includes('| A'), true);
  assert.ok(structured.document);
  assert.ok(structured.document.nodes.length > 0);

  const plain = cjs.convert('<h1>Title</h1><p>Hello <strong>world</strong></p>', { outputFormat: 'Plain' });
  assert.equal(plain.content.includes('# Title'), false);
  assert.match(plain.content, /Title/);
  assert.match(plain.content, /Hello world/);

  const skipped = cjs.convert('<p>Keep</p><div class="ad">Drop</div>', { excludeSelectors: ['.ad'] });
  assert.match(skipped.content, /Keep/);
  assert.equal(skipped.content.includes('Drop'), false);

  const custom = cjs.convert('<p>Hello <strong>world</strong></p>', {
    visitor: {
      visitStrong(ctx, text) {
        return { Custom: `==${text}==` };
      },
    },
  });
  assert.match(custom.content, /==world==/);

  return {
    result: {
      name: pkg.name,
      metadata: {
        title: result.metadata.document.title,
        description: result.metadata.document.description,
      },
      tables: structured.tables.length,
      compact: true,
      plain: true,
      excluded: true,
      visitor: true,
    },
    assets: [],
  };
}
