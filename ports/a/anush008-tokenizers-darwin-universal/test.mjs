// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a macOS universal N-API binary and marks the package darwin-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@anush008/tokenizers-darwin-universal';
const portPackage = '@ohos-npm-ports/anush008-tokenizers-darwin-universal';
const nativeBinary = 'tokenizers.openharmony-arm64.node';
const legacyBinary = 'tokenizers.darwin-universal.node';

const expectedExports = [
  'AddedToken',
  'BPE',
  'Decoder',
  'Encoding',
  'JsSplitDelimiterBehavior',
  'Model',
  'Normalizer',
  'PaddingDirection',
  'PreTokenizer',
  'Processor',
  'Tokenizer',
  'Trainer',
  'TruncationDirection',
  'TruncationStrategy',
  'Unigram',
  'WordLevel',
  'WordPiece',
  'bertNormalizer',
  'bertPreTokenizer',
  'bertProcessing',
  'bpeDecoder',
  'byteFallbackDecoder',
  'byteLevelAlphabet',
  'byteLevelPreTokenizer',
  'byteLevelProcessing',
  'charDelimiterSplit',
  'ctcDecoder',
  'digitsPreTokenizer',
  'fuseDecoder',
  'lowercase',
  'mergeEncodings',
  'metaspaceDecoder',
  'metaspacePreTokenizer',
  'nfcNormalizer',
  'nfdNormalizer',
  'nfkcNormalizer',
  'nfkdNormalizer',
  'nmt',
  'precompiled',
  'prependNormalizer',
  'punctuationPreTokenizer',
  'replace',
  'replaceDecoder',
  'robertaProcessing',
  'sequenceDecoder',
  'sequenceNormalizer',
  'sequencePreTokenizer',
  'sequenceProcessing',
  'slice',
  'splitPreTokenizer',
  'stripAccentsNormalizer',
  'stripDecoder',
  'stripNormalizer',
  'templateProcessing',
  'whitespacePreTokenizer',
  'whitespaceSplitPreTokenizer',
  'wordPieceDecoder',
];

function assertAarch64Elf(binaryPath) {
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
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS universal binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'macOS universal binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), expectedExports);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  // Normalizers
  assert.equal(addon.lowercase().normalizeString('HeLLo'), 'hello');
  assert.equal(addon.sequenceNormalizer([addon.lowercase(), addon.replace('  ', ' ')]).normalizeString('A  B'), 'a b');
  assert.equal(addon.bertNormalizer({ lowerCase: true, stripAccents: true }).normalizeString('Café'), 'cafe');
  assert.equal(addon.nfdNormalizer().normalizeString('é'), 'e\u0301');
  assert.equal(addon.nfkdNormalizer().normalizeString('ﬁ'), 'fi');
  assert.equal(addon.nfcNormalizer().normalizeString('e\u0301'), 'é');
  assert.equal(addon.nfkcNormalizer().normalizeString('ﬁ'), 'fi');
  assert.equal(addon.stripNormalizer().normalizeString('  hi  '), 'hi');
  assert.equal(addon.prependNormalizer('_').normalizeString('hi'), '_hi');
  assert.equal(addon.nmt().normalizeString('hi'), 'hi');
  assert.equal(addon.replace('aa', 'b').normalizeString('aaaa'), 'bb');

  // Pre-tokenizers
  assert.deepEqual(addon.whitespacePreTokenizer().preTokenizeString('Hello world!'), [
    ['Hello', [0, 5]],
    ['world', [6, 11]],
    ['!', [11, 12]],
  ]);
  assert.deepEqual(addon.whitespaceSplitPreTokenizer().preTokenizeString(' a  b '), [
    ['a', [1, 2]],
    ['b', [4, 5]],
  ]);
  assert.deepEqual(addon.byteLevelPreTokenizer(true, true).preTokenizeString('Hello world'), [
    ['ĠHello', [0, 5]],
    ['Ġworld', [5, 11]],
  ]);
  assert.deepEqual(addon.bertPreTokenizer().preTokenizeString('Hello, world!'), [
    ['Hello', [0, 5]],
    [',', [5, 6]],
    ['world', [7, 12]],
    ['!', [12, 13]],
  ]);
  assert.deepEqual(addon.metaspacePreTokenizer('▁', 'always', true).preTokenizeString('Hello world'), [
    ['▁Hello', [0, 5]],
    ['▁world', [5, 11]],
  ]);
  assert.deepEqual(addon.splitPreTokenizer(' ', 'isolated', false).preTokenizeString('a b'), [
    ['a', [0, 1]],
    [' ', [1, 2]],
    ['b', [2, 3]],
  ]);
  assert.deepEqual(addon.punctuationPreTokenizer('isolated').preTokenizeString('hi!'), [
    ['hi', [0, 2]],
    ['!', [2, 3]],
  ]);
  assert.deepEqual(addon.digitsPreTokenizer(true).preTokenizeString('a12b'), [
    ['a', [0, 1]],
    ['1', [1, 2]],
    ['2', [2, 3]],
    ['b', [3, 4]],
  ]);
  assert.deepEqual(
    addon.sequencePreTokenizer([
      addon.whitespacePreTokenizer(),
      addon.punctuationPreTokenizer('isolated'),
    ]).preTokenizeString('hi, there'),
    [
      ['hi', [0, 2]],
      [',', [2, 3]],
      ['there', [4, 9]],
    ],
  );
  assert.deepEqual(addon.charDelimiterSplit('-').preTokenizeString('a-b'), [
    ['a', [0, 1]],
    ['b', [2, 3]],
  ]);
  assert.equal(addon.byteLevelAlphabet().length, 256);

  // Decoders
  assert.equal(addon.bpeDecoder('</w>').decode(['hel', 'lo</w>']), 'hello');
  assert.equal(addon.byteFallbackDecoder().decode(['<0x61>', '<0x62>']), 'ab');
  assert.equal(addon.ctcDecoder('<pad>', '|', true).decode(['a', 'a', '<pad>', 'b']), 'ab');
  assert.equal(addon.fuseDecoder().decode(['he', 'llo']), 'hello');
  assert.equal(addon.metaspaceDecoder('▁', 'always', true).decode(['▁Hello', '▁world']), 'Hello world');
  assert.equal(addon.replaceDecoder('_', ' ').decode(['a_b']), 'a b');
  assert.equal(addon.sequenceDecoder([addon.replaceDecoder('_', ' '), addon.fuseDecoder()]).decode(['a_', 'b']), 'a b');
  assert.equal(addon.stripDecoder('_', 1, 1).decode(['_a_b_']), 'a_b');
  assert.equal(addon.wordPieceDecoder('##', true).decode(['hello', '##world']), 'helloworld');

  // Word-level tokenizer pipeline: normalization, encoding, offsets, batch,
  // padding, truncation, and template post-processing.
  const wordLevelModel = addon.WordLevel.init(
    { '[UNK]': 0, hello: 1, world: 2 },
    { unkToken: '[UNK]' },
  );
  const tokenizer = new addon.Tokenizer(wordLevelModel);
  tokenizer.setPreTokenizer(addon.whitespacePreTokenizer());
  tokenizer.setNormalizer(addon.lowercase());
  assert.equal(tokenizer.getVocabSize(), 3);
  assert.deepEqual(tokenizer.getVocab(), { '[UNK]': 0, hello: 1, world: 2 });
  assert.equal(tokenizer.tokenToId('hello'), 1);
  assert.equal(tokenizer.idToToken(2), 'world');
  assert.equal(tokenizer.idToToken(99), null);

  const encoded = await tokenizer.encode('Hello unknown WORLD');
  assert.deepEqual(encoded.getTokens(), ['hello', '[UNK]', 'world']);
  assert.deepEqual(encoded.getIds(), [1, 0, 2]);
  assert.equal(encoded.getLength(), 3);
  assert.equal(encoded.getNSequences(), 1);
  assert.deepEqual(encoded.getOffsets(), [[0, 5], [6, 13], [14, 19]]);
  assert.deepEqual(encoded.getAttentionMask(), [1, 1, 1]);
  assert.deepEqual(encoded.getTypeIds(), [0, 0, 0]);
  assert.deepEqual(encoded.getSpecialTokensMask(), [0, 0, 0]);
  assert.deepEqual(encoded.getWordIds(), [0, 1, 2]);
  assert.deepEqual(encoded.getOverflowing(), []);
  assert.equal(encoded.charToToken(0), 0);
  assert.equal(encoded.charToWord(0), 0);
  assert.equal(encoded.tokenToWord(1), 1);
  assert.deepEqual(encoded.wordToTokens(0), [0, 1]);
  assert.deepEqual(encoded.wordToChars(0), [0, 5]);
  assert.deepEqual(encoded.tokenToChars(0), [0, 5]);
  assert.equal(encoded.tokenToSequence(0), 0);
  assert.equal(await tokenizer.decode([1, 0, 2], true), 'hello [UNK] world');

  const batch = await tokenizer.encodeBatch(['Hello world', 'unknown']);
  assert.deepEqual(batch.map((item) => item.getTokens()), [['hello', 'world'], ['[UNK]']]);
  assert.deepEqual(
    await tokenizer.decodeBatch(batch.map((item) => item.getIds()), true),
    ['hello world', '[UNK]'],
  );

  const merged = addon.mergeEncodings(
    [await tokenizer.encode('Hello world'), await tokenizer.encode('Hello unknown')],
    true,
  );
  assert.deepEqual(merged.getTokens(), ['hello', 'world', 'hello', '[UNK]']);
  assert.deepEqual(merged.getIds(), [1, 2, 1, 0]);
  assert.deepEqual(merged.getOffsets(), [[0, 5], [6, 11], [11, 16], [17, 24]]);

  tokenizer.setTruncation(1, {
    strategy: addon.TruncationStrategy.OnlyFirst,
    direction: 'right',
    stride: 0,
  });
  const truncated = await tokenizer.encode('Hello world');
  assert.deepEqual(truncated.getTokens(), ['hello']);
  tokenizer.disableTruncation();

  tokenizer.setPadding({
    maxLength: 4,
    padToken: '[UNK]',
    padId: 0,
    padTypeId: 0,
    direction: addon.PaddingDirection.Right,
  });
  const padded = await tokenizer.encode('hello');
  assert.deepEqual(padded.getTokens(), ['hello', '[UNK]', '[UNK]', '[UNK]']);
  assert.deepEqual(padded.getIds(), [1, 0, 0, 0]);
  assert.deepEqual(padded.getAttentionMask(), [1, 0, 0, 0]);
  assert.deepEqual(padded.getSpecialTokensMask(), [0, 1, 1, 1]);
  tokenizer.disablePadding();

  tokenizer.setPostProcessor(
    addon.templateProcessing('[CLS] $A [SEP]', null, [['[CLS]', 1], ['[SEP]', 2]]),
  );
  const processed = await tokenizer.encode('hello');
  assert.deepEqual(processed.getTokens(), ['[CLS]', 'hello', '[SEP]']);
  assert.deepEqual(processed.getIds(), [1, 1, 2]);
  assert.deepEqual(processed.getSpecialTokensMask(), [1, 0, 1]);
  assert.deepEqual(
    tokenizer.postProcess(encoded).getTokens(),
    ['[CLS]', 'hello', '[UNK]', 'world', '[SEP]'],
  );

  // Added tokens.
  const addedTokenizer = new addon.Tokenizer(
    addon.WordLevel.init({ '[UNK]': 0, hello: 1 }, { unkToken: '[UNK]' }),
  );
  addedTokenizer.setPreTokenizer(addon.whitespacePreTokenizer());
  const mask = new addon.AddedToken('[MASK]', true, { singleWord: true, normalized: false });
  assert.equal(mask.getContent(), '[MASK]');
  assert.equal(addedTokenizer.addAddedTokens([mask]), 1);
  assert.equal(addedTokenizer.addTokens(['world']), 1);
  assert.equal(addedTokenizer.getVocabSize(true), 4);
  const addedEncoded = await addedTokenizer.encode('[MASK] hello world');
  assert.deepEqual(addedEncoded.getTokens(), ['[MASK]', 'hello', 'world']);
  assert.deepEqual(addedEncoded.getIds(), [2, 1, 3]);

  // BPE, WordPiece, and Unigram models.
  const bpeTokenizer = new addon.Tokenizer(
    addon.BPE.init(
      { '[UNK]': 0, h: 1, e: 2, l: 3, o: 4, he: 5, ll: 6, hell: 7, hello: 8 },
      [['h', 'e'], ['l', 'l'], ['he', 'll'], ['hell', 'o']],
      { unkToken: '[UNK]' },
    ),
  );
  bpeTokenizer.setPreTokenizer(addon.whitespacePreTokenizer());
  bpeTokenizer.setDecoder(addon.bpeDecoder('</w>'));
  const bpeEncoded = await bpeTokenizer.encode('hello hell');
  assert.deepEqual(bpeEncoded.getTokens(), ['hello', 'hell']);
  assert.deepEqual(bpeEncoded.getIds(), [8, 7]);
  assert.equal(await bpeTokenizer.decode(bpeEncoded.getIds(), false), 'hellohell');

  const wordPieceTokenizer = new addon.Tokenizer(
    addon.WordPiece.init(
      { '[UNK]': 0, hello: 1, '##world': 2, world: 3 },
      { unkToken: '[UNK]', continuingSubwordPrefix: '##' },
    ),
  );
  wordPieceTokenizer.setPreTokenizer(addon.whitespacePreTokenizer());
  wordPieceTokenizer.setDecoder(addon.wordPieceDecoder('##', true));
  const wordPieceEncoded = await wordPieceTokenizer.encode('helloworld hello world');
  assert.deepEqual(wordPieceEncoded.getTokens(), ['hello', '##world', 'hello', 'world']);
  assert.deepEqual(wordPieceEncoded.getIds(), [1, 2, 1, 3]);
  assert.equal(await wordPieceTokenizer.decode(wordPieceEncoded.getIds(), false), 'helloworld hello world');

  const unigramTokenizer = new addon.Tokenizer(
    addon.Unigram.init(
      [['[UNK]', 0], ['a', -1], ['b', -2], ['ab', -0.5]],
      { unkId: 0 },
    ),
  );
  unigramTokenizer.setPreTokenizer(addon.whitespacePreTokenizer());
  const unigramEncoded = await unigramTokenizer.encode('ab a zz');
  assert.deepEqual(unigramEncoded.getTokens(), ['ab', 'a', 'zz']);
  assert.deepEqual(unigramEncoded.getIds(), [3, 1, 0]);

  // Utility helpers.
  assert.equal(addon.slice('Hello', 1, 4), 'ell');
  assert.equal(addon.slice('Hello', -3), 'llo');

  // Tokenizer JSON serialization and loading.
  const directory = mkdtempSync(join(tmpdir(), 'tokenizers-port-'));
  try {
    const definition = JSON.stringify({
      version: '1.0',
      truncation: null,
      padding: null,
      added_tokens: [],
      normalizer: { type: 'Lowercase' },
      pre_tokenizer: { type: 'Whitespace' },
      post_processor: null,
      decoder: null,
      model: {
        type: 'WordLevel',
        vocab: { '[UNK]': 0, hello: 1, world: 2 },
        unk_token: '[UNK]',
      },
    });
    const fromString = addon.Tokenizer.fromString(definition);
    const fromStringEncoded = await fromString.encode('HELLO world');
    assert.deepEqual(fromStringEncoded.getTokens(), ['hello', 'world']);
    assert.deepEqual(fromStringEncoded.getIds(), [1, 2]);
    const file = join(directory, 'tokenizer.json');
    fromString.save(file, true);
    const fromFile = addon.Tokenizer.fromFile(file);
    const fromFileEncoded = await fromFile.encode('Hello world');
    assert.deepEqual(fromFileEncoded.getTokens(), ['hello', 'world']);
    assert.deepEqual(fromFileEncoded.getIds(), [1, 2]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.throws(() => addon.Tokenizer.fromString('{bad'));
  assert.throws(() => addon.charDelimiterSplit('ab'), /single char/);
  assert.throws(() => addon.stripDecoder('', 1, 1), /non empty string/);
  assert.throws(() => addon.metaspacePreTokenizer('▁', 'bad', true), /prepend_scheme/);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: nativeBinary,
      exports: expectedExports.length,
      wordLevel: true,
      bpe: true,
      wordPiece: true,
      unigram: true,
      addedTokens: true,
      batch: true,
      truncation: true,
      padding: true,
      postProcessor: true,
      normalizers: true,
      preTokenizers: true,
      decoders: true,
      serialization: true,
      utils: true,
    },
    assets: [],
  };
}
