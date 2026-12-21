// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a macOS universal N-API binary and marks the package darwin-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@tarojs/parse-css-to-stylesheet-darwin-universal';
const portPackage = '@ohos-npm-ports/tarojs-parse-css-to-stylesheet-darwin-universal';
const nativeBinary = 'parse-css-to-stylesheet.openharmony-arm64.node';
const legacyBinary = 'parse-css-to-stylesheet.darwin-universal.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  const binaryPath = join(packageRoot, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.engines?.node, '>= 10');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS universal binary must not be published');
    assert.equal(existsSync(join(packageRoot, legacyBinary)), false, 'macOS universal binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), ['parse']);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const { parse } = addon;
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

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: nativeBinary,
      styles: parsed.styles.length,
      keyframes: parsed.keyframes.length,
      cardDeclarations: parsed.styles[0].declarations,
      rowDeclarations: parsed.styles[1].declarations,
      binaryLengths: [binV1.buffer.length, binV2.buffer.length],
    },
    assets: [],
  };
}
