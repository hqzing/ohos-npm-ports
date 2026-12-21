import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@neplex/vectorizer';
const portPackage = '@ohos-npm-ports/neplex-vectorizer';
const nativeBinary = 'vectorizer.openharmony-arm64.node';
const redPixel = Buffer.from([255, 0, 0, 255]);
const rawArgs = { width: 1, height: 1 };
const pngPixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);
const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg"><!-- remove me --><g><path d="M0 0"/></g></svg>';
const titleSvg = '<svg xmlns="http://www.w3.org/2000/svg"><title>remove me</title><g><path d="M0 0"/></g></svg>';

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function vectorizeConfig(api) {
  return {
    colorMode: api.ColorMode.Color,
    hierarchical: api.Hierarchical.Stacked,
    filterSpeckle: 0,
    colorPrecision: 8,
    layerDifference: 16,
    mode: api.PathSimplifyMode.Spline,
    cornerThreshold: 60,
    lengthThreshold: 4,
    maxIterations: 2,
    spliceThreshold: 45,
    pathPrecision: 2,
    unusedColorIterations: 1,
    keyingThreshold: 0.5,
    smallCircle: 12,
  };
}

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, helper, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.equal(pkg.bin, 'cli/index.mjs');
  assert.equal(pkg.browser, 'browser.js');

  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length > 0, 'upstream platform optionalDependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith('@neplex/vectorizer-'), `unexpected optionalDependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published manifest must declare files');
    for (const file of ['index.js', 'index.d.ts', 'js-bindings.js', 'js-bindings.d.ts', 'browser.js', 'cli/index.mjs', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published manifest must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the port manifest');
    assert.equal(pkg.packageManager, undefined, 'packageManager pin must be removed from the port manifest');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed from the port manifest');
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    const header = Buffer.alloc(20);
    const fd = openSync(binaryPath, 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'OpenHarmony binding must be an ELF file');
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const api = requirePackage(upstream);
  const esmModule = await importPackage(upstream);
  const esmApi = esmModule.default ?? esmModule;
  assert.equal(typeof esmApi.vectorizeRawSync, 'function');

  for (const name of [
    'SvgFile',
    'colorExistsInImage',
    'colorExistsInImageSync',
    'findUnusedColorInImage',
    'findUnusedColorInImageSync',
    'optimize',
    'optimizeSync',
    'readImage',
    'readImageSync',
    'vectorize',
    'vectorizeRaw',
    'vectorizeRawSync',
    'vectorizeRawToCallback',
    'vectorizeSync',
    'vectorizeToCallback',
    'isEOF',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }
  assert.equal(api.ColorMode.Color, 0);
  assert.equal(api.ColorMode.Binary, 1);
  assert.equal(api.Hierarchical.Stacked, 0);
  assert.equal(api.Hierarchical.Cutout, 1);
  assert.equal(api.PathSimplifyMode.None, 0);
  assert.equal(api.PathSimplifyMode.Polygon, 1);
  assert.equal(api.PathSimplifyMode.Spline, 2);
  assert.equal(api.Preset.Bw, 0);
  assert.equal(api.Preset.Poster, 1);
  assert.equal(api.Preset.Photo, 2);
  assert.equal(api.OptimizePreset.Default, 0);
  assert.equal(api.OptimizePreset.Safe, 1);
  assert.equal(api.OptimizePreset.None, 2);
  assert.equal(typeof api.SvgFile, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = `${realpathSync(packageDir).replaceAll('\\', '/')}/${nativeBinary}`;
    assert.ok(loadedBindings.includes(expected), `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`);
  } else if (mode === 'overrides') {
    assert.ok(loadedBindings.length > 0, 'platform loader did not load a native binding');
  }

  const config = vectorizeConfig(api);
  const rawSvg = api.vectorizeRawSync(redPixel, rawArgs, config);
  assert.ok(rawSvg.includes('<svg'));
  assert.equal(api.vectorizeRawSync(redPixel, rawArgs, config), rawSvg);
  const presetSvgs = {};
  for (const [name, preset] of [
    ['Bw', api.Preset.Bw],
    ['Poster', api.Preset.Poster],
    ['Photo', api.Preset.Photo],
  ]) {
    const svg = api.vectorizeRawSync(redPixel, rawArgs, preset);
    assert.ok(svg.includes('<svg'), `preset ${name} must emit SVG`);
    presetSvgs[name] = digest(svg);
  }
  const cutoutSvg = api.vectorizeRawSync(redPixel, rawArgs, { ...config, hierarchical: api.Hierarchical.Cutout });
  assert.ok(cutoutSvg.includes('<svg'));

  const image = api.readImageSync(redPixel, rawArgs);
  assert.equal(image.width, 1);
  assert.equal(image.height, 1);
  assert.deepEqual([...image.pixels], [...redPixel]);
  assert.equal(api.colorExistsInImageSync(image, { r: 255, g: 0, b: 0, a: 255 }), true);
  assert.equal(api.colorExistsInImageSync(image, { r: 0, g: 255, b: 0, a: 255 }), false);
  assert.deepEqual(api.findUnusedColorInImageSync(image, { unusedColorIterations: 0 }), { r: 0, g: 255, b: 0, a: 255 });
  const asyncImage = await api.readImage(redPixel, rawArgs);
  assert.equal(asyncImage.width, 1);
  assert.equal(asyncImage.height, 1);
  assert.deepEqual([...asyncImage.pixels], [...redPixel]);
  assert.equal(await api.colorExistsInImage(asyncImage, { r: 255, g: 0, b: 0, a: 255 }), true);
  assert.equal(await api.colorExistsInImage(asyncImage, { r: 0, g: 255, b: 0, a: 255 }), false);
  assert.deepEqual(await api.findUnusedColorInImage(asyncImage, { unusedColorIterations: 0 }), { r: 0, g: 255, b: 0, a: 255 });

  const pngImage = api.readImageSync(pngPixel);
  assert.equal(pngImage.width, 1);
  assert.equal(pngImage.height, 1);
  assert.equal(pngImage.pixels.length, 4);
  const pngSvg = api.vectorizeSync(pngPixel);
  assert.ok(pngSvg.includes('<svg'));
  assert.equal(await api.vectorize(pngPixel), pngSvg);
  const decodedRawSvg = api.vectorizeRawSync(Buffer.from(pngImage.pixels), rawArgs, config);
  assert.ok(decodedRawSvg.includes('<svg'));
  assert.equal(await api.vectorizeRaw(redPixel, rawArgs, config), rawSvg);

  const svgFile = new api.SvgFile(10, 20, 2);
  assert.equal(svgFile.width, 10);
  assert.equal(svgFile.height, 20);
  assert.equal(svgFile.pathPrecision, 2);
  assert.equal(svgFile.pathCount, 0);
  assert.ok(svgFile.toString().includes('<svg'));

  const callbackChunks = [];
  const progressValues = [];
  const callbackSvg = await new Promise((resolve, reject) => {
    try {
      api.vectorizeRawToCallback(redPixel, rawArgs, config, (chunk, progress) => {
        callbackChunks.push(chunk);
        progressValues.push(progress);
        if (api.isEOF(chunk, progress)) resolve(callbackChunks.join(''));
      });
    } catch (error) {
      reject(error);
    }
  });
  assert.ok(callbackChunks.length > 1);
  assert.equal(callbackSvg, rawSvg);
  assert.equal(progressValues.at(-1), 100);
  for (let index = 1; index < progressValues.length; index += 1) {
    assert.ok(progressValues[index] >= progressValues[index - 1], 'callback progress must be non-decreasing');
  }
  assert.equal(api.isEOF('</svg>\n', 100), true);
  assert.equal(api.isEOF('<svg>', 50), false);
  const encodedChunks = [];
  const encodedSvg = await new Promise((resolve, reject) => {
    try {
      api.vectorizeToCallback(pngPixel, config, (chunk, progress) => {
        encodedChunks.push(chunk);
        if (api.isEOF(chunk, progress)) resolve(encodedChunks.join(''));
      });
    } catch (error) {
      reject(error);
    }
  });
  assert.equal(encodedSvg, pngSvg);

  assert.throws(() => api.vectorizeSync(Buffer.from('not an image')), /unable to read this image/);
  assert.throws(() => api.vectorizeRawSync(Buffer.alloc(0), { width: 0, height: 1 }, config), /width and height must be positive/);
  assert.throws(() => api.vectorizeRawSync(Buffer.from([255, 0, 0]), rawArgs, config), /pixel data length/i);
  const allReserved = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255, 0, 255, 255, 255, 255, 0, 255, 255,
  ]);
  assert.throws(
    () => api.findUnusedColorInImageSync(api.readImageSync(allReserved, { width: 6, height: 1 }), { unusedColorIterations: 0 }),
    /unable to find unused color/,
  );
  const transparentPixels = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255, 0, 255, 255, 255, 255, 0, 255, 255, 1, 2, 3, 0,
  ]);
  assert.throws(
    () =>
      api.vectorizeRawSync(transparentPixels, { width: 7, height: 1 }, {
        ...config,
        unusedColorIterations: 0,
        keyingThreshold: 0.01,
      }),
    /unable to find unused color/,
  );

  const optimized = api.optimizeSync(sampleSvg);
  assert.ok(optimized.includes('<svg'));
  assert.ok(!optimized.includes('remove me'));
  assert.equal(await api.optimize(sampleSvg), optimized);
  const safeOptimized = api.optimizeSync(sampleSvg, {
    preset: api.OptimizePreset.Safe,
    omit: ['remove_comments'],
  });
  assert.ok(safeOptimized.includes('remove me'));
  const pluginStringOptimized = api.optimizeSync(sampleSvg, {
    preset: api.OptimizePreset.None,
    plugins: ['removeComments'],
  });
  assert.ok(!pluginStringOptimized.includes('remove me'));
  const pluginObjectOptimized = api.optimizeSync(titleSvg, {
    preset: api.OptimizePreset.None,
    plugins: [{ name: 'removeTitle' }],
  });
  assert.ok(!pluginObjectOptimized.includes('remove me'));
  const multipassOptimized = api.optimizeSync(sampleSvg, { multipass: true, multipassIterations: 5 });
  assert.equal(multipassOptimized, optimized);
  assert.throws(
    () => api.optimizeSync('<svg xmlns="http://www.w3.org/2000/svg"/>', { plugins: ['customPlugin'] }),
    /unknown job/i,
  );
  assert.throws(
    () => api.optimizeSync('<svg xmlns="http://www.w3.org/2000/svg"/>', { multipass: true, multipassIterations: 0 }),
    /multipassIterations/i,
  );

  const tools = await import(helper);
  const tempDirectory = mkdtempSync(join(tmpdir(), 'neplex-vectorizer-port-'));
  try {
    const rawPath = join(tempDirectory, 'pixel.rgba');
    const outputPath = join(tempDirectory, 'pixel.svg');
    writeFileSync(rawPath, redPixel);
    const vectorizeResult = tools.cli(upstream, [
      rawPath,
      outputPath,
      '--raw',
      '1x1',
      '--preset',
      'poster',
      '--optimize',
      '--optimize-plugin',
      'removeComments',
    ]);
    const cliSvg = readFileSync(outputPath, 'utf8');
    assert.ok(cliSvg.includes('<svg'));
    assert.match(vectorizeResult.stderr, /Progress:/);
    assert.match(vectorizeResult.stderr, /Optimized/);
    const printResult = tools.cli(upstream, [rawPath, '--raw', '1x1', '--preset', 'poster', '--print']);
    assert.ok(printResult.stdout.includes('<svg'));
    assert.ok(!printResult.stderr.includes('Progress:'));
    const inputSvgPath = join(tempDirectory, 'input.svg');
    const optimizedSvgPath = join(tempDirectory, 'output.svg');
    writeFileSync(inputSvgPath, sampleSvg);
    const optimizeResult = tools.cli(upstream, ['optimize', inputSvgPath, optimizedSvgPath, '--plugin', 'removeComments']);
    const cliOptimized = readFileSync(optimizedSvgPath, 'utf8');
    assert.ok(cliOptimized.includes('<svg'));
    assert.ok(!cliOptimized.includes('remove me'));
    assert.match(optimizeResult.stderr, /Optimized/);
    const versionResult = tools.cli(upstream, ['--version']);
    assert.equal(versionResult.stdout.trim(), mode === 'overrides' ? `${version}-${revision}` : version);
  } finally {
    rmSync(tempDirectory, { recursive: true, force: true });
  }

  return {
    result: {
      exports: true,
      rawSvg: digest(rawSvg),
      presets: presetSvgs,
      cutoutSvg: digest(cutoutSvg),
      pngSvg: digest(pngSvg),
      optimizedSvg: digest(optimized),
      safeOptimizedSvg: digest(safeOptimized),
      multipassSvg: digest(multipassOptimized),
      svgFile: { width: svgFile.width, height: svgFile.height, precision: svgFile.pathPrecision, count: svgFile.pathCount },
      callback: { chunks: callbackChunks.length > 1, progressLast: progressValues.at(-1), monotonic: true },
      image: { width: image.width, height: image.height, pixels: digest(image.pixels), asyncMatches: true },
      png: { width: pngImage.width, height: pngImage.height, decoded: pngImage.pixels.length === 4 },
      errors: { corruptImage: true, zeroDimension: true, rawLength: true, unusedColor: true, keyedUnusedColor: true },
      optimize: { asyncMatchesSync: true, pluginString: true, pluginObject: true, invalidPlugin: true, invalidMultipass: true },
      cli: { vectorize: true, print: true, optimize: true, version: true },
      esm: true,
      nativeBinding: loadedBindings.length > 0,
    },
    assets: [],
  };
}
