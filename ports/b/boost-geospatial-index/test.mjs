// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 1.5.0 binding.gyp does not enable C++ exceptions for MSVC, so Boost.Geometry fails to compile and the upstream Windows baseline cannot run; this port patches binding.gyp for Windows and the generic install matrix verifies the override install there.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'boost-geospatial-index';
const portPackage = '@ohos-npm-ports/boost-geospatial-index';

function sorted(values) {
  return [...values].sort();
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
  assert.equal(typeof pkg.dependencies?.['node-addon-api'], 'string');
  assert.ok(
    Array.isArray(pkg.files) && pkg.files.some((entry) => entry === 'prebuilds/' || entry === 'prebuilds'),
    'published files must include prebuilds',
  );

  const BoostSpatialIndex = requirePackage(upstream);
  assert.equal(typeof BoostSpatialIndex, 'function');

  const bsi = new BoostSpatialIndex();
  assert.equal(bsi.addBoundingBox('box', 0, 0, 10, 10), undefined);
  assert.equal(bsi.addCircle('circle', 5, 5, 100000), undefined);
  assert.equal(bsi.addAnnulus('annulus', 5, 5, 500000, 1000), undefined);
  assert.equal(
    bsi.addPolygon('polygon', [
      [0, 0],
      [0, 20],
      [20, 20],
      [20, 0],
    ]),
    undefined,
  );
  assert.deepEqual(sorted(bsi.queryPoint(5, 5)), ['box', 'circle', 'polygon']);
  assert.deepEqual(bsi.queryPoint(15, 15), ['polygon']);
  assert.deepEqual(bsi.queryPoint(50, 50), []);
  assert.deepEqual(sorted(bsi.queryIntersect([[1, 1], [1, 2], [2, 2]])), ['annulus', 'box', 'polygon']);
  assert.deepEqual(bsi.queryIntersect([[50, 50], [50, 51], [51, 51]]), []);

  const annulus = new BoostSpatialIndex();
  annulus.addAnnulus('ring', 0, 0, 500000, 100000);
  assert.deepEqual(annulus.queryPoint(0, 0), []);
  assert.deepEqual(annulus.queryPoint(0, 2), ['ring']);

  assert.equal(bsi.remove('box'), true);
  assert.equal(bsi.remove('box'), false);
  assert.deepEqual(sorted(bsi.queryPoint(5, 5)), ['circle', 'polygon']);

  const raw = new BoostSpatialIndex().spatialIndex;
  assert.equal(typeof raw.queryPoint, 'function');
  assert.match(Function.prototype.toString.call(raw.queryPoint), /\[native code\]/);
  assert.equal(raw.addBBox(1, 0, 0, 1, 1), false);
  assert.equal(raw.addBBox('x', 0, '0', 1, 1), false);
  assert.equal(raw.addPolygon('x', 'nope'), false);
  assert.equal(raw.remove(3), false);
  assert.deepEqual(raw.queryPoint('a', 1), []);
  assert.deepEqual(raw.queryIntersect({}), []);

  assert.throws(() => new BoostSpatialIndex().addBoundingBox('', 0, 0, 1, 1), /Invalid "id" parameter/);
  assert.throws(() => new BoostSpatialIndex().addBoundingBox('x', 0, 0, 0, 1), /min_lat argument/);
  assert.throws(() => new BoostSpatialIndex().addCircle('x', 0, 0, '1'), /Invalid coordinates parameter/);
  assert.throws(() => new BoostSpatialIndex().addAnnulus('x', 0, 0, 1, 2), /Outer radius must be strictly greater/);
  assert.throws(() => new BoostSpatialIndex().addPolygon('x', [[0, 0], [1]]), /points arguments must only contain arrays/);
  assert.throws(() => new BoostSpatialIndex().queryPoint('0', 0), /Invalid lat parameter/);
  assert.throws(() => new BoostSpatialIndex().queryIntersect('points'), /Invalid points arguments/);
  assert.throws(() => new BoostSpatialIndex().remove(''), /Invalid id parameter/);

  // Deterministic churn checks that removed shapes never leak back into queries.
  let seed = 13;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const lat = () => rnd() * 170 - 85;
  const lon = () => rnd() * 358 - 179;
  const churn = new BoostSpatialIndex();
  for (let index = 0; index < 400; index += 1) {
    const id = `s${index}`;
    const shape = index % 4;
    if (shape === 0) {
      const a = lat();
      const b = lon();
      churn.addBoundingBox(id, a, b, a + rnd() * 10 + 0.001, b + rnd() * 10 + 0.001);
    } else if (shape === 1) {
      churn.addCircle(id, lat(), lon(), rnd() * 2e6);
    } else if (shape === 2) {
      const outer = rnd() * 2e6 + 1;
      churn.addAnnulus(id, lat(), lon(), outer, outer * rnd());
    } else {
      const centerLat = lat();
      const centerLon = lon();
      const radius = rnd() * 20;
      const points = [];
      for (let vertex = 0; vertex < 5; vertex += 1) {
        const angle = (2 * Math.PI * vertex) / 5;
        points.push([centerLat + radius * Math.sin(angle) * 0.5, centerLon + radius * Math.cos(angle)]);
      }
      churn.addPolygon(id, points);
    }
  }
  for (let index = 0; index < 400; index += 2) {
    assert.equal(churn.remove(`s${index}`), true);
  }
  for (let index = 0; index < 2000; index += 1) {
    const removed = churn.queryPoint(lat(), lon()).filter((id) => Number(id.slice(1)) % 2 === 0);
    assert.deepEqual(removed, [], 'removed shapes must not be returned by queries');
  }

  const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'boost-geospatial-index.node');
  if (mode === 'overrides') {
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 prebuild');
    const prebuildStat = lstatSync(prebuild);
    assert.ok(prebuildStat.isFile() && !prebuildStat.isSymbolicLink(), 'prebuild must be a regular file');
    assert.ok(prebuildStat.size > 0, 'prebuild must not be empty');
    assert.equal(prebuildStat.mode & 0o111, 0, 'prebuild must not be executable');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'prebuild must target AArch64');
    for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']) {
      assert.ok(
        existsSync(join(packageDir, 'prebuilds', platform, 'boost-geospatial-index.glibc.node')),
        `missing desktop prebuild for ${platform}`,
      );
    }
  }

  let openharmonyNativePrebuild = false;
  if (process.platform === 'openharmony') {
    assert.equal(typeof requirePackage(prebuild).SpatialIndex, 'function');
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      shared.some((file) => file === prebuild.replaceAll('\\', '/')),
      `loader did not select the OpenHarmony prebuild: ${shared.join(', ')}`,
    );
    openharmonyNativePrebuild = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      shapesIndexed: 4,
      pointQueries: true,
      intersectQueries: true,
      annulusExclusion: true,
      removal: true,
      churnShapes: 400,
      validation: true,
      openharmonyNativePrebuild,
    },
    assets: [],
  };
}
