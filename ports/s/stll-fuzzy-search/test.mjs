import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@stll/fuzzy-search';
const portPackage = '@ohos-npm-ports/stll-fuzzy-search';
const bindingName = 'fuzzy-search.openharmony-arm64.node';
const upstreamOptionalPackages = [
  '@stll/fuzzy-search-darwin-arm64',
  '@stll/fuzzy-search-darwin-x64',
  '@stll/fuzzy-search-linux-arm64-gnu',
  '@stll/fuzzy-search-linux-x64-gnu',
  '@stll/fuzzy-search-wasm32-wasi',
  '@stll/fuzzy-search-win32-x64-msvc',
];

function assertElfAarch64(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony binding must be ELF');
  assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

export default async function test({ projectDir, importPackage, resolvePackage, mode, version, revision }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.types, 'dist/index.d.mts');
  assert.equal(pkg.exports['.'].import, './dist/index.mjs');

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(bindingName), 'OpenHarmony binding must be published');
    assert.equal('packageManager' in pkg, false, 'OpenHarmony port must drop the Bun packageManager pin');
    assert.equal('scripts' in pkg, false, 'OpenHarmony port must drop development scripts');
    for (const name of upstreamOptionalPackages) {
      assert.equal(pkg.optionalDependencies[name], version, `${name} must track upstream version ${version}`);
    }
    assert.ok(pkg.optionalDependencies['@stll/fuzzy-search-wasm32-wasi'], 'WASI fallback package must remain optional');

    const bindingPath = join(packageRoot, bindingName);
    assert.ok(existsSync(bindingPath), 'OpenHarmony native binding must be installed');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertElfAarch64(bindingPath);

    const loader = readFileSync(join(packageRoot, 'index.cjs'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${bindingName}')`));
    assert.ok(loader.includes('process.arch === \'arm64\''));

  }

  const api = await importPackage(upstream);
  const { EntityIndex, EntityIndexBuilder, FuzzySearch, distance } = api;
  assert.equal(typeof EntityIndex, 'function');
  assert.equal(typeof EntityIndexBuilder, 'function');
  assert.equal(typeof FuzzySearch, 'function');
  assert.equal(typeof distance, 'function');

  if (mode === 'overrides' && process.platform === 'openharmony' && process.arch === 'arm64') {
    const bindingPath = join(packageRoot, bindingName);
    const loaded = process.report.getReport().sharedObjects.map((file) => {
      try {
        return realpathSync(file).replaceAll('\\', '/');
      } catch {
        return file.replaceAll('\\', '/');
      }
    });
    assert.ok(
      loaded.includes(realpathSync(bindingPath).replaceAll('\\', '/')),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  assert.equal(distance('kitten', 'sitting'), 3);
  assert.equal(distance('abcd', 'abdc'), 2);
  assert.equal(distance('abcd', 'abdc', 'levenshtein'), 2);
  assert.equal(distance('abcd', 'abdc', 'damerau-levenshtein'), 1);
  assert.equal(distance('😀a', '😀b'), 1);
  assert.equal(distance('', 'abc'), 3);

  const czech = new FuzzySearch(
    [
      { pattern: 'Gaislerová', distance: 1, name: 'signer' },
      { pattern: 'Novák', distance: 1 },
      { pattern: 'Příbram', distance: 2 },
    ],
    { normalizeDiacritics: true, wholeWords: true, caseInsensitive: true },
  );
  assert.equal(czech.patternCount, 3);
  assert.equal(czech.isMatch('Smlouva s Gais1erová v Pribram'), true);
  const czechMatches = czech.findIter('Smlouva s Gais1erová v Pribram');
  assert.deepEqual(
    czechMatches.map(({ pattern, start, end, text, distance: d, score, name }) => ({
      pattern, start, end, text, distance: d, score, name,
    })),
    [
      { pattern: 0, start: 10, end: 20, text: 'Gais1erová', distance: 1, score: 0.9, name: 'signer' },
      { pattern: 2, start: 23, end: 30, text: 'Pribram', distance: 0, score: 1, name: undefined },
    ],
  );
  for (const match of czechMatches) {
    assert.equal(match.text, 'Smlouva s Gais1erová v Pribram'.slice(match.start, match.end));
  }
  assert.equal(czech.replaceAll('Smlouva s Gais1erová v Pribram', ['[A]', '[B]', '[C]']), 'Smlouva s [A] v [C]');
  assert.throws(() => czech.replaceAll('Smlouva', ['[A]']), /Expected 3 replacements, got 1/);

  const diacritics = new FuzzySearch([{ pattern: 'Šnytrová', distance: 0 }], {
    normalizeDiacritics: true,
    wholeWords: true,
  });
  assert.equal(diacritics.isMatch('Pan Snytrova přišel.'), true);
  const caseFolded = new FuzzySearch(['hello'], { caseInsensitive: true, wholeWords: false });
  assert.deepEqual(caseFolded.findIter('HeLLo hello').map((match) => match.text), ['HeLLo', 'hello']);
  const substring = new FuzzySearch(['cat'], { wholeWords: false });
  assert.equal(substring.isMatch('category'), true);
  const wholeWord = new FuzzySearch(['cat'], { wholeWords: true });
  assert.equal(wholeWord.isMatch('category'), false);
  assert.equal(wholeWord.isMatch('(cat)'), true);
  const autoDistance = new FuzzySearch([{ pattern: 'abcdef', distance: 'auto' }], { wholeWords: false });
  assert.equal(autoDistance.isMatch('abxxef'), true);
  assert.equal(autoDistance.isMatch('abxxxf'), false);

  const ranked = new FuzzySearch(
    [
      { pattern: 'Novák', distance: 2 },
      { pattern: 'Gaislerová', distance: 2 },
    ],
    { wholeWords: true, minScore: 0.7, kBest: 1 },
  );
  const rankedMatches = ranked.findIter('Nowák a Gais1erova');
  assert.equal(rankedMatches.length, 1);
  assert.equal(rankedMatches[0].pattern, 0);
  assert.equal(rankedMatches[0].score, 0.8);
  assert.equal(ranked.findIter('Nowák a Gais1erova').length, 1);

  const overlapping = new FuzzySearch(['abc', 'abcd'], { wholeWords: false });
  assert.deepEqual(overlapping.findIter('abcd').map((match) => match.text), ['abcd']);
  const emojiMatcher = new FuzzySearch(['😀abc'], { wholeWords: false });
  const emojiMatches = emojiMatcher.findIter('x😀abc');
  assert.equal(emojiMatches.length, 1);
  assert.equal(emojiMatches[0].start, 1);
  assert.equal(emojiMatches[0].end, 6);
  assert.equal('x😀abc'.slice(emojiMatches[0].start, emojiMatches[0].end), '😀abc');

  assert.equal(new FuzzySearch([]).isMatch('anything'), false);
  assert.deepEqual(new FuzzySearch([]).findIter('anything'), []);
  assert.throws(() => new FuzzySearch([{ pattern: '', distance: 1 }]), /Empty pattern/);
  assert.throws(() => new FuzzySearch([{ pattern: 'test', distance: 4 }]), /Distance 4 >= pattern length 4/);
  assert.throws(() => new FuzzySearch([{ pattern: 'a'.repeat(65), distance: 1 }]), /64/);
  assert.throws(() => new FuzzySearch([{ pattern: 'abc', distance: -1 }]), TypeError);
  assert.throws(() => new FuzzySearch([{ pattern: 42 }]), TypeError);
  assert.throws(() => new FuzzySearch([null]), TypeError);

  const options = {
    forms: 2,
    budget: { byLength: [0, 0, 0, 0, 1, 1, 2], basis: 'shorter' },
    initialWeight: 1,
    initialSimilarity: 0.8,
  };
  const makeFixture = () => {
    const builder = new EntityIndexBuilder(options);
    const spellings = ['alpha', 'álpha', '東京会社', '😀abcd'];
    for (let form = 0; form < options.forms; form++) {
      for (const [entryId, text] of spellings.entries()) {
        const id = builder.intern(form, text);
        assert.equal(builder.intern(form, text), id);
        builder.addAlias({
          entryId,
          entityGroup: entryId,
          quality: 1,
          forms: [{ form, tokens: [{ id, weight: 1, minimumWeight: 1 }], joins: [], minimumTotal: 1 }],
        });
      }
    }
    return { builder, weights: [new Float64Array(4).fill(1), new Float64Array(4).fill(1)] };
  };
  const query = (text, form = 0) => ({
    tokens: [{ form, text, weight: 1 }],
    units: [{ form, text, positions: [0] }],
  });
  const params = { tau: 0.7, quality: 1, maxCost: 1_000_000 };
  const fixture = makeFixture();
  const index = fixture.builder.finish(fixture.weights);
  assert.ok(index.nativeBytes > 0);
  assert.ok(index.postingCount > 0);
  const restored = EntityIndex.fromBytes(index.toBytes());
  for (const { text, ids, similarities } of [
    { text: 'alpha', ids: [0, 1], similarities: [1, 0.8] },
    { text: 'alhpa', ids: [0], similarities: [0.8] },
    { text: '東京会社', ids: [2], similarities: [1] },
    { text: '😀abdc', ids: [3], similarities: [0.8] },
  ]) {
    for (const form of [0, 1]) {
      const result = index.search(query(text, form), params);
      assert.deepEqual(restored.search(query(text, form), params), result);
      assert.ok(result.matchKeys instanceof Uint32Array);
      assert.ok(result.similarities instanceof Float64Array);
      assert.ok(result.queryWeights instanceof Float64Array);
      assert.ok(result.survivors instanceof Uint32Array);
      assert.equal(result.matchKeys.length, result.similarities.length * 3);
      assert.deepEqual(Array.from(result.matchKeys), ids.flatMap((id) => [0, form, id]));
      assert.deepEqual(Array.from(result.similarities), similarities);
      assert.deepEqual(Array.from(result.survivors), ids.map((id) => id + form * 4));
      assert.equal(result.exhausted, false);
      for (const value of Object.values(result.cost)) {
        assert.ok(Number.isSafeInteger(value) && value >= 0);
      }
    }
  }
  const asyncFixture = makeFixture();
  const pending = asyncFixture.builder.finishAsync(asyncFixture.weights);
  assert.throws(() => asyncFixture.builder.intern(0, 'later'), /consumed/);
  const asyncIndex = await pending;
  assert.deepEqual(asyncIndex.toBytes(), index.toBytes());
  assert.deepEqual(asyncIndex.search(query('alhpa'), params), index.search(query('alhpa'), params));
  const steppedFixture = makeFixture();
  const steps = steppedFixture.builder.finishSteps(steppedFixture.weights, 1);
  let step = steps.next();
  while (!step.done) step = steps.next();
  assert.deepEqual(step.value.toBytes(), index.toBytes());
  assert.throws(() => fixture.builder.intern(0, 'later'), /consumed/);
  assert.throws(() => EntityIndex.fromBytes(new Uint8Array([1, 2, 3])));
  assert.throws(() => index.search(query('alpha'), { ...params, maxCost: 1.5 }), /safe integer/);
  assert.equal(index.search(query('alpha'), { ...params, maxCost: 0 }).exhausted, true);
  assert.throws(
    () => new EntityIndexBuilder({ ...options, initialWeight: 0 }),
    (error) => error.code === 'InvalidArg',
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      fuzzySearch: true,
      distanceMetrics: true,
      options: true,
      unicodeOffsets: true,
      ranking: true,
      entityIndex: true,
      asyncBuild: true,
      errors: true,
    },
    assets: [],
  };
}
