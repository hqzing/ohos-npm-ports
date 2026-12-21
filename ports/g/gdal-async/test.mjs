// @test-platforms: openharmony
// @test-platform-reason: The port builds the bundled GDAL/PROJ/GEOS/curl/HDF5/netCDF stack from source for OpenHarmony arm64 and removes upstream install-time downloads; desktop consumers keep using upstream, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = 'gdal-async';
const portPackage = '@ohos-npm-ports/gdal-async';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  const addonPath = join(
    packageRoot,
    'lib',
    'binding',
    `node-v${process.versions.modules}-openharmony-arm64`,
    'gdal.node',
  );

  if (mode === 'overrides') {
    assert.ok(existsSync(addonPath), 'packaged OpenHarmony addon is missing');
    const stat = lstatSync(addonPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'addon must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'addon must not be executable');
    const header = readFileSync(addonPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'addon must be ELF');
    assert.equal(header[4], 2, 'addon must be 64-bit');
    assert.equal(header[5], 1, 'addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');

    assert.equal(pkg.main, './lib/gdal.js');
    assert.equal(pkg.binary.module_name, 'gdal');
    assert.equal(pkg.binary.module_path, './lib/binding/{node_abi}-{platform}-{arch}');
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts?.install, undefined);
    assert.equal(pkg.scripts?.postinstall, undefined);
    for (const name of ['node-gyp', 'nan', 'yatag']) {
      assert.equal(pkg.dependencies?.[name], undefined, `build dependency must be removed: ${name}`);
    }
    for (const name of ['@mapbox/node-pre-gyp', '@petamoriken/float16', 'xmlbuilder2']) {
      assert.ok(pkg.dependencies?.[name], `missing runtime dependency: ${name}`);
    }
    for (const entry of [
      'lib',
      'deps/libgdal/gdal/data',
      'deps/libproj/proj/data',
      'deps/libgdal/gdal/frmts/grib/data',
      'deps/libcurl/cacert.pem',
    ]) {
      assert.ok(pkg.files.includes(entry), `missing published files entry: ${entry}`);
    }
    assert.ok(!pkg.files.includes('build'), 'local build outputs must not be published');
    assert.ok(!existsSync(join(packageRoot, 'build')), 'build directory must not be installed');
    for (const rel of [
      'deps/libproj/proj/data/proj.db',
      'deps/libgdal/gdal/data/GDALLogoColor.svg',
      'deps/libgdal/gdal/frmts/grib/data/grib2_table_4_2_0_22.csv',
      'deps/libcurl/cacert.pem',
    ]) {
      assert.ok(existsSync(join(packageRoot, rel)), `missing runtime data: ${rel}`);
    }
  }

  const gdal = requirePackage(upstream);
  assert.equal(gdal.bundled, true);
  assert.equal(gdal.version, version);
  assert.equal(typeof gdal.open, 'function');
  assert.equal(typeof gdal.wrapVRT, 'function');
  assert.equal(typeof gdal.calcAsync, 'function');

  if (mode === 'overrides') {
    const sharedObjects = process.report?.getReport?.().sharedObjects ?? [];
    assert.ok(
      sharedObjects.some((file) => resolve(file) === resolve(addonPath)),
      'loader did not dlopen the packaged OpenHarmony addon',
    );
  }

  const gdalData = gdal.config.get('GDAL_DATA');
  assert.ok(gdalData && existsSync(join(gdalData, 'GDALLogoColor.svg')), 'GDAL_DATA is not the bundled data path');
  gdal.config.set('GDAL_RASTERIO_RESAMPLING', 'NEAREST');
  assert.equal(gdal.config.get('GDAL_RASTERIO_RESAMPLING'), 'NEAREST');
  gdal.config.set('GDAL_RASTERIO_RESAMPLING', null);
  assert.equal(gdal.config.get('GDAL_RASTERIO_RESAMPLING'), null);

  assert.ok(gdal.drivers.count() >= 100);
  for (const name of ['GTiff', 'GeoJSON', 'MEM', 'Memory', 'netCDF', 'HDF5', 'PNG', 'JPEG', 'ESRI Shapefile']) {
    assert.ok(gdal.drivers.get(name), `missing GDAL driver: ${name}`);
  }

  const point = new gdal.Point(3, 4);
  assert.equal(point.toWKT(), 'POINT (3 4)');
  assert.deepEqual(point.toObject(), { type: 'Point', coordinates: [3, 4] });
  assert.equal(gdal.Geometry.fromWKB(point.toWKB()).toWKT(), 'POINT (3 4)');
  assert.equal(gdal.Geometry.fromWKT('POINT (3 4)').toKML(), '<Point><coordinates>3,4</coordinates></Point>');
  const polygon = gdal.Geometry.fromWKT('POLYGON ((0 0, 4 0, 4 4, 0 4, 0 0))');
  assert.equal(polygon.getArea(), 16);
  assert.equal(polygon.contains(new gdal.Point(2, 2)), true);
  const buffered = polygon.buffer(1);
  assert.ok(buffered.getArea() > 16, 'GEOS buffer did not expand the polygon');
  const envelope = point.getEnvelope();
  assert.equal(envelope.minX, 3);
  assert.equal(envelope.maxY, 4);

  const srs4326 = gdal.SpatialReference.fromEPSG(4326);
  const srs32632 = gdal.SpatialReference.fromEPSG(32632);
  assert.equal(srs4326.isGeographic(), true);
  assert.equal(srs32632.isProjected(), true);
  assert.match(srs4326.toWKT(), /WGS 84/);
  const sourceSrs = gdal.SpatialReference.fromProj4('+init=epsg:4326');
  const targetSrs = gdal.SpatialReference.fromProj4('+init=epsg:32632');
  const transformation = new gdal.CoordinateTransformation(sourceSrs, targetSrs);
  const transformed = transformation.transformPoint(20, 30);
  assert.ok(Math.abs(transformed.x - 1564201.4044502454) < 0.1, `unexpected projected x: ${transformed.x}`);
  assert.ok(Math.abs(transformed.y - 3370263.469590679) < 0.1, `unexpected projected y: ${transformed.y}`);

  const workDir = mkdtempSync(join(tmpdir(), 'gdal-async-ohos-'));
  try {
    const mem = gdal.open('temp', 'w', 'MEM', 4, 4, 1, gdal.GDT_Float32);
    const memBand = mem.bands.get(1);
    const memValues = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    memBand.pixels.write(0, 0, 4, 4, memValues);
    assert.deepEqual([...memBand.pixels.read(0, 0, 4, 4)], [...memValues]);
    memBand.noDataValue = -9999;
    assert.equal(memBand.noDataValue, -9999);
    assert.equal(await mem.bands.countAsync(), 1);
    assert.deepEqual([...await memBand.pixels.readAsync(0, 0, 4, 4)], [...memValues]);
    const vrt = gdal.wrapVRT({ bands: [{ sources: [memBand] }] });
    assert.match(vrt, /^<VRTDataset/);
    assert.match(vrt, /<\/VRTDataset>$/);

    const tifPath = join(workDir, 'raster.tif');
    const tif = gdal.open(tifPath, 'w', 'GTiff', 4, 4, 1, gdal.GDT_Byte);
    tif.geoTransform = [100, 10, 0, 200, 0, -10];
    tif.srs = srs4326;
    tif.bands.get(1).pixels.write(0, 0, 4, 4, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]));
    tif.close();
    const reopened = gdal.open(tifPath, 'r');
    assert.deepEqual([reopened.rasterSize.x, reopened.rasterSize.y], [4, 4]);
    assert.deepEqual(reopened.geoTransform, [100, 10, 0, 200, 0, -10]);
    assert.equal(reopened.srs.isSame(srs4326), true);
    assert.deepEqual(
      [...reopened.bands.get(1).pixels.read(0, 0, 4, 4)],
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    );
    reopened.close();
    const asyncDataset = await gdal.openAsync(tifPath);
    assert.equal(asyncDataset.rasterSize.x, 4);
    asyncDataset.close();

    const pngPath = join(workDir, 'raster.png');
    const pngOut = gdal.drivers.get('PNG').createCopy(pngPath, mem);
    pngOut.close();
    assert.equal(readFileSync(pngPath).subarray(0, 4).toString('hex'), '89504e47');
    const jpegPath = join(workDir, 'raster.jpg');
    const jpegOut = gdal.drivers.get('JPEG').createCopy(jpegPath, mem);
    jpegOut.close();
    assert.equal(readFileSync(jpegPath).subarray(0, 2).toString('hex'), 'ffd8');
    mem.close();

    const ncPath = join(workDir, 'grid.nc');
    const netcdf = gdal.open(ncPath, 'w', 'netCDF', 2, 2, 1, gdal.GDT_Byte, ['FORMAT=NETCDF4']);
    netcdf.bands.get(1).pixels.write(0, 0, 2, 2, new Uint8Array([4, 3, 2, 1]));
    netcdf.close();
    const netcdfRead = gdal.open(ncPath);
    assert.equal(netcdfRead.driver.description, 'netCDF');
    assert.equal(netcdfRead.bands.get(1).pixels.get(1, 1), 1);
    netcdfRead.close();

    const jsonPath = join(workDir, 'points.geojson');
    const vector = gdal.open(jsonPath, 'w', 'GeoJSON');
    const layer = vector.layers.create('points', srs4326, gdal.wkbPoint);
    layer.fields.add(new gdal.FieldDefn('name', gdal.OFTString));
    layer.fields.add(new gdal.FieldDefn('rank', gdal.OFTInteger));
    const feature = new gdal.Feature(layer);
    feature.fields.set('name', 'OpenHarmony');
    feature.fields.set('rank', 42);
    feature.setGeometry(new gdal.Point(12.5, 34.5));
    layer.features.add(feature);
    vector.close();

    const vectorRead = gdal.open(jsonPath);
    const readLayer = vectorRead.layers.get(0);
    assert.equal(readLayer.features.count(), 1);
    const readFeature = readLayer.features.get(0);
    assert.deepEqual(readFeature.fields.toObject(), { name: 'OpenHarmony', rank: 42 });
    assert.equal(readFeature.getGeometry().toWKT(), 'POINT (12.5 34.5)');
    assert.equal(await readLayer.features.countAsync(), 1);
    vectorRead.close();

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        gdalVersion: gdal.version,
        bundled: gdal.bundled,
        drivers: gdal.drivers.count(),
        projected: { x: Math.round(transformed.x), y: Math.round(transformed.y) },
        geosBufferExpanded: true,
        rasterRoundTrip: true,
        vectorFields: { name: 'OpenHarmony', rank: 42 },
        asyncRoundTrip: true,
        formats: { gtiff: true, png: true, jpeg: true, netcdf4: true, geojson: true },
        wrapVrt: true,
        addon: 'openharmony-arm64',
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
