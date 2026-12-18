import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const upstream = '@datadog/native-iast-taint-tracking';
const portPackage = '@ohos-npm-ports/datadog-native-iast-taint-tracking';

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(resolvePackage(`${upstream}/package.json`), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const tainted = requirePackage(upstream);
  const id = tainted.createTransaction('tx-main');

  // Real native taint tracking: the JS fallback never marks strings as
  // tainted and returns undefined ranges/metrics.
  const value = tainted.newTaintedString(id, 'hello world', 'param', 'REQUEST');
  assert.equal(value, 'hello world');
  assert.equal(tainted.isTainted(id, value), true);
  assert.equal(tainted.isTainted(id, 'untainted'), false);
  const ranges = tainted.getRanges(id, value);
  assert.equal(ranges.length, 1);
  assert.deepEqual(
    {
      start: ranges[0].start,
      end: ranges[0].end,
      parameterName: ranges[0].iinfo.parameterName,
      parameterValue: ranges[0].iinfo.parameterValue,
      type: ranges[0].iinfo.type,
      secureMarks: ranges[0].secureMarks,
    },
    {
      start: 0,
      end: 11,
      parameterName: 'param',
      parameterValue: 'hello world',
      type: 'REQUEST',
      secureMarks: 0,
    },
  );
  assert.deepEqual(tainted.getMetrics(id, 2), { requestCount: 1 });
  assert.equal(tainted.getMetrics(id, 99), null);

  const first = tainted.newTaintedString(id, 'foo', 'first', 'REQUEST');
  const second = tainted.newTaintedString(id, 'bar', 'second', 'REQUEST');

  // Propagation through concat preserves offsets of both tainted inputs.
  const concat = tainted.concat(id, `${first}-${second}`, first, '-', second);
  assert.equal(concat, 'foo-bar');
  assert.equal(tainted.isTainted(id, concat), true);
  assert.deepEqual(tainted.getRanges(id, concat).map((range) => [range.start, range.end]), [[0, 3], [4, 7]]);

  const sliced = first.slice(1);
  assert.equal(tainted.slice(id, sliced, first, 1), sliced);
  assert.equal(tainted.isTainted(id, sliced), true);
  assert.deepEqual(tainted.getRanges(id, sliced).map((range) => [range.start, range.end]), [[0, 2]]);

  const substring = first.substring(1);
  assert.equal(tainted.substring(id, substring, first, 1), substring);
  assert.equal(tainted.isTainted(id, substring), true);
  assert.deepEqual(tainted.getRanges(id, substring).map((range) => [range.start, range.end]), [[0, 2]]);

  const substr = first.substr(1);
  assert.equal(tainted.substr(id, substr, first, 1), substr);
  assert.equal(tainted.isTainted(id, substr), true);
  assert.deepEqual(tainted.getRanges(id, substr).map((range) => [range.start, range.end]), [[0, 2]]);

  const padded = tainted.newTaintedString(id, '  foo  ', 'padded', 'REQUEST');
  const trimmed = padded.trim();
  assert.equal(tainted.trim(id, trimmed, padded), trimmed);
  assert.equal(tainted.isTainted(id, trimmed), true);
  assert.deepEqual(tainted.getRanges(id, trimmed).map((range) => [range.start, range.end]), [[0, 3]]);
  const trimEnded = padded.trimEnd();
  assert.equal(tainted.trimEnd(id, trimEnded, padded), trimEnded);
  assert.equal(tainted.isTainted(id, trimEnded), true);
  assert.deepEqual(tainted.getRanges(id, trimEnded).map((range) => [range.start, range.end]), [[0, 5]]);

  const upper = first.toUpperCase();
  assert.equal(tainted.stringCase(id, upper, first), upper);
  assert.equal(tainted.isTainted(id, upper), true);
  assert.deepEqual(tainted.getRanges(id, upper).map((range) => [range.start, range.end]), [[0, 3]]);

  const replaced = value.replace('world', 'there');
  const replaceResult = tainted.replace(id, replaced, value, 'world', 'there');
  assert.equal(replaceResult, 'hello there');
  assert.equal(tainted.isTainted(id, replaceResult), true);
  assert.deepEqual(tainted.getRanges(id, replaceResult).map((range) => [range.start, range.end]), [[0, 6]]);

  const array = [first, second];
  const joined = array.join('|');
  assert.equal(tainted.arrayJoin(id, joined, array, '|'), joined);
  assert.equal(tainted.isTainted(id, joined), true);
  assert.deepEqual(tainted.getRanges(id, joined).map((range) => [range.start, range.end]), [[0, 3], [4, 7]]);

  const marked = tainted.addSecureMarksToTaintedString(id, value, 0b101);
  assert.equal(tainted.getRanges(id, marked)[0].secureMarks, 0b101);
  assert.equal(tainted.getRanges(id, value)[0].secureMarks, 0);

  const buffer = Buffer.from('object');
  const taintedObject = tainted.newTaintedObject(id, buffer, 'body', 'REQUEST');
  assert.equal(taintedObject, buffer);
  assert.equal(tainted.isTainted(id, taintedObject), true);
  assert.equal(tainted.getRanges(id, taintedObject)[0].iinfo.parameterValue, buffer);

  tainted.setMaxTransactions(1000);
  tainted.removeTransaction(id);
  assert.equal(tainted.isTainted(id, value), false);
  assert.equal(tainted.getMetrics(id, 2), null);

  return {
    result: {
      nativeLoaded: true,
      taintRanges: true,
      propagation: true,
      secureMarks: true,
      transactions: true,
    },
    assets: [],
  };
}
