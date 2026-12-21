import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@tarojs/parse-css-to-stylesheet';
const portPackage = '@ohos-npm-ports/tarojs-parse-css-to-stylesheet';
const slotPackage = '@ohos-npm-ports/tarojs-parse-css-to-stylesheet-openharmony-arm64';

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const expectedName = mode === 'overrides' ? portPackage : upstream;
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, expectedName);
  assert.equal(pkg.version, expectedVersion);
  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], expectedVersion);
    assert.equal(pkg.optionalDependencies['@tarojs/parse-css-to-stylesheet-linux-arm64-gnu'], version);
  }

  const { parse } = requirePackage(upstream);
  assert.equal(typeof parse, 'function');

  const parsedResult = parse([
    '.card { width: 100px; height: 50%; color: #ff0000; padding: 10px 20px; }',
    '.row { display: flex; flex-direction: row; justify-content: center; align-items: center; }',
    '.anim { animation: fade 300ms linear 0s 2; } @keyframes fade { from { opacity: 0; } to { opacity: 1; } }',
  ], { platformString: 'Harmony', designWidth: 750 });
  assert.equal(typeof parsedResult.code, 'string');
  assert.equal(parsedResult.buffer, undefined);
  const parsed = JSON.parse(parsedResult.code);
  assert.equal(parsed.design_width, 750);
  assert.deepEqual(parsed.keyframes.map((frame) => frame.name), ['fade']);
  assert.deepEqual(parsed.styles.map((style) => style.selector), [['card'], ['row'], ['anim']]);
  assert.deepEqual(parsed.styles[0].declarations, [
    [22, 100],
    [25, '50%'],
    [41, 4294901760],
    [20, 10],
    [19, 20],
    [21, 10],
    [18, 20],
  ]);
  assert.deepEqual(parsed.styles[1].declarations, [[11, 2], [6, 0], [2, 2], [3, 2]]);

  for (const platformString of ['Harmony', 'ReactNative']) {
    const filter = parse(['.probe { filter: blur(4px) invert(1); }'], { platformString });
    assert.equal(filter.code.includes('blur(4lpx)'), true);
    assert.equal(filter.code.includes('blur(4px)'), false);
  }

  const binV1 = parse(['.card { width: 100px; color: #f00; }'], {
    platformString: 'Harmony',
    designWidth: 750,
    output: { isBin: true },
  });
  assert.equal(binV1.code, undefined);
  assert.ok(Buffer.isBuffer(binV1.buffer));
  assert.ok(binV1.buffer.length > 100);
  const binV2 = parse(['.card { width: 100px; color: #f00; }'], {
    platformString: 'Harmony',
    designWidth: 750,
    output: { isBin: true, version: 'v2' },
  });
  assert.equal(binV2.code, undefined);
  assert.ok(Buffer.isBuffer(binV2.buffer));
  assert.ok(binV2.buffer.length > 100);
  assert.notEqual(binV1.buffer.length, binV2.buffer.length);
  assert.notEqual(binV1.buffer.readUInt32LE(0), binV2.buffer.readUInt32LE(0));

  if (process.platform === 'openharmony') {
    const slotManifest = requirePackage(`${slotPackage}/package.json`);
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    const slotBinding = requirePackage(slotPackage);
    assert.equal(typeof slotBinding.parse, 'function');
    assert.equal(parse, slotBinding.parse);
    const mainDir = dirname(resolvePackage(`${upstream}/package.json`));
    assert.equal(existsSync(join(mainDir, 'parse-css-to-stylesheet.openharmony-arm64.node')), false);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      styles: parsed.styles.length,
      keyframes: parsed.keyframes.length,
      cardDeclarations: parsed.styles[0].declarations,
      rowDeclarations: parsed.styles[1].declarations,
      binaryLengths: [binV1.buffer.length, binV2.buffer.length],
    },
    assets: [],
  };
}
