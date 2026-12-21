import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@xberg-io/xberg';
const portPackage = '@ohos-npm-ports/xberg-io-xberg';
const slotPackage = '@ohos-npm-ports/xberg-io-xberg-openharmony-arm64';
const nativeBinary = 'xberg-node.openharmony-arm64.node';

function createPdf(text) {
  const content = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export default async function test({ requirePackage, importPackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = join(dirname(resolvePackage(upstream)), 'package.json');
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], `${version}-${revision}`);
    for (const [name, range] of Object.entries(pkg.optionalDependencies)) {
      if (name.startsWith('@xberg-io/xberg-')) assert.equal(range, version, name);
    }
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(join(root, 'index.mjs'));
  const decorated = requirePackage(join(root, 'binding.cjs'));
  assert.equal(esm.default, cjs);
  assert.equal(typeof decorated, 'function');
  assert.equal(typeof decorated.decorate, 'function');
  for (const api of [cjs, esm]) {
    for (const name of [
      'extract',
      'extractBatch',
      'extractBatchWithInputOptions',
      'extractInputFromBytes',
      'extractInputFromUri',
      'doctor',
      'listSupportedFormats',
      'listOcrBackends',
      'listPostProcessors',
      'listRenderers',
      'registerPostProcessor',
      'extractionConfigDefault',
    ]) {
      assert.equal(typeof api[name], 'function', `missing export ${name}`);
    }
    assert.equal(api.ExtractInputKind.Bytes, 'bytes');
    assert.equal(api.ExtractInputKind.Uri, 'uri');
    assert.equal(api.ResultFormat.Unified, 'unified');
  }

  const encoder = new TextEncoder();
  const textBody = 'OpenHarmony document intelligence\nSecond line with Unicode: 你好';
  const textResult = await cjs.extract(
    {
      kind: cjs.ExtractInputKind.Bytes,
      bytes: encoder.encode(textBody),
      mimeType: 'text/plain',
      filename: 'note.txt',
    },
    { useCache: false },
  );
  assert.equal(textResult.results.length, 1);
  const textDoc = textResult.results[0];
  assert.equal(textDoc.mimeType, 'text/plain');
  assert.ok(textDoc.content.includes('OpenHarmony document intelligence'));
  assert.ok(textDoc.content.includes('你好'));

  const htmlBody = [
    '<!doctype html><html><head><title>OpenHarmony Guide</title></head><body>',
    '<h1>Heading</h1><p>Hello <strong>world</strong>.</p>',
    '<table><tr><th>Name</th><th>Value</th></tr><tr><td>alpha</td><td>1</td></tr></table>',
    '</body></html>',
  ].join('');
  const htmlResult = await esm.extract(
    {
      kind: esm.ExtractInputKind.Bytes,
      bytes: encoder.encode(htmlBody),
      mimeType: 'text/html',
      filename: 'guide.html',
    },
    { useCache: false },
  );
  const htmlDoc = htmlResult.results[0];
  assert.equal(htmlDoc.mimeType, 'text/html');
  assert.ok(htmlDoc.content.includes('Heading'));
  assert.ok(htmlDoc.content.includes('world'));
  assert.ok(htmlDoc.content.includes('alpha'));
  assert.ok((htmlDoc.tables?.length ?? 0) >= 1);

  const jsonBody = JSON.stringify({ project: 'openharmony', items: [1, 2, 3] });
  const jsonResult = await cjs.extract(
    {
      kind: cjs.ExtractInputKind.Bytes,
      bytes: encoder.encode(jsonBody),
      mimeType: 'application/json',
      filename: 'data.json',
    },
    { useCache: false },
  );
  const jsonDoc = jsonResult.results[0];
  assert.equal(jsonDoc.mimeType, 'application/json');
  assert.ok(jsonDoc.content.includes('openharmony'));

  const pdfResult = await cjs.extract(
    {
      kind: cjs.ExtractInputKind.Bytes,
      bytes: createPdf('OpenHarmony PDF'),
      mimeType: 'application/pdf',
      filename: 'sample.pdf',
    },
    { useCache: false },
  );
  const pdfDoc = pdfResult.results[0];
  assert.equal(pdfDoc.mimeType, 'application/pdf');
  assert.ok(pdfDoc.content.includes('OpenHarmony PDF'));

  const batchResult = await cjs.extractBatch(
    [
      {
        kind: cjs.ExtractInputKind.Bytes,
        bytes: encoder.encode('first batch input'),
        mimeType: 'text/plain',
        filename: 'first.txt',
      },
      {
        kind: cjs.ExtractInputKind.Bytes,
        bytes: encoder.encode('<p>second batch input</p>'),
        mimeType: 'text/html',
        filename: 'second.html',
      },
    ],
    { useCache: false },
  );
  assert.equal(batchResult.results.length, 2);
  assert.ok(batchResult.results[0].content.includes('first batch input'));
  assert.ok(batchResult.results[1].content.includes('second batch input'));

  const missingBatch = await cjs.extractBatch([
    { kind: cjs.ExtractInputKind.Uri, uri: '/nonexistent/xberg-port-test.txt' },
  ]);
  assert.equal(missingBatch.results.length, 0);
  assert.equal(missingBatch.errors?.length ?? 0, 1);

  const chunkText = [
    'OpenHarmony supports a native Node.js runtime.',
    'Document extraction turns files into structured text.',
    'The package ships a platform-specific native addon.',
    'Chunking splits long documents into smaller sections.',
  ].join(' ');
  const chunkResult = await cjs.extract(
    {
      kind: cjs.ExtractInputKind.Bytes,
      bytes: encoder.encode(chunkText),
      mimeType: 'text/plain',
      filename: 'chunks.txt',
    },
    { useCache: false, chunking: { maxCharacters: 60, overlap: 0 } },
  );
  const chunkDoc = chunkResult.results[0];
  assert.ok((chunkDoc.chunks?.length ?? 0) >= 2);
  assert.ok(chunkDoc.chunks.every((chunk) => chunk.content.length > 0));

  const formats = cjs.listSupportedFormats();
  assert.ok(Array.isArray(formats));
  assert.ok(formats.length >= 20);
  assert.ok(formats.some((format) => JSON.stringify(format).toLowerCase().includes('text/plain')));

  const doctorReport = cjs.doctor();
  assert.equal(typeof doctorReport, 'object');
  assert.ok(doctorReport !== null);

  await assert.rejects(
    () =>
      cjs.extract(
        {
          kind: cjs.ExtractInputKind.Bytes,
          bytes: encoder.encode('unsupported'),
          mimeType: 'application/x-xberg-nonexistent',
          filename: 'unsupported.bin',
        },
        { useCache: false },
      ),
    /Unsupported format|unsupported/i,
  );

  let nativeSlotLoaded = false;
  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    const slotRoot = dirname(resolvePackage(slotPackage));
    const slotManifestPath = join(slotRoot, 'package.json');
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, `${version}-${revision}`);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    const binaryPath = join(slotRoot, nativeBinary);
    assert.ok(statSync(binaryPath).size > 0);
    assert.equal(readFileSync(binaryPath).subarray(0, 4).toString('hex'), '7f454c46');
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loadedBindings.includes(binaryPath),
      `OpenHarmony loader did not load ${binaryPath}: ${loadedBindings.join(', ')}`,
    );
    const slot = requirePackage(slotPackage);
    assert.equal(typeof slot.extract, 'function');
    nativeSlotLoaded = true;
  }

  return {
    result: {
      textContent: textDoc.content,
      textMimeType: textDoc.mimeType,
      htmlContent: htmlDoc.content,
      htmlTableCount: htmlDoc.tables?.length ?? 0,
      jsonContent: jsonDoc.content,
      pdfContent: pdfDoc.content,
      batchContents: batchResult.results.map((result) => result.content),
      missingBatchErrors: missingBatch.errors?.length ?? 0,
      chunkContents: chunkDoc.chunks.map((chunk) => chunk.content),
      supportedFormatCount: formats.length,
      doctorReportType: typeof doctorReport,
      unsupportedRejected: true,
      nativeSlotLoaded,
    },
    assets: [],
  };
}
