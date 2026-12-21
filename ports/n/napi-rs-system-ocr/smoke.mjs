import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const [packageDir, fixturesDir] = process.argv.slice(2);
const require = createRequire(join(packageDir, 'package.json'));
const api = require(packageDir);

assert.deepEqual(api.OcrAccuracy, { Fast: 0, Accurate: 1 });
assert.equal(typeof api.recognize, 'function');

const samplePath = join(fixturesDir, 'sample.png');
const lineLayoutPath = join(fixturesDir, 'line-layout.png');
const sample = await api.recognize(samplePath);
assert.equal(sample.text, 'Sample Text');
assert.equal(sample.confidence, 1);
assert.equal(sample.lines[0].text, 'Sample Text');
assert.equal(sample.lines[0].confidence, 1);

const fromBytes = await api.recognize(readFileSync(samplePath), api.OcrAccuracy.Accurate, ['en-US']);
assert.equal(fromBytes.text, 'Sample Text');

const layout = await api.recognize(lineLayoutPath);
assert.deepEqual(layout.lines.map((line) => line.text), ['TOP', 'BOTTOM']);
const [top, bottom] = layout.lines;
assert.ok(top.boundingBox.y < bottom.boundingBox.y);
for (const line of layout.lines) {
  const { x, y, width, height } = line.boundingBox;
  assert.ok(x >= 0 && y >= 0 && width > 0 && height > 0);
  assert.ok(x + width <= 1 && y + height <= 1);
}
