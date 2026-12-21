import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fontBase64 } from './test-font.mjs';

const upstream = '@julusian/freetype2';
const portPackage = '@ohos-npm-ports/julusian-freetype2';
const font = gunzipSync(Buffer.from(fontBase64, 'base64'));

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const freetype = requirePackage(upstream);
  assert.equal(typeof freetype.NewFace, 'function');
  assert.equal(typeof freetype.NewMemoryFace, 'function');
  assert.match(Function.prototype.toString.call(freetype.NewMemoryFace), /\[native code\]/);
  assert.match(freetype.FreeTypeVersion, /^2\.\d+\.\d+$/);
  assert.deepEqual(freetype.RenderMode, { NORMAL: 0, LIGHT: 1, MONO: 2, LCD: 3, LCD_V: 4 });
  assert.deepEqual(freetype.PixelMode, { NONE: 0, MONO: 1, GRAY: 2, GRAY2: 3, GRAY4: 4, LCD: 5, LCD_V: 6, BGRA: 7 });
  assert.deepEqual(freetype.KerningMode, { DEFAULT: 0, UNFITTED: 1, UNSCALED: 2 });
  assert.deepEqual(freetype.GlyphFormat, {
    NONE: 0,
    COMPOSITE: 1668246896,
    BITMAP: 1651078259,
    OUTLINE: 1869968492,
    PLOTTER: 1886154612,
  });
  assert.deepEqual(freetype.SizeRequestType, { NOMINAL: 0, REAL_DIM: 1, BBOX: 2, CELL: 3, SCALES: 4 });

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(!existsSync(join(packageDir, 'build')), 'the port must not compile another addon during installation');
    if (process.platform === 'openharmony') {
      const prebuild = join(packageDir, 'prebuilds', 'freetype2-openharmony-arm64', 'node-napi-v7.node');
      assert.ok(existsSync(prebuild), 'OpenHarmony N-API prebuild is missing from the port package');
      const stat = lstatSync(prebuild);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'the OpenHarmony prebuild must be a regular file');
      assert.ok(stat.size > 0, 'the OpenHarmony prebuild is empty');
      assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
      assert.equal(requirePackage(prebuild), freetype, 'loader must select the OpenHarmony prebuild');
    }
  }

  const loadedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    loadedObjects.some((file) => file.includes(`/node_modules/${upstream}/prebuilds/freetype2-`) && file.endsWith('/node-napi-v7.node')),
    `native prebuild was not loaded: ${loadedObjects.join(', ')}`,
  );

  const workDir = mkdtempSync(join(tmpdir(), 'freetype2-test-'));
  const fontPath = join(workDir, 'OpenBaskerville-0.0.53.otf');
  writeFileSync(fontPath, font);
  try {
    const fileFace = freetype.NewFace(fontPath, 0);
    const memoryFace = freetype.NewMemoryFace(font, 0);
    const props = fileFace.properties();
    assert.deepEqual(memoryFace.properties(), props);
    assert.equal(props.numFaces, 1);
    assert.equal(props.faceIndex, 0);
    assert.equal(props.numGlyphs, 193);
    assert.equal(props.familyName, 'Open Baskerville 0.0.53');
    assert.equal(props.styleName, 'Normal');
    assert.equal(props.unitsPerEM, 1000);
    assert.equal(props.ascender, 916);
    assert.equal(props.descender, -204);
    assert.equal(props.height, 1120);
    assert.deepEqual(props.bbox, { xMin: -80, yMin: -204, xMax: 1098, yMax: 916 });
    assert.deepEqual(props.availableSizes, []);
    assert.equal(props.faceFlags.scalable, true);
    assert.equal(props.faceFlags.sfnt, true);
    assert.equal(props.faceFlags.horizontal, true);
    assert.equal(props.faceFlags.kerning, true);
    assert.equal(props.faceFlags.glyphNames, true);
    assert.equal(props.faceFlags.vertical, false);
    assert.equal(props.faceFlags.color, false);
    assert.deepEqual(props.styleFlags, { italic: false, bold: false });

    assert.deepEqual(fileFace.getFirstChar(), { charCode: 32, glyphIndex: 1 });
    assert.deepEqual(fileFace.getNextChar(32), { charCode: 33, glyphIndex: 2 });
    assert.deepEqual(fileFace.getNextChar(33), { charCode: 36, glyphIndex: 3 });
    assert.deepEqual(fileFace.getNextChar(0), { charCode: 32, glyphIndex: 1 });
    assert.equal(fileFace.getNextChar(65530), null);
    assert.deepEqual(fileFace.getNextChar(9.3), { charCode: 32, glyphIndex: 1 });
    assert.equal(fileFace.getCharIndex(0), null);
    assert.equal(fileFace.getCharIndex(-1), null);
    assert.equal(fileFace.getCharIndex(32), 1);
    assert.equal(fileFace.getCharIndex(36), 3);
    assert.equal(fileFace.getCharIndex(65530), null);
    assert.throws(() => fileFace.getNextChar('abc'), /charCode is not valid/);
    assert.throws(() => fileFace.getNextChar(), /Not enough arguments/);
    assert.throws(() => memoryFace.getNextChar(undefined), /charCode is not valid/);

    assert.throws(() => freetype.NewMemoryFace('', 0), /Invalid buffer/);
    assert.throws(() => freetype.NewMemoryFace(Buffer.alloc(0), 'abc'), /Invalid faceIndex/);
    assert.throws(() => freetype.NewMemoryFace(Buffer.alloc(0)), /Invalid buffer/);
    assert.throws(() => freetype.NewMemoryFace(Buffer.alloc(5)), /invalid stream operation/);
    assert.throws(() => freetype.NewFace(fontPath, 'abc'), /Invalid faceIndex/);

    fileFace.setCharSize(15, 15, 72, 72);
    assert.deepEqual(fileFace.properties().size, {
      ascender: 896,
      descender: -256,
      height: 1088,
      maxAdvance: 1024,
      xScale: 62915,
      yScale: 62915,
      xppem: 15,
      yppem: 15,
    });
    fileFace.setPixelSizes(18, 18);
    assert.deepEqual(fileFace.properties().size, {
      ascender: 1088,
      descender: -256,
      height: 1280,
      maxAdvance: 1280,
      xScale: 75497,
      yScale: 75497,
      xppem: 18,
      yppem: 18,
    });
    assert.throws(() => fileFace.setCharSize(), /Not enough arguments/);
    assert.throws(() => fileFace.setCharSize(1, 2, 3), /Not enough arguments/);
    assert.throws(() => fileFace.setCharSize(undefined, 2, 3, 4), /charWidth is not valid/);
    assert.throws(() => fileFace.setPixelSizes(1), /Not enough arguments/);
    assert.throws(() => fileFace.setPixelSizes(1, undefined), /pixelHeight is not valid/);
    assert.throws(() => fileFace.selectSize(0), /invalid face handle/);
    assert.throws(() => fileFace.selectSize(undefined), /strikeIndex is not valid/);

    fileFace.setTransform(undefined, undefined);
    assert.throws(() => fileFace.setTransform(null, undefined), /matrix is not valid/);
    assert.throws(() => fileFace.setTransform([1, 0, 0], undefined), /Not enough matrix components/);
    assert.throws(() => fileFace.setTransform([1, null, 1, 1], undefined), /matrix.xy is not valid/);
    assert.throws(() => fileFace.setTransform(undefined, null), /delta is not valid/);
    assert.throws(() => fileFace.setTransform(undefined, [1]), /Not enough delta components/);
    assert.throws(() => fileFace.setTransform(undefined, [1, null]), /delta.y is not valid/);
    fileFace.setTransform([65536, 0, 0, 65536], [0, 0]);
    fileFace.setTransform(undefined, undefined);

    fileFace.setPixelSizes(0, 12);
    assert.throws(() => fileFace.loadChar(), /Not enough arguments/);
    assert.throws(() => fileFace.loadChar(undefined), /charCode is not valid/);
    assert.throws(() => fileFace.loadChar(0, null), /loadFlags is not valid/);
    const outlineGlyph = fileFace.loadChar('a'.charCodeAt(0));
    assert.equal(outlineGlyph.bitmap, null);
    assert.equal(outlineGlyph.bitmapLeft, null);
    assert.equal(outlineGlyph.bitmapTop, null);
    assert.equal(outlineGlyph.format, freetype.GlyphFormat.OUTLINE);
    assert.equal(outlineGlyph.metrics.isFontUnits, false);
    assert.ok(outlineGlyph.metrics.horiAdvance > 0);

    const monoGlyph = fileFace.loadChar('A'.charCodeAt(0), {
      render: true,
      loadTarget: freetype.RenderMode.MONO,
    });
    assert.equal(monoGlyph.format, freetype.GlyphFormat.BITMAP);
    assert.ok(monoGlyph.bitmap && monoGlyph.bitmap.width > 0 && monoGlyph.bitmap.height > 0);
    assert.ok(monoGlyph.bitmap.buffer.length > 0);
    assert.equal(monoGlyph.bitmap.pixelMode, freetype.PixelMode.MONO);
    assert.equal(monoGlyph.bitmap.numGrays, null);
    assert.ok(monoGlyph.bitmap.buffer.some((byte) => byte !== 0));

    const grayGlyph = fileFace.loadChar('D'.charCodeAt(0), {
      render: true,
      loadTarget: freetype.RenderMode.NORMAL,
    });
    assert.equal(grayGlyph.format, freetype.GlyphFormat.BITMAP);
    assert.ok(grayGlyph.bitmap && grayGlyph.bitmap.width > 0 && grayGlyph.bitmap.height > 0);
    assert.equal(grayGlyph.bitmap.pixelMode, freetype.PixelMode.GRAY);
    assert.ok(grayGlyph.bitmap.numGrays > 0);
    assert.ok(grayGlyph.bitmap.buffer.some((byte) => byte !== 0));

    fileFace.setPixelSizes(18, 18);
    const glyph5 = fileFace.loadGlyph(5);
    assert.equal(glyph5.bitmap, null);
    assert.equal(glyph5.format, freetype.GlyphFormat.OUTLINE);
    const unscaledGlyph = fileFace.loadGlyph(5, { noScale: true });
    assert.equal(unscaledGlyph.metrics.isFontUnits, true);
    assert.deepEqual(unscaledGlyph.metrics, {
      isFontUnits: true,
      width: 672,
      height: 705,
      horiBearingX: 30,
      horiBearingY: 691,
      horiAdvance: 627,
      vertBearingX: 0,
      vertBearingY: 0,
      vertAdvance: 1000,
    });
    assert.throws(() => fileFace.loadGlyph(2 << 30), /invalid argument/);
    assert.throws(() => fileFace.loadGlyph(), /Not enough arguments/);
    assert.throws(() => fileFace.loadGlyph(undefined), /glyphIndex is not valid/);
    assert.throws(() => fileFace.loadGlyph(0, null), /loadFlags is not valid/);
    const renderedGlyph = fileFace.loadGlyph(5, {
      render: true,
      loadTarget: freetype.RenderMode.MONO,
    });
    assert.equal(renderedGlyph.format, freetype.GlyphFormat.BITMAP);
    assert.ok(renderedGlyph.bitmap && renderedGlyph.bitmap.width > 0);

    fileFace.loadChar('A'.charCodeAt(0), { noBitmap: true });
    const bitmap = fileFace.renderGlyph(freetype.RenderMode.NORMAL);
    assert.ok(bitmap.bitmap && bitmap.bitmap.width > 0 && bitmap.bitmap.height > 0);
    assert.equal(bitmap.bitmap.pixelMode, freetype.PixelMode.GRAY);
    assert.ok(bitmap.bitmapLeft >= 0);
    assert.ok(bitmap.bitmapTop > 0);
    assert.throws(() => fileFace.renderGlyph(-1), /Invalid renderMode/);
    assert.throws(() => fileFace.renderGlyph(67), /Invalid renderMode/);

    const glyphA = fileFace.getCharIndex(65);
    const glyphB = fileFace.getCharIndex(66);
    assert.ok(glyphA && glyphB);
    assert.deepEqual(fileFace.getKerning(0, 0, 0), { x: 0, y: 0 });
    assert.deepEqual(fileFace.getKerning(-1, 0, 0), { x: 0, y: 0 });
    assert.deepEqual(fileFace.getKerning(glyphA, glyphB, freetype.KerningMode.UNSCALED), { x: 0, y: 0 });
    assert.throws(() => fileFace.getKerning(5, 6, -1), /Invalid kerningMode/);
    assert.throws(() => fileFace.getKerning(5, 6, 5), /Invalid kerningMode/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        freeTypeVersion: freetype.FreeTypeVersion,
        glyphs: props.numGlyphs,
        family: props.familyName,
        rendering: true,
        metrics: true,
        kerning: true,
        nativeLoader: true,
      },
      assets: [],
    };
  } finally {
    if (process.platform !== 'win32') rmSync(workDir, { recursive: true, force: true });
  }
}
