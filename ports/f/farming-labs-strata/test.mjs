// @test-setup: true
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@farming-labs/strata';
const portPackage = '@ohos-npm-ports/farming-labs-strata';
const nativeBinary = 'strata.openharmony-arm64.node';
const reactVersion = '19.2.4';
const expectedOptional = [
  '@farming-labs/strata-darwin-arm64',
  '@farming-labs/strata-darwin-x64',
  '@farming-labs/strata-win32-x64-msvc',
  '@farming-labs/strata-win32-arm64-msvc',
  '@farming-labs/strata-linux-x64-gnu',
  '@farming-labs/strata-linux-arm64-gnu',
  '@farming-labs/strata-linux-x64-musl',
  '@farming-labs/strata-linux-arm64-musl',
];

export function setup({ projectDir }) {
  const manifestPath = join(projectDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dependencies = { ...manifest.dependencies, react: reactVersion };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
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
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.scripts?.prepublishOnly, undefined, 'prepublishOnly script must be removed');
    assert.equal(pkg.publishConfig?.provenance, undefined, 'publishConfig.provenance must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, expectedOptional.length);
    for (const name of expectedOptional) {
      assert.equal(optional[name], version, `optionalDependencies["${name}"] must be ${version}`);
    }
    const binaryPath = join(packageDir, nativeBinary);
    assert.equal(existsSync(binaryPath), true, 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    assert.ok(
      readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
      'OpenHarmony binding is missing its N-API entry point',
    );
  }

  const bindingSource = readFileSync(join(packageDir, 'binding.js'), 'utf8');
  assert.ok(bindingSource.includes("process.platform === 'openharmony'"), 'binding.js must handle OpenHarmony');
  assert.ok(
    bindingSource.includes(`require('./${nativeBinary}')`),
    'binding.js must probe the packaged OpenHarmony binding',
  );

  const api = requirePackage(upstream);
  for (const name of ['render', 'renderJson', 'isRenderedFragment']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  const binding = createRequire(manifestPath)('./binding.js');
  assert.equal(typeof binding.renderJson, 'function');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const expected = realpathSync(join(packageDir, nativeBinary));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const article = {
    type: 'document',
    children: [
      {
        type: 'element',
        tag: 'article',
        attributes: { class: 'prose', id: 'intro' },
        children: [
          {
            type: 'element',
            tag: 'h1',
            children: [{ type: 'text', value: 'Strata' }],
          },
          {
            type: 'element',
            tag: 'p',
            children: [{ type: 'text', value: 'Rust < Flight & HTML' }],
          },
        ],
      },
    ],
  };
  const rendered = api.render(article);
  assert.equal(
    rendered.html,
    '<article class="prose" id="intro"><h1>Strata</h1><p>Rust &lt; Flight &amp; HTML</p></article>',
  );
  assert.equal(rendered.bytes, Buffer.byteLength(rendered.html));
  assert.equal(rendered.nodeCount, 5);
  assert.equal(rendered.hash, 'eb2e49f6fb88c4b66f559ca1d27204c180ad4a51b525a250bb4358bd5f0355ea');
  assert.equal(api.isRenderedFragment(rendered), true);
  assert.equal(Object.isFrozen(rendered), true);

  const encoded = JSON.stringify(article);
  const first = api.renderJson(encoded);
  const second = api.renderJson(encoded);
  assert.deepEqual(first, second);
  assert.deepEqual(first, rendered);
  assert.equal(api.renderJson(encoded, JSON.stringify({ maxNodes: 5 })).hash, rendered.hash);

  const orderedA = api.render({
    type: 'document',
    children: [
      { type: 'element', tag: 'div', attributes: { id: 'x', class: 'y', 'data-a': '1' } },
    ],
  });
  const orderedB = api.render({
    type: 'document',
    children: [
      { type: 'element', tag: 'div', attributes: { 'data-a': '1', class: 'y', id: 'x' } },
    ],
  });
  assert.equal(orderedA.html, '<div class="y" data-a="1" id="x"></div>');
  assert.equal(orderedA.html, orderedB.html);
  assert.equal(orderedA.hash, orderedB.hash);

  const rich = api.render({
    type: 'document',
    children: [
      {
        type: 'element',
        tag: 'section',
        attributes: { class: 'card', 'data-kind': 'demo' },
        children: [
          {
            type: 'element',
            tag: 'h2',
            children: [{ type: 'text', value: 'OpenHarmony & Rust' }],
          },
          {
            type: 'element',
            tag: 'p',
            children: [{ type: 'text', value: '"quoted" <safe>' }],
          },
          {
            type: 'element',
            tag: 'a',
            attributes: {
              href: 'https://example.com/a?b=1&c=2',
              target: '_blank',
              rel: 'nofollow',
            },
            children: [{ type: 'text', value: 'link' }],
          },
          {
            type: 'element',
            tag: 'img',
            attributes: { src: '/img.png', alt: 'a"b' },
          },
          { type: 'element', tag: 'br' },
          {
            type: 'element',
            tag: 'ul',
            children: [
              { type: 'element', tag: 'li', children: [{ type: 'text', value: 'one' }] },
              { type: 'element', tag: 'li', children: [{ type: 'text', value: 'two' }] },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(
    rich.html,
    '<section class="card" data-kind="demo"><h2>OpenHarmony &amp; Rust</h2><p>"quoted" &lt;safe&gt;</p><a href="https://example.com/a?b=1&amp;c=2" rel="nofollow noopener noreferrer" target="_blank">link</a><img alt="a&quot;b" src="/img.png"><br><ul><li>one</li><li>two</li></ul></section>',
  );
  assert.equal(rich.hash, '7956ba947ccaa8569376313c8e33a12f25dc7cc30863ad251d8f7ad0c68620cd');
  assert.equal(rich.nodeCount, 14);
  assert.equal(rich.bytes, 283);

  const empty = api.render({ type: 'document', children: [] });
  assert.equal(empty.html, '');
  assert.equal(empty.nodeCount, 0);
  assert.equal(empty.bytes, 0);
  assert.equal(empty.hash, 'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262');

  assert.throws(() => api.render(null), /Strata render\(\) expects a document object/);
  assert.throws(() => api.render([]), /Strata render\(\) expects a document object/);
  assert.throws(() => api.render('document'), /Strata render\(\) expects a document object/);
  assert.throws(() => api.renderJson(article), /Strata renderJson\(\) expects a JSON string/);
  assert.throws(() => api.renderJson(encoded, {}), /Strata renderJson\(\) options must be a JSON string/);
  assert.throws(() => api.renderJson('{'), /invalid document/);
  assert.throws(() => api.renderJson(encoded, '{'), /invalid render options/);
  assert.throws(() => api.render({ type: 'fragment' }), /invalid document/);
  assert.throws(
    () => api.render({ type: 'document', children: [{ type: 'element', tag: 'script' }] }),
    /unsupported element <script>/,
  );
  assert.throws(
    () =>
      api.render({
        type: 'document',
        children: [
          {
            type: 'element',
            tag: 'div',
            attributes: { onclick: 'alert(1)' },
          },
        ],
      }),
    /attribute "onclick" is not allowed on <div>/,
  );
  assert.throws(
    () =>
      api.render({
        type: 'document',
        children: [
          { type: 'element', tag: 'p', attributes: { style: 'color:red' } },
        ],
      }),
    /attribute "style" is not allowed on <p>/,
  );
  assert.throws(
    () =>
      api.render({
        type: 'document',
        children: [
          {
            type: 'element',
            tag: 'a',
            attributes: { href: 'javascript:alert(1)' },
          },
        ],
      }),
    /unsafe URL in "href" on <a>/,
  );
  assert.throws(
    () =>
      api.render({
        type: 'document',
        children: [
          {
            type: 'element',
            tag: 'a',
            attributes: { target: 'popup', href: 'https://example.com' },
          },
        ],
      }),
    /invalid value for "target" on <a>/,
  );
  assert.throws(
    () =>
      api.render({
        type: 'document',
        children: [
          { type: 'element', tag: 'div', attributes: { title: 'bad\u0001value' } },
        ],
      }),
    /control characters are not allowed in attribute "title"/,
  );
  assert.throws(
    () =>
      api.render({
        type: 'document',
        children: [
          {
            type: 'element',
            tag: 'br',
            children: [{ type: 'text', value: 'not allowed' }],
          },
        ],
      }),
    /void element <br> cannot have children/,
  );
  assert.throws(
    () => api.render(article, { maxNodes: 2 }),
    /maximum node count of 2 exceeded/,
  );
  assert.throws(
    () =>
      api.render({
        type: 'document',
        children: [
          {
            type: 'element',
            tag: 'div',
            children: [{ type: 'text', value: 'too deep' }],
          },
        ],
      }, { maxDepth: 1 }),
    /maximum render depth of 1 exceeded/,
  );
  assert.throws(
    () =>
      api.render(
        { type: 'document', children: [{ type: 'text', value: '&&' }] },
        { maxOutputBytes: 4 },
      ),
    /maximum output size of 4 bytes exceeded/,
  );
  assert.throws(
    () => api.render(article, { unknown: true }),
    /invalid render options/,
  );

  assert.equal(api.isRenderedFragment(null), false);
  assert.equal(api.isRenderedFragment({ ...rendered }), false);
  assert.equal(api.isRenderedFragment(JSON.parse(JSON.stringify(rendered))), false);

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.render, 'function');
  assert.equal(typeof esm.renderJson, 'function');
  assert.equal(esm.renderJson(encoded).hash, rendered.hash);

  const React = requirePackage('react');
  const { StaticFragment } = requirePackage(`${upstream}/react-server`);
  const element = StaticFragment({
    as: 'article',
    content: rendered,
    className: 'article-shell',
    'data-extra': 'verified',
  });
  assert.equal(typeof StaticFragment, 'function');
  assert.equal(React.isValidElement(element), true);
  assert.equal(element.type, 'article');
  assert.equal(element.props.className, 'article-shell');
  assert.equal(element.props['data-strata'], rendered.hash);
  assert.deepEqual(element.props.dangerouslySetInnerHTML, { __html: rendered.html });
  assert.equal(element.props['data-extra'], 'verified');
  assert.equal(StaticFragment({ content: rendered }).type, 'div');
  assert.throws(
    () => StaticFragment({ as: 'script', content: rendered }),
    /does not support a <script> boundary/,
  );
  assert.throws(
    () =>
      StaticFragment({
        content: {
          html: rendered.html,
          hash: rendered.hash,
          nodeCount: rendered.nodeCount,
          bytes: rendered.bytes,
        },
      }),
    /must be produced by Strata render/,
  );
  assert.throws(
    () => StaticFragment({ content: rendered, children: 'owned' }),
    /owns its children and dangerouslySetInnerHTML/,
  );
  assert.throws(
    () =>
      StaticFragment({
        content: rendered,
        dangerouslySetInnerHTML: { __html: 'owned' },
      }),
    /owns its children and dangerouslySetInnerHTML/,
  );

  return {
    result: {
      html: rendered.html,
      hash: rendered.hash,
      nodeCount: rendered.nodeCount,
      bytes: rendered.bytes,
      richHash: rich.hash,
      richNodes: rich.nodeCount,
      emptyHash: empty.hash,
      deterministic: true,
      attributeOrdering: true,
      esm: true,
      security: {
        scriptRejected: true,
        eventHandlerRejected: true,
        styleRejected: true,
        unsafeUrlRejected: true,
        limitsEnforced: true,
      },
      reactBoundary: true,
    },
    assets: [],
  };
}
