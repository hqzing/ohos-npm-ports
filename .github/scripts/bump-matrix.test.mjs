import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { createBumpBatches } from './bump-matrix.mjs';

test('scheduled bump batches stay below the GitHub matrix limit and cover every port', () => {
  const ports = Array.from({ length: 411 }, (_, index) => `port-${index + 1}`);
  const batches = createBumpBatches(ports);
  assert.deepEqual(batches.map((batch) => batch.ports.length), [200, 200, 11]);
  assert.deepEqual(batches.flatMap((batch) => batch.ports), ports);
  assert.equal(new Set(batches.flatMap((batch) => batch.ports)).size, ports.length);
  assert.ok(batches.every((batch) => batch.ports.length <= 256));
});

test('small and empty port lists produce the expected batches', () => {
  assert.deepEqual(createBumpBatches([]), []);
  assert.deepEqual(createBumpBatches(['demo']), [{ ports: ['demo'] }]);
  assert.equal(createBumpBatches(Array.from({ length: 200 }, (_, index) => `port-${index}`)).length, 1);
  assert.throws(() => createBumpBatches(['demo'], 257), /between 1 and 256/);
});

test('a manually selected port produces one batch', () => {
  const output = execFileSync(process.execPath, ['.github/scripts/bump-matrix.mjs', 'vite-plus'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), [{ ports: ['vite-plus'] }]);
});
