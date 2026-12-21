import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@stll/aho-corasick';
const portPackage = '@ohos-npm-ports/stll-aho-corasick';

export default async function test({ projectDir, importPackage, mode, version, revision }) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes('aho-corasick.openharmony-arm64.node'));
    assert.equal('packageManager' in pkg, false);
    assert.equal('prepublishOnly' in (pkg.scripts ?? {}), false);
  }

  const { AhoCorasick, StreamMatcher, EmptyPatternError } = await importPackage(upstream);
  assert.equal(typeof AhoCorasick, 'function');
  assert.equal(typeof StreamMatcher, 'function');
  assert.equal(typeof EmptyPatternError, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const packageRoot = dirname(manifestPath);
    const bindingPath = join(packageRoot, 'aho-corasick.openharmony-arm64.node');
    assert.ok(existsSync(bindingPath), 'missing OpenHarmony arm64 native binding');
    assert.ok(statSync(bindingPath).size > 0, 'OpenHarmony native binding is empty');
    assert.equal(statSync(bindingPath).mode & 0o111, 0, 'the native binding must not be executable');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/aho-corasick.openharmony-arm64.node')),
      `the OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
    const binding = AhoCorasick.getBinding();
    assert.equal(typeof binding.AhoCorasick, 'function');
    assert.equal(typeof binding.prepareAhoCorasick, 'function');
  }

  const simple = new AhoCorasick(['foo', 'bar', 'baz']);
  assert.equal(simple.patternCount, 3);
  assert.equal(simple.isMatch('hello foo world'), true);
  assert.equal(simple.isMatch('nothing here'), false);
  assert.deepEqual(simple.findIter('foo bar baz'), [
    { pattern: 0, start: 0, end: 3, text: 'foo' },
    { pattern: 1, start: 4, end: 7, text: 'bar' },
    { pattern: 2, start: 8, end: 11, text: 'baz' },
  ]);
  assert.equal(simple.replaceAll('foo bar', ['FOO', 'BAR', 'BAZ']), 'FOO BAR');
  assert.throws(() => simple.replaceAll('foo bar', ['FOO', 'BAR']), /Expected 3 replacements, got 2/);

  const nested = new AhoCorasick(['he', 'she', 'his', 'hers']);
  assert.deepEqual(
    nested.findOverlappingIter('ushers').map(({ pattern, start, end, text }) => [pattern, start, end, text]),
    [
      [1, 1, 4, 'she'],
      [0, 2, 4, 'he'],
      [3, 2, 6, 'hers'],
    ],
  );

  const named = new AhoCorasick([{ pattern: 'alpha', name: 'A' }, { pattern: 'beta', name: 'B' }, { pattern: 'a', name: 'short' }]);
  assert.deepEqual(named.findIter('alpha beta')[0], { pattern: 0, start: 0, end: 5, text: 'alpha', name: 'A' });
  assert.equal(named.findIter('alpha beta')[1].name, 'B');

  const leftmostLongest = new AhoCorasick(['abc', 'abcd'], { matchKind: 'leftmost-longest' });
  assert.deepEqual(leftmostLongest.findIter('abcd').map(({ pattern, text }) => [pattern, text]), [[1, 'abcd']]);
  const leftmostFirst = new AhoCorasick(['abc', 'abcd'], { matchKind: 'leftmost-first' });
  assert.deepEqual(leftmostFirst.findIter('abcd').map(({ pattern, text }) => [pattern, text]), [[0, 'abc']]);
  const folded = new AhoCorasick(['hello'], { caseInsensitive: true });
  assert.equal(folded.isMatch('HELLO WORLD'), true);
  assert.equal(folded.findIter('Hello hElLo').length, 2);
  const wholeWords = new AhoCorasick(['idea'], { wholeWords: true });
  assert.equal(wholeWords.isMatch('idea'), true);
  assert.equal(wholeWords.isMatch('xidea'), false);
  assert.equal(wholeWords.findIter('нет idea').length, 1);
  const asciiBoundaries = new AhoCorasick(['idea'], { wholeWords: true, unicodeBoundaries: false });
  assert.deepEqual(asciiBoundaries.findIter('нетidea').map(({ start, end }) => [start, end]), [[3, 7]]);

  const emoji = new AhoCorasick(['foo']);
  assert.deepEqual(emoji.findIter('😀foo').map(({ pattern, start, end, text }) => [pattern, start, end, text]), [[0, 2, 5, 'foo']]);

  const preparedPatterns = [
    { pattern: 'foo', name: 'first' },
    { pattern: 'foobar', name: 'second' },
  ];
  const direct = new AhoCorasick(preparedPatterns, { matchKind: 'leftmost-longest' });
  const prepared = AhoCorasick.prepare(preparedPatterns, { matchKind: 'leftmost-longest' });
  const loaded = AhoCorasick.fromPrepared(prepared);
  assert.deepEqual(loaded.findIter('foo foobar'), direct.findIter('foo foobar'));
  assert.equal(loaded.findIter('foo foobar')[0].name, 'first');
  assert.deepEqual(AhoCorasick.fromPrepared(loaded.toPrepared()).findIter('foo foobar'), direct.findIter('foo foobar'));
  const namedBytes = AhoCorasick.fromPrepared(AhoCorasick.prepare(['alpha', 'beta']).bytes, ['a', 'b']);
  assert.equal(namedBytes.findIter('alpha beta')[1].name, 'b');
  assert.throws(() => AhoCorasick.fromPrepared(Buffer.from('nope')), /Invalid prepared automaton/);

  assert.throws(() => new AhoCorasick(['']), (error) => {
    assert.ok(error instanceof EmptyPatternError);
    assert.equal(error.name, 'EmptyPatternError');
    assert.equal(error.code, 'ERR_EMPTY_PATTERN');
    assert.equal(error.patternIndex, 0);
    return true;
  });
  const empty = new AhoCorasick([]);
  assert.equal(empty.patternCount, 0);
  assert.equal(empty.isMatch('anything'), false);
  assert.deepEqual(empty.findIter('anything'), []);

  const bytes = new AhoCorasick(['é', 'x']);
  assert.deepEqual(bytes.findIterBuf(Buffer.from('éx', 'utf8')), [
    { pattern: 0, start: 0, end: 2 },
    { pattern: 1, start: 2, end: 3 },
  ]);
  assert.equal(bytes.isMatchBuf(Buffer.from('--x--')), true);
  assert.equal(bytes.isMatchBuf(Uint8Array.from([0x2d, 0x2d])), false);

  const stream = new StreamMatcher(['needle', 'haystack']);
  assert.deepEqual(stream.write(Buffer.from('nee')), []);
  assert.deepEqual(stream.write(Buffer.from('dle hay')), [{ pattern: 0, start: 0, end: 6 }]);
  assert.deepEqual(stream.write(Buffer.from('stack')), [{ pattern: 1, start: 7, end: 15 }]);
  assert.deepEqual(stream.flush(), []);
  stream.reset();
  assert.deepEqual(stream.write(Buffer.from('needle')), [{ pattern: 0, start: 0, end: 6 }]);
  assert.deepEqual(stream.flush(), []);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      api: true,
      matches: true,
      overlapping: true,
      options: true,
      unicodeOffsets: true,
      prepared: true,
      buffer: true,
      streaming: true,
      errors: true,
    },
    assets: [],
  };
}
