// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream publishes native targets only for Darwin and Linux glibc, and this port adds OpenHarmony arm64; win32 has no binding.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@jongleberry/vurst-markdown';
const portPackage = '@ohos-npm-ports/jongleberry-vurst-markdown';
const nativeBinary = 'vurst-markdown.openharmony-arm64.node';
const exportedFunctions = [
  'chunk',
  'extractMarkdownHashtags',
  'extractMarkdownUrls',
  'renderMarkdownToHtml',
  'renderMarkdownToHtmlBatch',
];
const upstreamPlatforms = ['darwin-arm64', 'darwin-x64', 'linux-arm64-gnu', 'linux-x64-gnu'];

function verifyElf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.ok(pkg.files.includes('index.js'));
  assert.ok(pkg.files.includes('streaming-buffer.js'));
  for (const platform of upstreamPlatforms) {
    assert.equal(
      pkg.optionalDependencies?.[`@jongleberry/vurst-markdown-${platform}`],
      version,
      `upstream optional dependency for ${platform} must remain pinned to ${version}`,
    );
  }

  const packageRoot = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.notEqual(pkg.publishConfig?.provenance, true, 'npm provenance must be disabled for local publishing');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    verifyElf(binaryPath);
  }

  const api = requirePackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), exportedFunctions);
  for (const name of exportedFunctions) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
    assert.match(Function.prototype.toString.call(api[name]), /\[native code\]/, `${name} must load from the native addon`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const chunks = await api.chunk(
    Buffer.from('# Title\n\nIntro paragraph.\n\n## Section A\n\nContent for A.\n\n## Section B\n\nContent for B.'),
  );
  assert.ok(chunks.length >= 1, 'expected at least one chunk');
  for (const chunk of chunks) {
    assert.equal(typeof chunk.text, 'string');
    assert.equal(typeof chunk.breadcrumb, 'string');
    assert.equal(typeof chunk.length, 'number');
  }
  const titled = await api.chunk(Buffer.from('# Heading\n\nBody text for a titled document.'), {
    minLength: 1,
    maxLength: 1000,
    phase: 0,
    title: 'Doc',
  });
  assert.ok(titled.length >= 1);
  assert.equal(titled[0].headers[0], 'Heading');
  await assert.rejects(api.chunk(Buffer.alloc(10 * 1024 * 1024 + 1, 0x20)), /Input too large/);

  const html = (await api.renderMarkdownToHtml(Buffer.from('# Hello\n\nWorld'))).toString('utf8');
  assert.match(html, /<h1>Hello<\/h1>/);
  assert.match(html, /<p>World<\/p>/);
  const proxied = (
    await api.renderMarkdownToHtml(Buffer.from('![alt](https://example.com/a.png)'))
  ).toString('utf8');
  assert.match(proxied, /\/proxy\//);
  const signed = (
    await api.renderMarkdownToHtml(Buffer.from('![alt](https://example.com/a.png)'), {
      imageProxySigningKeys: ['deadbeef'.repeat(8)],
    })
  ).toString('utf8');
  assert.match(signed, /\?sig=[0-9a-f]{64}/);
  const rawHtml = (
    await api.renderMarkdownToHtml(Buffer.from('<div>raw</div>'), { allowHtml: true })
  ).toString('utf8');
  assert.match(rawHtml, /<div>raw<\/div>/);
  const escapedHtml = (
    await api.renderMarkdownToHtml(Buffer.from('<div>raw</div>'))
  ).toString('utf8');
  assert.doesNotMatch(escapedHtml, /<div>raw<\/div>/);

  const batch = await api.renderMarkdownToHtmlBatch([Buffer.from('**bold**'), Buffer.from('*italic*')]);
  assert.equal(batch.length, 2);
  assert.match(batch[0].toString('utf8'), /<strong>bold<\/strong>/);
  assert.match(batch[1].toString('utf8'), /<em>italic<\/em>/);
  await assert.rejects(api.renderMarkdownToHtml(Buffer.alloc(10 * 1024 * 1024 + 1, 0x20)), /Input too large/);
  await assert.rejects(api.renderMarkdownToHtmlBatch([Buffer.alloc(10 * 1024 * 1024 + 1, 0x20)]), /Input too large/);

  const urls = await api.extractMarkdownUrls(
    Buffer.from('[site](https://example.com) ![img](https://example.com/a.png)'),
  );
  assert.deepEqual(urls.linkUrls, ['https://example.com']);
  assert.deepEqual(urls.imageUrls, ['https://example.com/a.png']);
  await assert.rejects(api.extractMarkdownUrls(Buffer.alloc(10 * 1024 * 1024 + 1, 0x20)), /Input too large/);

  const hashtags = await api.extractMarkdownHashtags(
    Buffer.from('[#Credit.Cards_](https://example.org/#fragment) &num;Two #Two ![#alt](image.png)'),
  );
  assert.deepEqual(hashtags, ['#Credit.Cards', '#Two', '#Two']);
  const visibleHashtags = await api.extractMarkdownHashtags(
    Buffer.from('\\#escaped `#code` /wiki/Foo_(bar)#History #yes'),
  );
  assert.deepEqual(visibleHashtags, ['#yes']);
  await assert.rejects(api.extractMarkdownHashtags(Buffer.from([0xff])), /Invalid UTF-8/);
  await assert.rejects(api.extractMarkdownHashtags(Buffer.alloc(10 * 1024 * 1024 + 1, 0x20)), /Input too large/);

  const { createMarkdownStreamBuffer } = requirePackage(`${upstream}/streaming-buffer`);
  const stream = createMarkdownStreamBuffer();
  assert.deepEqual(stream.push('Hello world'), ['Hello world']);
  assert.deepEqual(stream.push('Some text [link'), ['Some text ']);
  assert.deepEqual(stream.push(' text'), []);
  assert.deepEqual(stream.push('](url)'), ['[link text](url)']);
  assert.deepEqual(stream.push('[x](url "a)b'), []);
  assert.deepEqual(stream.push('")'), ['[x](url "a)b")']);
  assert.deepEqual(stream.push('<div'), []);
  assert.equal(stream.flush(), '<div');
  assert.throws(() => createMarkdownStreamBuffer({ maxHoldMs: -1 }), RangeError);

  return {
    result: {
      native: true,
      chunk: true,
      markdown: true,
      proxy: true,
      signedProxy: true,
      batch: true,
      urls: true,
      hashtags: true,
      streamingBuffer: true,
      errors: true,
    },
    assets: [],
  };
}
