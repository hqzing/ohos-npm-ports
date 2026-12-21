// @test-platforms: openharmony
// @test-platform-reason: The port publishes source-built OpenHarmony arm64 libzim and addon artifacts; no desktop prebuilds are bundled, so functional verification runs on the target platform while desktop consumers would use upstream.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@openzim/libzim';
const portPackage = '@ohos-npm-ports/openzim-libzim';
const requiredNativeFiles = [
  'zim_binding.node',
  'libzim.so.9',
  'libxapian.so.45',
  'libicuuc.so.78',
  'libicui18n.so.78',
  'libicudata.so.78',
  'libzstd.so.1',
  'liblzma.so.5',
  'libuuid.so.1',
  'libz.so.1',
  'libintl.so.8',
  'libmuslext.so.1',
];

export default async function test({ importPackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'install-time scripts must be removed');
    assert.deepEqual(pkg.files, ['dist', 'build/Release']);
    assert.ok(pkg.dependencies?.bindings, 'runtime bindings dependency must remain');
    for (const name of ['node-addon-api', 'node-gyp']) {
      assert.equal(pkg.dependencies?.[name], undefined, `build dependency must be removed: ${name}`);
    }
    const nativeDirectory = join(packageRoot, 'build', 'Release');
    for (const name of requiredNativeFiles) {
      const file = join(nativeDirectory, name);
      assert.ok(existsSync(file), `missing installed OpenHarmony artifact: ${name}`);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `OpenHarmony artifact must be a regular file: ${name}`);
      assert.ok(stat.size > 0, `OpenHarmony artifact is empty: ${name}`);
      const header = readFileSync(file).subarray(0, 20);
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', `${name} must be ELF`);
      assert.equal(header[4], 2, `${name} must be 64-bit`);
      assert.equal(header[5], 1, `${name} must be little-endian`);
      assert.equal(header.readUInt16LE(18), 183, `${name} must target AArch64`);
    }
  }

  const zim = await importPackage(upstream);
  for (const name of [
    'Archive',
    'OpenConfig',
    'Entry',
    'IntegrityCheck',
    'Compression',
    'IllustrationInfo',
    'Blob',
    'Searcher',
    'Query',
    'SuggestionSearcher',
    'Creator',
    'StringProvider',
    'FileProvider',
    'StringItem',
    'FileItem',
  ]) {
    assert.equal(typeof zim[name], 'function', `missing public export ${name}`);
  }
  assert.equal(typeof zim.getClusterCacheMaxSize, 'function');
  assert.equal(typeof zim.getClusterCacheCurrentSize, 'function');
  assert.equal(typeof zim.setClusterCacheMaxSize, 'function');
  assert.deepEqual(Object.keys(zim.IntegrityCheck).sort(), [
    'CHECKSUM',
    'CLUSTER_PTRS',
    'COUNT',
    'DIRENT_MIMETYPES',
    'DIRENT_ORDER',
    'DIRENT_PTRS',
    'TITLE_INDEX',
  ]);
  assert.deepEqual(Object.keys(zim.Compression).sort(), ['None', 'Zstd']);
  for (const symbol of Object.values(zim.Compression)) assert.equal(typeof symbol, 'symbol');

  if (mode === 'overrides') {
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    for (const name of ['zim_binding.node', 'libzim.so.9', 'libxapian.so.45', 'libicudata.so.78']) {
      const expected = join(packageRoot, 'build', 'Release', name).replaceAll('\\', '/');
      assert.ok(shared.includes(expected), `bundled library was not loaded from the installed package: ${name}`);
    }
  }

  const blob = new zim.Blob('hello world');
  assert.equal(blob.size, 11);
  assert.equal(blob.data.toString(), 'hello world');
  const provider = new zim.StringProvider('provider-data');
  assert.equal(provider.size, 13);
  assert.equal(provider.feed().data.toString(), 'provider-data');
  assert.equal(provider.feed().size, 0);
  const previousCacheSize = zim.getClusterCacheMaxSize();
  assert.equal(typeof previousCacheSize, 'number');
  assert.equal(typeof zim.getClusterCacheCurrentSize(), 'number');
  zim.setClusterCacheMaxSize(previousCacheSize);
  assert.equal(zim.getClusterCacheMaxSize(), previousCacheSize);

  const temporary = mkdtempSync(join(tmpdir(), 'openzim-libzim-port-'));
  try {
    const inputPath = join(temporary, 'file-item.txt');
    writeFileSync(inputPath, 'file item payload');
    const zimPath = join(temporary, 'port-test.zim');
    const creator = new zim.Creator()
      .configCompression(zim.Compression.Zstd)
      .configClusterSize(2048)
      .configNbWorkers(1)
      .configIndexing(true, 'en');
    assert.equal(creator.startZimCreation(zimPath), creator);
    for (let index = 0; index < 3; index += 1) {
      await creator.addItem(
        new zim.StringItem(
          `file${index}`,
          'text/plain',
          `Hello world ${index}`,
          { FRONT_ARTICLE: 1, COMPRESS: 1 },
          `<h1>Hello world ${index}</h1> content ${index}`,
        ),
      );
    }
    await creator.addItem({
      path: 'searchable',
      mimeType: 'text/plain',
      title: 'Quokka Article',
      hints: { FRONT_ARTICLE: 1, COMPRESS: 1 },
      hasIndexData: true,
      getIndexData() {
        return {
          hasIndexData: true,
          title: 'Quokka Article',
          content: 'extraordinary quokka appears here',
          keywords: 'quokka',
          wordcount: 4,
        };
      },
      getContentProvider() {
        const content = 'searchable-content';
        let sent = false;
        return {
          size: content.length,
          feed() {
            if (sent) return new zim.Blob();
            sent = true;
            return new zim.Blob(content);
          },
        };
      },
    });
    await creator.addItem(
      new zim.FileItem('file-item', 'text/plain', 'File Item', { FRONT_ARTICLE: 1 }, inputPath),
    );
    creator.addMetadata('Title', 'Libzim Port Test');
    creator.addRedirection('redirect/home', 'Home redirect', 'file0', { COMPRESS: 1 });
    creator.setMainPath('file0');
    creator.setUuid('1234567890ABCDEF');
    await creator.finishZimCreation();

    const archive = new zim.Archive(zimPath);
    assert.equal(archive.entryCount, 6);
    assert.equal(archive.articleCount, 5);
    assert.equal(archive.hasFulltextIndex(), true);
    assert.equal(archive.hasTitleIndex(), true);
    assert.equal(archive.getMetadata('Title'), 'Libzim Port Test');
    assert.equal(archive.uuid, '31323334-3536-3738-3930-414243444546');
    assert.equal(archive.getEntryByPath('file2').item.data.toString(), '<h1>Hello world 2</h1> content 2');
    assert.equal(archive.getEntryByPath('searchable').item.data.toString(), 'searchable-content');
    assert.equal(archive.getEntryByPath('file-item').item.data.toString(), 'file item payload');
    assert.equal(archive.getEntryByPath('redirect/home').isRedirect, true);
    assert.equal(archive.getEntryByPath('redirect/home').redirect.path, 'file0');
    assert.equal(archive.mainEntry.isRedirect, true);
    assert.equal(archive.mainEntry.redirect.path, 'file0');
    assert.equal(archive.check(), true);
    assert.equal(zim.Archive.validate(zimPath, [zim.IntegrityCheck.CHECKSUM]), true);

    const configured = new zim.Archive(
      zimPath,
      new zim.OpenConfig().preloadXapianDb(true).preloadDirentRanges(512),
    );
    assert.equal(configured.entryCount, 6);

    const suggestionSearch = new zim.SuggestionSearcher(archive).suggest('hello');
    const suggestions = suggestionSearch.getResults(0, 10);
    assert.equal(suggestions.size, 3);
    assert.deepEqual(
      [...suggestions].map((entry) => entry.path).sort(),
      ['file0', 'file1', 'file2'],
    );

    const search = new zim.Searcher(archive).search(new zim.Query('quokka'));
    assert.equal(search.estimatedMatches, 1);
    const results = search.getResults(0, 10);
    assert.equal(results.size, 1);
    const [result] = [...results];
    assert.equal(result.path, 'searchable');
    assert.equal(result.title, 'Quokka Article');

    const preloadedSearch = new zim.Searcher(configured).search(new zim.Query('quokka'));
    assert.equal(preloadedSearch.getResults(0, 10).size, 1);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddon: 'build/Release/zim_binding.node',
        entryCount: archive.entryCount,
        articleCount: archive.articleCount,
        fulltextIndex: archive.hasFulltextIndex(),
        titleIndex: archive.hasTitleIndex(),
        suggestionResults: suggestions.size,
        searchResults: results.size,
        metadataTitle: archive.getMetadata('Title'),
        binaryRoundTrip: true,
        checksumValid: true,
      },
      assets: [],
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
