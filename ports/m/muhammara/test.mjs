import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'muhammara';
const portPackage = '@ohos-npm-ports/muhammara';

function prebuildDirectory(packageRoot) {
  if (process.platform === 'linux') {
    const report = process.report.getReport();
    const libc = report.header && report.header.glibcVersionRuntime ? 'glibc' : 'musl';
    return join(packageRoot, 'prebuilds', `linux-${process.arch}-${libc}`);
  }
  return join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`);
}

export default function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage('muhammara/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRoot = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.equal(pkg.scripts && pkg.scripts.install, undefined, 'install script must be absent');
    assert.equal(pkg.dependencies && pkg.dependencies['@mapbox/node-pre-gyp'], undefined, 'node-pre-gyp dependency must be absent');
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    assert.ok(!pkg.files.includes('src'), 'src must not be published');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    const prebuild = join(
      prebuildDirectory(packageRoot),
      `muhammara-${process.versions.modules}.node`,
    );
    assert.ok(existsSync(prebuild), `missing packaged prebuild: ${prebuild}`);
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'the native addon must be a regular file');
    assert.ok(stat.size > 0, 'the native addon must not be empty');
    assert.equal(requirePackage(prebuild), requirePackage(upstream), 'the loader must select the packaged prebuild');
  }

  const muhammara = requirePackage(upstream);
  assert.equal(typeof muhammara.createWriter, 'function');
  assert.equal(typeof muhammara.createReader, 'function');
  assert.equal(typeof muhammara.createWriterToModify, 'function');
  assert.equal(typeof muhammara.recrypt, 'function');
  assert.equal(typeof muhammara.Recipe, 'function');
  assert.match(
    Function.prototype.toString.call(muhammara.createWriter),
    /\[native code\]/,
    'the native addon must be loaded',
  );

  const temporary = mkdtempSync(join(projectDir, '.muhammara-test-'));
  try {
    const fontPath = join(packageRoot, 'fonts', 'arial.ttf');
    const outputPath = join(temporary, 'open-harmony.pdf');
    const writer = muhammara.createWriter(outputPath, {
      version: muhammara.ePDFVersion16,
      compress: false,
    });
    const page = writer.createPage(0, 0, 595, 842);
    const content = writer.startPageContentContext(page);
    content
      .BT()
      .Tf(writer.getFontForFile(fontPath), 18)
      .Tm(1, 0, 0, 1, 72, 720)
      .Tj('OpenHarmony PDF')
      .ET();
    writer.writePage(page).end();

    const pdfBytes = readFileSync(outputPath);
    assert.equal(pdfBytes.subarray(0, 8).toString(), '%PDF-1.6');
    assert.ok(pdfBytes.includes(Buffer.from('OpenHarmony PDF')), 'uncompressed text must be present');

    const reader = muhammara.createReader(outputPath);
    assert.equal(reader.getPagesCount(), 1);
    const mediaBox = reader.parsePage(0).getMediaBox();
    assert.deepEqual(mediaBox, [0, 0, 595, 842]);

    const readStream = new muhammara.PDFRStreamForBuffer(pdfBytes);
    assert.equal(readStream.read(5).length, 5);

    const sourceStream = new muhammara.PDFRStreamForBuffer(pdfBytes);
    const targetStream = new muhammara.PDFWStreamForBuffer();
    const modifyWriter = muhammara.createWriterToModify(sourceStream, targetStream);
    const modifier = new muhammara.PDFPageModifier(modifyWriter, 0);
    modifier
      .startContext()
      .getContext()
      .writeText('Added', 72, 680, {
        font: modifyWriter.getFontForFile(fontPath),
        size: 12,
        colorspace: 'gray',
        color: 0,
      });
    modifier.endContext().writePage();
    modifyWriter.end();
    assert.ok(Buffer.isBuffer(targetStream.buffer), 'modification must produce a PDF buffer');
    assert.equal(targetStream.buffer.subarray(0, 8).toString(), '%PDF-1.6');
    assert.ok(targetStream.buffer.length > pdfBytes.length, 'modified PDF must contain the added text');
    const modifiedPath = join(temporary, 'modified.pdf');
    writeFileSync(modifiedPath, targetStream.buffer);
    assert.equal(muhammara.createReader(modifiedPath).getPagesCount(), 1);

    const recipe = new muhammara.Recipe(Buffer.from('new'), null, {
      version: 1.6,
      author: 'Port',
      title: 'OpenHarmony',
    });
    let recipeBuffer;
    recipe
      .createPage('letter')
      .text('Recipe OpenHarmony', 50, 50, { fontSize: 18, font: 'Helvetica' })
      .endPage()
      .endPDF((output) => {
        recipeBuffer = output;
      });
    assert.ok(Buffer.isBuffer(recipeBuffer), 'recipe must produce a PDF buffer');
    assert.equal(recipeBuffer.subarray(0, 5).toString(), '%PDF-');
    const recipePath = join(temporary, 'recipe.pdf');
    writeFileSync(recipePath, recipeBuffer);
    const recipeReader = muhammara.createReader(recipePath);
    assert.equal(recipeReader.getPagesCount(), 1);
    const info = recipeReader
      .queryDictionaryObject(recipeReader.getTrailer(), 'Info')
      .toJSObject();
    assert.equal(info.Author.value, 'Port');
    assert.equal(info.Title.value, 'OpenHarmony');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        pdfHeader: pdfBytes.subarray(0, 8).toString(),
        pages: 1,
        mediaBox,
        rawText: true,
        streamRead: 5,
        modified: { pages: 1, grew: true },
        recipe: { pages: 1, author: 'Port', title: 'OpenHarmony' },
      },
      assets: [],
    };
  } finally {
    if (process.platform !== 'win32') rmSync(temporary, { recursive: true, force: true });
  }
}
