// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: upstream @mapnik/mapnik ships native cores only for Linux and macOS, and this port adds OpenHarmony.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@mapnik/mapnik';
const portPackage = '@ohos-npm-ports/mapnik-mapnik';

function walkFiles(directory, entries = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`unexpected symbolic link: ${file}`);
    if (entry.isDirectory()) walkFiles(file, entries);
    else entries.push(file);
  }
  return entries;
}

function assertRegularFile(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
}

function renderAsync(map, image) {
  return new Promise((resolve, reject) => {
    map.render(image, {}, (error, rendered) => {
      if (error) reject(error);
      else resolve(rendered);
    });
  });
}

function renderGrid(map, mapnik) {
  return new Promise((resolve, reject) => {
    map.render(new mapnik.Grid(64, 64), { layer: 0, fields: ['name'] }, (error, grid) => {
      if (error) reject(error);
      else resolve(grid);
    });
  });
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
  run,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes(process.platform), `package os must support ${process.platform}`);
    assert.ok(Array.isArray(pkg.cpu) && pkg.cpu.includes(process.arch), `package cpu must support ${process.arch}`);
    const prebuildRoot = join(packageRoot, 'prebuilds', 'openharmony-arm64');
    const addon = join(prebuildRoot, '@mapnik+mapnik.node');
    assertRegularFile(addon);
    assertRegularFile(join(prebuildRoot, 'mapnik_settings.js'));
    const preinstall = readFileSync(join(packageRoot, 'scripts', 'preinstall.sh'), 'utf8');
    assert.match(preinstall, /PLATFORM.*openharmony/);
    const indexSource = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(indexSource, /process\.platform === 'openharmony'/);
    const settings = requirePackage(join(prebuildRoot, 'mapnik_settings.js'));
    for (const directory of [settings.paths.fonts, settings.paths.input_plugins]) {
      assert.ok(existsSync(directory), `missing settings path: ${directory}`);
    }
    for (const utility of [settings.paths.mapnik_index, settings.paths.shape_index]) {
      assertRegularFile(utility);
    }
    for (const plugin of [
      'csv.input',
      'geobuf.input',
      'geojson.input',
      'raster.input',
      'shape.input',
      'sqlite.input',
      'tiles.input',
      'topojson.input',
    ]) {
      assertRegularFile(join(prebuildRoot, 'lib', 'mapnik', 'input', plugin));
    }
    const files = walkFiles(prebuildRoot);
    assert.ok(files.every((file) => lstatSync(file).isFile()), 'OpenHarmony prebuilds must contain only regular files');
  }

  const mapnik = requirePackage(upstream);
  assert.equal(typeof mapnik.Map, 'function');
  assert.equal(typeof mapnik.Image, 'function');
  assert.equal(typeof mapnik.VectorTile, 'function');
  assert.equal(typeof mapnik.Projection, 'function');
  assert.match(mapnik.versions.mapnik, /^4\.4\./);
  for (const capability of ['grid', 'svg', 'cairo', 'png', 'jpeg', 'tiff', 'webp', 'threadsafe']) {
    assert.equal(mapnik.supports[capability], true, `missing Mapnik capability: ${capability}`);
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const expectedAddon = join(packageRoot, 'prebuilds', 'openharmony-arm64', '@mapnik+mapnik.node');
    assert.equal(mapnik.module_path, join(packageRoot, 'prebuilds', 'openharmony-arm64'));
    assert.ok(
      Object.keys(createRequire(import.meta.url).cache).includes(expectedAddon),
      'OpenHarmony prebuild was not loaded'
    );
  }

  mapnik.register_default_fonts();
  assert.ok(mapnik.fonts().includes('DejaVu Sans Book'));
  mapnik.register_default_input_plugins();
  const requiredPlugins = ['csv', 'geobuf', 'geojson', 'raster', 'shape', 'sqlite', 'tiles', 'topojson'];
  for (const plugin of requiredPlugins) {
    assert.ok(mapnik.datasources().includes(plugin), `missing datasource plugin: ${plugin}`);
  }

  const temporary = mkdtempSync(join(projectDir, '.mapnik-test-'));
  try {
    const geojson = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'square', value: 7 },
          geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] },
        },
        {
          type: 'Feature',
          properties: { name: 'point', value: 3 },
          geometry: { type: 'Point', coordinates: [5, 5] },
        },
      ],
    };
    const geojsonText = JSON.stringify(geojson);
    const geojsonPath = join(temporary, 'data.geojson');
    writeFileSync(geojsonPath, geojsonText);

    const datasource = new mapnik.Datasource({ type: 'geojson', inline: geojsonText });
    const featureset = datasource.featureset();
    const first = featureset.next();
    const second = featureset.next();
    assert.ok(first && second);
    assert.equal(featureset.next(), null);
    assert.deepEqual(first.attributes(), { name: 'square', value: 7 });
    assert.equal(JSON.parse(first.toJSON()).geometry.type, 'Polygon');
    assert.equal(second.attributes().name, 'point');

    const csv = new mapnik.Datasource({ type: 'csv', extent: '-180,-90,180,90', inline: 'x,y,name\n0,0,alpha\n1,1,beta' });
    const csvFeature = csv.featureset().next();
    assert.deepEqual(csvFeature.attributes(), { x: 0, y: 0, name: 'alpha' });
    assert.throws(() => new mapnik.Datasource({ type: 'shape' }), /Shape Plugin: missing <file> parameter/);

    const map = new mapnik.Map(64, 64, '+proj=longlat +datum=WGS84 +no_defs');
    map.fromStringSync(
      '<Map background-color="#ffffff"><Style name="poly"><Rule><PolygonSymbolizer fill="#ff0000"/></Rule></Style></Map>',
      { strict: true }
    );
    const layer = new mapnik.Layer('polygons', map.srs);
    layer.styles = ['poly'];
    layer.datasource = datasource;
    map.add_layer(layer);
    map.zoomAll();

    const png = map.renderSync();
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const rendered = mapnik.Image.fromBytesSync(png);
    assert.equal(rendered.width(), 64);
    assert.equal(rendered.height(), 64);
    const pixel = rendered.getPixel(32, 32, { get_color: true });
    assert.equal(pixel.r, 255);
    assert.equal(pixel.g, 0);
    assert.equal(pixel.b, 0);

    const pngPath = join(temporary, 'render.png');
    rendered.saveSync(pngPath);
    assert.equal(mapnik.Image.open(pngPath).width(), 64);

    const tiff = map.renderSync({ format: 'tiff' });
    assert.ok(tiff.length > 0 && (tiff.subarray(0, 4).toString('hex') === '49492a00' || tiff.subarray(0, 4).toString('hex') === '4d4d002a'));
    const webp = map.renderSync({ format: 'webp' });
    assert.equal(webp.subarray(0, 4).toString(), 'RIFF');
    assert.equal(webp.subarray(8, 12).toString(), 'WEBP');
    const jpeg = map.renderSync({ format: 'jpeg' });
    assert.equal(jpeg[0], 0xff);
    assert.equal(jpeg[1], 0xd8);

    const raster = new mapnik.Datasource({ type: 'raster', file: pngPath, lox: 0, loy: 0, hix: 10, hiy: 10 });
    assert.equal(raster.describe().geometry_type, 'raster');
    assert.ok(raster.featureset().next());

    const asyncImage = new mapnik.Image(64, 64);
    const renderedAsync = await renderAsync(map, asyncImage);
    assert.equal(renderedAsync.width(), 64);
    const grid = await renderGrid(map, mapnik);
    assert.equal(grid.painted(), true);

    const pdfPath = join(temporary, 'render.pdf');
    map.renderFileSync(pdfPath, { format: 'pdf' });
    const pdf = readFileSync(pdfPath);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');

    const transform = new mapnik.ProjTransform(
      new mapnik.Projection('epsg:4326'),
      new mapnik.Projection('epsg:3857')
    );
    const projected = transform.forward([0, 0]);
    const inverse = transform.backward(projected);
    assert.ok(Math.abs(projected[0]) < 1e-6 && Math.abs(projected[1]) < 1e-6);
    assert.ok(Math.abs(inverse[0]) < 1e-6 && Math.abs(inverse[1]) < 1e-6);

    const tile = new mapnik.VectorTile(0, 0, 0);
    tile.addGeoJSON(geojsonText, 'features');
    assert.equal(tile.empty(), false);
    assert.deepEqual(tile.names(), ['features']);
    assert.ok(tile.getData().length > 0);

    const inspect = run(process.execPath, [join(packageRoot, 'bin', 'mapnik-inspect.js'), geojsonPath], {
      cwd: projectDir,
      capture: true,
    });
    assert.match(inspect.stdout, /features/);

    const index = run(process.execPath, [join(packageRoot, 'bin', 'mapnik-index.js'), '--files', geojsonPath], {
      cwd: projectDir,
      capture: true,
    });
    assert.equal(index.code, 0);
    assert.ok(existsSync(`${geojsonPath}.index`));

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        mapnikSeries: mapnik.versions.mapnik.split('.').slice(0, 2).join('.'),
        supports: {
          png: mapnik.supports.png,
          jpeg: mapnik.supports.jpeg,
          tiff: mapnik.supports.tiff,
          webp: mapnik.supports.webp,
          cairo: mapnik.supports.cairo,
          grid: mapnik.supports.grid,
          svg: mapnik.supports.svg,
          threadsafe: mapnik.supports.threadsafe,
        },
        fonts: mapnik.fonts().includes('DejaVu Sans Book'),
        plugins: requiredPlugins.filter((plugin) => mapnik.datasources().includes(plugin)),
        geojsonFeature: first.attributes(),
        csvFeature: csvFeature.attributes(),
        raster: raster.describe().geometry_type,
        pngHeader: png.subarray(0, 8).toString('hex'),
        pixel: [pixel.r, pixel.g, pixel.b, pixel.a],
        codecs: { jpeg: true, tiff: true, webp: true },
        pdf: pdf.subarray(0, 5).toString(),
        projection: true,
        vectorTile: tile.names(),
        gridPainted: grid.painted(),
        utilities: { inspect: true, index: true },
      },
      assets: [],
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
