import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@boundaryml/baml-bridge';
const portPackage = '@ohos-npm-ports/boundaryml-baml-bridge';
const nativeBinary = 'baml_node.openharmony-arm64.node';

const BAML_SOURCE = `
function ReturnOne() -> int {
  1
}

function AddNumbers(a: int, b: int) -> int {
  a + b
}

function Identity(s: string) -> string {
  s
}

enum Color {
  Red,
  Green,
  Blue,
}

function PickColor(x: int) -> Color {
  if (x > 0) { Color.Red } else { Color.Blue }
}

class Point {
  x int
  y int
}

function MakePoint(x: int, y: int) -> Point {
  Point { x: x, y: y }
}

class Tagged {
  label string
  scores int[]
}

function MakeTagged(label: string) -> Tagged {
  Tagged { label: label, scores: [10, 20, 30] }
}

function MakeStringMap() -> map<string, int> {
  {"a": 1, "b": 2, "c": 3}
}

function EchoBigint(x: bigint) -> bigint {
  x
}
`;

function findPackageRoot(projectDir, name) {
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const resolvers = [projectRequire];
  try {
    resolvers.push(createRequire(projectRequire.resolve('consumer-deps/package.json')));
  } catch {
    // A direct consumer dependency may not include consumer-deps.
  }
  for (const resolver of resolvers) {
    for (const base of resolver.resolve.paths(name) ?? []) {
      const candidate = join(base, ...name.split('/'));
      if (existsSync(join(candidate, 'package.json'))) return candidate;
    }
  }
  throw new Error(`Cannot locate installed package ${name}`);
}

function readElfHeader(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  return header;
}

export default async function test({ projectDir, mode, version, revision }) {
  const packageRoot = findPackageRoot(projectDir, upstream);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'].import, './dist/index.js');
  assert.equal(pkg.exports['.'].types, './dist/index.d.ts');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('dist'), 'package must publish dist');

  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length > 0, 'upstream platform optionalDependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith('@boundaryml/baml-bridge-'), `unexpected optionalDependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(`dist/${nativeBinary}`), 'published files must include the OpenHarmony binding');
    const binaryPath = join(packageRoot, 'dist', nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    const header = readElfHeader(binaryPath);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'OpenHarmony binding must be an ELF file');
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const api = await import(pathToFileURL(join(packageRoot, 'dist', 'index.js')).href);
  const runtimeVersion = {
    version: api.getVersion(),
    toolchain: api.getToolchainVersion(),
    bridgeRuntime: api.getBridgeRuntimeVersion(),
  };
  assert.equal(runtimeVersion.version, version);
  assert.equal(runtimeVersion.toolchain, version);
  assert.equal(runtimeVersion.bridgeRuntime, version);

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  assert.ok(loadedBindings.length > 0, 'native binding was not loaded');
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = realpathSync(join(packageRoot, 'dist', nativeBinary)).replaceAll('\\', '/');
    assert.ok(
      loadedBindings.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const runtime = api.BamlRuntime.initializeRuntime('.', { 'main.baml': BAML_SOURCE });
  const singleton = api.getRuntime();
  assert.ok(singleton, 'getRuntime must return the initialized runtime');
  const callSync = (name, kwargs) => api.callFunctionSync(runtime, name, kwargs).result();

  const syncResults = {
    returnOne: callSync('ReturnOne', {}),
    addNumbers: callSync('AddNumbers', { a: 3, b: 4 }),
    identity: callSync('Identity', { s: 'hello' }),
    red: callSync('PickColor', { x: 1 }),
    blue: callSync('PickColor', { x: -1 }),
    point: callSync('MakePoint', { x: 3, y: 4 }),
    tagged: callSync('MakeTagged', { label: 'port' }),
    map: callSync('MakeStringMap', {}),
    smallBigint: callSync('EchoBigint', { x: 42n }),
    hugeBigint: callSync('EchoBigint', { x: 99999999999999999999n }),
    negativeBigint: callSync('EchoBigint', { x: -42n }),
  };
  assert.equal(syncResults.returnOne, 1);
  assert.equal(syncResults.addNumbers, 7);
  assert.equal(syncResults.identity, 'hello');
  assert.equal(syncResults.red, 'Red');
  assert.equal(syncResults.blue, 'Blue');
  assert.deepEqual({ ...syncResults.point }, { x: 3, y: 4 });
  assert.deepEqual({ ...syncResults.tagged }, { label: 'port', scores: [10, 20, 30] });
  assert.deepEqual({ ...syncResults.map }, { a: 1, b: 2, c: 3 });
  assert.equal(syncResults.smallBigint, 42n);
  assert.equal(syncResults.hugeBigint, 99999999999999999999n);
  assert.equal(syncResults.negativeBigint, -42n);

  const asyncResults = {
    addNumbers: (await api.callFunction(runtime, 'AddNumbers', { a: 40, b: 2 })).result(),
    point: (await api.callFunction(runtime, 'MakePoint', { x: 5, y: 6 })).result(),
  };
  assert.equal(asyncResults.addNumbers, 42);
  assert.deepEqual({ ...asyncResults.point }, { x: 5, y: 6 });

  assert.throws(() => api.callFunctionSync(runtime, 'NonExistent', {}), (error) => error instanceof Error);
  await assert.rejects(
    () => api.callFunction(runtime, 'NonExistent', {}),
    (error) => error instanceof Error,
  );

  const image = api.BamlImage.fromUrl('https://example.test/cat.png', 'image/png');
  assert.equal(image.url(), 'https://example.test/cat.png');
  assert.equal(image.mimeType(), 'image/png');
  assert.equal(api.BamlAudio.fromBase64('aGVsbG8=').base64(), 'aGVsbG8=');
  const pdf = api.BamlPdf.fromFileContent('/nowhere/report.pdf', 'JVBERi0xLjc=');
  assert.equal(pdf.name(), 'report.pdf');
  assert.equal(pdf.mimeType(), 'application/pdf');

  const mediaDirectory = mkdtempSync(join(tmpdir(), 'baml-bridge-media-'));
  let media;
  try {
    const mediaPath = join(mediaDirectory, 'asset.bin');
    writeFileSync(mediaPath, 'hello');
    media = api.BamlVideo.fromFile(mediaPath, 'application/octet-stream');
  } finally {
    rmSync(mediaDirectory, { recursive: true, force: true });
  }
  assert.equal(media.base64(), 'aGVsbG8=');
  assert.equal(media.name(), 'asset.bin');
  assert.equal(media.mimeType(), 'application/octet-stream');
  assert.equal(media.url(), null);

  const typeMap = api.getTypeMap();
  assert.equal(typeof typeMap.getClass, 'function');
  assert.equal(typeof api.BamlStream, 'function');
  assert.equal(typeof api.defineFunction, 'function');
  assert.equal(typeof api.lowerTypeToWireTy, 'function');

  await api.shutdownRuntime();

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      runtimeVersion,
      syncResults: {
        ...syncResults,
        point: { ...syncResults.point },
        tagged: { ...syncResults.tagged },
        map: { ...syncResults.map },
        smallBigint: syncResults.smallBigint.toString(),
        hugeBigint: syncResults.hugeBigint.toString(),
        negativeBigint: syncResults.negativeBigint.toString(),
      },
      asyncResults: {
        addNumbers: asyncResults.addNumbers,
        point: { ...asyncResults.point },
      },
      errors: { sync: true, async: true },
      media: { image: true, audio: true, pdf: pdf.name(), video: media.name() },
      nativeBindingLoaded: true,
      openharmonyBinding: process.platform === 'openharmony' && mode === 'overrides',
    },
    assets: [],
  };
}
