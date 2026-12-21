import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const upstream = "@firecrawl/pdf-inspector";
const portPackage = "@ohos-npm-ports/firecrawl-pdf-inspector";

function escapePdfText(text) {
  return text.replace(/[\\()]/g, '\\$&');
}

function makePdf() {
  const pages = [
    ['PDF Inspector OpenHarmony', 'Hello from page one'],
    ['Second page text'],
  ];
  const pageCount = pages.length;
  const fontId = 3 + pageCount * 2;
  const objects = new Array(fontId);
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  const pageIds = [];
  for (let index = 0; index < pageCount; index += 1) {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    pageIds.push(pageId);
    const content = pages[index]
      .map((line, lineIndex) => `BT /F1 12 Tf 72 ${720 - lineIndex * 24} Td (${escapePdfText(line)}) Tj ET`)
      .join('\n');
    objects[pageId - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId - 1] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
  }
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  objects[fontId - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

  let output = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(output, 'latin1'));
    output += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    output += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(output, 'latin1');
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export default async function test({ requirePackage, importPackage, run, projectDir, mode, version, revision }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.files.includes('pdf-inspector.openharmony-arm64.node'), mode === 'overrides');

  const binding = requirePackage(upstream);
  const esm = await importPackage(upstream);
  const esmBinding = esm.default ?? esm;
  const exported = [
    'BoldSource',
    'ItemType',
    'OcrMode',
    'PageContentSource',
    'PdfType',
  ];
  const functions = [
    'classifyPdf',
    'classifyPdfAsync',
    'detectPdf',
    'detectVectorGridInRegion',
    'extractMathLatexInRegions',
    'extractPagesMarkdown',
    'extractPagesMarkdownAsync',
    'extractStructureElements',
    'extractTablesInRegions',
    'extractTablesWithStructure',
    'extractTablesWithStructureAuto',
    'extractTablesWithStructureCells',
    'extractText',
    'extractTextInRegions',
    'extractTextWithPositions',
    'extractTextWithPositionsAndRotations',
    'extractTextWithPositionsAsync',
    'processPdf',
    'processPdfAsync',
    'processPdfWithOcr',
  ];
  for (const name of exported) {
    assert.ok(binding[name] && typeof binding[name] === 'object', `missing enum export ${name}`);
    assert.ok(esmBinding[name], `missing ESM enum export ${name}`);
  }
  for (const name of functions) {
    assert.equal(typeof binding[name], 'function', `missing export ${name}`);
    assert.equal(typeof esmBinding[name], 'function', `missing ESM export ${name}`);
  }
  assert.equal(binding.PdfType.TextBased, 'TextBased');
  assert.equal(binding.OcrMode.Off, 'Off');

  const pdf = makePdf();

  const result = binding.processPdf(pdf);
  assert.equal(result.pdfType, 'TextBased');
  assert.equal(result.pageCount, 2);
  assert.ok(result.confidence > 0);
  assert.match(result.markdown, /PDF Inspector OpenHarmony/);
  assert.match(result.markdown, /Hello from page one/);
  assert.match(result.markdown, /Second page text/);
  assert.equal(typeof result.isComplexLayout, 'boolean');
  assert.ok(Array.isArray(result.pagesWithTables));
  assert.ok(Array.isArray(result.pagesWithColumns));
  assert.equal(typeof result.hasEncodingIssues, 'boolean');

  const firstPage = binding.processPdf(pdf, [1]);
  assert.match(firstPage.markdown, /PDF Inspector OpenHarmony/);
  assert.doesNotMatch(firstPage.markdown, /Second page text/);

  const detected = binding.detectPdf(pdf);
  assert.equal(detected.pdfType, 'TextBased');
  assert.equal(detected.pageCount, 2);
  assert.equal(detected.markdown, undefined);

  const classified = binding.classifyPdf(pdf);
  assert.equal(classified.pdfType, 'TextBased');
  assert.equal(classified.pageCount, 2);
  assert.ok(classified.confidence > 0);
  assert.deepEqual(classified.pagesNeedingOcr, []);
  assert.deepEqual(await binding.classifyPdfAsync(pdf), classified);

  const text = binding.extractText(pdf);
  assert.equal(typeof text, 'string');
  assert.match(text, /PDF Inspector OpenHarmony/);
  assert.match(text, /Second page text/);

  const items = binding.extractTextWithPositions(pdf);
  assert.ok(items.length > 0);
  assert.ok(items.every((item) => typeof item.text === 'string'));
  assert.ok(items.every((item) => typeof item.x === 'number' && typeof item.y === 'number'));
  assert.ok(items.every((item) => typeof item.width === 'number' && typeof item.height === 'number'));
  assert.ok(items.every((item) => typeof item.font === 'string' && typeof item.fontSize === 'number'));
  assert.ok(items.every((item) => item.page === 1 || item.page === 2));
  assert.ok(items.every((item) => typeof item.isBold === 'boolean' && typeof item.isItalic === 'boolean'));
  assert.ok(items.every((item) => typeof item.itemType === 'string'));
  const firstPageItems = binding.extractTextWithPositions(pdf, [1]);
  assert.ok(firstPageItems.length > 0);
  assert.ok(firstPageItems.every((item) => item.page === 1));

  const framed = binding.extractTextWithPositionsAndRotations(pdf);
  assert.equal(framed.items.length, items.length);
  assert.deepEqual(framed.pageRotations, []);

  assert.deepEqual(binding.extractStructureElements(pdf), []);

  const regions = binding.extractTextInRegions(pdf, [
    { page: 0, regions: [[0, 0, 612, 150], [0, 700, 612, 792]] },
  ]);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].page, 0);
  assert.equal(regions[0].regions.length, 2);
  assert.match(regions[0].regions[0].text, /PDF Inspector OpenHarmony/);
  assert.equal(regions[0].regions[0].needsOcr, false);
  assert.ok(regions[0].regions.every((region) => typeof region.needsOcr === 'boolean'));

  const mathRegions = binding.extractMathLatexInRegions(
    pdf,
    [{ page: 0, regions: [[0, 0, 612, 150], [0, 700, 612, 792]] }],
    { frame: 'display' },
  );
  assert.equal(mathRegions.length, 1);
  assert.equal(mathRegions[0].regions.length, 2);
  for (const region of mathRegions[0].regions) {
    assert.ok(['pass', 'no_glyphs', 'invisible', 'unmapped', 'non_math_fonts'].includes(region.gate));
    assert.equal(typeof region.latex, 'string');
    assert.equal(typeof region.glyphs, 'number');
  }
  assert.throws(() => binding.extractMathLatexInRegions(pdf, [], { frame: 'page' }), /unknown frame "page"/);

  const tables = binding.extractTablesInRegions(pdf, [{ page: 0, regions: [[0, 0, 612, 150]] }]);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].page, 0);
  assert.equal(tables[0].regions.length, 1);
  assert.equal(typeof tables[0].regions[0].text, 'string');
  assert.equal(typeof tables[0].regions[0].needsOcr, 'boolean');

  const grid = binding.detectVectorGridInRegion(pdf, 0, [0, 0, 612, 792], 72);
  if (grid !== null) {
    assert.ok(Array.isArray(grid.structureTokens));
    assert.ok(Array.isArray(grid.cellBboxes));
  }

  const allPages = binding.extractPagesMarkdown(pdf);
  assert.equal(allPages.pages.length, 2);
  assert.deepEqual(allPages.pages.map((page) => page.page), [0, 1]);
  assert.match(allPages.pages[0].markdown, /PDF Inspector OpenHarmony/);
  assert.match(allPages.pages[1].markdown, /Second page text/);
  assert.ok(allPages.pages.every((page) => typeof page.needsOcr === 'boolean'));
  assert.ok(Array.isArray(allPages.pagesWithTables));
  assert.ok(Array.isArray(allPages.pagesWithColumns));
  assert.ok(Array.isArray(allPages.pagesNeedingOcr));
  assert.equal(typeof allPages.isComplex, 'boolean');

  const pickedPages = binding.extractPagesMarkdown(pdf, [1, 0]);
  assert.deepEqual(pickedPages.pages.map((page) => page.page), [1, 0]);
  assert.match(pickedPages.pages[0].markdown, /Second page text/);
  assert.match(pickedPages.pages[1].markdown, /PDF Inspector OpenHarmony/);

  const asyncProcess = binding.processPdfAsync(pdf);
  assert.ok(asyncProcess instanceof Promise);
  const asyncResult = await asyncProcess;
  assert.equal(asyncResult.markdown, result.markdown);
  assert.equal(asyncResult.pageCount, result.pageCount);
  assert.equal((await binding.processPdfAsync(pdf, [1])).markdown, firstPage.markdown);

  const asyncPages = await binding.extractPagesMarkdownAsync(pdf);
  assert.deepEqual(asyncPages.pages.map((page) => page.markdown), allPages.pages.map((page) => page.markdown));
  assert.equal(asyncPages.isComplex, allPages.isComplex);
  const asyncPicked = await binding.extractPagesMarkdownAsync(pdf, [1, 0]);
  assert.deepEqual(asyncPicked.pages.map((page) => page.page), [1, 0]);

  for (const [pages, options] of [
    [undefined, undefined],
    [[1], { frame: 'display' }],
    [undefined, { frame: 'display', boldFromWeight: true }],
  ]) {
    assert.deepEqual(
      await binding.extractTextWithPositionsAsync(pdf, pages, options),
      binding.extractTextWithPositions(pdf, pages, options),
    );
  }
  assert.throws(
    () => binding.extractTextWithPositionsAsync(pdf, undefined, { frame: 'bogus' }),
    /unknown frame/,
  );

  const scratch = Buffer.from(pdf);
  const inFlight = binding.processPdfAsync(scratch);
  scratch.fill(0);
  assert.equal((await inFlight).markdown, result.markdown);

  const [concurrentProcess, concurrentClassify, concurrentPages] = await Promise.all([
    binding.processPdfAsync(pdf),
    binding.classifyPdfAsync(pdf),
    binding.extractPagesMarkdownAsync(pdf),
  ]);
  assert.equal(concurrentProcess.pdfType, 'TextBased');
  assert.equal(concurrentClassify.pdfType, 'TextBased');
  assert.equal(concurrentPages.pages.length, 2);

  const ocrOff = await binding.processPdfWithOcr(pdf, { mode: 'Off' });
  assert.equal(ocrOff.pageCount, 2);
  assert.equal(ocrOff.pages.length, 2);
  assert.deepEqual(ocrOff.pagesRoutedToOcr, []);
  assert.ok(ocrOff.pages.every((page) => page.provenance.source === 'Native'));
  assert.ok(ocrOff.pages.every((page) => page.provenance.ocrModel === undefined));
  assert.match(ocrOff.markdown, /PDF Inspector OpenHarmony/);

  const ocrAuto = await binding.processPdfWithOcr(pdf);
  assert.deepEqual(ocrAuto.pagesRoutedToOcr, []);
  assert.equal(ocrAuto.renderTimeMs, 0);
  assert.equal(ocrAuto.ocrTimeMs, 0);

  const ocrSelected = await binding.processPdfWithOcr(pdf, { mode: 'Off', pageNumbers: [2] });
  assert.deepEqual(ocrSelected.pages.map((page) => page.pageNumber), [2]);
  await assert.rejects(
    binding.processPdfWithOcr(pdf, { mode: 'Off', pageNumbers: [0] }),
    /page 0/,
  );

  await assert.rejects(binding.processPdfAsync(Buffer.from('not a pdf')), /process_pdf/);
  await assert.rejects(binding.classifyPdfAsync(Buffer.from('')), /classify_pdf/);
  await assert.rejects(binding.extractPagesMarkdownAsync(Buffer.from('')), /extract_pages_markdown/);

  const bin = join(packageRoot, 'bin', 'pdf-inspector.mjs');
  assert.ok(statSync(bin).isFile());
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const cliVersion = run(process.execPath, [bin, '--version'], { cwd: projectDir, capture: true });
  assert.equal(cliVersion.stdout.trim(), expectedVersion);
  const cliHelp = run(process.execPath, [bin, '--help'], { cwd: projectDir, capture: true });
  assert.match(cliHelp.stdout, /Usage:/);
  assert.match(cliHelp.stdout, /pdf-inspector detect <file>/);

  const temporary = mkdtempSync(join(tmpdir(), 'pdf-inspector-test-'));
  try {
    const pdfPath = join(temporary, 'fixture.pdf');
    writeFileSync(pdfPath, pdf);
    const cliDetect = run(process.execPath, [bin, 'detect', pdfPath, '--json'], {
      cwd: projectDir,
      capture: true,
    });
    const detectedJson = JSON.parse(cliDetect.stdout);
    assert.equal(detectedJson.pdfType, 'TextBased');
    assert.equal(detectedJson.pageCount, 2);
    assert.ok(detectedJson.confidence > 0);

    const cliExtract = run(process.execPath, [bin, pdfPath, '--json'], {
      cwd: projectDir,
      capture: true,
    });
    const extractedJson = JSON.parse(cliExtract.stdout);
    assert.equal(extractedJson.pageCount, 2);
    assert.match(extractedJson.markdown, /PDF Inspector OpenHarmony/);

    const cliPage = run(process.execPath, [bin, pdfPath, '--pages', '1'], {
      cwd: projectDir,
      capture: true,
    });
    assert.match(cliPage.stdout, /PDF Inspector OpenHarmony/);
    assert.doesNotMatch(cliPage.stdout, /Second page text/);

    const outputPath = join(temporary, 'out.txt');
    run(process.execPath, [bin, pdfPath, '-o', outputPath], { cwd: projectDir, capture: true });
    assert.match(readFileSync(outputPath, 'utf8'), /PDF Inspector OpenHarmony/);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      pdfType: result.pdfType,
      pageCount: result.pageCount,
      textDigest: digest(text),
      markdownDigest: digest(result.markdown),
      items: items.length,
      ocrPages: ocrOff.pages.length,
      cli: {
        version: true,
        help: true,
        detect: true,
        extract: true,
        pages: true,
        output: true,
      },
    },
    assets: [],
  };
}
