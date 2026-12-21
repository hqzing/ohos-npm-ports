import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@mintplex-labs/mdpdf';
const portPackage = '@ohos-npm-ports/mintplex-labs-mdpdf';
const nativeBinary = 'mdpdf.linux-arm64-ohos.node';

const isPdf = (value) =>
  Buffer.isBuffer(value) &&
  value.length > 1000 &&
  value.subarray(0, 5).toString('latin1') === '%PDF-' &&
  value.subarray(-1024).toString('latin1').includes('%%EOF');

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
}) {
  const packageRoot = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary));
    assert.equal('packageManager' in pkg, false, 'packageManager pin must be removed');
    assert.equal(pkg.publishConfig?.registry, undefined, 'upstream publish registry must be removed');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 7);
    for (const platform of [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64-gnu',
      'linux-x64-gnu',
      'linux-x64-musl',
      'win32-arm64-msvc',
      'win32-x64-msvc',
    ]) {
      assert.equal(optional[`@mintplex-labs/mdpdf-${platform}`], version);
    }
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const mdpdf = requirePackage(upstream);
  assert.equal(typeof mdpdf.markdownToPdf, 'function');
  assert.equal(typeof mdpdf.markdownToTypstCode, 'function');
  assert.ok(resolvePackage(upstream).endsWith(join('index.js')));

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.includes(join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const basicMarkdown = '# OpenHarmony PDF\n\nA **bold** paragraph with *emphasis*, ~~strike~~, `code`, and a [link](https://example.com).\n';
  const typst = await mdpdf.markdownToTypstCode(basicMarkdown);
  assert.equal(typeof typst, 'string');
  assert.match(typst, /#set page\("us-letter", margin: \(top: 1in, right: 1in, bottom: 1in, left: 1in\)\)/);
  assert.match(typst, /#set text\(font: "Libertinus Serif"\)/);
  assert.match(typst, /#set text\(size: 13pt\)/);
  assert.match(typst, /= OpenHarmony PDF <openharmony-pdf>/);
  assert.match(typst, /#strong\[bold\]/);
  assert.match(typst, /#emph\[emphasis\]/);
  assert.match(typst, /#strike\[strike\]/);
  assert.ok(typst.includes('``` code```'));
  assert.match(typst, /#link\("https:\/\/example\.com"\)\[link\];/);

  const richMarkdown = [
    '# Rich document',
    '',
    'Unicode: café, naïve, Ω, ∑, 中文, 한국어, 😀',
    '',
    '## Lists and blocks',
    '',
    '- first',
    '- second',
    '  - nested',
    '',
    '1. one',
    '2. two',
    '',
    '- [x] done',
    '- [ ] open',
    '',
    '> Quoted note with **formatting**.',
    '',
    '| Name | Value |',
    '| :--- | ---: |',
    '| OpenHarmony | 1 |',
    '| PDF | 2 |',
    '',
    'Inline math: $x^2 + y^2 = z^2$',
    '',
    '$$',
    'a^2 + b^2 = c^2',
    '$$',
    '',
    '```js',
    'const answer = 42;',
    'console.log(answer);',
    '```',
    '',
    '<div><strong>HTML block</strong> content</div>',
    '',
  ].join('\n');
  const richTypst = await mdpdf.markdownToTypstCode(richMarkdown);
  assert.match(richTypst, /= Rich document <rich-document>/);
  assert.match(richTypst, /== Lists and blocks <lists-and-blocks>/);
  assert.match(richTypst, /#strong\[formatting\]/);
  assert.match(richTypst, /set table\(align:/);
  assert.match(richTypst, /columns: 2,/);
  assert.match(richTypst, /```js/);
  assert.match(richTypst, /```math/);
  assert.ok(richTypst.includes('x^2 + y^2 = z^2'));
  assert.ok(richTypst.includes('a^2 + b^2 = c^2'));
  assert.ok(richTypst.includes('OpenHarmony'));
  assert.ok(richTypst.includes('中文'));
  assert.ok(richTypst.includes('☑'));
  assert.ok(richTypst.includes('⬜'));
  assert.ok(richTypst.includes('#strong[HTML block]'));

  const pdf = await mdpdf.markdownToPdf(basicMarkdown);
  assert.ok(isPdf(pdf), 'markdownToPdf did not return a valid PDF buffer');
  assert.ok(pdf.length > 5000, 'markdownToPdf returned an unexpectedly small PDF');

  const richPdf = await mdpdf.markdownToPdf(richMarkdown);
  assert.ok(isPdf(richPdf), 'rich markdown did not produce a valid PDF');

  const emptyPdf = await mdpdf.markdownToPdf('');
  assert.ok(isPdf(emptyPdf), 'empty markdown should still produce a valid PDF');

  const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  const imageMarkdown = `# Image\n\n![pixel](data:image/png;base64,${pngBase64})\n`;
  const imageTypst = await mdpdf.markdownToTypstCode(imageMarkdown);
  assert.match(imageTypst, /#image\("image_[0-9a-f]+\.png", alt: "pixel"\)/);
  const imagePdf = await mdpdf.markdownToPdf(imageMarkdown);
  assert.ok(isPdf(imagePdf), 'embedded data URL image did not produce a valid PDF');

  const invalidBase64Markdown = '# Invalid image\n\n![bad](data:image/png;base64,not-valid-base64!!!)\n';
  const invalidBase64Typst = await mdpdf.markdownToTypstCode(invalidBase64Markdown);
  assert.match(invalidBase64Typst, /#emph\[Image: bad\]/);
  const invalidSchemeMarkdown = '# Invalid image\n\n![remote](ftp://example.com/image.png)\n';
  const invalidSchemeTypst = await mdpdf.markdownToTypstCode(invalidSchemeMarkdown);
  assert.match(invalidSchemeTypst, /#emph\[Image: remote\]/);
  const invalidSchemePdf = await mdpdf.markdownToPdf(invalidSchemeMarkdown);
  assert.ok(isPdf(invalidSchemePdf), 'image fallback did not produce a valid PDF');

  const [concurrentA, concurrentB] = await Promise.all([
    mdpdf.markdownToPdf('# First\n\nConcurrent conversion A.'),
    mdpdf.markdownToPdf('# Second\n\nConcurrent conversion B.'),
  ]);
  assert.ok(isPdf(concurrentA) && isPdf(concurrentB));

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.default.markdownToPdf, 'function');
  assert.equal(typeof esm.default.markdownToTypstCode, 'function');
  const esmTypst = await esm.default.markdownToTypstCode('# ESM import\n\nWorks.');
  assert.match(esmTypst, /= ESM import/);

  return {
    result: {
      markdownToPdf: true,
      markdownToTypstCode: true,
      template: true,
      basicMarkdown: true,
      richMarkdown: true,
      table: true,
      codeBlock: true,
      taskList: true,
      inlineMath: true,
      htmlBlock: true,
      unicode: true,
      embeddedImage: true,
      emptyMarkdown: true,
      imageFallback: true,
      concurrentConversions: true,
      esmImport: true,
    },
    assets: [],
  };
}
