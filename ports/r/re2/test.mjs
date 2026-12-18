import assert from 'node:assert/strict';

const upstream = "re2";
const portPackage = "@ohos-npm-ports/re2";

export default function test({ requirePackage, mode, version, revision }) {
  const pkg = requirePackage('re2/package.json');
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const RE2 = requirePackage('re2');
  assert.equal(RE2, RE2.RE2);

  const named = new RE2('(?<key>[a-z]+)=(?<value>\\d+)', 'g');
  const namedMatch = named.exec('port=42');
  assert.equal(namedMatch.groups.key, 'port');
  assert.equal(namedMatch.groups.value, '42');
  assert.equal(namedMatch.index, 0);

  assert.deepEqual(new RE2('(\\w+)-(\\d+)').exec('item-7').slice(0, 3), ['item-7', 'item', '7']);
  assert.equal('Re2 Test'.search(new RE2('test', 'i')), 4);
  assert.deepEqual('a1b2'.replace(new RE2('[0-9]', 'g'), '#'), 'a#b#');
  assert.deepEqual('x,y,z'.split(new RE2(','), 2), ['x', 'y']);
  assert.deepEqual('a1b2c3'.match(new RE2('[a-z]\\d', 'g')), ['a1', 'b2', 'c3']);
  assert.deepEqual(
    Array.from(new RE2('\\d+', 'g')[Symbol.matchAll]('a12b34')).map((match) => match[0]),
    ['12', '34'],
  );

  const binary = Buffer.from('id=12345;tag=OHOS');
  const binaryRe = new RE2('id=(\\d+);tag=([A-Z]+)');
  const binaryMatch = binaryRe.exec(binary);
  assert.equal(binaryMatch[0].toString(), 'id=12345;tag=OHOS');
  assert.equal(binaryMatch[1].toString(), '12345');
  assert.equal(binaryMatch[2].toString(), 'OHOS');
  const replaced = binaryRe.replace(binary, Buffer.from('ok'));
  assert.ok(Buffer.isBuffer(replaced));
  assert.equal(replaced.toString(), 'ok');

  const set = new RE2.Set(['foo\\d+', 'bar\\d+'], 'i');
  assert.equal(set.test('xx BAR99 yy'), true);
  assert.deepEqual(set.match('foo1 bar2'), [0, 1]);

  assert.equal(RE2.getUtf8Length('OHOS汉'), 7);
  assert.equal(RE2.getUtf16Length(Buffer.from('OHOS汉')), 5);
  assert.equal(new RE2('(a+)+$').test('a'.repeat(5000) + '!'), false);

  return {
    result: {
      namedGroups: true,
      stringMethods: true,
      binaryBufferRoundTrip: true,
      setMatchIndices: [0, 1],
      utf8Length: 7,
      linearTimeReDoS: true,
    },
    assets: [],
  };
}
