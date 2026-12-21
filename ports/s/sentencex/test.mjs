import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const upstream = 'sentencex';
const portPackage = '@ohos-npm-ports/sentencex';
const slotPackage = '@ohos-npm-ports/sentencex-openharmony-arm64';
const upstreamPlatforms = [
  'sentencex-linux-x64',
  'sentencex-linux-arm64',
  'sentencex-darwin-x64',
  'sentencex-darwin-arm64',
  'sentencex-win32-x64',
];

function loaderSelection(source, platform, arch) {
  let selected;
  const module = { exports: {} };
  runInNewContext(source, {
    process: { platform, arch },
    module,
    exports: module.exports,
    require(id) {
      selected = id;
      return { segment() {}, get_sentence_boundaries() {} };
    },
  });
  return selected;
}

function assertElfAarch64(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

export default async function test({ projectDir, mode, version, revision, requirePackage, importPackage, resolvePackage, run }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const entry = resolvePackage(upstream);
  const packageRoot = dirname(entry);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, 'index.cjs');
  assert.equal(pkg.types, './index.d.ts');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'].require.default, './index.cjs');
  assert.equal(pkg.exports['.'].import.default, './index.mjs');

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], expectedVersion);
    for (const name of upstreamPlatforms) {
      assert.equal(pkg.optionalDependencies[name], version, `${name} must track upstream version ${version}`);
    }
    assert.deepEqual(
      Object.keys(pkg.optionalDependencies).sort(),
      [...upstreamPlatforms, slotPackage].sort(),
    );
    assert.equal('scripts' in pkg, false, 'development scripts must be removed');

    const cjsSource = readFileSync(join(packageRoot, 'index.cjs'), 'utf8');
    const mjsSource = readFileSync(join(packageRoot, 'index.mjs'), 'utf8');
    for (const source of [cjsSource, mjsSource]) {
      assert.ok(source.includes('platform === "openharmony" && arch === "arm64"'));
      assert.ok(source.includes(`"${slotPackage}"`));
      assert.ok(source.includes('`sentencex-${platform}-${arch}`'));
    }
    assert.equal(loaderSelection(cjsSource, 'openharmony', 'arm64'), slotPackage);
    assert.equal(loaderSelection(cjsSource, 'linux', 'x64'), 'sentencex-linux-x64');
    assert.equal(loaderSelection(cjsSource, 'linux', 'arm64'), 'sentencex-linux-arm64');
    assert.equal(loaderSelection(cjsSource, 'darwin', 'x64'), 'sentencex-darwin-x64');
    assert.equal(loaderSelection(cjsSource, 'darwin', 'arm64'), 'sentencex-darwin-arm64');
    assert.equal(loaderSelection(cjsSource, 'win32', 'x64'), 'sentencex-win32-x64');
    assert.equal(existsSync(join(packageRoot, 'index.node')), false);
  } else {
    assert.equal(pkg.optionalDependencies[slotPackage], undefined);
    for (const name of upstreamPlatforms) {
      assert.equal(pkg.optionalDependencies[name], version, `${name} must track upstream version ${version}`);
    }
  }

  const { segment, get_sentence_boundaries } = requirePackage(upstream);
  assert.equal(typeof segment, 'function');
  assert.equal(typeof get_sentence_boundaries, 'function');

  const imported = await importPackage(upstream);
  const importedApi = imported.default ?? imported;
  assert.equal(typeof importedApi.segment, 'function');
  assert.equal(typeof importedApi.get_sentence_boundaries, 'function');

  const esm = await import(pathToFileURL(join(packageRoot, 'index.mjs')).href);
  assert.equal(esm.default, esm.segment);
  assert.equal(esm.segment, segment);
  assert.equal(esm.get_sentence_boundaries, get_sentence_boundaries);

  assert.deepEqual(
    segment('en', 'Hello world. This is a test. How are you?'),
    ['Hello world. ', 'This is a test. ', 'How are you?'],
  );
  assert.deepEqual(segment('en', 'This is one sentence.'), ['This is one sentence.']);
  assert.deepEqual(segment('en', ''), []);
  assert.deepEqual(
    segment('en', 'Dr. Smith went to the U.S.A. He had a great time.'),
    ['Dr. Smith went to the U.S.A. ', 'He had a great time.'],
  );
  assert.deepEqual(segment('en', 'What?! Really... Yes!!!'), ['What?! ', 'Really... ', 'Yes!!!']);
  assert.deepEqual(segment('es', 'Hola. Mundo.'), ['Hola. ', 'Mundo.']);
  assert.deepEqual(segment('fr', 'Bonjour le monde. Ça va ?'), ['Bonjour le monde. ', 'Ça va ?']);
  assert.deepEqual(segment('de', 'Hallo Welt. Wie geht es dir?'), ['Hallo Welt. ', 'Wie geht es dir?']);
  assert.deepEqual(
    segment('hi', 'नमस्ते दुनिया। यह परीक्षण है।'),
    ['नमस्ते दुनिया। ', 'यह परीक्षण है।'],
  );
  assert.deepEqual(segment('zh', '你好。世界。'), ['你好。', '世界。']);
  assert.deepEqual(segment('xx', 'Hello. World.'), ['Hello. ', 'World.']);
  assert.deepEqual(
    segment('en', 'First paragraph.\n\nSecond paragraph.'),
    ['First paragraph.', '\n\n', 'Second paragraph.'],
  );

  const boundaries = get_sentence_boundaries('en', 'Hello world. This is a test.');
  assert.deepEqual(boundaries, [
    {
      start_index: 0,
      end_index: 13,
      text: 'Hello world. ',
      boundary_symbol: '.',
      is_paragraph_break: false,
    },
    {
      start_index: 13,
      end_index: 28,
      text: 'This is a test.',
      boundary_symbol: '.',
      is_paragraph_break: false,
    },
  ]);
  for (const boundary of boundaries) {
    assert.equal(boundary.text, 'Hello world. This is a test.'.substring(boundary.start_index, boundary.end_index));
  }
  assert.deepEqual(get_sentence_boundaries('en', ''), []);
  const paragraphBoundaries = get_sentence_boundaries('en', 'First paragraph.\n\nSecond paragraph.');
  assert.equal(paragraphBoundaries.length, 3);
  assert.deepEqual(paragraphBoundaries[1], {
    start_index: 16,
    end_index: 18,
    text: '\n\n',
    boundary_symbol: null,
    is_paragraph_break: true,
  });
  const accentedText = 'Café. Résumé.';
  const accentedBoundaries = get_sentence_boundaries('fr', accentedText);
  assert.equal(accentedBoundaries.length, 2);
  for (const boundary of accentedBoundaries) {
    assert.equal(boundary.text, accentedText.substring(boundary.start_index, boundary.end_index));
  }
  assert.equal(accentedBoundaries[0].boundary_symbol, '.');
  assert.throws(() => segment('en'), TypeError);
  assert.throws(() => segment(42, 'x'), TypeError);
  assert.throws(() => get_sentence_boundaries('en'), TypeError);

  run(process.execPath, ['--test', join(packageRoot, 'test.js')], { cwd: projectDir, capture: true });

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const slotEntry = resolvePackage(slotPackage);
    const slotRoot = dirname(slotEntry);
    assert.equal(slotEntry, join(slotRoot, 'index.node'));
    const slotManifest = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.equal(slotManifest.main, 'index.node');
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.ok(slotManifest.files.includes('index.node'));
    assert.ok(slotManifest.files.includes('LICENSE'));
    const stat = lstatSync(slotEntry);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    assertElfAarch64(slotEntry);
    const slotBinding = requirePackage(slotPackage);
    assert.equal(slotBinding.segment, segment);
    assert.equal(slotBinding.get_sentence_boundaries, get_sentence_boundaries);
    const loaded = process.report.getReport().sharedObjects.map((file) => {
      try {
        return realpathSync(file).replaceAll('\\', '/');
      } catch {
        return file.replaceAll('\\', '/');
      }
    });
    assert.ok(
      loaded.includes(realpathSync(slotEntry).replaceAll('\\', '/')),
      `OpenHarmony slot addon was not loaded: ${loaded.join(', ')}`,
    );
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      api: true,
      sentences: 3,
      languages: 6,
      boundaries: boundaries.length,
      paragraphBreak: paragraphBoundaries[1].is_paragraph_break,
      esm: true,
      validation: true,
      openharmonySlot: process.platform === 'openharmony',
    },
    assets: [],
  };
}
