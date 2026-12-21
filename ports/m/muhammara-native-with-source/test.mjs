import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@muhammara/native-with-source';
const portPackage = '@ohos-npm-ports/muhammara-native-with-source';

function prebuildDirectory(packageRoot) {
  if (process.platform === 'linux') {
    const report = process.report.getReport();
    const libc = report.header && report.header.glibcVersionRuntime ? 'glibc' : 'musl';
    return join(packageRoot, 'prebuilds', `linux-${process.arch}-${libc}`);
  }
  return join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`);
}

export default function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.scripts && pkg.scripts.install, undefined, 'install script must be absent');
    assert.equal(pkg.scripts && pkg.scripts.package, undefined, 'node-pre-gyp package script must be absent');
    assert.equal(
      pkg.dependencies && pkg.dependencies['@mapbox/node-pre-gyp'],
      undefined,
      'node-pre-gyp dependency must be absent',
    );
    assert.ok(
      pkg.dependencies && pkg.dependencies['@muhammara/native-core'],
      'native-core wrapper dependency must remain',
    );
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.ok(pkg.files.includes('prebuilds'), 'prebuilds must be published');
    assert.ok(pkg.files.includes('src'), 'native sources must be published');
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not trigger implicit node-gyp rebuilds');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not be published');
    assert.ok(!('binary' in pkg), 'node-pre-gyp binary metadata must be absent');
  }

  const muhammara = requirePackage(upstream);
  assert.equal(typeof muhammara.createWriter, 'function');
  assert.equal(typeof muhammara.createReader, 'function');
  assert.equal(typeof muhammara.createWriterToModify, 'function');
  assert.equal(typeof muhammara.recrypt, 'function');
  assert.equal(typeof muhammara.recryptAsync, 'function');
  assert.equal(typeof muhammara.Recipe, 'function');
  assert.equal(muhammara.TextDirection.RTL, 'rtl');
  assert.match(
    Function.prototype.toString.call(muhammara.createWriter),
    /\[native code\]/,
    'the native addon must be loaded',
  );

  if (mode === 'overrides') {
    const prebuild = join(prebuildDirectory(packageRoot), 'muhammara.node');
    assert.ok(existsSync(prebuild), `missing packaged prebuild: ${prebuild}`);
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'the native addon must be a regular file');
    assert.ok(stat.size > 0, 'the native addon must not be empty');
    assert.equal(requirePackage(prebuild), muhammara, 'the loader must select the packaged prebuild');
  }

  const coreManifestPath = resolvePackage('@muhammara/native-core/package.json');
  const fontPath = join(dirname(coreManifestPath), 'fonts', 'arial.ttf');
  assert.ok(existsSync(fontPath), 'native-core must provide its fonts');

  const temporary = mkdtempSync(join(projectDir, '.muhammara-native-test-'));
  try {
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
    const extracted = reader.extractPageText(0);
    assert.deepEqual(
      extracted.map((element) => element.text),
      ['OpenHarmony PDF'],
    );
    reader.end();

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
    const modifiedReader = muhammara.createReader(modifiedPath);
    assert.equal(modifiedReader.getPagesCount(), 1);
    modifiedReader.end();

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
    recipeReader.end();

    // Encryption and recryption exercise the bundled OpenSSL implementation.
    const encryptedPath = join(temporary, 'encrypted.pdf');
    const encryptedWriter = muhammara.createWriter(encryptedPath, {
      version: muhammara.ePDFVersion16,
      userPassword: 'user',
      ownerPassword: 'owner',
    });
    encryptedWriter.getDocumentContext().getInfoDictionary().title = 'Encrypted';
    const encryptedPage = encryptedWriter.createPage(0, 0, 100, 100);
    encryptedWriter.startPageContentContext(encryptedPage).re(0, 0, 10, 10).f();
    encryptedWriter.writePage(encryptedPage);
    encryptedWriter.end();
    const encryptedReader = muhammara.createReader(encryptedPath, { password: 'user' });
    assert.equal(encryptedReader.isEncrypted(), true);
    assert.equal(encryptedReader.getPagesCount(), 1);
    const encryptedInfo = encryptedReader.queryDictionaryObject(
      encryptedReader.getTrailer(),
      'Info',
    );
    assert.equal(
      encryptedReader.queryDictionaryObject(encryptedInfo, 'Title').toText(),
      'Encrypted',
    );
    encryptedReader.end();
    const decryptedPath = join(temporary, 'decrypted.pdf');
    muhammara.recrypt(encryptedPath, decryptedPath, { password: 'user' });
    const decryptedReader = muhammara.createReader(decryptedPath);
    assert.equal(decryptedReader.isEncrypted(), false);
    assert.equal(decryptedReader.getPagesCount(), 1);
    decryptedReader.end();

    return {
      result: {
        native: true,
        pdfHeader: pdfBytes.subarray(0, 8).toString(),
        pages: 1,
        mediaBox,
        rawText: true,
        extractedText: extracted[0].text,
        streamRead: 5,
        modified: { pages: 1, grew: true },
        recipe: { pages: 1, author: 'Port', title: 'OpenHarmony' },
        encrypted: { decrypted: true, pages: 1, title: 'Encrypted' },
      },
      assets: [],
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
