// @test-platforms: win32,darwin,openharmony
// @test-platform-reason: Upstream 1.1.0 publishes prebuilds only for darwin-arm64, linux-x64, and win32-x64; this port adds openharmony-arm64, but the generic Linux consumer job also covers linux-arm64 where neither the upstream baseline nor this OpenHarmony-only override can load a binding, so functional verification runs on the platforms with matching prebuilds.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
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
import { fileURLToPath } from 'node:url';

const upstream = 'alembic-js';
const portPackage = '@ohos-npm-ports/alembic-js';
const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}.abc`, import.meta.url));
const CUBE = '/cube/cubeShape';

const translation = (x, y, z, scale = 1) => [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, x, y, z, 1];

function assertClose(actual, expected, epsilon = 1e-6) {
  assert.equal(actual.length, expected.length, 'length mismatch');
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= epsilon,
      `index ${i}: expected ${expected[i]}, got ${actual[i]}`,
    );
  }
}

function triangleNormal(positions, indices, triangle) {
  const point = (corner) => {
    const index = indices[triangle * 3 + corner] * 3;
    return [positions[index], positions[index + 1], positions[index + 2]];
  };
  const [a, b, c] = [point(0), point(1), point(2)];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} is not 64-bit`);
  assert.equal(header[5], 1, `${file} is not little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} is not AArch64`);
}

function assertAbcError(api, fn, code, message) {
  let caught;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof api.AlembicError, `expected AlembicError ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.message);
  assert.ok(api.isAlembicError(caught));
  if (message) assert.match(caught.message, message);
  return caught;
}

async function assertAbcErrorAsync(api, promise, code) {
  let caught;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof api.AlembicError, `expected AlembicError ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.message);
  return caught;
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'upstream development scripts must be removed');
    assert.equal(pkg.packageManager, undefined, 'packageManager pin must be removed');
    assert.notEqual(pkg.publishConfig?.provenance, true, 'npm provenance must stay disabled for local publishing');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/openharmony-arm64/alembic-js.node'));
    assert.ok(pkg.files.includes('prebuilds/**/*.node'));
    for (const platform of ['darwin-arm64', 'linux-x64', 'win32-x64']) {
      const desktopAddon = join(packageDir, 'prebuilds', platform, 'alembic-js.node');
      assert.ok(existsSync(desktopAddon), `desktop prebuild must remain installed: ${desktopAddon}`);
    }
    assertAarch64Elf(join(packageDir, 'prebuilds', 'openharmony-arm64', 'alembic-js.node'));
    const testBuildDir = join(packageDir, 'build', 'alembic-js.node');
    assert.equal(existsSync(testBuildDir), false, 'local build output must not shadow packaged prebuilds');
  }

  const api = requirePackage(upstream);
  for (const name of [
    'AbcFile',
    'AlembicError',
    'isAlembicError',
    'tessellateCurves',
    'widthsPerVertex',
    'buildThreeScene',
    'DEFAULT_COLOR_ATTRIBUTES',
    'threeAttributeName',
    'toBufferGeometry',
    'toLineSegments',
    'toPoints',
    'usePointWidths',
  ]) {
    assert.notEqual(api[name], undefined, `missing export ${name}`);
  }
  for (const name of [
    'AbcFile',
    'AlembicError',
    'isAlembicError',
    'tessellateCurves',
    'widthsPerVertex',
    'buildThreeScene',
    'threeAttributeName',
    'toBufferGeometry',
    'toLineSegments',
    'toPoints',
    'usePointWidths',
  ]) {
    assert.equal(typeof api[name], 'function', `${name} must be a function`);
  }
  assert.ok(Array.isArray(api.DEFAULT_COLOR_ATTRIBUTES));

  if (process.platform === 'openharmony') {
    const nativePath = join(packageDir, 'prebuilds', 'openharmony-arm64', 'alembic-js.node');
    const native = requirePackage(nativePath);
    assert.equal(typeof native.AbcArchive, 'function');
    const loader = requirePackage(join(packageDir, 'bin', 'native.js'));
    assert.equal(loader.loadNative(), native, 'the shipped loader must resolve the OpenHarmony prebuild');
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'alembic-js-port-'));
  try {
    let archivesChecked = 0;
    let errorChecks = 0;

    // Metadata, lifecycle and input validation.
    const simple = new api.AbcFile(fixture('simple_mesh'));
    assert.equal(simple.isLoaded, false);
    assertAbcError(api, () => simple.getInfo(), 'ERR_ABC_NOT_LOADED');
    errorChecks += 1;
    simple.load();
    assert.equal(simple.isLoaded, true);
    const info = simple.getInfo();
    assert.equal(info.path, fixture('simple_mesh'));
    assert.equal(info.coreType, 'ogawa');
    assert.equal(info.appName, 'alembic-js fixture generator');
    assert.equal(info.userDescription, 'alembic-js unit test fixture');
    assert.ok(info.libraryVersion >= 10700);
    assert.match(info.libraryVersionString, /^Alembic \d+\.\d+\.\d+/);
    assert.equal(info.objectCount, 1);
    assert.equal(info.hasAnimation, false);
    assert.ok(info.whenWritten.length > 0);
    simple.close();
    assert.equal(simple.isLoaded, false);
    assertAbcError(api, () => simple.getObjects(), 'ERR_ABC_NOT_LOADED');
    errorChecks += 1;
    simple.load();
    assert.equal(simple.getObjects().length, 1);
    simple.close();
    archivesChecked += 1;

    assertAbcError(api, () => new api.AbcFile(''), 'ERR_ABC_INVALID_ARGUMENT');
    assertAbcError(api, () => new api.AbcFile('   '), 'ERR_ABC_INVALID_ARGUMENT');
    assertAbcError(api, () => new api.AbcFile(42), 'ERR_ABC_INVALID_ARGUMENT');
    assertAbcError(api, () => new api.AbcFile(undefined), 'ERR_ABC_INVALID_ARGUMENT');
    const missingPath = join(tempDir, 'does-not-exist.abc');
    const missing = assertAbcError(api, () => api.AbcFile.open(missingPath), 'ERR_ABC_FILE_NOT_FOUND', /not found/);
    assert.equal(missing.file, missingPath);
    assert.equal(missing.name, 'AlembicError');
    await assertAbcErrorAsync(api, api.AbcFile.openAsync(join(tempDir, 'nope.abc')), 'ERR_ABC_FILE_NOT_FOUND');
    assertAbcError(api, () => api.AbcFile.open(tempDir), 'ERR_ABC_INVALID_ARGUMENT', /not a regular file/);
    const bogus = join(tempDir, 'bogus.abc');
    writeFileSync(bogus, 'this is not an alembic archive');
    assertAbcError(api, () => api.AbcFile.open(bogus), 'ERR_ABC_INVALID_ARCHIVE', /not a valid Alembic archive/);
    const empty = join(tempDir, 'empty.abc');
    writeFileSync(empty, '');
    assertAbcError(api, () => api.AbcFile.open(empty), 'ERR_ABC_INVALID_ARCHIVE');
    await assertAbcErrorAsync(api, api.AbcFile.openAsync(empty), 'ERR_ABC_INVALID_ARCHIVE');
    errorChecks += 8;

    const asyncNested = await api.AbcFile.openAsync(fixture('nested_hierarchy'));
    assert.equal(asyncNested.isLoaded, true);
    assert.equal(asyncNested.getInfo().objectCount, 5);
    assert.ok(Math.abs(asyncNested.getInfo().startTime - 1 / 24) < 1e-9);
    assert.ok(Math.abs(asyncNested.getInfo().endTime - 3 / 24) < 1e-9);
    asyncNested.close();
    archivesChecked += 1;

    // Simple mesh geometry, winding and transforms.
    const simpleMeshFile = api.AbcFile.open(fixture('simple_mesh'));
    const plane = simpleMeshFile.getMesh('/plane');
    assert.equal(plane.name, 'plane');
    assert.equal(plane.path, '/plane');
    assert.equal(plane.type, 'mesh');
    assert.ok(plane.positions instanceof Float32Array);
    assert.ok(plane.indices instanceof Uint32Array);
    assertClose(plane.positions, [0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 0, 0]);
    assert.equal(plane.faceCount, 1);
    assert.equal(plane.indices.length, 6);
    assert.equal(plane.normals, undefined);
    assert.equal(plane.uvs, undefined);
    assert.equal(plane.layout, 'points');
    assertClose(plane.transform, translation(0, 0, 0));
    for (let triangle = 0; triangle < plane.indices.length / 3; triangle += 1) {
      assert.ok(triangleNormal(plane.positions, plane.indices, triangle)[1] > 0);
    }
    assert.deepEqual(simpleMeshFile.getMeshes().map((mesh) => mesh.path), ['/plane']);
    simpleMeshFile.close();
    archivesChecked += 1;

    // Transformed mesh: face-varying normals and UVs, world transform.
    const transformed = api.AbcFile.open(fixture('transformed_mesh'));
    const cube = transformed.getMesh(CUBE);
    assert.equal(cube.faceCount, 6);
    assert.equal(cube.positions.length, 24 * 3);
    assert.equal(cube.normals.length, 24 * 3);
    assert.equal(cube.uvs.length, 24 * 2);
    assert.equal(cube.indices.length, 12 * 3);
    for (const index of cube.indices) assert.ok(index < 24);
    for (let triangle = 0; triangle < cube.indices.length / 3; triangle += 1) {
      const geometric = triangleNormal(cube.positions, cube.indices, triangle);
      const offset = cube.indices[triangle * 3] * 3;
      const stored = [cube.normals[offset], cube.normals[offset + 1], cube.normals[offset + 2]];
      const dot = geometric[0] * stored[0] + geometric[1] * stored[1] + geometric[2] * stored[2];
      assert.ok(dot > 0);
    }
    assertClose(cube.transform, translation(1, 2, 3, 2));
    const cubeXform = transformed.getTransform('/cube');
    assertClose(cubeXform.local, translation(1, 2, 3, 2));
    assertClose(cubeXform.world, translation(1, 2, 3, 2));
    assert.equal(cubeXform.inheritsTransform, true);
    assert.equal(cubeXform.animated, false);
    assertClose(transformed.getTransform(CUBE).local, translation(0, 0, 0));
    assertClose(transformed.getTransform(CUBE).world, translation(1, 2, 3, 2));
    transformed.close();
    archivesChecked += 1;

    // Nested and animated hierarchy.
    const nested = api.AbcFile.open(fixture('nested_hierarchy'));
    assert.deepEqual(
      nested.getObjects().map((object) => object.path),
      ['/root', '/root/child_a', '/root/child_a/grandchild', '/root/child_a/grandchild/quadShape', '/root/child_b'],
    );
    const root = nested.getObject('/root');
    assert.equal(root.name, 'root');
    assert.equal(root.type, 'xform');
    assert.equal(root.parent, undefined);
    assert.deepEqual(root.children, ['/root/child_a', '/root/child_b']);
    const shape = nested.getObject('/root/child_a/grandchild/quadShape');
    assert.equal(shape.type, 'mesh');
    assert.equal(shape.schema, 'AbcGeom_PolyMesh_v1');
    assert.equal(shape.parent, '/root/child_a/grandchild');
    assert.deepEqual(shape.children, []);
    assert.equal(nested.getObject('/root/child_a').animated, true);
    assert.equal(nested.getObject('/root/child_a').numSamples, 3);
    assert.equal(root.animated, false);
    assert.equal(root.numSamples, 1);
    assert.deepEqual(nested.getChildren().map((object) => object.path), ['/root']);
    assert.deepEqual(nested.getChildren('/').map((object) => object.path), ['/root']);
    assert.deepEqual(nested.getChildren('/root').map((object) => object.name), ['child_a', 'child_b']);
    assert.deepEqual(nested.getChildren('/root/child_b'), []);
    assert.equal(nested.getObject('/nope'), null);
    assert.equal(nested.getObject('root'), null);
    assertAbcError(api, () => nested.getChildren('/nope'), 'ERR_ABC_OBJECT_NOT_FOUND');
    const visited = [];
    nested.traverse((object, depth) => visited.push(`${depth}:${object.name}`));
    assert.deepEqual(visited, ['0:root', '1:child_a', '2:grandchild', '3:quadShape', '1:child_b']);
    const pruned = [];
    nested.traverse((object) => {
      pruned.push(object.name);
      return object.name !== 'child_a';
    });
    assert.deepEqual(pruned, ['root', 'child_a', 'child_b']);
    const mutable = nested.getObject('/root');
    mutable.children.push('/bogus');
    mutable.name = 'changed';
    assert.deepEqual(nested.getObject('/root').children, ['/root/child_a', '/root/child_b']);
    assert.equal(nested.getObject('/root').name, 'root');
    assertClose(nested.getTransform('/root').world, translation(0, 1, 0));
    assertClose(nested.getTransform('/root/child_a/grandchild').world, translation(0, 1, 1));
    assertClose(nested.getMesh('/root/child_a/grandchild/quadShape').transform, translation(0, 1, 1));
    const frame = (number) => ({ time: number / 24 });
    assertClose(nested.getTransform('/root/child_a', frame(1)).local, translation(0, 0, 0));
    assertClose(nested.getTransform('/root/child_a', frame(2)).local, translation(1, 0, 0));
    assertClose(nested.getTransform('/root/child_a', frame(3)).local, translation(2, 0, 0));
    assertClose(nested.getMesh('/root/child_a/grandchild/quadShape', frame(3)).transform, translation(2, 1, 1));
    assert.equal(nested.getTransform('/root/child_a').animated, true);
    assertClose(nested.getTransform('/root/child_a', { time: -10 }).local, translation(0, 0, 0));
    assertClose(nested.getTransform('/root/child_a', { time: 10 }).local, translation(2, 0, 0));
    const childB = nested.getTransform('/root/child_b');
    assert.equal(childB.inheritsTransform, false);
    assertClose(childB.world, translation(5, 0, 0));
    assertAbcError(api, () => nested.getTransform('/root', { time: Number.NaN }), 'ERR_ABC_INVALID_ARGUMENT');
    assertAbcError(api, () => nested.getTransform('/root', { time: '1' }), 'ERR_ABC_INVALID_ARGUMENT');
    errorChecks += 3;
    nested.close();
    archivesChecked += 1;

    // Unsupported object types, camera and lookup errors.
    const unsupported = api.AbcFile.open(fixture('unsupported_types'));
    assert.deepEqual(Object.fromEntries(unsupported.getObjects().map((object) => [object.path, object.type])), {
      '/particles': 'points',
      '/curve': 'curves',
      '/camera': 'camera',
      '/group': 'unknown',
    });
    assert.equal(unsupported.getObject('/group').schema, '');
    for (const objectPath of ['/particles', '/curve', '/camera', '/group']) {
      const error = assertAbcError(api, () => unsupported.getMesh(objectPath), 'ERR_ABC_UNSUPPORTED_TYPE', /only 'mesh' and 'subd'/);
      assert.equal(error.objectPath, objectPath);
      errorChecks += 1;
    }
    assert.deepEqual(unsupported.getMeshes(), []);
    assertAbcError(api, () => unsupported.getMesh('/missing'), 'ERR_ABC_OBJECT_NOT_FOUND');
    assertAbcError(api, () => unsupported.getTransform('/missing'), 'ERR_ABC_OBJECT_NOT_FOUND');
    assertAbcError(api, () => unsupported.getCamera('/missing'), 'ERR_ABC_OBJECT_NOT_FOUND');
    assertAbcError(api, () => unsupported.getMesh(undefined), 'ERR_ABC_INVALID_ARGUMENT');
    assertAbcError(api, () => unsupported.getTransform(7), 'ERR_ABC_INVALID_ARGUMENT');
    const camera = unsupported.getCamera('/camera');
    assert.equal(camera.name, 'camera');
    assert.equal(camera.focalLength, 50);
    assert.equal(camera.near, 0.5);
    assert.equal(camera.far, 500);
    assert.ok(Math.abs(camera.aspect - 1.5) < 1e-9);
    assert.ok(Math.abs(camera.fov - (2 * Math.atan(24 / (2 * 50)) * 180) / Math.PI) < 1e-9);
    assertClose(camera.transform, translation(0, 0, 0));
    assertAbcError(api, () => unsupported.getCamera('/particles'), 'ERR_ABC_UNSUPPORTED_TYPE');
    unsupported.close();
    archivesChecked += 1;

    // Properties, attributes and user properties.
    const attributes = api.AbcFile.open(fixture('attributes'));
    assert.deepEqual(attributes.getProperties(CUBE).map((property) => [property.name, property.kind]), [['.geom', 'compound']]);
    assert.equal(attributes.getProperties(CUBE)[0].metadata.schema, 'AbcGeom_PolyMesh_v1');
    const listed = Object.fromEntries(attributes.getAttributes(CUBE).map((property) => [property.name, property]));
    assert.deepEqual(Object.keys(listed).sort(), ['Cd', 'bigId', 'faceId', 'flags', 'half', 'label', 'pointWeight', 'tint', 'uv2']);
    assert.equal(listed.Cd.path, '.geom/.arbGeomParams/Cd');
    assert.equal(listed.Cd.kind, 'compound');
    assert.equal(listed.Cd.indexed, true);
    assert.equal(listed.Cd.pod, 'float32');
    assert.equal(listed.Cd.extent, 3);
    assert.equal(listed.Cd.interpretation, 'rgb');
    assert.equal(listed.Cd.scope, 'facevarying');
    assert.equal(listed.Cd.count, 24);
    assert.deepEqual([listed.pointWeight.kind, listed.pointWeight.scope, listed.pointWeight.count], ['array', 'vertex', 8]);
    assert.deepEqual([listed.faceId.pod, listed.faceId.scope, listed.faceId.count], ['int32', 'uniform', 6]);
    assert.deepEqual([listed.bigId.pod, listed.half.pod, listed.flags.pod, listed.label.pod], ['uint64', 'float16', 'bool', 'string']);
    assert.equal(listed.tint.scope, 'constant');
    assert.equal(listed.pointWeight.numSamples, 1);
    assert.equal(listed.pointWeight.animated, false);
    const [geom] = attributes.getProperties(CUBE, { recursive: true });
    const arb = geom.children.find((property) => property.name === '.arbGeomParams');
    const cd = arb.children.find((property) => property.name === 'Cd');
    assert.deepEqual(cd.children.map((property) => property.name).sort(), ['.indices', '.vals']);
    assert.equal(cd.children.find((property) => property.name === '.vals').count, 6);
    assert.deepEqual(attributes.getAttributes('/cube'), []);
    assertAbcError(api, () => attributes.getProperties(CUBE, { root: '.nope' }), 'ERR_ABC_PROPERTY_NOT_FOUND');
    const readAttribute = (name, expand) => attributes.getProperty(CUBE, `.arbGeomParams/${name}`, { expand });
    const cdExpanded = readAttribute('Cd');
    assert.equal(cdExpanded.pod, 'float32');
    assert.equal(cdExpanded.extent, 3);
    assert.equal(cdExpanded.count, 24);
    assert.equal(cdExpanded.scope, 'facevarying');
    assert.equal(cdExpanded.interpretation, 'rgb');
    assert.ok(cdExpanded.data instanceof Float32Array);
    assertClose(cdExpanded.data.slice(0, 3), [1, 0, 0]);
    assertClose(cdExpanded.data.slice(12, 15), [0, 1, 0]);
    assert.equal(cdExpanded.indices, undefined);
    const cdIndexed = readAttribute('Cd', false);
    assert.equal(cdIndexed.count, 6);
    assert.equal(cdIndexed.data.length, 18);
    assert.deepEqual(Array.from(cdIndexed.indices.slice(0, 8)), [0, 0, 0, 0, 1, 1, 1, 1]);
    assertClose(readAttribute('pointWeight').data, [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
    assert.deepEqual(Array.from(readAttribute('faceId').data), [10, 11, 12, 13, 14, 15]);
    const bigId = readAttribute('bigId').data;
    assert.ok(bigId instanceof BigUint64Array);
    assert.equal(bigId[0], 100n);
    assert.equal(bigId[7], 5000000000n);
    assertClose(readAttribute('half').data, [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
    assert.deepEqual(Array.from(readAttribute('flags').data), [1, 0, 1, 0, 1, 0, 1, 0]);
    assert.deepEqual(readAttribute('label').data, ['crate']);
    assertClose(readAttribute('tint').data, [0.25, 0.5, 0.75, 1]);
    const positions = attributes.getProperty(CUBE, '.geom/P');
    assert.equal(positions.count, 8);
    assert.equal(positions.interpretation, 'point');
    const unknownProperty = assertAbcError(
      api,
      () => attributes.getProperty(CUBE, '.arbGeomParams/nope'),
      'ERR_ABC_PROPERTY_NOT_FOUND',
    );
    assert.equal(unknownProperty.objectPath, CUBE);
    assert.equal(unknownProperty.propertyPath, '.arbGeomParams/nope');
    assertAbcError(api, () => attributes.getProperty(CUBE, '.geom'), 'ERR_ABC_INVALID_ARGUMENT');
    assertAbcError(api, () => attributes.getProperty('/nope', '.geom/P'), 'ERR_ABC_OBJECT_NOT_FOUND');
    assert.deepEqual(attributes.getUserProperties('/cube'), {
      assetId: 'crate-042',
      version: 7,
      scale: 2.5,
      enabled: true,
      tags: ['prop', 'wood'],
      frameLabel: 'start',
    });
    assert.deepEqual(attributes.getUserProperties('/plainShape'), {});
    const label = (frameNumber) => attributes.getUserProperties('/cube', { time: frameNumber / 24 }).frameLabel;
    assert.deepEqual([label(1), label(2), label(3)], ['start', 'middle', 'end']);
    assert.equal(attributes.getMesh(CUBE).attributes, undefined);
    assert.equal(attributes.getMesh(CUBE).layout, 'corners');
    assert.equal(attributes.getMesh('/plainShape', { attributes: '*' }).attributes, undefined);
    const meshAttributes = attributes.getMesh(CUBE, {
      attributes: ['Cd', 'pointWeight', 'faceId', 'uv2', 'tint', 'missing'],
    });
    const vertices = meshAttributes.positions.length / 3;
    assert.equal(vertices, 24);
    assert.deepEqual(Object.keys(meshAttributes.attributes).sort(), ['Cd', 'faceId', 'pointWeight', 'tint', 'uv2']);
    for (let corner = 0; corner < vertices; corner += 1) {
      assert.equal(meshAttributes.attributes.faceId.data[corner], 10 + Math.floor(corner / 4));
    }
    assert.equal(meshAttributes.attributes.Cd.count, 24);
    assert.equal(meshAttributes.attributes.Cd.sourceScope, 'facevarying');
    assertClose(meshAttributes.attributes.Cd.data.slice(5 * 4 * 3, 5 * 4 * 3 + 3), [1, 0, 1]);
    assert.equal(meshAttributes.attributes.uv2.itemSize, 2);
    assertClose(meshAttributes.attributes.uv2.data.slice(2, 4), [0.5, 1]);
    const cubeIndices = [0, 1, 2, 3, 7, 6, 5, 4, 3, 7, 4, 0, 5, 6, 2, 1, 4, 5, 1, 0, 2, 6, 7, 3];
    for (let corner = 0; corner < vertices; corner += 1) {
      assert.equal(meshAttributes.attributes.pointWeight.data[corner], cubeIndices[corner] * 0.125);
    }
    assert.equal(meshAttributes.attributes.tint.constant, true);
    assert.equal(meshAttributes.attributes.tint.count, 1);
    assertClose(meshAttributes.attributes.tint.data, [0.25, 0.5, 0.75, 1]);
    assert.equal(attributes.getMesh(CUBE, { layout: 'corners' }).layout, 'corners');
    const converted = attributes.getMesh(CUBE, { attributes: ['half', 'flags'] });
    assert.ok(converted.attributes.half.data instanceof Float32Array);
    assert.ok(converted.attributes.flags.data instanceof Uint8Array);
    assertAbcError(api, () => attributes.getMesh(CUBE, { attributes: ['bigId'] }), 'ERR_ABC_UNSUPPORTED_TYPE', /32 bits/);
    assertAbcError(api, () => attributes.getMesh(CUBE, { attributes: ['label'] }), 'ERR_ABC_UNSUPPORTED_TYPE', /getProperty/);
    const allNames = Object.keys(attributes.getMesh(CUBE, { attributes: '*' }).attributes ?? {});
    assert.ok(!allNames.includes('label'));
    assert.ok(allNames.includes('Cd') && allNames.includes('pointWeight'));
    assertAbcError(api, () => attributes.getMesh(CUBE, { layout: 'grid' }), 'ERR_ABC_INVALID_ARGUMENT');
    assertAbcError(api, () => attributes.getMesh(CUBE, { attributes: [1] }), 'ERR_ABC_INVALID_ARGUMENT');
    errorChecks += 8;
    attributes.close();
    archivesChecked += 1;

    // Points, curves and pure JS curve evaluation.
    const pointsAndCurves = api.AbcFile.open(fixture('points_and_curves'));
    const points = pointsAndCurves.getPoints('/particles', { time: 1 / 24 });
    assert.equal(points.type, 'points');
    assert.equal(points.count, 4);
    assertClose(points.positions, [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0]);
    assert.ok(points.ids instanceof BigUint64Array);
    assert.deepEqual(Array.from(points.ids), [10n, 11n, 12n, 13n]);
    assertClose(points.velocities, [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
    assertClose(points.widths, [0.1, 0.2, 0.3, 0.4]);
    assert.equal(points.widthScope, 'vertex');
    assertClose(points.transform, translation(0, 0, 0));
    assertClose(pointsAndCurves.getPoints('/particles', { time: 2 / 24 }).positions.slice(0, 3), [1 / 24, 0, 0], 1e-6);
    assert.deepEqual(pointsAndCurves.getAllPoints().map((entry) => entry.path), ['/particles']);
    assertAbcError(api, () => pointsAndCurves.getPoints('/bezierCurve'), 'ERR_ABC_UNSUPPORTED_TYPE');
    const pointsAsMesh = assertAbcError(
      api,
      () => pointsAndCurves.getMesh('/particles'),
      'ERR_ABC_UNSUPPORTED_TYPE',
      /use getPoints\(\)/,
    );
    assert.equal(pointsAsMesh.objectPath, '/particles');
    assertAbcError(api, () => pointsAndCurves.getPoints('/missing'), 'ERR_ABC_OBJECT_NOT_FOUND');
    const linearCurves = pointsAndCurves.getCurves('/linearCurves');
    assert.equal(linearCurves.type, 'curves');
    assert.deepEqual(Array.from(linearCurves.vertexCounts), [3, 4]);
    assert.equal(linearCurves.curveCount, 2);
    assert.equal(linearCurves.curveType, 'linear');
    assert.equal(linearCurves.periodic, false);
    assert.equal(linearCurves.widthScope, 'uniform');
    assertClose(linearCurves.widths, [0.1, 0.2]);
    assert.equal(linearCurves.uvs, undefined);
    assert.equal(linearCurves.knots, undefined);
    const bezier = pointsAndCurves.getCurves('/bezierCurve');
    assert.deepEqual([bezier.curveType, bezier.basis, bezier.widthScope], ['cubic', 'bezier', 'constant']);
    const bspline = pointsAndCurves.getCurves('/bsplineCurve');
    assert.deepEqual([bspline.basis, bspline.widthScope], ['bspline', 'vertex']);
    assert.equal(bspline.uvs.length, 10);
    assert.equal(pointsAndCurves.getCurves('/linearLoop').periodic, true);
    const arc = pointsAndCurves.getCurves('/nurbsArc');
    assert.equal(arc.curveType, 'variableOrder');
    assert.deepEqual(Array.from(arc.orders), [3]);
    assertClose(arc.knots, [0, 0, 0, 1, 1, 1]);
    assertClose(arc.weights, [1, Math.SQRT1_2, 1]);
    assertAbcError(api, () => pointsAndCurves.getCurves('/badCurves'), 'ERR_ABC_MALFORMED_DATA', /3 positions but 5/);
    assertAbcError(api, () => pointsAndCurves.getCurves('/particles'), 'ERR_ABC_UNSUPPORTED_TYPE');
    const curveAsMesh = assertAbcError(
      api,
      () => pointsAndCurves.getMesh('/bezierCurve'),
      'ERR_ABC_UNSUPPORTED_TYPE',
      /use getCurves\(\)/,
    );
    assert.equal(curveAsMesh.objectPath, '/bezierCurve');
    const linearTessellation = api.tessellateCurves(linearCurves);
    assert.equal(linearTessellation.positions.length / 3, 7);
    assert.deepEqual(Array.from(linearTessellation.indices), [0, 1, 1, 2, 3, 4, 4, 5, 5, 6]);
    assert.deepEqual(Array.from(linearTessellation.curveOffsets), [0, 3, 7]);
    const bezierTessellation = api.tessellateCurves(bezier, { segmentsPerSpan: 4 });
    assert.equal(bezierTessellation.positions.length / 3, 5);
    const tessPoint = (curve, index) => Array.from(curve.positions.slice(index * 3, index * 3 + 3));
    assertClose(tessPoint(bezierTessellation, 0), [0, 0, 0]);
    assertClose(tessPoint(bezierTessellation, 2), [0.5, 0.75, 0]);
    assertClose(tessPoint(bezierTessellation, 4), [1, 0, 0]);
    const nurbsTessellation = api.tessellateCurves(arc, { segmentsPerSpan: 8 });
    assert.equal(nurbsTessellation.positions.length / 3, 9);
    for (let i = 0; i < 9; i += 1) {
      const [x, y] = tessPoint(nurbsTessellation, i);
      assert.ok(Math.abs(Math.hypot(x, y) - 1) < 1e-6);
    }
    assertClose(tessPoint(nurbsTessellation, 0), [1, 0, 0]);
    assertClose(tessPoint(nurbsTessellation, 8), [0, 1, 0]);
    assertClose(api.widthsPerVertex(linearCurves), [0.1, 0.1, 0.1, 0.2, 0.2, 0.2, 0.2]);
    assertClose(api.widthsPerVertex(bezier), [0.5, 0.5, 0.5, 0.5]);
    assert.equal(api.widthsPerVertex(pointsAndCurves.getCurves('/linearLoop')), undefined);
    pointsAndCurves.close();
    archivesChecked += 1;

    // Installed package can be loaded from a fresh Node process.
    const child = run(process.execPath, ['-e', [
      `const { AbcFile } = require(${JSON.stringify(upstream)});`,
      `const file = AbcFile.open(${JSON.stringify(fixture('simple_mesh'))});`,
      'const mesh = file.getMesh("/plane");',
      'console.log(JSON.stringify({ faceCount: mesh.faceCount, indices: mesh.indices.length }));',
      'file.close();',
    ].join('\n')], { cwd: projectDir, capture: true });
    assert.deepEqual(JSON.parse(child.stdout.trim()), { faceCount: 1, indices: 6 });

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        archivesChecked,
        errorChecks,
        geometry: true,
        hierarchy: true,
        attributes: true,
        pointsAndCurves: true,
        curveEvaluation: true,
        crossProcess: true,
      },
      assets: [],
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
