import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createWriteStream, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const upstream = '@storyteller/align';
const portPackage = '@ohos-npm-ports/storyteller-align';
const ghostStoryPackage = '@ohos-npm-ports/storyteller-align-ghost-story';
const transformersPackage = '@ohos-npm-ports/storyteller-align-transformers';

function readZipEntry(archive, wanted) {
  let eocd = -1;
  for (let index = archive.length - 22; index >= Math.max(0, archive.length - 65557); index -= 1) {
    if (archive.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  assert.ok(eocd >= 0, 'EPUB must contain an end-of-central-directory record');
  const count = archive.readUInt16LE(eocd + 10);
  let offset = archive.readUInt32LE(eocd + 16);
  for (let entry = 0; entry < count; entry += 1) {
    assert.equal(archive.readUInt32LE(offset), 0x02014b50, 'corrupt ZIP central directory');
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (name === wanted) {
      assert.equal(archive.readUInt32LE(localOffset), 0x04034b50, 'corrupt ZIP local header');
      const localNameLength = archive.readUInt16LE(localOffset + 26);
      const localExtraLength = archive.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const data = archive.subarray(start, start + compressedSize);
      if (method === 0) return data.toString('utf8');
      if (method === 8) return inflateRawSync(data).toString('utf8');
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`Missing ZIP entry: ${wanted}`);
}

async function writeEpub(destination, ZipFile) {
  const zip = new ZipFile();
  zip.addBuffer(Buffer.from('application/epub+zip'), 'mimetype', { compress: false });
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`), 'META-INF/container.xml');
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:11111111-1111-4111-8111-111111111111</dc:identifier>
    <dc:title>Port Test Book</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2024-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter1"/></spine>
</package>`), 'OEBPS/content.opf');
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head><title>Contents</title></head>
<body><nav epub:type="toc"><ol><li><a href="chapter1.xhtml">Chapter One</a></li></ol></nav></body>
</html>`), 'OEBPS/nav.xhtml');
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head><title>Chapter One</title></head>
<body>
<h1>Chapter One</h1>
<p>Hello world. This is a test sentence. Another sentence follows here.</p>
</body>
</html>`), 'OEBPS/chapter1.xhtml');
  zip.end();
  await new Promise((resolve, reject) => {
    const stream = createWriteStream(destination);
    stream.on('error', reject);
    stream.on('close', resolve);
    zip.outputStream.on('error', reject);
    zip.outputStream.pipe(stream);
  });
}

export default async function test({ importPackage, run, projectDir, mode, version, revision }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'), 'installed port must support openharmony');
    assert.equal(pkg.scripts?.install, 'node-gyp-build', 'node-gyp-build install hook must remain');
    for (const script of ['compile', 'build', 'prepack', 'test', 'test:watch']) {
      assert.equal(pkg.scripts?.[script], undefined, `development script ${script} must be removed`);
    }
    assert.equal(
      pkg.dependencies['@storyteller/ghost-story'],
      `npm:${ghostStoryPackage}@${version}-${revision}`,
      'ghost-story must resolve to the ported package',
    );
    assert.ok(pkg.dependencies['@node-rs/crc32-wasm32-wasi'], 'WASI CRC32 fallback dependency is required');
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', '@storyteller-platform+align.node');
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
  }

  const api = await importPackage('@storyteller/align');
  for (const name of [
    'align', 'assembleReport', 'ctcAlign', 'collapseRanges', 'emit', 'emptyReport',
    'markup', 'planAudioChapters', 'processAudiobook', 'readTrackSource',
    'transcribe', 'upgradeEpub',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export: ${name}`);
  }
  const emptyReport = api.emptyReport();
  assert.equal(emptyReport.version, api.REPORT_VERSION);
  assert.deepEqual(emptyReport.spans, []);

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const shared = process.report.getReport().sharedObjects.map((entry) => entry.replaceAll('\\', '/'));
    assert.ok(
      shared.some((entry) => entry.includes('/prebuilds/openharmony-arm64/')),
      'OpenHarmony native addon must be loaded by the installed package',
    );
  }

  const reportModule = await importPackage('@storyteller/align/report');
  assert.equal(reportModule.REPORT_VERSION, api.REPORT_VERSION);
  assert.equal(typeof reportModule.emptyReport, 'function');
  const exclusions = await importPackage('@storyteller/align/exclusions');
  assert.equal(typeof exclusions.classifySpine, 'function');
  const emissions = await importPackage('@storyteller/align/emissions');
  assert.equal(typeof emissions.secondsToFrames, 'function');
  const readium = await importPackage('@storyteller/align/readium');
  assert.equal(typeof readium.generateReadiumManifest, 'function');

  const errorAlignModule = await import(pathToFileURL(join(packageDir, 'dist/errorAlign/errorAlign.js')).href);
  const nativeModule = await import(pathToFileURL(join(packageDir, 'dist/errorAlign/native.js')).href);
  assert.deepEqual(
    nativeModule.computeLevenshteinDistanceMatrix(['a', 'b'], ['a', 'c']),
    [[0, 1, 2], [1, 0, 1], [2, 1, 1]],
  );
  assert.deepEqual(
    nativeModule.computeErrorAlignDistanceMatrix(['a', 'b'], ['a', 'c']),
    [[0, 1, 2], [1, 0, 1], [2, 1, 2]],
  );
  const backtrace = nativeModule.computeLevenshteinDistanceMatrix(['a', 'b'], ['a', 'c'], true);
  assert.ok(Array.isArray(backtrace.scoreMatrix) && Array.isArray(backtrace.backtraceMatrix));
  const alignments = errorAlignModule.errorAlign(
    'the quick brown fox jumps over the lazy dog',
    'the quik brown fox jumped over a lazy dog',
  );
  assert.deepEqual(
    alignments.map(({ opType, ref, hyp }) => ({ opType, ref, hyp })),
    [
      { opType: 'MATCH', ref: 'the', hyp: 'the' },
      { opType: 'SUBSTITUTE', ref: 'quick', hyp: 'quik' },
      { opType: 'MATCH', ref: 'brown', hyp: 'brown' },
      { opType: 'MATCH', ref: 'fox', hyp: 'fox' },
      { opType: 'SUBSTITUTE', ref: 'jumps', hyp: 'jumped' },
      { opType: 'MATCH', ref: 'over', hyp: 'over' },
      { opType: 'SUBSTITUTE', ref: 'the', hyp: 'a' },
      { opType: 'MATCH', ref: 'lazy', hyp: 'lazy' },
      { opType: 'MATCH', ref: 'dog', hyp: 'dog' },
    ],
  );

  const requireFromPackage = createRequire(join(packageDir, 'package.json'));
  const ghostEntry = requireFromPackage.resolve('@storyteller/ghost-story');
  const ghostDir = dirname(dirname(ghostEntry));
  const ghostPkg = JSON.parse(readFileSync(join(ghostDir, 'package.json'), 'utf8'));
  const requireFromGhost = createRequire(join(ghostDir, 'package.json'));
  const transformersEntry = requireFromGhost.resolve('@huggingface/transformers');
  const transformersPkg = JSON.parse(readFileSync(join(dirname(dirname(transformersEntry)), 'package.json'), 'utf8'));
  if (mode === 'overrides') {
    assert.ok(Array.isArray(ghostPkg.os) && ghostPkg.os.includes('openharmony'), 'ghost-story fork must support openharmony');
    assert.equal(ghostPkg.scripts, undefined, 'ghost-story fork scripts must be removed');
    assert.equal(
      ghostPkg.dependencies?.['@huggingface/transformers'],
      `npm:${transformersPackage}@${version}-${revision}`,
      'ghost-story must resolve transformers from the ported package',
    );
    assert.equal(ghostPkg.dependencies?.['onnxruntime-node'], undefined);
    assert.equal(typeof ghostPkg.optionalDependencies?.['onnxruntime-node'], 'string');
    assert.equal(transformersPkg.scripts, undefined, 'transformers fork scripts must be removed');
    assert.equal(transformersPkg.dependencies?.['onnxruntime-node'], undefined);
    assert.equal(typeof transformersPkg.optionalDependencies?.['onnxruntime-node'], 'string');
  }
  const ghostConstants = await importPackage('@storyteller/ghost-story/constants');
  assert.ok(Array.isArray(ghostConstants.WHISPER_MODELS));

  const cli = join(packageDir, 'dist/cli/bin.js');
  const cliVersion = run(process.execPath, [cli, '--version'], { cwd: projectDir, capture: true }).stdout.trim();
  assert.equal(cliVersion, mode === 'overrides' ? `${version}-${revision}` : version);
  const help = run(process.execPath, [cli, '--help'], { cwd: projectDir, capture: true }).stdout;
  assert.ok(help.includes('Usage:'), 'CLI help must print usage');
  assert.ok(help.includes('stalign'), 'CLI help must mention stalign');

  const temporary = mkdtempSync(join(tmpdir(), 'storyteller-align-test-'));
  try {
    const input = join(temporary, 'input.epub');
    const output = join(temporary, 'output.epub');
    const { ZipFile } = requireFromPackage('yazl');
    await writeEpub(input, ZipFile);
    run(process.execPath, [cli, 'markup', '--language', 'en', '--no-progress', input, output], {
      cwd: projectDir,
      capture: true,
    });
    const chapter = readZipEntry(readFileSync(output), 'OEBPS/chapter1.xhtml');
    assert.ok(chapter.includes('storyteller:sentence-span'), 'markup must wrap sentences');
    assert.ok(chapter.includes('Hello world.'));
    assert.ok(chapter.includes('Another sentence follows here.'));
    const spans = (chapter.match(/epub:type="storyteller:sentence-span"/g) ?? []).length;
    assert.equal(spans, 4, 'markup must wrap the heading and three sentences');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  return {
    result: {
      exports: true,
      nativeAlign: true,
      subpaths: true,
      ghostStory: true,
      cli: true,
      markup: true,
    },
    assets: [],
  };
}
