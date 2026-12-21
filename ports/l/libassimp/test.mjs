import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'libassimp';
const portPackage = '@ohos-npm-ports/libassimp';

const encode = (text) => new TextEncoder().encode(text);

const pyramidObj = [
  '# square pyramid',
  'v 0 0 0',
  'v 1 0 0',
  'v 1 1 0',
  'v 0 1 0',
  'v 0.5 0.5 1',
  'vt 0 0',
  'vt 1 0',
  'vt 1 1',
  'vt 0 1',
  'vn 0 0 -1',
  'f 1/1/1 2/2/1 3/3/1',
  'f 1/1/1 3/3/1 4/4/1',
  'f 1/1/1 2/2/1 5/1/1',
  'f 2/2/1 3/3/1 5/2/1',
  'f 3/3/1 4/4/1 5/3/1',
  'f 4/4/1 1/1/1 5/4/1',
  '',
].join('\n');

const sidecarMtl = [
  'newmtl mat',
  'Ka 0.1 0.1 0.1',
  'Kd 0.8 0.2 0.1',
  'Ks 0 0 0',
  'Ns 10',
  '',
].join('\n');

const sidecarObj = [
  'mtllib tri.mtl',
  'usemtl mat',
  'v 0 0 0',
  'v 1 0 0',
  'v 0 1 0',
  'vt 0 0',
  'vt 1 0',
  'vt 0 1',
  'vn 0 0 1',
  'f 1/1/1 2/2/1 3/3/1',
  '',
].join('\n');

function parseGlb(bytes) {
  assert.ok(bytes instanceof Uint8Array, 'GLB output must be a Uint8Array');
  assert.equal(Buffer.from(bytes.subarray(0, 4)).toString('latin1'), 'glTF');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(4, true), 2, 'GLB version must be 2');
  assert.equal(view.getUint32(8, true), bytes.byteLength, 'GLB length must match the output');
  const jsonLength = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a, 'first GLB chunk must be JSON');
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)).trim());
  const binOffset = 20 + jsonLength;
  assert.equal(view.getUint32(binOffset + 4, true), 0x004e4942, 'second GLB chunk must be BIN');
  return json;
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './dist/index.mjs');
  assert.equal(pkg.types, './dist/index.d.mts');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports?.['.']?.import?.node?.default, './dist/index.node.mjs');
  assert.equal(pkg.exports?.['./wasm'], './dist/wasm/libassimp.wasm');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('dist'), 'dist must be published');
  if (mode === 'overrides') {
    assert.equal(pkg.packageManager, undefined, 'pnpm packageManager pin must be removed');
    assert.equal(pkg.scripts, undefined, 'unusable upstream build scripts must be removed');
    assert.equal(pkg.publishConfig?.provenance, undefined, 'GitHub OIDC provenance must be disabled');
    assert.equal(pkg.publishConfig?.access, 'public');
    assert.deepEqual(Object.keys(pkg.optionalDependencies ?? {}).sort(), [
      'libassimp-darwin-arm64',
      'libassimp-linux-x64-gnu',
      'libassimp-win32-x64-msvc',
    ]);
  }

  const wasmPath = resolvePackage(`${upstream}/wasm`);
  const wasmStat = lstatSync(wasmPath);
  assert.ok(wasmStat.isFile() && !wasmStat.isSymbolicLink(), 'bundled wasm must be a regular file');
  assert.ok(wasmStat.size > 1024 * 1024, 'bundled wasm is unexpectedly small');
  const wasmHeader = Buffer.alloc(4);
  const wasmFd = openSync(wasmPath, 'r');
  try {
    readSync(wasmFd, wasmHeader, 0, wasmHeader.length, 0);
  } finally {
    closeSync(wasmFd);
  }
  assert.deepEqual([...wasmHeader], [0x00, 0x61, 0x73, 0x6d], 'wasm asset has an invalid header');

  // The package intentionally exposes an ESM-only Node entry.
  assert.throws(() => requirePackage(upstream), /ESM-only/);

  const api = await import(pathToFileURL(join(packageDir, 'dist', 'index.node.mjs')).href);
  const browserSafeApi = await import(pathToFileURL(join(packageDir, 'dist', 'index.mjs')).href);
  for (const name of [
    'AssimpError',
    'convert',
    'convertFormats',
    'createAssimp',
    'createDirectoryResolver',
  ]) {
    assert.equal(typeof api[name], 'function', `missing function export ${name}`);
  }
  for (const name of ['assimpCapabilities', 'conversionEdges']) {
    assert.equal(typeof api[name], 'object', `missing object export ${name}`);
  }
  assert.ok(Array.isArray(api.defaultPostProcess));
  assert.deepEqual(api.defaultPostProcess, [
    'triangulate',
    'generateUvCoordinates',
    'joinIdenticalVertices',
    'sortByPrimitiveType',
  ]);
  assert.deepEqual(
    Object.keys(api.assimpCapabilities.import),
    Object.keys(browserSafeApi.assimpCapabilities.import),
  );
  assert.equal(Object.keys(api.assimpCapabilities.import).length, 62);
  assert.equal(Object.keys(api.assimpCapabilities.export).length, 13);
  assert.equal(api.conversionEdges.length, 795);
  assert.ok(api.assimpCapabilities.import.obj);
  assert.ok(api.assimpCapabilities.import.glb);
  assert.ok(api.assimpCapabilities.export.glb);
  assert.ok(api.assimpCapabilities.export.stl);
  assert.equal(api.assimpCapabilities.postProcess.triangulate.description, undefined);

  const capabilityModule = await import(
    pathToFileURL(resolvePackage(`${upstream}/capabilities`)).href
  );
  const described = capabilityModule.assimpCapabilities;
  assert.equal(typeof described.postProcess.triangulate.description, 'string');
  assert.ok(described.postProcess.triangulate.description.length > 0);
  assert.equal(typeof described.importOptions.globalScaleFactorKey.description, 'string');
  assert.equal(
    typeof described.export.glb.exportOptions.useGltfPbrSpecularGlossiness.description,
    'string',
  );

  const autoLogs = [];
  const auto = await api.createAssimp({
    backend: 'auto',
    onLog: (entry) => autoLogs.push(entry),
  });
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.equal(auto.backend, 'wasm', 'OpenHarmony must use the bundled Wasm backend');
    assert.deepEqual(
      autoLogs.filter((entry) => entry.level === 'warning'),
      [],
      'OpenHarmony auto must not warn about a missing native addon',
    );
  } else {
    assert.ok(auto.backend === 'native' || auto.backend === 'wasm');
  }
  const autoResult = await auto.convert(
    { name: 'pyramid.obj', bytes: encode(pyramidObj) },
    { to: 'glb' },
  );
  assert.equal(autoResult.files.length, 1);
  assert.equal(autoResult.files[0].name, 'pyramid.glb');
  const autoGlb = parseGlb(autoResult.files[0].bytes);
  assert.equal(autoGlb.meshes.length, 1);
  assert.equal(autoGlb.meshes[0].primitives[0].mode, 4);
  assert.equal(autoGlb.nodes.length, 2);
  assert.equal(autoGlb.accessors.length, 4);
  assert.equal(autoGlb.materials.length, 1);
  assert.ok(Array.isArray(autoResult.warnings));
  for (const key of ['import', 'postProcess', 'export', 'total']) {
    assert.ok(Number.isFinite(autoResult.timings[key]) && autoResult.timings[key] >= 0);
  }
  assert.ok(Number.isFinite(autoResult.peakMemoryBytes) && autoResult.peakMemoryBytes > 0);
  await auto.dispose();
  await assert.rejects(
    auto.convert({ name: 'pyramid.obj', bytes: encode(pyramidObj) }, { to: 'glb' }),
    /disposed/,
  );

  const wasm = await api.createAssimp({ backend: 'wasm' });
  assert.equal(wasm.backend, 'wasm');
  const wasmResult = await wasm.convert(
    { name: 'pyramid.obj', bytes: encode(pyramidObj) },
    { to: 'glb' },
  );
  const wasmGlb = parseGlb(wasmResult.files[0].bytes);
  assert.deepEqual(wasmGlb.meshes, autoGlb.meshes);
  await wasm.dispose();

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const nativeFailure = await api.createAssimp({ backend: 'native' }).catch((error) => error);
    assert.ok(nativeFailure instanceof api.AssimpError);
    assert.equal(nativeFailure.code, 'BACKEND_UNAVAILABLE');
  }

  const progress = [];
  const sharedResult = await api.convert(
    { name: 'pyramid.obj', bytes: encode(pyramidObj) },
    { to: 'glb', onProgress: (event) => progress.push(event) },
  );
  assert.equal(
    Buffer.compare(
      Buffer.from(sharedResult.files[0].bytes),
      Buffer.from(autoResult.files[0].bytes),
    ),
    0,
  );
  assert.deepEqual(
    [...new Set(progress.map((event) => event.phase))].sort(),
    ['export', 'import', 'postProcess'],
  );
  assert.ok(progress.some((event) => event.phase === 'export' && event.format === 'glb'));

  const multi = await api.convertFormats(
    { name: 'pyramid.obj', bytes: encode(pyramidObj) },
    {
      targets: [
        { to: 'glb' },
        { to: 'stl', exportOptions: { binary: true } },
        { to: 'obj', exportOptions: { materials: false } },
        { to: 'ply', exportOptions: { binary: true } },
      ],
    },
  );
  assert.equal(multi.length, 4);
  assert.deepEqual(multi.map((entry) => entry.format), ['glb', 'stl', 'obj', 'ply']);
  assert.deepEqual(
    multi.map((entry) => entry.files[0].name),
    ['pyramid.glb', 'pyramid.stl', 'pyramid.obj', 'pyramid.ply'],
  );
  assert.ok(Array.isArray(multi.warnings));
  parseGlb(multi[0].files[0].bytes);
  const stl = multi[1].files[0].bytes;
  const stlView = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  assert.equal(stlView.getUint32(80, true), 6);
  assert.equal(stl.byteLength, 84 + 6 * 50);
  const objText = new TextDecoder().decode(multi[2].files[0].bytes);
  assert.match(objText, /(?:^|\n)v /);
  assert.equal(objText.includes('mtllib'), false, 'materials:false must omit the MTL reference');
  assert.equal(Buffer.from(multi[3].files[0].bytes.subarray(0, 3)).toString('latin1'), 'ply');

  const fixtureDir = mkdtempSync(join(tmpdir(), 'libassimp-port-'));
  let sidecarConverted = false;
  try {
    writeFileSync(join(fixtureDir, 'tri.mtl'), sidecarMtl);
    writeFileSync(join(fixtureDir, 'tri.obj'), sidecarObj);
    const resolver = api.createDirectoryResolver(fixtureDir);
    assert.equal(await resolver('../package.json'), undefined);
    assert.equal(await resolver('/etc/passwd'), undefined);
    const resolved = await api.convert(
      { name: 'tri.obj', bytes: encode(sidecarObj) },
      { to: 'glb', resolve: resolver },
    );
    const resolvedGlb = parseGlb(resolved.files[0].bytes);
    assert.ok(resolvedGlb.materials.length >= 1);
    assert.equal(resolved.files[0].name, 'tri.glb');
    sidecarConverted = true;
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
  assert.equal(sidecarConverted, true);

  const resolverCalls = [];
  const asyncResolved = await api.convert(
    { name: 'tri.obj', bytes: encode(sidecarObj) },
    {
      to: 'glb',
      resolve: async (name) => {
        resolverCalls.push(name);
        await Promise.resolve();
        return encode(sidecarMtl);
      },
    },
  );
  assert.deepEqual(resolverCalls, ['tri.mtl']);
  assert.ok(parseGlb(asyncResolved.files[0].bytes).materials.length >= 1);

  const resolverFailure = await api
    .convert(
      { name: 'tri.obj', bytes: encode(sidecarObj) },
      {
        to: 'glb',
        resolve: async () => {
          throw new Error('resolver boom');
        },
      },
    )
    .catch((error) => error);
  assert.ok(resolverFailure instanceof api.AssimpError);
  assert.equal(resolverFailure.code, 'RESOLVE_FAILED');
  assert.equal(resolverFailure.fileName, 'tri.mtl');

  const errors = [];
  for (const [expectedCode, action] of [
    ['NO_FILES', () => api.convert([], { to: 'glb' })],
    [
      'INVALID_OPTIONS',
      () =>
        api.convert(
          [
            { name: 'a.obj', bytes: encode(pyramidObj) },
            { name: 'a.obj', bytes: encode(pyramidObj) },
          ],
          { to: 'glb' },
        ),
    ],
    [
      'UNSUPPORTED_FORMAT',
      () => api.convert({ name: 'a.obj', bytes: encode(pyramidObj) }, { to: 'not-a-format' }),
    ],
    [
      'INVALID_OPTIONS',
      () =>
        api.convert(
          { name: 'a.obj', bytes: encode(pyramidObj) },
          { to: 'glb', exportOptions: { bogusOption: true } },
        ),
    ],
    [
      'IMPORT_FAILED',
      () => api.convert({ name: 'a.obj', bytes: new Uint8Array([1, 2, 3]) }, { to: 'glb' }),
    ],
  ]) {
    const failure = await action().catch((error) => error);
    assert.ok(failure instanceof api.AssimpError);
    assert.equal(failure.code, expectedCode);
    errors.push(failure.code);
  }
  assert.equal(errors.length, 5);

  const controller = new AbortController();
  const abortReason = new Error('cancelled by test');
  controller.abort(abortReason);
  const aborted = await api
    .convert(
      { name: 'pyramid.obj', bytes: encode(pyramidObj) },
      { to: 'glb', signal: controller.signal },
    )
    .catch((error) => error);
  assert.equal(aborted, abortReason);

  const entryScript = `
    import { assimpCapabilities, convert } from '${upstream}';
    const bytes = new TextEncoder().encode(${JSON.stringify(pyramidObj)});
    const result = await convert({ name: 'pyramid.obj', bytes }, { to: 'glb' });
    const out = result.files[0].bytes;
    console.log(JSON.stringify({
      name: result.files[0].name,
      magic: Buffer.from(out.subarray(0, 4)).toString('latin1'),
      bytes: out.byteLength,
      imports: Object.keys(assimpCapabilities.import).length,
      exports: Object.keys(assimpCapabilities.export).length,
    }));
  `;
  const child = run(process.execPath, ['--input-type=module', '--eval', entryScript], {
    cwd: projectDir,
    capture: true,
  });
  const entryOutput = JSON.parse(child.stdout.trim().split('\n').at(-1));
  assert.equal(entryOutput.name, 'pyramid.glb');
  assert.equal(entryOutput.magic, 'glTF');
  assert.equal(entryOutput.bytes, autoResult.files[0].bytes.byteLength);
  assert.equal(entryOutput.imports, 62);
  assert.equal(entryOutput.exports, 13);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.equal(
      child.stderr.includes('backend: native unavailable'),
      false,
      'OpenHarmony installed entry must not log a missing-native warning',
    );
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      wasmAsset: true,
      importFormats: Object.keys(api.assimpCapabilities.import).length,
      exportFormats: Object.keys(api.assimpCapabilities.export).length,
      conversionEdges: api.conversionEdges.length,
      glb: {
        name: autoResult.files[0].name,
        meshes: autoGlb.meshes.length,
        nodes: autoGlb.nodes.length,
        accessors: autoGlb.accessors.length,
        materials: autoGlb.materials.length,
      },
      multiTargets: multi.map((entry) => entry.format),
      multiFiles: multi.map((entry) => entry.files[0].name),
      sidecar: true,
      asyncSidecar: true,
      progress: true,
      errors,
      abort: true,
      esmEntry: true,
      cjsRejected: true,
    },
    assets: [],
  };
}
