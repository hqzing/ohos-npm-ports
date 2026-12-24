import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@anush008/tokenizers';
const portPackage = '@ohos-npm-ports/anush008-tokenizers';
const slotUpstream = '@anush008/tokenizers-openharmony-arm64';
const slotPackage = '@ohos-npm-ports/anush008-tokenizers-openharmony-arm64';
const nativeBinary = 'tokenizers.openharmony-arm64.node';
const desktopPlatforms = [
  '@anush008/tokenizers-linux-x64-gnu',
  '@anush008/tokenizers-linux-x64-musl',
  '@anush008/tokenizers-win32-x64-msvc',
  '@anush008/tokenizers-linux-arm64-gnu',
  '@anush008/tokenizers-darwin-universal',
  '@anush008/tokenizers-linux-arm64-musl',
];

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotUpstream], `npm:${slotPackage}@${version}-${revision}`);
    for (const name of desktopPlatforms) assert.equal(pkg.optionalDependencies[name], version, `${name} must retain the upstream version`);
  }

  let binaryPath = null;
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const slotManifestPath = resolvePackage(`${slotUpstream}/package.json`);
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, `${version}-${revision}`);
    assert.equal(slotManifest.main, nativeBinary);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    binaryPath = join(dirname(slotManifestPath), nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
    assert.equal(stat.mode & 0o111, 0);
    const bytes = readFileSync(binaryPath);
    assert.deepEqual([...bytes.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(bytes[4], 2);
    assert.equal(bytes[5], 1);
    assert.equal(bytes.readUInt16LE(18), 183);
  }

  const addon = requirePackage(upstream);
  assert.equal(typeof addon.Tokenizer, 'function');
  assert.equal(typeof addon.WordLevel, 'function');
  assert.equal(typeof addon.whitespacePreTokenizer, 'function');
  assert.equal(typeof addon.lowercase, 'function');
  const tokenizer = new addon.Tokenizer(
    addon.WordLevel.init({ '[UNK]': 0, hello: 1, world: 2 }, { unkToken: '[UNK]' }),
  );
  tokenizer.setPreTokenizer(addon.whitespacePreTokenizer());
  tokenizer.setNormalizer(addon.lowercase());
  const encoded = await tokenizer.encode('Hello world');
  assert.deepEqual(encoded.getTokens(), ['hello', 'world']);
  assert.deepEqual(encoded.getIds(), [1, 2]);

  if (binaryPath) {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)), `OpenHarmony binding was not loaded: ${loaded.join(', ')}`);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      tokenizer: true,
      slot: binaryPath ? slotPackage : null,
      nativeBinding: binaryPath,
    },
    assets: [],
  };
}
