import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@blazediff/core-native';
const portPackage = '@ohos-npm-ports/blazediff-core-native';
const slotPackage = '@ohos-npm-ports/blazediff-core-native-openharmony-arm64';

const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGNgYGD4DwIQEsgAAF+yDPQAPaQFAAAAAElFTkSuQmCC',
  'base64',
);
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADklEQVR4nGP4DwUMMAYAj4IP8TylVlEAAAAASUVORK5CYII=',
  'base64',
);
const JPEG_DIFF = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD9S9P0+10mwtrGxtobOyto1hgtreMJHFGoAVFUcKoAAAHAAooorOn8C9Drxf8AvFT/ABP8z//Z',
  'base64',
);
const QOI_DIFF = Buffer.from('cW9pZgAAAAIAAAACBABaZcEAAAAAAAAAAQ==', 'base64');

function rawImage(width, height) {
  return { data: new Uint8Array(width * height * 4).fill(255), width, height };
}

function changedImage(width, height) {
  const image = rawImage(width, height);
  image.data[0] = 0;
  image.data[1] = 0;
  image.data[2] = 0;
  return image;
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision, projectDir }) {
  const pkg = JSON.parse(
    readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'),
  );
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const cjs = requirePackage(upstream);
  assert.equal(typeof cjs.diff, 'function');
  assert.equal(typeof cjs.getBinaryPath, 'function');
  assert.equal(typeof cjs.hasNativeBinding, 'function');
  assert.equal(typeof cjs.BlazeDiffError, 'function');
  assert.equal(cjs.hasNativeBinding(), true);

  const cjsEntry = resolvePackage(upstream);
  const esm = await import(pathToFileURL(join(dirname(cjsEntry), 'index.mjs')).href);
  assert.equal(typeof esm.diff, 'function');
  assert.equal(typeof esm.getBinaryPath, 'function');
  assert.equal(typeof esm.hasNativeBinding, 'function');
  assert.equal(typeof esm.BlazeDiffError, 'function');
  assert.equal(esm.hasNativeBinding(), true);

  const binaryPath = cjs.getBinaryPath();
  assert.ok(existsSync(binaryPath), `missing native CLI binary: ${binaryPath}`);
  assert.ok(lstatSync(binaryPath).isFile(), 'CLI binary must be a regular file');
  if (process.platform === 'openharmony') {
    assert.ok(binaryPath.split(sep).includes(slotPackage.split('/')[1]), `OpenHarmony CLI must resolve from ${slotPackage}: ${binaryPath}`);
    assert.equal(typeof requirePackage(slotPackage).diff, 'function');
    assert.equal(typeof requirePackage(`${slotPackage}/package.json`).bin.blazediff, 'string');
  }

  const a = rawImage(4, 4);
  const b = changedImage(4, 4);
  const identical = await cjs.diff(a, { ...a, data: new Uint8Array(a.data) });
  assert.deepEqual(identical, { kind: 'compared', count: 0, percentage: 0, identical: true });

  const differing = await cjs.diff(a, b);
  assert.deepEqual(differing, { kind: 'compared', count: 1, percentage: 6.25, identical: false });
  const esmDiffering = await esm.diff(a, b);
  assert.deepEqual(esmDiffering, differing);

  const mismatch = await cjs.diff(a, rawImage(2, 2));
  assert.deepEqual(mismatch, { kind: 'dimension-mismatch', a: { width: 4, height: 4 }, b: { width: 2, height: 2 } });

  const mask = new Uint8Array(16).fill(1);
  assert.deepEqual(await cjs.diff(a, b, { mask }), { kind: 'compared', count: 0, percentage: 0, identical: true });
  const windowed = await cjs.diff(a, b, { window: 2, metric: 'oklab' });
  assert.equal(windowed.count, 1);
  assert.deepEqual(windowed.window, { x: 0, y: 0, count: 1 });
  assert.equal((await cjs.diff(a, b, { antialiasing: false })).count, 1);
  assert.equal((await cjs.diff(a, b, { threshold: 0.5 })).count, 1);

  const output = { ...a, data: new Uint8Array(a.data.length).fill(7) };
  const drawn = await cjs.diff(a, b, { output });
  assert.equal(drawn.count, 1);
  assert.deepEqual([...output.data.subarray(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...output.data.subarray(4, 8)], [255, 255, 255, 255]);

  await assert.rejects(cjs.diff(a, b, { metric: 'lab' }), (error) => error instanceof cjs.BlazeDiffError && error.code === 'invalid-option');
  await assert.rejects(cjs.diff(a, b, { mask: new Uint8Array(3) }), (error) => error instanceof cjs.BlazeDiffError && error.code === 'invalid-mask');
  await assert.rejects(
    cjs.diff(a, b, { output: { data: new Uint8Array(4), width: 1, height: 1 } }),
    (error) => error instanceof cjs.BlazeDiffError && error.code === 'invalid-output',
  );

  const encoded = await cjs.diff(PNG_A, PNG_B);
  assert.deepEqual(encoded, { kind: 'compared', count: 1, percentage: 25, identical: false });
  for (const data of [PNG_A, JPEG_DIFF, QOI_DIFF]) {
    const result = await cjs.diff(data, data);
    assert.equal(result.kind, 'compared');
    assert.equal(result.identical, true);
  }

  const directory = mkdtempSync(join(tmpdir(), 'blazediff-port-'));
  try {
    const pathA = join(directory, 'a.png');
    const pathB = join(directory, 'b.png');
    const diffPath = join(directory, 'diff.png');
    const samePath = join(directory, 'same.png');
    const missingPath = join(directory, 'missing.png');
    writeFileSync(pathA, PNG_A);
    writeFileSync(pathB, PNG_B);

    const byPath = await cjs.diff(pathA, pathB, { output: diffPath });
    assert.deepEqual(byPath, encoded);
    assert.ok(existsSync(diffPath));
    assert.equal((await cjs.diff(diffPath, diffPath)).identical, true);
    const unchanged = await cjs.diff(pathA, pathA, { output: samePath });
    assert.equal(unchanged.identical, true);
    assert.equal(existsSync(samePath), false);
    const ioError = await cjs.diff(pathA, missingPath);
    assert.equal(ioError.kind, 'io-error');
    assert.equal(ioError.path, missingPath);

    const jsonRun = run(binaryPath, [pathA, pathB, '--json', '--window', '2'], { capture: true, allowExitCodes: [1] });
    const json = JSON.parse(jsonRun.stdout);
    assert.deepEqual(json, await cjs.diff(pathA, pathB, { window: 2 }));
    const sameRun = run(binaryPath, [pathA, pathA, '--json'], { capture: true });
    assert.equal(JSON.parse(sameRun.stdout).identical, true);
    const missingRun = run(binaryPath, [pathA, missingPath, '--json'], { capture: true, allowExitCodes: [2] });
    assert.equal(JSON.parse(missingRun.stderr).kind, 'io-error');
    const versionRun = run(binaryPath, ['--version'], { capture: true });
    assert.match(versionRun.stdout, new RegExp(`\\b${version.replace(/\./g, '\\.')}\\b`));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  let directSlotBinding = false;
  if (process.platform === 'openharmony') {
    const loaded = Object.keys(createRequire(import.meta.url).cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.split(sep).includes(slotPackage.split('/')[1])),
      `OpenHarmony native binding was not loaded from ${slotPackage}: ${loaded.join(', ')}`,
    );
    directSlotBinding = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      hasNativeBinding: cjs.hasNativeBinding(),
      cjsAndEsmMatch: true,
      rawDiffCount: differing.count,
      encodedPngDiffCount: encoded.count,
      formats: ['png', 'jpeg', 'qoi'],
      cliMatchesApi: true,
      directSlotBinding,
    },
    assets: [],
  };
}
