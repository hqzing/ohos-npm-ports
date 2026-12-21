// @test-platforms: openharmony
// @test-platform-reason: This port ships a source-built OpenHarmony AArch64 addon and static SWORD library; desktop consumers have no matching prebuild and upstream compiles from source during install.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const upstream = 'node-sword-interface';
const portPackage = '@ohos-npm-ports/node-sword-interface';

const fixtureVerses = [
  'In the beginning God created the heaven and the earth.',
  'And the earth was without form, and void.',
  'And God said, Let there be light: and there was light.',
];

function createSwordHome(baseDir) {
  const home = join(baseDir, 'home');
  const swordDir = join(home, '.sword');
  const moduleDir = join(swordDir, 'modules/texts/rawtext/test');
  mkdirSync(join(swordDir, 'mods.d'), { recursive: true });
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(swordDir, 'mods.d/test.conf'), [
    '[Test]',
    'DataPath=./modules/texts/rawtext/test/',
    'ModDrv=RawText',
    'Encoding=UTF-8',
    'Lang=en',
    'Version=1.0',
    'Description=Test Bible',
    '',
  ].join('\n'));
  let text = '';
  const index = Buffer.alloc(6 * 40000);
  for (const [offset, verse] of fixtureVerses.entries()) {
    const start = Buffer.byteLength(text);
    text += `${verse}\n`;
    index.writeUInt32LE(start, (4 + offset) * 6);
    index.writeUInt16LE(Buffer.byteLength(verse), (4 + offset) * 6 + 4);
  }
  writeFileSync(join(moduleDir, 'ot'), text);
  writeFileSync(join(moduleDir, 'ot.vss'), index);
  writeFileSync(join(moduleDir, 'nt'), '');
  writeFileSync(join(moduleDir, 'nt.vss'), Buffer.alloc(6 * 40000));
  return home;
}

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createTarGz(entries) {
  const chunks = [];
  for (const [name, data] of Object.entries(entries)) {
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header[156] = 0x30;
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    chunks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

function createStoredZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const nameBuffer = Buffer.from(name);
    const checksum = crc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    local.push(localHeader, nameBuffer, data);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + data.length;
  }
  const centralDirectory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralDirectory, end]);
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision, run }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = join(manifestPath, '..');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.gypfile, false);
  assert.equal(pkg.scripts?.install, undefined);
  assert.equal(pkg.scripts?.postinstall, undefined);
  for (const entry of ['index.js', 'node_https_handler.js', 'locales.d', 'prebuilds']) {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(entry), `missing published file entry: ${entry}`);
  }

  const prebuilt = join(packageDir, 'prebuilds/openharmony-arm64/node_sword_interface.node');
  assert.ok(existsSync(prebuilt), `missing OpenHarmony addon: ${prebuilt}`);
  const stat = lstatSync(prebuilt);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  const header = readFileSync(prebuilt).subarray(0, 20);
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
  assert.equal(header[4], 2, 'OpenHarmony addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');

  const NodeSwordInterface = requirePackage(upstream);
  assert.equal(typeof NodeSwordInterface, 'function');
  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.some((file) => file.endsWith('/prebuilds/openharmony-arm64/node_sword_interface.node')),
    `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
  );

  const temporary = mkdtempSync(join(projectDir, 'node-sword-interface-test-'));
  try {
    const emptyHome = join(temporary, 'empty-home');
    mkdirSync(emptyHome, { recursive: true });
    const empty = new NodeSwordInterface(emptyHome);
    assert.match(empty.getSwordVersion(), /^1\.9\.0/);
    assert.equal(empty.getSwordPath(), join(emptyHome, '.sword'));
    assert.equal(empty.repositoryConfigExisting(), false);
    assert.deepEqual(empty.getRepoNames(), []);
    assert.deepEqual(empty.getAllLocalModules('BIBLE'), []);

    const home = createSwordHome(temporary);
    const nsi = new NodeSwordInterface(home);
    assert.equal(nsi.getSwordPath(), join(home, '.sword'));
    const modules = nsi.getAllLocalModules('BIBLE');
    assert.equal(modules.length, 1);
    assert.equal(modules[0].name, 'Test');
    assert.equal(modules[0].type, 'Biblical Texts');
    assert.equal(modules[0].description, 'Test Bible');
    assert.equal(modules[0].language, 'en');
    assert.equal(modules[0].inUserDir, true);
    const local = nsi.getLocalModule('Test');
    assert.equal(local.name, 'Test');
    assert.equal(local.version, '1.0');
    assert.equal(nsi.getLocalModule('Missing'), undefined);
    assert.deepEqual(nsi.getAllLocalModules('DICT'), []);

    assert.deepEqual(nsi.getBookList('Test'), ['Gen']);
    assert.equal(nsi.moduleHasBook('Test', 'Gen'), true);
    assert.equal(nsi.moduleHasBook('Test', 'John'), false);
    assert.equal(nsi.getBookChapterCount('Test', 'Gen'), 50);
    assert.equal(nsi.getChapterVerseCount('Test', 'Gen', 1), 31);

    const chapter = nsi.getChapterText('Test', 'Gen', 1);
    assert.equal(chapter.length, 31);
    assert.equal(chapter[0].moduleCode, 'Test');
    assert.equal(chapter[0].bibleBookShortTitle, 'Gen');
    assert.equal(chapter[0].chapter, 1);
    assert.equal(chapter[0].verseNr, 1);
    assert.equal(chapter[0].absoluteVerseNr, 1);
    assert.equal(chapter[0].content, fixtureVerses[0]);
    assert.equal(chapter[1].content, fixtureVerses[1]);
    assert.equal(chapter[2].content, fixtureVerses[2]);
    assert.equal(chapter[0].content.includes('<'), false, 'markup should be disabled by default');
    nsi.enableMarkup();
    assert.equal(nsi.getChapterText('Test', 'Gen', 1)[0].content, fixtureVerses[0]);
    nsi.disableMarkup();

    assert.deepEqual(
      nsi.getBookText('Test', 'Gen', 1, 2).map((verse) => verse.content),
      fixtureVerses.slice(0, 2),
    );
    assert.deepEqual(
      nsi.getVersesFromReferences('Test', ['Gen.1.1', 'Gen.1.3']).map((verse) => verse.content),
      [fixtureVerses[0], fixtureVerses[2]],
    );
    assert.deepEqual(nsi.getReferencesFromReferenceRange('Gen 1:1-3'), ['Gen.1.1', 'Gen.1.2', 'Gen.1.3']);
    assert.equal(nsi.getSwordTranslation('Genesis', 'en'), 'Genesis');
    assert.equal(nsi.getBookAbbreviation('Test', 'Gen', 'en'), 'Gen');

    const phraseResults = await nsi.getModuleSearchResults('Test', 'beginning');
    assert.equal(phraseResults.length, 1);
    assert.equal(phraseResults[0].bibleBookShortTitle, 'Gen');
    assert.equal(phraseResults[0].chapter, 1);
    assert.equal(phraseResults[0].verseNr, 1);
    assert.equal(phraseResults[0].content, fixtureVerses[0]);
    const scopedResults = await nsi.getModuleSearchResults('Test', 'God', undefined, 'phrase', 'Gen');
    assert.deepEqual(scopedResults.map((verse) => verse.verseNr), [1, 3]);
    await assert.rejects(
      nsi.getModuleSearchResults('Test', 'God', undefined, 'phrase', 'NotABook'),
      /Unknown or unsupported book search scope/,
    );
    nsi.refreshLocalModules();
    assert.equal(nsi.getAllLocalModules('BIBLE').length, 1);

    const tarPath = join(temporary, 'sample.tar.gz');
    writeFileSync(tarPath, createTarGz({ 'hello.txt': Buffer.from('hello harmony') }));
    const tarDest = join(temporary, 'tar-out');
    mkdirSync(tarDest);
    assert.equal(nsi.unTarGZ(tarPath, tarDest), true);
    assert.equal(readFileSync(join(tarDest, 'hello.txt'), 'utf8'), 'hello harmony');

    const zipPath = join(temporary, 'sample.zip');
    writeFileSync(zipPath, createStoredZip({ 'world.txt': Buffer.from('zip harmony') }));
    const zipDest = join(temporary, 'zip-out');
    mkdirSync(zipDest);
    assert.equal(nsi.unZip(zipPath, zipDest), true);
    assert.equal(readFileSync(join(zipDest, 'world.txt'), 'utf8'), 'zip harmony');

    const probe = run(process.execPath, ['-e', "console.log(typeof require('node-sword-interface'))"], {
      cwd: projectDir,
      capture: true,
    });
    assert.equal(probe.code, 0);
    assert.equal(probe.stdout.trim(), 'function');

    return {
      result: {
        nativePrebuildLoaded: true,
        swordVersion: nsi.getSwordVersion(),
        localModuleDiscovery: true,
        bibleText: true,
        referenceRange: true,
        search: true,
        archives: true,
      },
      assets: [],
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
