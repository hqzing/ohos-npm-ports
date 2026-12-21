import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = '@nikkei/napi-sudachi';
const portPackage = '@ohos-npm-ports/nikkei-napi-sudachi';
const nativeBinary = 'napi-sudachi.openharmony-arm64.node';
const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'sudachi');

export default function test({ projectDir, requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.equal(pkg.packageManager, undefined, 'published manifest must not pin packageManager');
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony binding must be ELF');
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    assert.ok(existsSync(join(packageDir, nativeBinary)));
  }
  for (const file of [
    'resources/sudachi.json',
    'resources/char.def',
    'resources/rewrite.def',
    'resources/unk.def',
    'scripts/setup-dictionary.js',
  ]) {
    assert.ok(existsSync(join(packageDir, file)), `installed package is missing ${file}`);
  }

  // The npm package intentionally omits the large Sudachi system dictionary.
  // Use the small Apache-2.0 dictionary fixture from Sudachi.rs tests together
  // with the package's own char.def/rewrite.def resources so tokenizer tests
  // are deterministic and offline.
  process.env.SUDACHI_RESOURCE_DIR = join(packageDir, 'resources');
  process.env.SUDACHI_CONFIG_FILE = join(fixtureDir, 'sudachi.json');
  process.env.SUDACHI_DICT_PATH = join(fixtureDir, 'system.dic');

  const sudachi = requirePackage(upstream);
  assert.equal(process.env.NAPI_SUDACHI_ROOT, packageDir, 'wrapper.js must set NAPI_SUDACHI_ROOT');
  assert.equal(typeof sudachi.Tokenizer, 'function');
  assert.equal(typeof sudachi.SplitMode, 'function');
  assert.deepEqual(
    [sudachi.SplitMode.a(), sudachi.SplitMode.b(), sudachi.SplitMode.c()],
    [0, 1, 2],
  );

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`${sep}${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const tokenizer = new sudachi.Tokenizer();

  const long = tokenizer.tokenize('京都東京都', sudachi.SplitMode.c());
  assert.deepEqual(long.map((m) => m.surface), ['京都', '東京都']);
  assert.equal(long[0].index, 0);
  assert.equal(long[0].begin, 0);
  assert.equal(long[0].end, 6);
  assert.equal(long[0].beginC, 0);
  assert.equal(long[0].endC, 2);
  assert.equal(long[0].partOfSpeechId, 3);
  assert.deepEqual(long[0].partOfSpeech, ['名詞', '固有名詞', '地名', '一般', '*', '*']);
  assert.equal(long[0].normalizedForm, '京都');
  assert.equal(long[0].dictionaryForm, '京都');
  assert.equal(long[0].readingForm, 'キョウト');
  assert.equal(long[0].dictionaryId, 0);
  assert.equal(long[1].index, 1);
  assert.equal(long[1].begin, 6);
  assert.equal(long[1].end, 15);
  assert.equal(long[1].beginC, 2);
  assert.equal(long[1].endC, 5);
  assert.equal(long[1].normalizedForm, '東京都');
  assert.equal(long[1].readingForm, 'トウキョウト');
  assert.equal(long[1].dictionaryId, 0);

  const defaultMode = tokenizer.tokenize('京都東京都');
  assert.deepEqual(defaultMode.map((m) => m.surface), ['京都', '東京都']);
  const invalidMode = tokenizer.tokenize('京都東京都', 99);
  assert.deepEqual(invalidMode.map((m) => m.surface), ['京都', '東京都']);
  const middle = tokenizer.tokenize('京都東京都', sudachi.SplitMode.b());
  assert.deepEqual(middle.map((m) => m.surface), ['京都', '東京都']);

  const short = tokenizer.tokenize('京都東京都', sudachi.SplitMode.a());
  assert.deepEqual(short.map((m) => m.surface), ['京都', '東京', '都']);
  assert.deepEqual(short.map((m) => m.begin), [0, 6, 12]);
  assert.deepEqual(short.map((m) => m.end), [6, 12, 15]);
  assert.deepEqual(short.map((m) => m.beginC), [0, 2, 4]);
  assert.deepEqual(short.map((m) => m.endC), [2, 4, 5]);
  assert.deepEqual(short.map((m) => m.index), [0, 1, 2]);
  assert.deepEqual(short[2].partOfSpeech, ['名詞', '普通名詞', '一般', '*', '*', '*']);
  assert.equal(short[2].readingForm, 'ト');

  assert.deepEqual(tokenizer.tokenize('', sudachi.SplitMode.c()), []);
  assert.deepEqual(tokenizer.tokenize('京都東京都', sudachi.SplitMode.c()).map((m) => m.surface), ['京都', '東京都']);

  const numeric = tokenizer.tokenize('123', sudachi.SplitMode.c());
  assert.equal(numeric.length, 1);
  assert.equal(numeric[0].surface, '123');
  assert.equal(numeric[0].dictionaryId, -1);
  assert.deepEqual(numeric[0].partOfSpeech, ['名詞', '数詞', '*', '*', '*', '*']);
  assert.equal(numeric[0].readingForm, 'イチニサン');

  const ascii = tokenizer.tokenize('abc', sudachi.SplitMode.c());
  assert.equal(ascii.length, 1);
  assert.equal(ascii[0].surface, 'abc');
  assert.equal(ascii[0].dictionaryId, -1);
  assert.deepEqual(ascii[0].partOfSpeech, ['名詞', '普通名詞', '一般', '*', '*', '*']);

  const yomigana = tokenizer.tokenize('京都(きょうと)', sudachi.SplitMode.c());
  assert.equal(yomigana.length, 1);
  assert.equal(yomigana[0].surface, '京都(きょうと)');
  assert.equal(yomigana[0].normalizedForm, '京都');
  assert.equal(yomigana[0].readingForm, 'キョウト');
  assert.equal(yomigana[0].beginC, 0);
  assert.equal(yomigana[0].endC, 8);
  assert.equal(yomigana[0].end, 20);

  return {
    result: {
      cSurfaces: long.map((m) => m.surface),
      cReading: long.map((m) => m.readingForm),
      cOffsets: long.map((m) => [m.begin, m.end, m.beginC, m.endC]),
      aSurfaces: short.map((m) => m.surface),
      aOffsets: short.map((m) => [m.begin, m.end, m.beginC, m.endC]),
      bSurfaces: middle.map((m) => m.surface),
      defaultSurfaces: defaultMode.map((m) => m.surface),
      invalidModeSurfaces: invalidMode.map((m) => m.surface),
      empty: true,
      numeric: {
        surface: numeric[0].surface,
        readingForm: numeric[0].readingForm,
        dictionaryId: numeric[0].dictionaryId,
      },
      ascii: {
        surface: ascii[0].surface,
        dictionaryId: ascii[0].dictionaryId,
      },
      yomigana: {
        surface: yomigana[0].surface,
        normalizedForm: yomigana[0].normalizedForm,
        end: yomigana[0].end,
        endC: yomigana[0].endC,
      },
    },
    assets: [],
  };
}
