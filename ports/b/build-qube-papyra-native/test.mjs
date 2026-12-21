import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@build-qube/papyra-native';
const portPackage = '@ohos-npm-ports/build-qube-papyra-native';
const nativeBinary = 'papyra.openharmony-arm64.node';

const decode = (text) => Buffer.from(text.replace(/\s+/g, ''), 'base64');
const samplePdf = decode(`
JVBERi0xLjcKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUg
L1BhZ2VzIC9LaWRzIFs3IDAgUiA4IDAgUiA5IDAgUl0gL0NvdW50IDMgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL0ZvbnQg
L1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggMTYzID4+CnN0
cmVhbQpCVCAvRjEgMjggVGYgNzIgNzAwIFRkIChwYXB5cmEpIFRqIEVUCkJUIC9GMSAxMyBUZiA3MiA2NjYgVGQgKEEgc2FtcGxl
IGRvY3VtZW50LikgVGogRVQKQlQgL0YxIDEzIFRmIDcyIDYzMiBUZCAoUmVuZGVyZWQgYnkgaGF5cm8sIGNvbXBpbGVkIHRvIFdl
YkFzc2VtYmx5LikgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9MZW5ndGggMTY1ID4+CnN0cmVhbQpCVCAvRjEg
MjggVGYgNzIgNzAwIFRkIChQYWdlIHR3bykgVGogRVQKQlQgL0YxIDEzIFRmIDcyIDY2NiBUZCAoRW5vdWdoIHBhZ2VzIHRvIHNj
cm9sbCwpIFRqIEVUCkJUIC9GMSAxMyBUZiA3MiA2MzIgVGQgKGFuZCB0byBnaXZlIHRoZSBwYWdlciBzb21ldGhpbmcgdG8gZG8u
KSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjYgMCBvYmoKPDwgL0xlbmd0aCAxNTkgPj4Kc3RyZWFtCkJUIC9GMSAyOCBUZiA3MiA3
MDAgVGQgKFBhZ2UgdGhyZWUpIFRqIEVUCkJUIC9GMSAxMyBUZiA3MiA2NjYgVGQgKFRoZSBsYXN0IG9uZS4pIFRqIEVUCkJUIC9G
MSAxMyBUZiA3MiA2MzIgVGQgKFRodW1ibmFpbHMgbmVlZCBtb3JlIHRoYW4gYSBzaW5nbGUgdGlsZS4pIFRqIEVUCmVuZHN0cmVh
bQplbmRvYmoKNyAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDYxMiA3OTJdIC9SZXNv
dXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDMgMCBSID4+ID4+IC9Db250ZW50cyA0IDAgUiA+PgplbmRvYmoKOCAwIG9iago8PCAvVHlw
ZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDYxMiA3OTJdIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDMg
MCBSID4+ID4+IC9Db250ZW50cyA1IDAgUiA+PgplbmRvYmoKOSAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9N
ZWRpYUJveCBbMCAwIDYxMiA3OTJdIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDMgMCBSID4+ID4+IC9Db250ZW50cyA2IDAg
UiA+PgplbmRvYmoKeHJlZgowIDEwCjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAw
MDAwIG4gCjAwMDAwMDAxMjcgMDAwMDAgbiAKMDAwMDAwMDE5NyAwMDAwMCBuIAowMDAwMDAwNDEwIDAwMDAwIG4gCjAwMDAwMDA2
MjUgMDAwMDAgbiAKMDAwMDAwMDgzNCAwMDAwMCBuIAowMDAwMDAwOTYwIDAwMDAwIG4gCjAwMDAwMDEwODYgMDAwMDAgbiAKdHJh
aWxlcgo8PCAvU2l6ZSAxMCAvUm9vdCAxIDAgUiAvSW5mbyA8PCAvVGl0bGUgKHBhcHlyYSBzYW1wbGUpIC9Qcm9kdWNlciAocGFw
eXJhIHNjcmlwdHMvbWFrZS1zYW1wbGUtcGRmLnRzKSA+PiA+PgpzdGFydHhyZWYKMTIxMgolJUVPRgo=`);
const sampleXlsx = decode(`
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`);
const g4Tiff = decode(`
SUkqACQAAAAmoHl///8guN///////////////+P////ABABADAAAAQMAAQAAAEYAAAABAQMAAQAAADIAAAACAQMAAQAAAAEAAAAD
AQMAAQAAAAQAAAAGAQMAAQAAAAEAAAARAQQAAQAAAAgAAAAWAQMAAQAAADIAAAAXAQQAAQAAABwAAAAaAQUAAQAAALoAAAAbAQUA
AQAAAMIAAAAcAQMAAQAAAAEAAAAoAQMAAQAAAAIAAAAAAAAALAEAAAEAAAAsAQAAAQAAAA==`);

const hasInk = (page) =>
  page.data.some((byte, index) => index % 4 !== 3 && byte !== 0xff);

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(
      pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding',
    );
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = Buffer.alloc(20);
    const fd = openSync(binaryPath, 'r');
    try {
      readSync(fd, header, 0, header.length, 0);
    } finally {
      closeSync(fd);
    }
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
    assert.equal(header[4], 2, 'binding must be 64-bit');
    assert.equal(header[5], 1, 'binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
    const optional = pkg.optionalDependencies ?? {};
    assert.ok(Object.keys(optional).length > 0, 'desktop platform optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      if (name.startsWith('@build-qube/papyra-native-')) {
        assert.equal(range, version, `optionalDependencies["${name}"] must track ${version}`);
      }
    }
  }
  for (const script of ['preinstall', 'install', 'postinstall']) {
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, script), `unexpected lifecycle script: ${script}`);
  }

  const api = requirePackage(upstream);
  assert.equal(api.runtime(), 'native');
  assert.equal(api.backendName(), 'hayro');
  for (const name of [
    'PdfDocument',
    'PageImage',
    'Workbook',
    'Sheet',
    'TiffImage',
    'ImageFormat',
    'loadWorkbook',
    'loadTiff',
    'encodeBitmap',
    'encodeBitmapSync',
    'reserveMemory',
    'configureThreadPool',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const binaryPath = join(packageDir, nativeBinary);
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      shared.some((file) => file === binaryPath.replaceAll('\\', '/')),
      `OpenHarmony loader did not select the packaged binding: ${shared.join(', ')}`,
    );
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not require the local binding: ${loaded.join(', ')}`,
    );
  }

  const pdf = api.PdfDocument.load(new Uint8Array(samplePdf));
  assert.equal(pdf.pageCount, 3);
  assert.equal(pdf.pdfVersion, '1.7');
  assert.deepEqual(pdf.pageSize(0), { width: 612, height: 792 });
  assert.equal(pdf.info().title, 'papyra sample');
  assert.equal(pdf.info().producer, 'papyra scripts/make-sample-pdf.ts');

  const syncPage = pdf.renderPage(0, 72);
  assert.equal(syncPage.format, 'rgba8');
  assert.equal(syncPage.width, 612);
  assert.equal(syncPage.height, 792);
  assert.equal(syncPage.stride, syncPage.width * 4);
  assert.equal(syncPage.data.length, syncPage.stride * syncPage.height);
  assert.ok(hasInk(syncPage), 'synchronous render produced a blank page');

  const asyncPage = await pdf.renderPageAsync(0, 72);
  assert.deepEqual(
    { width: asyncPage.width, height: asyncPage.height, stride: asyncPage.stride },
    { width: syncPage.width, height: syncPage.height, stride: syncPage.stride },
  );
  assert.deepEqual(asyncPage.data, syncPage.data, 'async render differs from sync render');

  const tile = await pdf.renderTileAsync(0, 72, 100, 120, 64, 48);
  assert.equal(tile.format, 'rgba8');
  assert.equal(tile.width, 64);
  assert.equal(tile.height, 48);
  assert.equal(tile.stride, 64 * 4);
  assert.equal(tile.data.length, tile.stride * 48);
  assert.ok(hasInk(tile), 'tile render produced a blank tile');

  const batch = await pdf.renderPagesAsync(0, 3, 48);
  assert.equal(batch.length, 3);
  for (const rendered of batch) {
    assert.equal(rendered.width, 408);
    assert.equal(rendered.height, 528);
    assert.ok(hasInk(rendered), 'batch render produced a blank page');
  }

  const text = await pdf.pageTextAsync(0);
  const lines = text.lines.map((line) => line.text);
  assert.ok(lines.includes('papyra'));
  assert.ok(lines.some((line) => line.includes('A sample document.')));
  assert.equal(text.undecodedGlyphs, 0);
  const allTexts = await pdf.pageTextsAsync(0, 3);
  assert.equal(allTexts.length, 3);
  assert.ok(allTexts[1].lines.some((line) => line.text.includes('Page two')));

  const svg = await pdf.renderPageSvgAsync(0, true);
  assert.match(svg, /^<svg /);
  assert.match(svg, /viewBox="0 0 612 792"/);
  assert.ok(svg.includes('</svg>'));

  const image = await pdf.renderPageImageAsync(0, 72);
  assert.equal(image.width, 612);
  assert.equal(image.height, 792);
  assert.equal(image.byteLength, 612 * 792 * 4);
  assert.equal(image.data, undefined);

  const png = await image.encode('png', 80);
  const syncPng = image.encodeSync('png', 80);
  assert.deepEqual(png, syncPng, 'sync and async PNG encoding differ');
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpeg = await image.encode('jpeg', 60);
  assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8]);
  const webp = await image.encode('webp', 80);
  assert.equal(Buffer.from(webp.subarray(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(webp.subarray(8, 12)).toString('ascii'), 'WEBP');
  const dataUrl = await image.toDataUrl('png');
  assert.match(dataUrl, /^data:image\/png;base64,/);

  const encodedViaImage = await image.encode('png');
  const encodedViaBitmap = await api.encodeBitmap(
    syncPage.data,
    syncPage.width,
    syncPage.height,
    syncPage.stride,
    'png',
  );
  const encodedViaBitmapSync = api.encodeBitmapSync(
    syncPage.data,
    syncPage.width,
    syncPage.height,
    syncPage.stride,
    'png',
  );
  assert.deepEqual(encodedViaBitmap, encodedViaImage);
  assert.deepEqual(encodedViaBitmapSync, encodedViaImage);

  await assert.rejects(
    () => pdf.renderTileAsync(0, 72, 0, 0, 65535, 1, true),
    /papyra\/too-large /,
  );

  const workbook = await api.loadWorkbook(new Uint8Array(sampleXlsx));
  assert.equal(workbook.format, 'xlsx');
  assert.equal(workbook.encoding, null);
  assert.equal(workbook.delimiter, null);
  assert.deepEqual(workbook.sheets, [
    { name: 'Summary', kind: 'worksheet', visibility: 'visible' },
    { name: 'Hidden', kind: 'worksheet', visibility: 'hidden' },
  ]);
  const sheet = await workbook.sheet(0);
  assert.equal(sheet.name, 'Summary');
  assert.equal(sheet.rows, 5);
  assert.equal(sheet.cols, 4);
  assert.equal(sheet.truncated, false);
  const window = sheet.window(0, 5, 0, 4);
  assert.equal(window.rows, 5);
  assert.equal(window.cols, 4);
  assert.deepEqual([...window.kinds], [2, 2, 2, 2, 2, 1, 1, 4, 2, 1, 1, 4, 2, 0, 1, 0, 3, 3, 6, 0]);
  assert.equal(window.numbers[5], 12);
  assert.equal(window.numbers[6], 0.25);
  assert.equal(window.numbers[14], 23);
  assert.ok(Number.isNaN(window.numbers[0]));
  assert.equal(window.text, 'ItemQtyPriceDueBolts120.252024-03-15Nuts — M82000.12024-03-15 13:30:00Total23TRUEFALSE#DIV/0!');
  assert.equal(window.offsets.length, 21);

  const csv = await api.loadWorkbook(new Uint8Array(Buffer.from('name,value\nalpha,1\nbeta,2\n')));
  assert.equal(csv.format, 'csv');
  assert.equal(csv.delimiter, ',');
  assert.equal(csv.encoding, 'UTF-8');
  const csvSheet = await csv.sheet(0);
  assert.equal(csvSheet.name, 'Sheet1');
  assert.equal(csvSheet.rows, 3);
  assert.equal(csvSheet.cols, 2);
  const csvWindow = csvSheet.window(0, 3, 0, 2);
  assert.equal(csvWindow.text, 'namevaluealpha1beta2');
  assert.equal(csvWindow.numbers[3], 1);
  assert.equal(csvWindow.numbers[5], 2);
  const semicolon = await api.loadWorkbook(new Uint8Array(Buffer.from('a;b\n1;2\n')), {
    format: 'csv',
    delimiter: ';',
  });
  assert.equal(semicolon.delimiter, ';');

  const tiff = await api.loadTiff(new Uint8Array(g4Tiff));
  assert.equal(tiff.pages.length, 1);
  assert.deepEqual(tiff.pages[0], {
    width: 70,
    height: 50,
    xDpi: 300,
    yDpi: 300,
    compression: 'ccitt-g4',
    bitsPerSample: 1,
    samplesPerPixel: 1,
    orientation: 1,
  });
  const renderedTiff = await tiff.renderPage(0, { maxPixels: 1000000, maxWidth: 4096 });
  assert.equal(renderedTiff.format, 'rgba8');
  assert.equal(renderedTiff.width, 70);
  assert.equal(renderedTiff.height, 50);
  assert.ok(hasInk(renderedTiff), 'TIFF render produced a blank page');
  const reducedTiff = await tiff.renderPage(0, { maxWidth: 35, maxPixels: 1000000 });
  assert.equal(reducedTiff.width, 35);
  assert.equal(reducedTiff.height, 25);

  return {
    result: {
      runtime: 'native',
      backend: 'hayro',
      pdfPages: 3,
      pdfVersion: '1.7',
      syncAsyncEqual: true,
      textLines: lines.length,
      batchPages: batch.length,
      encodedFormats: ['png', 'jpeg', 'webp'],
      bitmapEncodingMatches: true,
      workbookSheets: workbook.sheets.length,
      csvRows: csvSheet.rows,
      tiffPages: tiff.pages.length,
      tiffCompression: tiff.pages[0].compression,
      nativeBinding: true,
    },
    assets: [],
  };
}
