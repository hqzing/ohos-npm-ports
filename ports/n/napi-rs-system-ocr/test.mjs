// @test-platforms: openharmony
// @test-platform-reason: Upstream 1.2.0 provides system OCR bindings only for macOS VisionKit and Windows Media OCR; this port adds a source-built OpenHarmony arm64 ocrs backend, so functional verification targets OpenHarmony while desktop installs keep upstream platform packages.
import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = '@napi-rs/system-ocr';
const portPackage = '@ohos-npm-ports/napi-rs-system-ocr';
const nativeBinary = 'system-ocr.linux-arm64-ohos.node';
const samplePath = fileURLToPath(new URL('./fixtures/sample.png', import.meta.url));
const lineLayoutPath = fileURLToPath(new URL('./fixtures/line-layout.png', import.meta.url));

function assertBoundingBox(box) {
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.equal(typeof box[key], 'number', `boundingBox.${key} must be a number`);
    assert.ok(Number.isFinite(box[key]), `boundingBox.${key} must be finite`);
  }
  assert.ok(box.x >= 0 && box.x <= 1, 'boundingBox.x must be normalized');
  assert.ok(box.y >= 0 && box.y <= 1, 'boundingBox.y must be normalized');
  assert.ok(box.width > 0 && box.width <= 1, 'boundingBox.width must be normalized');
  assert.ok(box.height > 0 && box.height <= 1, 'boundingBox.height must be normalized');
  assert.ok(box.x + box.width <= 1, 'boundingBox must stay inside the image horizontally');
  assert.ok(box.y + box.height <= 1, 'boundingBox must stay inside the image vertically');
}

function assertLineLayout(result) {
  const topIndex = result.lines.findIndex((line) => line.text.includes('TOP'));
  const bottomIndex = result.lines.findIndex((line) => line.text.includes('BOTTOM'));
  assert.ok(topIndex >= 0, `TOP line missing from ${JSON.stringify(result.lines)}`);
  assert.ok(bottomIndex >= 0, `BOTTOM line missing from ${JSON.stringify(result.lines)}`);
  assert.ok(topIndex < bottomIndex, 'lines must preserve reading order');
  assert.ok(result.text.includes('TOP') && result.text.includes('BOTTOM'), 'formatted text must include recognized lines');

  for (const line of result.lines) {
    assert.ok(line.text.length > 0, 'recognized line text must not be empty');
    assert.ok(line.confidence >= 0 && line.confidence <= 1, 'line confidence must be normalized');
    assertBoundingBox(line.boundingBox);
  }
  assert.ok(
    result.lines[topIndex].boundingBox.y < result.lines[bottomIndex].boundingBox.y,
    'top-origin y must increase down the image',
  );
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    for (const file of ['index.js', 'index.d.ts', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.ok(name.startsWith('@napi-rs/system-ocr-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at ${version}`);
    }
    const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes("process.arch === 'arm64'"), 'loader must handle OpenHarmony arm64');
    assert.ok(
      loader.includes(`require('./${nativeBinary}')`),
      'loader must probe the packaged OpenHarmony binding before optional packages',
    );

    const bindingPath = join(packageDir, nativeBinary);
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 12_000_000, 'OpenHarmony binding must embed the verified OCR models');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = Buffer.alloc(20);
    const fd = openSync(bindingPath, 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be an ELF file');
    assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  }

  const api = requirePackage(upstream);
  assert.deepEqual(api.OcrAccuracy, { Fast: 0, Accurate: 1 });
  assert.equal(typeof api.recognize, 'function');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const expected = realpathSync(join(packageDir, nativeBinary));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => {
        try {
          return realpathSync(file);
        } catch {
          return file;
        }
      });
    assert.ok(loaded.includes(expected), `loader did not select the packaged binding: ${loaded.join(', ')}`);
  }

  const sampleBytes = readFileSync(samplePath);
  const sample = await api.recognize(samplePath);
  assert.equal(sample.text, 'Sample Text');
  assert.ok(sample.confidence >= 0 && sample.confidence <= 1);
  assert.equal(sample.lines.length, 1);
  assert.equal(sample.lines[0].text, 'Sample Text');
  assert.equal(sample.lines[0].confidence, 1);
  assertBoundingBox(sample.lines[0].boundingBox);

  const fastSample = await api.recognize(samplePath, api.OcrAccuracy.Fast, ['en-US']);
  assert.equal(fastSample.text, 'Sample Text');
  assertBoundingBox(fastSample.lines[0].boundingBox);

  const fromBuffer = await api.recognize(sampleBytes, api.OcrAccuracy.Accurate, null);
  assert.equal(fromBuffer.text, 'Sample Text');

  const lineLayoutBytes = readFileSync(lineLayoutPath);
  const layout = await api.recognize(lineLayoutPath, api.OcrAccuracy.Accurate, ['en-US']);
  assertLineLayout(layout);

  const padded = new Uint8Array(lineLayoutBytes.length + 16);
  padded.set(lineLayoutBytes, 8);
  const typedView = padded.subarray(8, 8 + lineLayoutBytes.length);
  const layoutFromView = await api.recognize(typedView, api.OcrAccuracy.Accurate, ['en-US']);
  assertLineLayout(layoutFromView);

  const [concurrentSample, concurrentLayout] = await Promise.all([
    api.recognize(samplePath),
    api.recognize(lineLayoutBytes),
  ]);
  assert.equal(concurrentSample.text, 'Sample Text');
  assertLineLayout(concurrentLayout);

  await assert.rejects(
    () => api.recognize(join(projectDir, 'missing-image.png')),
    /Failed to read image|Could not open file|Cannot find native binding/i,
  );
  await assert.rejects(
    () => api.recognize(Buffer.from('not an image')),
    /Failed to decode image|Could not recognize file|Failed to load/i,
  );

  const controller = new AbortController();
  controller.abort(new Error('cancelled by consumer'));
  await assert.rejects(
    () => api.recognize(samplePath, api.OcrAccuracy.Accurate, ['en-US'], controller.signal),
    (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || /cancel/i.test(String(error?.message)),
  );

  const esm = await importPackage(upstream);
  const esmApi = typeof esm.default?.recognize === 'function' ? esm.default : esm;
  assert.equal(typeof esmApi.recognize, 'function');
  assert.equal((await esmApi.recognize(samplePath)).text, 'Sample Text');

  return {
    result: {
      api: { accuracy: api.OcrAccuracy, recognize: typeof api.recognize },
      sample: {
        text: sample.text,
        confidence: sample.confidence,
        lines: sample.lines,
        bufferText: fromBuffer.text,
        fastText: fastSample.text,
      },
      layout: {
        text: layout.text,
        lines: layout.lines.map((line) => ({ text: line.text, confidence: line.confidence })),
        typedView: true,
        concurrent: true,
      },
      errors: { missingPath: true, invalidBuffer: true, aborted: true },
      esm: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
