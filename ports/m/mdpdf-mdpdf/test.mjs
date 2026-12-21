import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@mdpdf/mdpdf';
const portPackage = '@ohos-npm-ports/mdpdf-mdpdf';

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
  resolvePackage,
}) {
  const packageRoot = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes('mdpdf.linux-arm64-ohos.node'));
    const binaryPath = join(packageRoot, 'mdpdf.linux-arm64-ohos.node');
    assert.ok(existsSync(binaryPath), 'OpenHarmony binding is missing from the port package');
    assert.ok(statSync(binaryPath).size > 0, 'OpenHarmony binding is empty');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const mdpdf = requirePackage(upstream);
  assert.equal(typeof mdpdf.markdownToPdf, 'function');
  assert.equal(typeof mdpdf.markdownToPdfWithStats, 'function');
  assert.equal(typeof mdpdf.markdownToTypstCode, 'function');
  assert.equal(typeof mdpdf.evict, 'function');
  assert.ok(resolvePackage(upstream).endsWith(join('index.js')));

  const markdown = '# OpenHarmony PDF\n\nA **bold** paragraph with `code`.\n\n- first\n- second\n';

  const typst = await mdpdf.markdownToTypstCode(markdown, {
    pageSize: 'a4',
    margin: '25.4mm',
    fontFamily: 'DejaVu Sans Mono',
    fontSize: 12,
    toc: true,
    typstConfig: '#set text(fill: rgb("#123456"))',
  });
  assert.equal(typeof typst, 'string');
  assert.match(typst, /= OpenHarmony PDF/);
  assert.match(typst, /#set page\("a4", margin: \(top: 1in, right: 1in, bottom: 1in, left: 1in\)\)/);
  assert.match(typst, /#set text\(font: "DejaVu Sans Mono"\)/);
  assert.match(typst, /#set text\(size: 12pt\)/);
  assert.match(typst, /#outline\(indent: auto\)/);
  assert.ok(typst.includes('#set text(fill: rgb("#123456"))'));
  assert.match(typst, /#strong\[bold\]/);

  const legacyTypst = await mdpdf.markdownToTypstCode(markdown, '#set text(fill: red)');
  assert.ok(legacyTypst.includes('#set text(fill: red)'));

  const pdf = await mdpdf.markdownToPdf(markdown);
  assert.ok(isPdf(pdf), 'markdownToPdf did not return a PDF buffer');

  const withOptions = await mdpdf.markdownToPdf(markdown, {
    pageSize: 'legal',
    margin: '20mm',
    fontFamily: 'Liberation Sans',
    fontSize: 10,
    toc: true,
  });
  assert.ok(isPdf(withOptions), 'markdownToPdf with options did not return a PDF buffer');

  const legacyPdf = await mdpdf.markdownToPdf(markdown, '#set text(fill: rgb("#ff0000"))');
  assert.ok(isPdf(legacyPdf), 'legacy markdownToPdf overload did not return a PDF buffer');

  const statsSource = '# Stats\n\nFirst line.\nSecond line.\n';
  const withStats = await mdpdf.markdownToPdfWithStats(statsSource, {
    pageSize: 'letter',
    margin: '1in',
  });
  assert.ok(isPdf(withStats.pdf));
  assert.equal(withStats.stats.characterCount, statsSource.length);
  assert.equal(withStats.stats.lineCount, 4);
  assert.ok(Number.isFinite(withStats.stats.conversionTimeMs) && withStats.stats.conversionTimeMs >= 0);
  assert.ok(Number.isFinite(withStats.stats.renderingTimeMs) && withStats.stats.renderingTimeMs >= 0);

  const richMarkdown = [
    '# Rich document',
    '',
    'Unicode: café, naïve, Ω, ∑, 😀',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| OpenHarmony | 1 |',
    '',
    '```js',
    'const answer = 42;',
    'console.log(answer);',
    '```',
    '',
    '> Note: blockquote content',
    '',
    'Math: $x^2 + y^2 = z^2$',
    '',
  ].join('\n');
  const richTypst = await mdpdf.markdownToTypstCode(richMarkdown);
  assert.match(richTypst, /table\(/);
  assert.match(richTypst, /```js/);
  assert.ok(richTypst.includes('OpenHarmony'));
  const richPdf = await mdpdf.markdownToPdf(richMarkdown);
  assert.ok(isPdf(richPdf), 'rich markdown did not produce a valid PDF');

  const [concurrentA, concurrentB] = await Promise.all([
    mdpdf.markdownToPdf('# First\n\nConcurrent conversion A.'),
    mdpdf.markdownToPdf('# Second\n\nConcurrent conversion B.'),
  ]);
  assert.ok(isPdf(concurrentA) && isPdf(concurrentB));

  await assert.rejects(
    mdpdf.markdownToPdf('# Invalid', { pageSize: 'not-a-page-size' }),
    /Invalid page size/,
  );
  await assert.rejects(
    mdpdf.markdownToPdf('# Invalid', { margin: 'wide' }),
    /Invalid dimension/,
  );

  mdpdf.evict(0);
  const afterEvict = await mdpdf.markdownToPdf('# After evict\n\nStill works.');
  assert.ok(isPdf(afterEvict), 'conversion failed after evict');

  return {
    result: {
      markdownToPdf: true,
      markdownToPdfWithStats: true,
      markdownToTypstCode: true,
      options: true,
      legacyOverload: true,
      richMarkdown: true,
      concurrentConversions: true,
      invalidOptions: true,
      evict: true,
    },
    assets: [],
  };
}
