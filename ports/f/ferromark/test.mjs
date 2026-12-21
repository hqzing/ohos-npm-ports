import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'ferromark';
const portPackage = '@ohos-npm-ports/ferromark';
const nativeBinary = 'ferromark.openharmony-arm64.node';

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const binaryPath = join(dirname(manifestPath), nativeBinary);
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'install'), false);
    assert.equal(pkg.publishConfig?.provenance, undefined);
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);

  for (const name of [
    'CodeCompiler',
    'Renderer',
    'availableCodePlugins',
    'compileJsx',
    'prepareDocument',
    'toHtml',
    'toHtmlBuffer',
    'toHtmlWithHighlighter',
    'transform',
    'transformWithHighlighter',
  ]) {
    assert.equal(typeof api[name], 'function', `missing CommonJS export ${name}`);
    assert.equal(typeof esm[name], 'function', `missing ESM export ${name}`);
  }

  assert.equal(api.toHtml('# Hello'), '<h1 id="hello">Hello</h1>\n');
  assert.equal(esm.toHtml('# Hello'), '<h1 id="hello">Hello</h1>\n');

  const loadedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
    file.replaceAll('\\', '/'),
  );
  assert.ok(
    loadedObjects.some((file) => /\/ferromark\.[^/]+\.node$/.test(file)),
    `the native ferromark addon was not loaded: ${loadedObjects.join(', ')}`,
  );
  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.ok(
      loadedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `the OpenHarmony binding was not loaded: ${loadedObjects.join(', ')}`,
    );
  }
  assert.equal(
    api.toHtml('**bold** and [link](https://example.com)\n'),
    '<p><strong>bold</strong> and <a href="https://example.com">link</a></p>\n',
  );
  assert.equal(
    api.toHtml('<script>alert(1)</script>'),
    '&lt;script&gt;alert(1)&lt;/script&gt;\n',
  );
  assert.equal(api.toHtml(Buffer.from('# Bytes\n')), '<h1 id="bytes">Bytes</h1>\n');
  assert.equal(
    api.toHtml('# Title\n\n| A | B |\n| - | - |\n| 1 | 2 |\n', { tables: true }),
    '<h1 id="title">Title</h1>\n<table>\n<thead>\n<tr>\n<th>A</th>\n<th>B</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>\n',
  );
  assert.equal(api.toHtmlBuffer('Grüße').toString('utf8'), '<p>Grüße</p>\n');
  assert.throws(() => api.toHtml('text', { notAnOption: true }), /unknown option/);

  const transformed = api.transform('# Alpha\n\n## Beta', { headingIds: true });
  assert.equal(transformed.html, '<h1 id="alpha">Alpha</h1>\n<h2 id="beta">Beta</h2>\n');
  assert.deepEqual(
    transformed.headings.map(({ level, id, text }) => ({ level, id, text })),
    [
      { level: 1, id: 'alpha', text: 'Alpha' },
      { level: 2, id: 'beta', text: 'Beta' },
    ],
  );

  const renderer = new api.Renderer({ tables: true });
  assert.match(renderer.toHtml('| A |\n| - |\n| 1 |\n'), /<table>/);
  assert.equal(renderer.toHtml('plain'), '<p>plain</p>\n');
  assert.equal(api.toHtmlWithHighlighter('```js\nx\n```', { codeToHtml: () => '<pre>ok</pre>' }, { theme: 'dark' }), '<pre>ok</pre>');

  const prepared = api.prepareDocument('[Guide](/guide) ![Logo](./logo.svg)');
  assert.deepEqual(
    prepared.collectReferences().map(({ kind, destination }) => ({ kind, destination })),
    [
      { kind: 'link', destination: '/guide' },
      { kind: 'image', destination: './logo.svg' },
    ],
  );
  assert.equal(prepared.extractText().text, 'Guide Logo');

  const jsx = api.compileJsx('# Title\n\n<Badge>Native</Badge>', { format: 'mdx' });
  assert.match(jsx.body, /<Badge>/);
  assert.deepEqual(jsx.components, ['Badge']);
  assert.deepEqual(jsx.headings.map(({ level, id, text }) => ({ level, id, text })), [
    { level: 1, id: 'title', text: 'Title' },
  ]);

  assert.deepEqual(api.availableCodePlugins(), []);
  const compiler = new api.CodeCompiler();
  assert.equal(compiler.toHtml('# Compiler'), '<h1 id="compiler">Compiler</h1>\n');

  return {
    result: {
      commonjsExports: true,
      esmExports: true,
      nativeLoaded: true,
      htmlRendering: true,
      bufferedRendering: true,
      tableOption: true,
      invalidOptionRejected: true,
      transformMetadata: true,
      rendererReuse: true,
      highlighterHook: true,
      documentReferences: true,
      textExtraction: true,
      jsxCompilation: true,
      codeCompiler: true,
    },
    assets: [],
  };
}
