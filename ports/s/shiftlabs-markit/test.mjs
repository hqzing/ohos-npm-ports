// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream Markit provides native packages only for Linux and macOS; its loader explicitly rejects Windows.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@shiftlabs/markit';
const portPackage = '@ohos-npm-ports/shiftlabs-markit';
const slotPackage = '@ohos-npm-ports/shiftlabs-markit-openharmony-arm64';

const pdfFixture = Buffer.from(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length 42 >> stream
BT /F1 12 Tf 20 100 Td (first page) Tj ET
endstream endobj
6 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >> endobj
7 0 obj << /Length 43 >> stream
BT /F1 12 Tf 20 100 Td (second page) Tj ET
endstream endobj
trailer << /Root 1 0 R >>`);

const expectedPdf = '<!-- page 1 -->\n\nfirst page\n\n<!-- page 2 -->\n\nsecond page';

const converterClasses = [
  'AudioConverter',
  'CsvConverter',
  'DocxConverter',
  'EpubConverter',
  'GitHubConverter',
  'HtmlConverter',
  'ImageConverter',
  'IpynbConverter',
  'IWorkConverter',
  'JsonConverter',
  'PdfConverter',
  'PlainTextConverter',
  'PptxConverter',
  'RssConverter',
  'WikipediaConverter',
  'XlsxConverter',
  'XmlConverter',
  'YamlConverter',
  'ZipConverter',
];

export default async function test({ importPackage, resolvePackage, run, mode, version, revision }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(manifest.version, expectedVersion);

  if (mode === 'overrides') {
    const loader = readFileSync(join(packageRoot, 'native.cjs'), 'utf8');
    assert.match(loader, /case 'openharmony':/);
    assert.ok(loader.includes(slotPackage));
    assert.equal(existsSync(join(packageRoot, 'markit.openharmony-arm64.node')), false);
  }

  const sdk = await importPackage(upstream);
  assert.equal(sdk.isNative, true);
  assert.equal(typeof sdk.Markit, 'function');
  for (const name of converterClasses) {
    assert.equal(typeof sdk[name], 'function', `missing converter class: ${name}`);
  }

  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    assert.equal(manifest.optionalDependencies[slotPackage], expectedVersion);
    const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    const nativeFile = join(dirname(slotManifestPath), slotManifest.main);
    assert.ok(statSync(nativeFile).size > 0);
    const require = createRequire(import.meta.url);
    const loaded = Object.keys(require.cache).map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.includes(`${slotPackage}/`) && file.endsWith(`/${slotManifest.main}`)),
      `OpenHarmony native addon was not loaded: ${loaded.join(', ')}`,
    );
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'markit-port-'));
  try {
    const markit = new sdk.Markit();
    const txtContent = 'plain text conversion\n';
    const txtPath = join(tempDir, 'sample.txt');
    writeFileSync(txtPath, txtContent);

    const plain = await markit.convert(Buffer.from(txtContent), { extension: '.txt' });
    assert.equal(plain.markdown, txtContent);
    const fileResult = await markit.convertFile(txtPath, {});
    assert.equal(fileResult.markdown, txtContent);

    const csvConverter = new sdk.CsvConverter();
    assert.equal(csvConverter.name, 'csv');
    assert.equal(csvConverter.accepts({ extension: '.csv' }), true);
    const csvResult = await csvConverter.convert(Buffer.from('name,value\nalpha,1\nbeta,2\n'), { extension: '.csv' });
    assert.match(csvResult.markdown, /\| name \| value \|/);
    assert.match(csvResult.markdown, /\| alpha \| 1 \|/);
    assert.match(csvResult.markdown, /\| beta \| 2 \|/);
    assert.equal(new sdk.PdfConverter().accepts({ mimetype: 'application/pdf' }), true);
    assert.equal(new sdk.ZipConverter().accepts({ extension: '.zip' }), true);

    const jsonResult = await markit.convert(Buffer.from('{"answer":42,"items":["a","b"]}'), { extension: '.json' });
    assert.match(jsonResult.markdown, /```json/);
    assert.match(jsonResult.markdown, /"answer": 42/);

    const htmlResult = await markit.convert(
      Buffer.from('<html><body><h1>OpenHarmony</h1><p>Convert <strong>anything</strong>.</p></body></html>'),
      { extension: '.html' },
    );
    assert.match(htmlResult.markdown, /^# OpenHarmony/);
    assert.match(htmlResult.markdown, /\*\*anything\*\*/);

    const pdfResult = await markit.convert(pdfFixture);
    assert.equal(pdfResult.markdown, expectedPdf);
    const explicitPdf = await markit.convert(pdfFixture, { extension: '.pdf' });
    assert.equal(explicitPdf.markdown, expectedPdf);

    const server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(
        '<html><head><title>Local page</title></head><body><h1>Remote</h1><p>Fetched <strong>content</strong></p></body></html>',
      );
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const url = `http://127.0.0.1:${server.address().port}/article`;
      const urlResult = await markit.convertUrl(url);
      assert.match(urlResult.markdown, /# Remote/);
      assert.match(urlResult.markdown, /\*\*content\*\*/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const cli = join(packageRoot, typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.markit);
    assert.ok(existsSync(cli));
    const versionRun = run(process.execPath, [cli, '--version'], { capture: true });
    assert.equal(versionRun.stdout.trim(), `markit ${expectedVersion}`);

    const formatsRun = run(process.execPath, [cli, 'formats', '--json'], { capture: true });
    const formats = JSON.parse(formatsRun.stdout).formats;
    for (const name of ['PDF', 'Word', 'HTML', 'CSV', 'JSON', 'ZIP', 'URLs']) {
      assert.ok(formats.some((format) => format.name === name), `missing format: ${name}`);
    }

    const csvPath = join(tempDir, 'table.csv');
    writeFileSync(csvPath, 'name,value\nalpha,1\n');
    const cliText = run(process.execPath, [cli, txtPath, '-q'], { capture: true });
    assert.equal(cliText.stdout, txtContent);

    const outputPath = join(tempDir, 'table.md');
    const outputRun = run(process.execPath, [cli, csvPath, '-o', outputPath, '--json'], { capture: true });
    const outputJson = JSON.parse(outputRun.stdout);
    assert.equal(outputJson.success, true);
    assert.equal(outputJson.source, csvPath);
    assert.ok(outputJson.length > 0);
    assert.match(readFileSync(outputPath, 'utf8'), /\| alpha \| 1 \|/);

    const stdinRun = run(process.execPath, [cli, '-', '-q'], { input: 'stdin conversion\n', capture: true });
    assert.equal(stdinRun.stdout, 'stdin conversion\n');

    return {
      result: {
        native: true,
        converters: converterClasses.length,
        plainText: true,
        csv: true,
        json: true,
        html: true,
        pdfPages: 2,
        fileConversion: true,
        urlConversion: true,
        cli: { version: true, formats: true, convert: true, output: true, stdin: true },
      },
      assets: [],
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
