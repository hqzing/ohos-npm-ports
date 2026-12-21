import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = "@motionscript/renderer-native";
const portPackage = "@ohos-npm-ports/motionscript-renderer-native";
const slotPackage = "@motionscript/renderer-native-openharmony-arm64";

export default async function test({ projectDir, mode, version, revision, importPackage, requirePackage }) {
  const pkg = JSON.parse(readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const renderer = await importPackage(upstream);
  assert.equal(typeof renderer.NativeRenderer, 'function');
  assert.equal(typeof renderer.MsText, 'function');
  for (const name of ['validate_shader', 'decodeImage', 'encodePng', 'encodeJpeg', 'rasterizeSvg', 'resizeImage', 'unpremultiply']) {
    assert.equal(typeof renderer[name], 'function', `missing export ${name}`);
  }

  const good = 'fn fill(in: FillIn) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }';
  const bad = 'fn fill(in: FillIn) -> vec4f { return nope; }';
  assert.equal(JSON.parse(renderer.validate_shader(0, good)).ok, true);
  assert.equal(JSON.parse(renderer.validate_shader(0, bad)).ok, false);
  assert.equal(JSON.parse(renderer.validate_shader(1, 'fn effect(in: EffectIn) -> vec4f { return sample_src(in.uv); }')).ok, true);
  assert.equal(JSON.parse(renderer.validate_shader(11, 'builtin:wash')).ok, true);

  // Opaque red and half-transparent white, straight alpha.
  const straight = new Uint8Array([255, 0, 0, 255, 255, 255, 255, 128]);
  const png = renderer.encodePng(straight, 2, 1);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const decoded = renderer.decodeImage(png);
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 1);
  assert.deepEqual([...decoded.data], [255, 0, 0, 255, 128, 128, 128, 128]);
  assert.throws(() => renderer.decodeImage(new Uint8Array([1, 2, 3, 4])));

  const jpeg = renderer.encodeJpeg(new Uint8Array(16 * 8 * 4).fill(200), 16, 8, 90);
  assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8]);
  const decodedJpeg = renderer.decodeImage(jpeg);
  assert.equal(decodedJpeg.width, 16);
  assert.equal(decodedJpeg.height, 8);

  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"><rect width="4" height="2" fill="#00ff00"/></svg>');
  const own = renderer.rasterizeSvg(svg);
  assert.equal(own.width, 4);
  assert.equal(own.height, 2);
  assert.deepEqual([...own.data.subarray(0, 4)], [0, 255, 0, 255]);
  const stretched = renderer.rasterizeSvg(svg, 8, 8);
  assert.equal(stretched.width, 8);
  assert.equal(stretched.height, 8);
  assert.deepEqual([...stretched.data.subarray(0, 4)], [0, 255, 0, 255]);

  const resized = renderer.resizeImage({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }, 3, 2);
  assert.equal(resized.width, 3);
  assert.equal(resized.height, 2);
  assert.deepEqual([...resized.data], Array.from({ length: 3 * 2 }, () => [255, 0, 0, 255]).flat());
  assert.deepEqual([...renderer.unpremultiply(new Uint8Array([128, 128, 128, 128]))], [255, 255, 255, 128]);

  const text = new renderer.MsText();
  assert.equal(text.register_font(new Uint8Array([1, 2, 3, 4]), "Invalid"), -1);
  assert.deepEqual([...text.measure_text("", 12, "Inter", 400, 0, 0)], [0, 0]);
  text.free();

  let nativeRenderer = null;
  try {
    nativeRenderer = renderer.NativeRenderer.create(8, 8);
  } catch (error) {
    assert.match(String(error?.message ?? error), /adapter|graphics|gpu|vulkan|metal|dx12|wgpu|device/i);
  }
  if (nativeRenderer) {
    try {
      assert.equal(typeof nativeRenderer.adapter_info(), "string");
    } finally {
      nativeRenderer.free();
      renderer.NativeRenderer.releaseDevice();
    }
  }

  let openharmonySlot = false;
  if (process.platform === "openharmony") {
    const slotManifest = JSON.parse(readFileSync(join(projectDir, 'node_modules', ...slotPackage.split('/'), 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, '@ohos-npm-ports/motionscript-renderer-native-openharmony-arm64');
    assert.equal(slotManifest.version, `${version}-${revision}`);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    const addon = requirePackage(slotPackage);
    for (const name of ['NativeRenderer', 'MsText', 'validateShader', 'decodeImage', 'rasterizeSvg', 'resizeImage', 'encodePng', 'encodeJpeg']) {
      assert.ok(name in addon, `missing native slot export ${name}`);
    }
    assert.ok(addon.NativeRenderer.effectNames().includes('blur'));
    openharmonySlot = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      shader: true,
      png: true,
      jpeg: true,
      svg: true,
      resize: true,
      text: true,
      openharmonySlot,
    },
    assets: [],
  };
}
