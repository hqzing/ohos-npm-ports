// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream's install script passes a drive-letter path to tar -C, which tar interprets as a remote host, so the upstream baseline cannot install on win32.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = 'qpdf-compress';
const portPackage = '@ohos-npm-ports/qpdf-compress';

function buildPdf({ fillerBytes = 0, brokenXref = false } = {}) {
  const filler = 'PDF structural filler line for compression. '
    .repeat(Math.ceil(fillerBytes / 44))
    .slice(0, fillerBytes);
  const content = `BT /F1 12 Tf 20 100 Td (Hello OpenHarmony PDF compression test!) Tj ET\n% ${filler}`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) {
    pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${brokenXref ? xref + 17 : xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'binary');
}

function assertPdf(buffer) {
  assert.ok(Buffer.isBuffer(buffer) && buffer.length > 0, 'expected a non-empty PDF buffer');
  assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
  assert.ok(buffer.subarray(-64).toString('latin1').includes('%%EOF'), 'PDF trailer is incomplete');
}

export default async function test({ projectDir, mode, version, revision, importPackage }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const platformKey =
    process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime
      ? `linux-musl-${process.arch}`
      : `${process.platform}-${process.arch}`;

  if (mode === 'overrides' || process.platform === 'openharmony') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'), 'package.json must allow openharmony');
    for (const name of ['install', 'prepare', 'prepublishOnly']) {
      assert.equal(pkg.scripts?.[name], undefined, `unexpected lifecycle script: ${name}`);
    }
    assert.equal(
      pkg.dependencies?.['node-addon-api'],
      undefined,
      'build-only node-addon-api dependency must not be shipped',
    );
    assert.equal(pkg.gypfile, false, 'binding.gyp must not trigger an install-time node-gyp rebuild');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'));
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    const prebuild = join(packageRoot, 'prebuilds', platformKey, 'qpdf_compress.node');
    assert.ok(existsSync(prebuild), `missing packaged ${platformKey} prebuild: ${prebuild}`);
    if (process.platform === 'openharmony') {
      const header = readFileSync(prebuild).subarray(0, 20);
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
      assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
      assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
    }
  }

  const qpdf = await importPackage(upstream);
  for (const name of [
    'compress',
    'concurrency',
    'QpdfError',
    'QpdfFileError',
    'QpdfFormatError',
    'QpdfPasswordError',
  ]) {
    assert.equal(typeof qpdf[name], 'function', `missing export: ${name}`);
  }

  const input = buildPdf({ fillerBytes: 30000 });
  const compressed = await qpdf.compress(input);
  assertPdf(compressed);
  assert.ok(
    compressed.length < input.length,
    `lossless compression did not shrink PDF: ${input.length} -> ${compressed.length}`,
  );

  if (mode === 'overrides') {
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    const suffix = `/prebuilds/${platformKey}/qpdf_compress.node`;
    assert.ok(
      shared.some((file) => file.endsWith(suffix)),
      `loader did not select the packaged prebuild: ${shared.join(', ')}`,
    );
  }

  const lossy = await qpdf.compress(input, {
    lossy: true,
    stripMetadata: false,
    stripAttachments: false,
  });
  assertPdf(lossy);

  const repaired = await qpdf.compress(buildPdf({ fillerBytes: 1000, brokenXref: true }));
  assertPdf(repaired);

  const workDir = mkdtempSync(join(projectDir, 'qpdf-compress-test-'));
  try {
    const inputPath = join(workDir, 'input.pdf');
    const outputPath = join(workDir, 'output.pdf');
    writeFileSync(inputPath, input);

    const fromFile = await qpdf.compress(inputPath);
    assertPdf(fromFile);
    assert.ok(fromFile.length < input.length);

    const outputResult = await qpdf.compress(input, { output: outputPath });
    assert.equal(outputResult, undefined);
    const written = readFileSync(outputPath);
    assertPdf(written);
    assert.ok(written.length < input.length);

    await assert.rejects(qpdf.compress(join(workDir, 'missing.pdf')), (error) => {
      assert.ok(error instanceof qpdf.QpdfFileError);
      assert.equal(error.code, 'FILE');
      return true;
    });
    await assert.rejects(
      qpdf.compress(input, { output: join(workDir, 'missing-dir', 'out.pdf') }),
      (error) => {
        assert.ok(error instanceof qpdf.QpdfFileError);
        assert.equal(error.code, 'FILE');
        return true;
      },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  for (const invalid of [undefined, null, 42, {}]) {
    await assert.rejects(qpdf.compress(invalid), TypeError);
  }
  await assert.rejects(qpdf.compress(Buffer.alloc(0)), TypeError);
  await assert.rejects(qpdf.compress(''), TypeError);
  // Upstream notes that libc++ typeinfo visibility can produce UNKNOWN on macOS.
  await assert.rejects(qpdf.compress(Buffer.from('not a pdf')), (error) => {
    assert.ok(error instanceof qpdf.QpdfError);
    assert.equal(error.code, process.platform === 'darwin' ? 'UNKNOWN' : 'FORMAT');
    return true;
  });

  const defaultConcurrency = qpdf.concurrency();
  assert.ok(Number.isInteger(defaultConcurrency) && defaultConcurrency > 0);
  assert.equal(qpdf.concurrency(2), 2);
  assert.equal(qpdf.concurrency(), 2);
  assert.equal(qpdf.concurrency(0), defaultConcurrency);
  assert.throws(() => qpdf.concurrency(-1), TypeError);
  assert.throws(() => qpdf.concurrency(1.5), TypeError);

  const parallelInputs = [1, 2, 3, 4].map((index) => buildPdf({ fillerBytes: index * 1000 }));
  const parallelResults = await Promise.all(parallelInputs.map((buffer) => qpdf.compress(buffer)));
  for (const result of parallelResults) assertPdf(result);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      losslessCompression: true,
      lossyCompression: true,
      pdfRepair: true,
      bufferInput: true,
      fileInput: true,
      fileOutput: true,
      errorClasses: true,
      concurrencyControl: true,
      parallelOperations: parallelResults.length,
    },
    assets: [],
  };
}
