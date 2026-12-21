import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@stll/regex-set';
const portPackage = '@ohos-npm-ports/stll-regex-set';

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  if (mode === 'overrides') {
    assert.equal('packageManager' in pkg, false, 'OpenHarmony port must drop the Bun packageManager pin');
    assert.equal(pkg.scripts, undefined, 'OpenHarmony port must drop development scripts');
    assert.ok(pkg.files.includes('regex-set.openharmony-arm64.node'), 'native binding must be published');
    const binding = join(packageRoot, 'regex-set.openharmony-arm64.node');
    assert.ok(existsSync(binding), 'OpenHarmony native binding must be installed');
    const header = readFileSync(binding).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const { RegexSet } = await importPackage(upstream);

  const basic = new RegexSet(['foo', 'bar']);
  assert.equal(basic.patternCount, 2);
  assert.equal(basic.isMatch('hello foo'), true);
  assert.equal(basic.isMatch('xyz'), false);
  assert.equal(basic.isMatch(''), false);
  assert.deepEqual(basic.findIter('foo bar foo'), [
    { pattern: 0, start: 0, end: 3, text: 'foo' },
    { pattern: 1, start: 4, end: 7, text: 'bar' },
    { pattern: 0, start: 8, end: 11, text: 'foo' },
  ]);
  assert.deepEqual(basic.findIter(''), []);
  assert.deepEqual(basic.whichMatch('foo and bar'), [0, 1]);
  assert.equal(basic.replaceAll('foo bar foo', ['[A]', '[B]']), '[A] [B] [A]');
  assert.throws(() => basic.replaceAll('foo', ['only-one']), /Expected 2 replacements/);

  const named = new RegexSet([
    { pattern: '\\d{2}\\.\\d{2}\\.\\d{4}', name: 'date' },
    { pattern: /[A-Z]{2}\d{6}/, name: 'id' },
    '\\+?\\d{9,12}',
  ]);
  const haystack = 'žluťoučký 15.03.1990 ID CZ123456 tel +420123456789';
  const namedMatches = named.findIter(haystack);
  assert.deepEqual(
    namedMatches.map(({ pattern, name, text }) => ({ pattern, name, text })),
    [
      { pattern: 0, name: 'date', text: '15.03.1990' },
      { pattern: 1, name: 'id', text: 'CZ123456' },
      { pattern: 2, name: undefined, text: '+420123456789' },
    ],
  );
  for (const match of namedMatches) {
    assert.equal(haystack.slice(match.start, match.end), match.text);
  }
  assert.deepEqual(named.whichMatch(haystack), [0, 1, 2]);

  const nested = new RegexSet(['foo', 'o', 'oo', 'foo']);
  assert.deepEqual(nested.whichMatch('foo'), [0, 1, 2, 3]);
  assert.deepEqual(nested.findIter('foo').map((match) => match.pattern), [0]);
  assert.equal(nested.replaceAll('foo', ['A', 'B', 'C', 'D']), 'A');

  const lookaround = new RegexSet([
    '(?<!\\p{L})IČO:\\s*[0-9]{8}',
    '[0-9]{6}/[0-9]{3,4}(?![0-9])',
  ]);
  assert.deepEqual(
    lookaround.findIter('IČO: 12345678, 123456/7899').map((match) => match.text),
    ['IČO: 12345678', '123456/7899'],
  );

  const unicodeBoundary = new RegexSet(['\\bp\\b'], { unicodeBoundaries: true });
  assert.deepEqual(unicodeBoundary.findIter('čáp'), []);
  const asciiBoundary = new RegexSet(['\\bp\\b'], { unicodeBoundaries: false });
  assert.deepEqual(asciiBoundary.findIter('čáp').map((match) => match.text), ['p']);

  const wholeWords = new RegexSet(['\\d+'], { wholeWords: true });
  assert.equal(wholeWords.findIter('abc123def').length, 0);
  assert.equal(wholeWords.findIter('abc 123 def').length, 1);

  const caseInsensitive = new RegexSet(['foo'], { caseInsensitive: true });
  assert.deepEqual(caseInsensitive.findIter('FOO foo').map((match) => match.text), ['FOO', 'foo']);

  const preparedPatterns = [
    { pattern: '\\bfoo\\b', name: 'word' },
    { pattern: '\\d{2}\\.\\d{2}\\.\\d{4}', name: 'date' },
    /bar/i,
    'X\\d+(?!\\d)',
  ];
  const preparedOptions = { unicodeBoundaries: true };
  const preparedBytes = RegexSet.prepare(preparedPatterns, preparedOptions);
  assert.ok(preparedBytes.byteLength > 0);
  const preparedHaystack = 'foo 15.03.1990 BAR X123 čfoo';
  const normal = new RegexSet(preparedPatterns, preparedOptions);
  const loaded = new RegexSet(preparedPatterns, preparedOptions, preparedBytes);
  assert.deepEqual(loaded.findIter(preparedHaystack), normal.findIter(preparedHaystack));
  assert.deepEqual(loaded.whichMatch(preparedHaystack), normal.whichMatch(preparedHaystack));
  assert.equal(
    loaded.replaceAll(preparedHaystack, ['[WORD]', '[DATE]', '[BAR]', '[CODE]']),
    normal.replaceAll(preparedHaystack, ['[WORD]', '[DATE]', '[BAR]', '[CODE]']),
  );
  assert.throws(() => new RegexSet(['foo'], undefined, new Uint8Array([1, 2, 3])));

  assert.deepEqual(new RegexSet([]).findIter('anything'), []);
  assert.equal(new RegexSet([]).isMatch('anything'), false);
  assert.throws(() => new RegexSet(['[invalid']), /Failed to compile/);
  const linear = new RegexSet(['(a+)+b']);
  const started = performance.now();
  assert.equal(linear.isMatch(`${'a'.repeat(40)}c`), false);
  assert.ok(performance.now() - started < 1000, 'matching must not backtrack catastrophically');
  assert.ok(Array.isArray(basic._enginePathCounts()));

  return {
    result: {
      basic: true,
      named: true,
      nested: true,
      lookaround: true,
      boundaries: true,
      caseInsensitive: true,
      prepared: true,
      errors: true,
      linearTime: true,
    },
    assets: [],
  };
}
