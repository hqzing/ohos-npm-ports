import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'geospec-engine';
const portPackage = '@ohos-npm-ports/geospec-engine';

const encode = (value) => Buffer.from(JSON.stringify(value));

function triangleMesh() {
  const mesh = Buffer.alloc(96);
  mesh.write('GSM1');
  mesh.writeUInt32LE(3, 4);
  mesh.writeUInt32LE(1, 8);
  for (const [index, value] of [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ]
    .flat()
    .entries()) {
    mesh.writeDoubleLE(value, 12 + index * 8);
  }
  for (const [index, value] of [0, 1, 2].entries()) {
    mesh.writeUInt32LE(value, 84 + index * 4);
  }
  return mesh;
}

const mesh = triangleMesh();
const contentHash = createHash('sha256').update(mesh).digest('hex');
const ingestRequest = encode({
  method: 'ingestSubject',
  requestId: 'ingest',
  protocolVersion: 3,
  registryVersion: 5,
  canonicalProfile: 'geospec-jcs-v1',
  contentHash,
  format: 'mesh-buffer-v1',
  frame: { coordinateSystem: 'z-up', unit: 'mm' },
});

function claimRequest(claimId, expected, polarity = 'positive') {
  return encode({
    method: 'submitClaims',
    requestId: `request-${claimId}`,
    protocolVersion: 3,
    registryVersion: 5,
    canonicalProfile: 'geospec-jcs-v1',
    plan: {
      claims: [
        {
          capability: 'toHaveBoundingBox',
          claimId,
          payload: { arguments: [], expected, kind: 'boundingBox' },
          polarity,
          subjectSlots: ['s1'],
          workUnitBudget: 15,
        },
      ],
      subjects: [{ contentHash, slot: 's1' }],
    },
  });
}

function parseSubjectHandle(engine) {
  const response = engine.subjectHandle(
    encode({
      method: 'subjectHandle',
      requestId: 'handle',
      protocolVersion: 3,
      registryVersion: 5,
      canonicalProfile: 'geospec-jcs-v1',
      contentHash,
    }),
  );
  return JSON.parse(Buffer.from(response).toString('utf8')).result.subjectHandle;
}

function releaseSubject(engine, subjectHandle, requestId) {
  const response = engine.releaseSubject(
    encode({
      method: 'releaseSubject',
      requestId,
      protocolVersion: 3,
      registryVersion: 5,
      canonicalProfile: 'geospec-jcs-v1',
      subjectHandle,
    }),
  );
  return JSON.parse(Buffer.from(response).toString('utf8')).result.released;
}

function exerciseCommon(EngineClass, ProtocolErrorClass, canonicalize, { wasmStyle }) {
  const canonical = Buffer.from(
    canonicalize(new TextEncoder().encode('{"z":1,"a":[2,1],"nested":{"b":2,"a":1}}')),
  ).toString('utf8');
  assert.equal(canonical, '{"a":[2,1],"nested":{"a":1,"b":2},"z":1}');
  assert.throws(
    () => canonicalize(new TextEncoder().encode('{invalid')),
    (error) => error instanceof ProtocolErrorClass && error.code === 'invalid-json',
  );
  assert.throws(
    () => canonicalize('{"z":1}'),
    (error) => error instanceof ProtocolErrorClass && error.code === 'invalid-request',
  );

  assert.throws(
    () => (wasmStyle ? new EngineClass(undefined, { maxVertices: 0 }) : new EngineClass(undefined, undefined, { maxVertices: 0 })),
    (error) =>
      error instanceof ProtocolErrorClass &&
      error.code === 'invalid-request' &&
      /maxVertices/.test(error.message),
  );

  const engine = wasmStyle ? new EngineClass() : new EngineClass();
  const admission = JSON.parse(
    Buffer.from(engine.ingestMesh(ingestRequest, mesh)).toString('utf8'),
  );
  assert.equal(admission.requestId, 'ingest');
  assert.equal(admission.result.subject.contentHash, contentHash);
  assert.equal(admission.result.subject.format, 'mesh-buffer-v1');

  const handle = parseSubjectHandle(engine);
  assert.match(handle.owner, /^\d+$/);
  assert.match(handle.generation, /^\d+$/);

  const passing = claimRequest('triangle-bounds', {
    center: { x: 0.5, y: 0.5, z: 0 },
    max: [1, 1, 0],
    min: [0, 0, 0],
    size: { x: 1, y: 1, z: 0 },
    tolerance: 0.001,
  });
  const passingResult = JSON.parse(
    Buffer.from(engine.processRequest(passing)).toString('utf8'),
  );
  assert.equal(passingResult.result.results[0].claimId, 'triangle-bounds');
  assert.equal(passingResult.result.results[0].status, 'passed');

  const failing = claimRequest(
    'triangle-bounds-failure',
    { max: { x: 2 }, tolerance: 0 },
  );
  const failingResult = JSON.parse(
    Buffer.from(engine.processRequest(failing)).toString('utf8'),
  );
  assert.equal(failingResult.result.results[0].status, 'failed');

  const planBytes = engine.canonicalPlan(passing);
  const plan = JSON.parse(Buffer.from(planBytes).toString('utf8'));
  assert.equal(plan.plan.claims[0].claimId, 'triangle-bounds');
  const evaluated = JSON.parse(
    Buffer.from(engine.evaluatePlan(planBytes)).toString('utf8'),
  );
  assert.equal(evaluated.results[0].status, 'passed');

  const evaluation = engine.evaluateClaim(passing);
  assert.ok(evaluation.canonicalPlan.byteLength > 0);
  assert.ok(evaluation.canonicalClaim.byteLength > 0);
  assert.ok(evaluation.canonicalResult.byteLength > 0);
  assert.equal(
    JSON.parse(Buffer.from(evaluation.canonicalResult).toString('utf8')).results[0].status,
    'passed',
  );

  const observations = JSON.parse(Buffer.from(engine.observations()).toString('utf8'));
  assert.equal(observations.schema, 'geospec-engine-observations-v1');
  assert.equal(observations.exact, true);
  assert.ok(BigInt(observations.logical.claims) >= 0n);
  if (!wasmStyle) {
    assert.ok(BigInt(observations.copies.outputBytes) > 0n, 'node host copies must be observed');
  }

  assert.equal(releaseSubject(engine, handle, 'release'), true);
  assert.equal(releaseSubject(engine, handle, 'release-again'), false);

  engine.close();
  assert.throws(
    () => engine.ingestMesh(ingestRequest, mesh),
    (error) => error instanceof ProtocolErrorClass && error.code === 'invalid-request',
  );
  return { status: passingResult.result.results[0].status, failed: failingResult.result.results[0].status };
}

export default async function test({ importPackage, requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './dist/index.mjs');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('dist'));
  assert.deepEqual(pkg.optionalDependencies, {
    'geospec-engine-darwin-arm64': version,
    'geospec-engine-linux-arm64-gnu': version,
    'geospec-engine-linux-x64-gnu': version,
  });

  const rootApi = await importPackage(upstream);
  for (const name of ['Engine', 'ProtocolError', 'canonicalize', 'initialize']) {
    assert.equal(typeof rootApi[name], 'function', `missing export ${name}`);
  }
  await rootApi.initialize();
  const wasmResult = exerciseCommon(
    rootApi.Engine,
    rootApi.ProtocolError,
    rootApi.canonicalize,
    { wasmStyle: true },
  );
  assert.equal(wasmResult.status, 'passed');
  assert.equal(wasmResult.failed, 'failed');

  const wasmSubpath = await importPackage(`${upstream}/wasm`);
  assert.equal(typeof wasmSubpath.Engine, 'function');
  assert.equal(typeof wasmSubpath.initialize, 'function');

  const nodeSupported =
    process.platform === 'openharmony' ||
    (process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch)) ||
    (process.platform === 'darwin' && process.arch === 'arm64');
  let nodeResult = null;
  if (nodeSupported) {
    const nodeApi = await importPackage(`${upstream}/node`);
    assert.equal(typeof nodeApi.Engine, 'function');
    assert.equal(typeof nodeApi.ProtocolError, 'function');
    assert.equal(typeof nodeApi.canonicalize, 'function');
    nodeResult = exerciseCommon(nodeApi.Engine, nodeApi.ProtocolError, nodeApi.canonicalize, {
      wasmStyle: false,
    });
    assert.equal(nodeResult.status, 'passed');
    assert.equal(nodeResult.failed, 'failed');
  }

  let openharmonyAdapter = null;
  if (process.platform === 'openharmony') {
    const adapterPath = join(packageDir, 'dist/native/openharmony-wasm-binding.cjs');
    const syncGluePath = join(packageDir, 'dist/bindings/mixed-wasm/geospec_engine_native.sync.cjs');
    assert.ok(existsSync(adapterPath), 'OpenHarmony WASM node adapter must be installed');
    assert.ok(existsSync(syncGluePath), 'synchronous WASM glue must be installed');
    assert.equal(existsSync(join(packageDir, 'dist/native/geospec-engine.openharmony-arm64.node')), false);
    const loaderSource = readFileSync(join(packageDir, 'dist/native/index.js'), 'utf8');
    assert.match(loaderSource, /process\.platform === 'openharmony'/);
    assert.match(loaderSource, /require\('\.\/openharmony-wasm-binding\.cjs'\)/);
    const nodeRequire = requirePackage(`${upstream}/node`);
    assert.equal(typeof nodeRequire.Engine, 'function');
    assert.equal(typeof nodeRequire.canonicalize, 'function');
    const cjsEngine = new nodeRequire.Engine();
    assert.equal(
      Buffer.from(cjsEngine.ingestMesh(ingestRequest, mesh)).toString('utf8').includes(contentHash),
      true,
    );
    cjsEngine.close();
    assert.throws(
      () => new nodeRequire.Engine({ root: join(packageDir, '.cache'), projectRoot: packageDir }),
      (error) => error.code === 'unsupported-capability',
    );
    const cacheEngine = new nodeRequire.Engine();
    assert.deepEqual(JSON.parse(Buffer.from(cacheEngine.flushCache()).toString('utf8')), {
      enabled: false,
      sealed: true,
    });
    cacheEngine.close();
    openharmonyAdapter = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      wasmEngine: true,
      wasmSubpath: true,
      nodeEngine: nodeResult !== null,
      openharmonyAdapter,
      canonicalize: true,
      ingestMesh: true,
      subjectLifecycle: true,
      processRequest: true,
      canonicalPlan: true,
      evaluatePlan: true,
      evaluateClaim: true,
      observations: true,
      limits: true,
    },
    assets: [],
  };
}
