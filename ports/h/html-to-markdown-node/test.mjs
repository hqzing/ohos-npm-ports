// @test-platforms: openharmony
// @test-platform-reason: The upstream native bindings expose an empty JsCodeBlockStyle object on Linux, macOS, and Windows, so the upstream baseline cannot exercise code-block options on desktop.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = 'html-to-markdown-node';
const portPackage = '@ohos-npm-ports/html-to-markdown-node';
const nativeBinary = 'html-to-markdown-node.openharmony-arm64.node';
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const svgBase64 = 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyIiBoZWlnaHQ9IjMiPjxyZWN0Lz48L3N2Zz4=';

const expectedFunctions = [
  'convert',
  'convertBuffer',
  'convertBufferJson',
  'convertBufferWithOptionsHandle',
  'convertInlineImagesBuffer',
  'convertInlineImagesBufferJson',
  'convertInlineImagesBufferWithOptionsHandle',
  'convertJson',
  'convertWithInlineImages',
  'convertWithInlineImagesHandle',
  'convertWithInlineImagesJson',
  'convertWithMetadata',
  'convertWithMetadataBuffer',
  'convertWithMetadataBufferJson',
  'convertWithMetadataBufferWithMetadataHandle',
  'convertWithMetadataBufferWithOptionsAndMetadataHandle',
  'convertWithMetadataBufferWithOptionsHandle',
  'convertWithMetadataHandle',
  'convertWithMetadataJson',
  'convertWithOptionsHandle',
  'convertWithVisitor',
  'createConversionOptionsHandle',
  'createConversionOptionsHandleJson',
  'createMetadataConfigHandle',
  'createMetadataConfigHandleJson',
  'startProfiling',
  'stopProfiling',
];

const metadataHtml = [
  '<html lang="en"><head>',
  '<title>Doc Title</title>',
  '<meta name="description" content="Desc">',
  '<meta name="keywords" content="a, b">',
  '<link rel="canonical" href="https://example.com/x">',
  '</head><body>',
  '<h1 id="h">Heading</h1>',
  '<p>Text <a href="https://example.com">link</a></p>',
  '<img src="x.png" alt="pic">',
  '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","name":"Test"}</script>',
  '</body></html>',
].join('');

const metadataConfig = {
  extract_document: true,
  extract_headers: true,
  extract_links: true,
  extract_images: true,
  extract_structured_data: true,
};

function assertPngResult(result, prefix) {
  assert.equal(result.inlineImages.length, 1);
  const [image] = result.inlineImages;
  assert.equal(image.format, 'png');
  assert.equal(image.source, 'img_data_uri');
  assert.equal(image.description, 'Pixel');
  assert.ok(Buffer.isBuffer(image.data));
  assert.equal(image.data.length, 68);
  assert.deepEqual([...image.data.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual(image.dimensions, [1, 1]);
  if (prefix) assert.ok(image.filename?.startsWith(prefix), `unexpected filename: ${image.filename}`);
  assert.deepEqual(result.warnings, []);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('*.node'), 'published manifest must retain the native binding glob');
    assert.equal(pkg.scripts?.prepublishOnly, undefined, 'prepublishOnly must not require the NAPI-RS CLI');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `${name} must remain pinned to upstream ${version}`);
    }
    const binaryPath = join(packageRoot, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'native addon must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const api = requirePackage(upstream);
  for (const name of expectedFunctions) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  for (const [name, values] of Object.entries({
    JsCodeBlockStyle: { Indented: 'Indented', Backticks: 'Backticks', Tildes: 'Tildes' },
    JsHeadingStyle: { Underlined: 'Underlined', Atx: 'Atx', AtxClosed: 'AtxClosed' },
    JsHighlightStyle: { DoubleEqual: 'DoubleEqual', Html: 'Html', Bold: 'Bold', None: 'None' },
    JsListIndentType: { Spaces: 'Spaces', Tabs: 'Tabs' },
    JsNewlineStyle: { Spaces: 'Spaces', Backslash: 'Backslash' },
    JsPreprocessingPreset: { Minimal: 'Minimal', Standard: 'Standard', Aggressive: 'Aggressive' },
    JsWhitespaceMode: { Normalized: 'Normalized', Strict: 'Strict' },
  })) {
    assert.deepEqual(api[name], values, `unexpected enum ${name}`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .map((file) => resolve(file))
      .filter((file) => file.endsWith('.node'));
    const expected = resolve(packageRoot, nativeBinary);
    assert.ok(loaded.includes(expected),
      `loader did not select the installed OpenHarmony binding: ${loaded.join(', ')}`);
  }

  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  assert.equal(typeof esmApi.convert, 'function');
  assert.equal(esmApi.convert('<h1>ESM</h1>'), '# ESM\n');

  // Basic and option-driven conversion behavior.
  assert.equal(api.convert(''), '');
  assert.equal(
    api.convert('<h1>Hello World</h1><p>This is <strong>fast</strong>!</p>'),
    '# Hello World\n\nThis is **fast**!\n',
  );
  assert.equal(
    api.convert('<h1>Test</h1><h2>Subtest</h2>', { headingStyle: 'Underlined' }),
    'Test\n====\n\nSubtest\n-------\n',
  );
  assert.equal(
    api.convert('<h1>Test</h1><h2>Subtest</h2>', { headingStyle: api.JsHeadingStyle.Atx }),
    '# Test\n\n## Subtest\n',
  );
  assert.equal(
    api.convert('<h1>Test</h1>', { headingStyle: api.JsHeadingStyle.AtxClosed }),
    '# Test #\n',
  );
  assert.equal(
    api.convert('<pre><code>let x = 1;</code></pre>', {
      codeBlockStyle: api.JsCodeBlockStyle.Backticks,
      codeLanguage: 'js',
    }),
    '```js\nlet x = 1;\n```\n',
  );
  assert.equal(api.convert('<mark>highlighted</mark>', { highlightStyle: 'DoubleEqual' }), '==highlighted==\n');
  assert.equal(
    api.convert('<mark>highlighted</mark>', { highlightStyle: api.JsHighlightStyle.Html }),
    '<mark>highlighted</mark>\n',
  );
  assert.equal(api.convert('<p>H<sub>2</sub>O</p>', { subSymbol: '~' }), 'H~2~O\n');
  assert.equal(api.convert('<p>E=mc<sup>2</sup></p>', { supSymbol: '^' }), 'E=mc^2^\n');
  assert.equal(api.convert('<p>Line 1<br>Line 2</p>', { newlineStyle: 'Backslash' }), 'Line 1\\\nLine 2\n');
  assert.equal(api.convert('<p>Line 1<br>Line 2</p>', { newlineStyle: 'Spaces' }), 'Line 1  \nLine 2\n');
  assert.equal(api.convert('<div><p>Block</p></div>', { convertAsInline: true }), 'Block\n');
  assert.equal(api.convert('text   with    extra     spaces'), 'text with extra spaces\n');
  assert.match(api.convert('<p>text * with * asterisks</p>', { escapeAsterisks: true }), /\\\*/);
  assert.match(api.convert('<ul><li>Item 1</li><li>Item 2</li></ul>', { bullets: '-' }), /-\s+Item 1/);
  assert.equal(
    api.convert(
      '<nav>menu</nav><main><h1>Keep</h1><form>field</form></main>',
      { preprocessing: { enabled: true, preset: 'Aggressive', removeNavigation: true, removeForms: true } },
    ),
    '# Keep\n',
  );
  const preserved = api.convert(
    '<h1>Report</h1><table><tr><th>Name</th><th>Value</th></tr><tr><td>Foo</td><td>Bar</td></tr></table>',
    { headingStyle: 'Atx', preserveTags: ['table'] },
  );
  assert.match(preserved, /^# Report/m);
  assert.ok(preserved.includes('<table>'));
  const stripped = api.convert('<p>Keep this</p><div>Content</div>', { stripTags: ['div'] });
  assert.ok(stripped.includes('Keep this'));

  // Buffer and JSON conversion paths.
  const bufferHtml = Buffer.from('<h1>Buffer</h1><p>Body</p>');
  assert.equal(api.convertBuffer(bufferHtml), api.convert('<h1>Buffer</h1><p>Body</p>'));
  assert.equal(api.convertBuffer(new Uint8Array(bufferHtml)), api.convert('<h1>Buffer</h1><p>Body</p>'));
  assert.throws(() => api.convertBuffer(Buffer.from([0xff, 0xfe, 0xfd])), /UTF-8/);
  assert.equal(api.convertJson('<h1>Json</h1>', JSON.stringify({ headingStyle: 'AtxClosed' })), '# Json #\n');
  assert.equal(
    api.convertBufferJson(Buffer.from('<h1>BufferJson</h1>'), JSON.stringify({ headingStyle: 'AtxClosed' })),
    '# BufferJson #\n',
  );
  assert.throws(() => api.convertJson('<p>x</p>', '{invalid'), Error);

  // Reusable options handles and metadata handles.
  const optionsHandle = api.createConversionOptionsHandle({ headingStyle: 'AtxClosed' });
  assert.equal(api.convertWithOptionsHandle('<h1>Reusable</h1>', optionsHandle), '# Reusable #\n');
  assert.equal(
    api.convertBufferWithOptionsHandle(Buffer.from('<h1>Buffered</h1>'), optionsHandle),
    '# Buffered #\n',
  );
  const jsonOptionsHandle = api.createConversionOptionsHandleJson(JSON.stringify({ headingStyle: 'Atx' }));
  assert.equal(api.convertWithOptionsHandle('<h1>JsonHandle</h1>', jsonOptionsHandle), '# JsonHandle\n');

  // Metadata extraction through object, JSON, buffer, and handle APIs.
  const metadata = api.convertWithMetadata(metadataHtml, undefined, metadataConfig);
  assert.ok(metadata.markdown.includes('# Heading'));
  assert.equal(metadata.metadata.document.title, 'Doc Title');
  assert.equal(metadata.metadata.document.description, 'Desc');
  assert.deepEqual(metadata.metadata.document.keywords, ['a', 'b']);
  assert.equal(metadata.metadata.document.canonical_url, 'https://example.com/x');
  assert.equal(metadata.metadata.document.language, 'en');
  assert.deepEqual(metadata.metadata.headers, [
    { level: 1, text: 'Heading', depth: 2, html_offset: 0, id: 'h' },
  ]);
  assert.equal(metadata.metadata.links[0].href, 'https://example.com');
  assert.equal(metadata.metadata.links[0].text, 'link');
  assert.equal(metadata.metadata.links[0].link_type, 'external');
  assert.equal(metadata.metadata.images[0].src, 'x.png');
  assert.equal(metadata.metadata.images[0].alt, 'pic');
  assert.equal(metadata.metadata.images[0].image_type, 'relative');
  assert.equal(metadata.metadata.structuredData.length, 1);
  assert.equal(metadata.metadata.structuredData[0].data_type, 'json_ld');
  assert.equal(metadata.metadata.structuredData[0].schema_type, 'Article');
  assert.ok(metadata.metadata.structuredData[0].raw_json.includes('"Article"'));

  const metadataJson = api.convertWithMetadataJson(metadataHtml, JSON.stringify({ headingStyle: 'Atx' }), JSON.stringify(metadataConfig));
  assert.equal(metadataJson.metadata.document.title, 'Doc Title');
  assert.equal(metadataJson.metadata.headers[0].text, 'Heading');
  const metadataBuffer = api.convertWithMetadataBuffer(Buffer.from(metadataHtml), undefined, metadataConfig);
  assert.equal(metadataBuffer.metadata.document.title, 'Doc Title');
  const metadataBufferJson = api.convertWithMetadataBufferJson(
    Buffer.from(metadataHtml),
    undefined,
    JSON.stringify(metadataConfig),
  );
  assert.equal(metadataBufferJson.metadata.links[0].text, 'link');

  const metadataHandle = api.createMetadataConfigHandle(metadataConfig);
  const metadataHandleJson = api.createMetadataConfigHandleJson(JSON.stringify(metadataConfig));
  const optionsAtx = api.createConversionOptionsHandle({ headingStyle: 'Atx' });
  assert.equal(
    api.convertWithMetadataHandle(metadataHtml, optionsAtx, metadataConfig).metadata.document.title,
    'Doc Title',
  );
  assert.equal(
    api.convertWithMetadataBufferWithOptionsHandle(Buffer.from(metadataHtml), optionsAtx, metadataConfig)
      .metadata.headers[0].text,
    'Heading',
  );
  assert.equal(
    api.convertWithMetadataBufferWithMetadataHandle(Buffer.from(metadataHtml), metadataHandle)
      .metadata.document.title,
    'Doc Title',
  );
  assert.equal(
    api.convertWithMetadataBufferWithOptionsAndMetadataHandle(
      Buffer.from(metadataHtml),
      optionsAtx,
      metadataHandleJson,
    ).metadata.structuredData[0].schema_type,
    'Article',
  );

  // Inline image extraction through string, buffer, JSON, and handle APIs.
  const pngHtml = `<p>Image <img src="data:image/png;base64,${pngBase64}" alt="Pixel"></p>`;
  const pngConfig = {
    maxDecodedSizeBytes: 1024n,
    filenamePrefix: 'img_',
    inferDimensions: true,
  };
  const extraction = api.convertWithInlineImages(pngHtml, undefined, pngConfig);
  assert.ok(extraction.markdown.includes('Image'));
  assert.ok(extraction.markdown.includes('data:image/png;base64,'));
  assertPngResult(extraction, 'img_');
  assertPngResult(
    api.convertWithInlineImagesHandle(pngHtml, api.createConversionOptionsHandle(), pngConfig),
    'img_',
  );
  assertPngResult(
    api.convertInlineImagesBuffer(Buffer.from(pngHtml), undefined, {
      maxDecodedSizeBytes: 2048n,
      inferDimensions: true,
    }),
  );
  assertPngResult(
    api.convertInlineImagesBufferWithOptionsHandle(
      Buffer.from(pngHtml),
      api.createConversionOptionsHandle(),
      pngConfig,
    ),
    'img_',
  );
  assertPngResult(
    api.convertWithInlineImagesJson(pngHtml, null, JSON.stringify({ filenamePrefix: 'json_', inferDimensions: true })),
    'json_',
  );

  const svgExtraction = api.convertInlineImagesBufferJson(
    Buffer.from('<svg><rect width="10" height="10"/></svg>'),
    null,
    JSON.stringify({ captureSvg: true }),
  );
  assert.equal(svgExtraction.inlineImages.length, 1);
  assert.equal(svgExtraction.inlineImages[0].format, 'svg');
  assert.equal(svgExtraction.inlineImages[0].source, 'svg_element');
  const svgBufferExtraction = api.convertInlineImagesBufferJson(
    Buffer.from(`<p><img src="data:image/svg+xml;base64,${svgBase64}"></p>`),
    null,
    JSON.stringify({ captureSvg: true }),
  );
  assert.equal(svgBufferExtraction.inlineImages[0].format, 'svg');
  assert.equal(svgBufferExtraction.inlineImages[0].source, 'img_data_uri');
  assert.equal(api.convertWithInlineImages('<svg><rect/></svg>', undefined, { captureSvg: false }).inlineImages.length, 0);

  const invalid = api.convertWithInlineImages('<img src="data:image/png;base64,invalid!!!" alt="Broken">');
  assert.equal(invalid.inlineImages.length, 0);
  assert.ok(invalid.warnings.length > 0);
  assert.ok(invalid.markdown.includes('Broken'));
  const oversized = api.convertWithInlineImages(pngHtml, undefined, { maxDecodedSizeBytes: 1n });
  assert.ok(oversized.inlineImages.length === 0 || oversized.warnings.length > 0);

  // Async visitor entry point remains wired through the native binding.
  const visitorResult = await api.convertWithVisitor(
    '<p>Hello <a href="https://example.com">Click</a></p>',
    undefined,
    { visitLink: async () => ({ type: 'continue' }) },
  );
  assert.equal(visitorResult, 'Hello [Click](https://example.com)\n');

  return {
    result: {
      conversions: true,
      options: true,
      buffers: true,
      handles: true,
      metadata: true,
      inlineImages: true,
      visitor: true,
      errors: true,
      esm: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
