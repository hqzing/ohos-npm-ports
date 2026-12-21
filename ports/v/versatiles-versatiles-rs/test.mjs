import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@versatiles/versatiles-rs';
const portPackage = '@ohos-npm-ports/versatiles-versatiles-rs';
const nativeBinary = 'versatiles.openharmony-arm64.node';
const pngSignature = '89504e470d0a1a0a';

function assertElf(path) {
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'native binding must be a non-empty regular file');
  const header = readFileSync(path).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'native binding must be ELF');
  assert.equal(header[4], 2, 'native binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'native binding must be little-endian');
  assert.equal(header.readUInt16LE(16), 3, 'native binding must be a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'native binding must target AArch64');
}

export default async function test({ projectDir, mode, version, revision, requirePackage, importPackage }) {
  const pkgPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published package must declare the OpenHarmony binding');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed from the port package');
    assertElf(join(dirname(pkgPath), nativeBinary));
  }

  const esm = await importPackage(upstream);
  const cjs = requirePackage(upstream);
  assert.equal(esm.__napiBindingTarget, 'native');
  assert.equal(cjs.__napiBindingTarget, 'native');
  for (const name of ['SourceType', 'TileCoord', 'TileServer', 'TileSource', 'checkVpl', 'convert', 'parseVpl', 'stringifyVpl']) {
    assert.equal(typeof esm[name], 'function', `ESM export ${name} must be a function`);
    assert.equal(typeof cjs[name], 'function', `CommonJS export ${name} must be a function`);
  }

  const coord = new esm.TileCoord(5, 17, 10);
  assert.deepEqual([coord.z, coord.x, coord.y], [5, 17, 10]);
  const [lon, lat] = coord.toGeo();
  const roundTrip = esm.TileCoord.fromGeo(lon, lat, 5);
  assert.deepEqual([roundTrip.z, roundTrip.x, roundTrip.y], [5, 17, 10]);
  const bbox = coord.toGeoBbox();
  assert.equal(bbox.length, 4);
  assert.ok(bbox[0] < bbox[2] && bbox[1] < bbox[3]);
  assert.throws(() => new esm.TileCoord(5, 32, 0));

  const vplModule = await import(pathToFileURL(join(dirname(pkgPath), 'vpl.js')).href);
  const pipeline = vplModule.VPL.fromColor({ color: 'FF5733', tileSize: 256 });
  const filtered = pipeline.filter({ levelMin: 0, levelMax: 2 });
  const vplText = filtered.toString();
  assert.equal(vplText, 'from_color color=FF5733 tile_size=256 | filter level_max=2 level_min=0');
  const parsed = JSON.parse(esm.parseVpl(vplText));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.pipeline[0].name, 'from_color');
  assert.equal(parsed.pipeline[1].name, 'filter');
  assert.equal(parsed.pipeline[1].params.level_max, '2');
  const checked = JSON.parse(esm.checkVpl(vplText));
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.problems, []);
  const checkedBad = JSON.parse(esm.checkVpl('from_color tile_size=300'));
  assert.equal(checkedBad.ok, true);
  assert.equal(checkedBad.problems.length, 1);
  const invalid = JSON.parse(esm.parseVpl('node ]['));
  assert.equal(invalid.ok, false);
  assert.ok(invalid.error.trace.includes('at line 1'));
  assert.equal(esm.stringifyVpl(JSON.stringify(filtered.toJSON())), vplText);

  const cstSource = "# source\nfrom_color  color = 'FF5733'  # note\n| filter level_max=2\n";
  const cst = vplModule.parseCst(cstSource);
  assert.equal(vplModule.stringifyCst(cst), cstSource);
  const formatted = vplModule.stringifyCst(vplModule.formatCst(cst));
  assert.ok(formatted.includes('# source') && formatted.includes('# note'));
  assert.equal(vplModule.stringifyCst(vplModule.formatCst(vplModule.parseCst(formatted))), formatted);

  const workDir = mkdtempSync(join(tmpdir(), 'versatiles-port-test-'));
  try {
    const source = await esm.TileSource.fromVpl('from_color color=FF5733 tile_size=256 format=png | filter level_max=2', workDir);
    const metadata = source.metadata();
    assert.deepEqual(metadata, { tileFormat: 'png', tileCompression: 'uncompressed', minZoom: 0, maxZoom: 2 });
    const sourceType = source.sourceType();
    assert.equal(sourceType.kind, 'processor');
    assert.notEqual(sourceType.input, null);
    const tile = await source.getTile(0, 0, 0);
    assert.ok(Buffer.isBuffer(tile) && tile.length > 8);
    assert.equal(tile.subarray(0, 8).toString('hex'), pngSignature);
    const tileJson = source.tileJson();
    assert.equal(tileJson.version, '3.0');
    assert.equal(tileJson.minzoom, 0);
    assert.equal(tileJson.maxzoom, 2);

    const versatilesPath = join(workDir, 'tiles.versatiles');
    await source.convertTo(versatilesPath, { minZoom: 0, maxZoom: 1, compress: 'gzip' });
    const converted = await esm.TileSource.fromPath(versatilesPath);
    const convertedMetadata = converted.metadata();
    assert.deepEqual(convertedMetadata, { tileFormat: 'png', tileCompression: 'gzip', minZoom: 0, maxZoom: 1 });
    const convertedTile = await converted.getTile(0, 0, 0);
    assert.ok(convertedTile.equals(tile));
    const convertedType = converted.sourceType();
    assert.equal(convertedType.kind, 'container');
    assert.equal(convertedType.name, 'versatiles');

    const pmtilesPath = join(workDir, 'tiles.pmtiles');
    await esm.convert(versatilesPath, pmtilesPath, { maxZoom: 1 });
    const pmtiles = await esm.TileSource.fromPath(pmtilesPath);
    const pmtilesMetadata = pmtiles.metadata();
    assert.equal(pmtilesMetadata.tileFormat, 'png');
    assert.equal(pmtilesMetadata.maxZoom, 1);
    const pmtilesTile = await pmtiles.getTile(0, 0, 0);
    assert.ok(pmtilesTile.equals(tile));
    assert.equal(pmtiles.sourceType().name, 'pmtiles');

    const server = new esm.TileServer({ ip: '127.0.0.1', port: 0 });
    await server.addTileSourceFromPath('demo', versatilesPath);
    await server.start();
    try {
      const port = server.port;
      assert.ok(port > 0);
      const response = await fetch(`http://127.0.0.1:${port}/tiles/demo/0/0/0`);
      assert.equal(response.status, 200);
      const body = Buffer.from(await response.arrayBuffer());
      assert.equal(body.subarray(0, 8).toString('hex'), pngSignature);
      const metadataResponse = await fetch(`http://127.0.0.1:${port}/tiles/demo/tiles.json`);
      assert.equal(metadataResponse.status, 200);
      const servedJson = await metadataResponse.json();
      assert.equal(servedJson.tilejson, '3.0.0');
      assert.equal(servedJson.maxzoom, 1);
      assert.deepEqual(servedJson.tiles, ['/tiles/demo/{z}/{x}/{y}']);
    } finally {
      await server.stop();
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      esm: true,
      cjs: true,
      nativeBinding: true,
      tileCoord: true,
      vpl: true,
      cst: true,
      tileSource: true,
      convert: true,
      server: true,
    },
    assets: [],
  };
}
