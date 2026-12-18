import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = '@mongodb-js/zstd';
const portPackage = '@ohos-npm-ports/mongodb-js-zstd';

export default async function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packagedPrebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'zstd.node');
  const localBuild = join(packageRoot, 'build', 'Release', 'zstd.node');
  if (mode === 'overrides') {
    assert.ok(existsSync(packagedPrebuild), `missing packaged prebuild: ${packagedPrebuild}`);
    assert.ok(!existsSync(localBuild), 'override package must not contain local build outputs');
  } else {
    assert.ok(existsSync(packagedPrebuild) || existsSync(localBuild), 'missing installed native addon');
  }
  assert.ok(resolvePackage(upstream).endsWith(join('lib', 'index.js')));

  const zstd = requirePackage(upstream);
  assert.equal(typeof zstd.compress, 'function');
  assert.equal(typeof zstd.decompress, 'function');
  assert.equal(zstd.getDefinedNapiVersion(), '9');

  const repetitive = Buffer.from('OpenHarmony zstd functional test payload '.repeat(4096));
  const compressed = await zstd.compress(repetitive, 9);
  assert.ok(compressed.length < repetitive.length, 'repetitive payload was not compressed');
  assert.deepEqual(await zstd.decompress(compressed), repetitive);

  let state = 0x12345678;
  const binary = Buffer.alloc(300 * 1024);
  for (let index = 0; index < binary.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    binary[index] = state & 0xff;
  }
  const levels = [undefined, 1, 3, 9, 19];
  for (const level of levels) {
    const encoded = await zstd.compress(binary, level);
    assert.ok(encoded.length > 0);
    assert.deepEqual(await zstd.decompress(encoded), binary, `round trip failed at level ${level}`);
  }

  const empty = Buffer.alloc(0);
  assert.deepEqual(await zstd.decompress(await zstd.compress(empty)), empty);
  const typed = await zstd.decompress(await zstd.compress(new Uint8Array([0, 1, 2, 253, 254, 255])));
  assert.deepEqual([...typed], [0, 1, 2, 253, 254, 255]);

  const parallelInputs = levels.map((level, index) => Buffer.from(`parallel-${index}-${level}-`.repeat(2048)));
  const parallelResults = await Promise.all(parallelInputs.map((input, index) => zstd.compress(input, levels[index])));
  const parallelDecoded = await Promise.all(parallelResults.map((input) => zstd.decompress(input)));
  for (let index = 0; index < parallelInputs.length; index += 1) {
    assert.deepEqual(parallelDecoded[index], parallelInputs[index]);
  }

  await assert.rejects(zstd.compress('not bytes'), TypeError);
  await assert.rejects(zstd.compress(Buffer.from('x'), '3'), TypeError);
  await assert.rejects(zstd.decompress(42), TypeError);
  await assert.rejects(zstd.decompress(Buffer.from('not a zstd frame')), /zstd:/);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      napiVersion: zstd.getDefinedNapiVersion(),
      compressionLevels: levels.length,
      parallelRoundTrips: parallelInputs.length,
      largePayloadBytes: binary.length,
      errorHandling: true,
    },
    assets: [],
  };
}
