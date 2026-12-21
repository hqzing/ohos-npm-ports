// @test-platforms: openharmony
// @test-platform-reason: Upstream 1.13.0 publishes native prebuilds only for win32-x64, linux-x64, and darwin-arm64; this port adds the source-built OpenHarmony arm64 addon, so functional verification targets OpenHarmony while desktop optional prebuilds stay unchanged.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@mattnucc/gribberish';
const portPackage = '@ohos-npm-ports/mattnucc-gribberish';
const nativeBinary = 'gribberish-js.openharmony-arm64.node';

// Minimal 242-byte GRIB2 (2x4 LCC grid, complex packing with a bitmap) and
// 1056-byte GRIB1 (eight 4x4 soil messages) fixtures from upstream test-data.
const PEVAP_FIXTURE = Buffer.from(
  'R1JJQgAAAAIAAAAAAAAA8gAAABUBAAcAAAIBAQfqCgkMAAAAAQAAAFEDAAAAAAgAAAAeBgAAAAAAAAAAAAAAAAAAAAAAAAQAAAACAUKKyw4knNg4Akt2oA+lbqAALcbAAC3GwABAAkt2oAJLdqCFXUqAAAAAAAAAADoEAAAACAEoAgCGAAAAAQAAAFMBAAAAAAD/AAAAAAAH6goNAAAAAQAAAAABAgEAAAAB/wAAAAAAAAAvBQAAAAMAAkQIQAAAAIACAAABAGJY0Zr/////AAAAAQYAAAAAAwEAAAADAAAAAAcGAEoAAAAIB4AAADc3Nzc=',
  'base64',
);
const GRIB1_FIXTURE = Buffer.from(
  'R1JJQgAAhAEAADSAYp7/gItwAAcaAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3R1JJQgAAhAEAADSAYpL/gCdwAAcaAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3R1JJQgAAhAEAADSAYpL/gChwBxwaAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3R1JJQgAAhAEAADSAYp7/gKpwBxwaAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3R1JJQgAAhAEAADSAYpL/gClwHGQaAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3R1JJQgAAhAEAADSAYp7/gCpwZP8aAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3R1JJQgAAhAEAADSAYp7/gOxwZP8aAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3R1JJQgAAhAEAADSAYp7/gLdwHGQaAhMAAAEAAAAAAAAVAAAAAAAAAAAAAAAAAAAAAQECBAEwMDAxAAAAAAAgAP8AAAQABAAD6AAAAICAA+gAC7gD6AKbAAAAAAAAACQIgAgAAAAADAABACADAEAFAGAHAIAJAKALAMANAOAPAAA3Nzc3',
  'base64',
);

function expectedReversedRows(values, rows, cols) {
  const result = [];
  for (let row = rows - 1; row >= 0; row--) {
    result.push(...values.slice(row * cols, (row + 1) * cols));
  }
  return result;
}

export default async function test({
  importPackage,
  requirePackage,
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

  const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
  assert.match(loader, /process\.platform === 'openharmony'/);
  assert.ok(loader.includes(`require('./${nativeBinary}')`));
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.equal(pkg.exports['.'].default, './index.js');
  assert.equal(pkg.exports['./zarr'].default, './zarr.mjs');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.packageManager, undefined, 'packageManager must not require Yarn 4');
    assert.equal(pkg.publishConfig, undefined, 'publishConfig must be removed');
    assert.ok(Array.isArray(pkg.files), 'files must remain an array');
    for (const file of [
      nativeBinary,
      'index.js',
      'index.d.ts',
      'browser.mjs',
      'wasm.mjs',
      'zarr.mjs',
      'zarr-codec.mjs',
      'wasm/gribberish.js',
      'wasm/gribberish_bg.wasm',
    ]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.deepEqual(Object.keys(pkg.optionalDependencies ?? {}).sort(), [
      '@mattnucc/gribberish-darwin-arm64',
      '@mattnucc/gribberish-linux-x64-gnu',
      '@mattnucc/gribberish-win32-x64-msvc',
    ]);
    for (const [name, range] of Object.entries(pkg.optionalDependencies)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must keep the upstream version`);
    }

    const bindingPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(bindingPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(
      stat.isFile() && !stat.isSymbolicLink() && stat.size > 0,
      'OpenHarmony binding must be a non-empty regular file',
    );
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
    assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
    const wasm = readFileSync(join(packageDir, 'wasm/gribberish_bg.wasm'));
    assert.deepEqual([...wasm.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d], 'browser WASM must stay valid');
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  for (const name of [
    'GribMessage',
    'GribMessageFactory',
    'GribMessageMetadataFactory',
    'adjustLatitudeValues',
    'adjustLongitudeValues',
    'decodeZarrChunk',
    'parseGribIndex',
    'parseMessagesFromBuffer',
  ]) {
    assert.equal(typeof api[name] === 'function' || typeof api[name] === 'object', true, `missing CJS export ${name}`);
    assert.ok(name in esmApi, `missing ESM export ${name}`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const pevapMessages = api.parseMessagesFromBuffer(PEVAP_FIXTURE);
  assert.equal(pevapMessages.length, 1);
  const pevapMessage = pevapMessages[0];
  assert.equal(pevapMessage.key, 'PEVAP:202610122300:0 in surface:accumulation forecast');
  assert.equal(pevapMessage.varAbbrev, 'PEVAP');
  assert.equal(pevapMessage.varName, 'potentialevaporation');
  assert.equal(pevapMessage.units, 'kg m-2');
  assert.deepEqual(pevapMessage.gridShape, { rows: 2, cols: 4 });
  assert.equal(pevapMessage.hasBitmap, true);
  assert.equal(pevapMessage.isRegularGrid, false);
  assert.equal(pevapMessage.perturbationNumber, null);
  assert.equal(pevapMessage.numberOfEnsembleMembers, null);
  assert.equal(pevapMessage.referenceDate.toISOString(), '2026-10-09T12:00:00.000Z');
  assert.equal(pevapMessage.forecastDate.toISOString(), '2026-10-12T23:00:00.000Z');
  assert.equal(pevapMessage.forecastEndDate.toISOString(), '2026-10-13T00:00:00.000Z');
  assert.equal(pevapMessage.crs, 'EPSG:2154');
  assert.match(pevapMessage.proj, /^\+proj=lcc /);
  assert.equal(pevapMessage.data.length, 8);
  assert.ok(Number.isNaN(pevapMessage.data[0]));
  assert.equal(pevapMessage.data[1], 57700);
  assert.equal(pevapMessage.data[4], 54500);
  assert.equal(pevapMessage.latlng.latitude.length, 8);
  assert.equal(pevapMessage.latlng.longitude.length, 8);
  assert.ok(pevapMessage.latlng.latitude[0] > 21 && pevapMessage.latlng.latitude[0] < 22);
  assert.ok(pevapMessage.latlng.longitude[0] > -123 && pevapMessage.latlng.longitude[0] < -122);

  const parsedSingle = api.GribMessage.parseFromBuffer(PEVAP_FIXTURE, 0);
  assert.equal(parsedSingle.key, pevapMessage.key);
  assert.equal(parsedSingle.varAbbrev, 'PEVAP');
  assert.deepEqual(Array.from(parsedSingle.data), Array.from(pevapMessage.data));

  const factory = api.GribMessageFactory.fromBuffer(PEVAP_FIXTURE);
  assert.deepEqual(factory.availableMessages, [pevapMessage.key]);
  assert.equal(factory.getMessage(pevapMessage.key).varAbbrev, 'PEVAP');
  const metadataFactory = api.GribMessageMetadataFactory.fromBuffer(PEVAP_FIXTURE);
  assert.deepEqual(metadataFactory.availableMessages, [pevapMessage.key]);
  assert.equal(metadataFactory.getMessage(pevapMessage.key).varAbbrev, 'PEVAP');

  const expectedNorthData = expectedReversedRows(pevapMessage.data, 2, 4);
  assert.deepEqual(Array.from(pevapMessage.dataAdjusted(false, true)), expectedNorthData);
  assert.deepEqual(Array.from(pevapMessage.dataAdjusted(false, false)), Array.from(pevapMessage.data));
  assert.deepEqual(Array.from(pevapMessage.dataAdjusted(false)), Array.from(pevapMessage.data));
  const expectedNorthLat = expectedReversedRows(pevapMessage.latlng.latitude, 2, 4);
  const expectedNorthLon = expectedReversedRows(pevapMessage.latlng.longitude, 2, 4);
  assert.deepEqual(Array.from(pevapMessage.latlngAdjusted(false, true).latitude), expectedNorthLat);
  assert.deepEqual(Array.from(pevapMessage.latlngAdjusted(false, true).longitude), expectedNorthLon);
  assert.deepEqual(Array.from(pevapMessage.latlngAdjusted(true, true).longitude), expectedNorthLon);
  assert.deepEqual(Array.from(pevapMessage.latlngAdjusted(false).latitude), Array.from(pevapMessage.latlng.latitude));

  const grib1Messages = api.parseMessagesFromBuffer(GRIB1_FIXTURE);
  assert.equal(grib1Messages.length, 8);
  assert.deepEqual(grib1Messages.map((message) => message.varAbbrev), [
    'stl1',
    'swvl1',
    'swvl2',
    'stl2',
    'swvl3',
    'swvl4',
    'stl4',
    'stl3',
  ]);
  assert.deepEqual(grib1Messages[0].gridShape, { rows: 4, cols: 4 });
  assert.deepEqual(grib1Messages[0].data, Array.from({ length: 16 }, (_, index) => index));
  assert.equal(grib1Messages[0].units, 'K');
  const grib1Factory = api.GribMessageFactory.fromBuffer(GRIB1_FIXTURE);
  assert.deepEqual(
    [...grib1Factory.availableMessages].sort(),
    grib1Messages.map((message) => message.key).sort(),
  );
  const grib1FactoryKey = grib1Factory.availableMessages[0];
  assert.equal(grib1Factory.getMessage(grib1FactoryKey).key, grib1FactoryKey);

  const globalLongitudes = Array.from({ length: 720 }, (_, index) => index * 0.5);
  const wrappedLongitudes = api.adjustLongitudeValues(globalLongitudes);
  assert.equal(wrappedLongitudes[0], -180);
  assert.equal(wrappedLongitudes[719], 179.5);
  for (let index = 1; index < wrappedLongitudes.length; index++) {
    assert.ok(wrappedLongitudes[index] > wrappedLongitudes[index - 1]);
  }
  const regionalLongitudes = Array.from({ length: 100 }, (_, index) => 200 + index * 0.25);
  assert.deepEqual(api.adjustLongitudeValues(regionalLongitudes), regionalLongitudes);
  assert.deepEqual(api.adjustLatitudeValues([1, 2, 3]), [3, 2, 1]);
  assert.deepEqual(api.adjustLatitudeValues([3, 2, 1]), [3, 2, 1]);

  const noaaEntries = api.parseGribIndex(
    '1:0:d=2023072206:TMP:2 m above ground:1 hour fcst:\n' +
      '2:100:d=2023072206:UGRD:10 m above ground:1 hour fcst:',
    250,
  );
  assert.equal(noaaEntries.length, 2);
  assert.equal(noaaEntries[0].messageNumber, 1);
  assert.equal(noaaEntries[0].offset, 0);
  assert.equal(noaaEntries[0].length, 100);
  assert.equal(noaaEntries[0].var, 'TMP');
  assert.equal(noaaEntries[0].level, '2 m above ground');
  assert.equal(noaaEntries[0].forecastTime, '1 hour fcst');
  assert.equal(noaaEntries[0].referenceDate.toISOString(), '2023-07-22T06:00:00.000Z');
  assert.deepEqual(noaaEntries[0].extra, []);
  assert.deepEqual(noaaEntries[0].keys, {});
  assert.equal(noaaEntries[1].offset, 100);
  assert.equal(noaaEntries[1].length, 150);
  assert.equal(noaaEntries[1].var, 'UGRD');

  const noaaSingle = api.parseGribIndex('1:0:d=2026101223:PEVAP:surface:3 hour acc fcst:', PEVAP_FIXTURE.length);
  assert.equal(noaaSingle.length, 1);
  assert.equal(noaaSingle[0].length, PEVAP_FIXTURE.length);
  const rangedMessage = api.GribMessage.parseFromBuffer(
    PEVAP_FIXTURE.subarray(noaaSingle[0].offset, noaaSingle[0].offset + noaaSingle[0].length),
    0,
  );
  assert.equal(rangedMessage.varAbbrev, 'PEVAP');

  const ecmwfEntries = api.parseGribIndex(
    '{"domain": "g", "date": "20260610", "time": "0000", "step": "3", "levtype": "sfc", "param": "2t", "_offset": 0, "_length": 224}',
  );
  assert.equal(ecmwfEntries.length, 1);
  assert.equal(ecmwfEntries[0].messageNumber, 1);
  assert.equal(ecmwfEntries[0].offset, 0);
  assert.equal(ecmwfEntries[0].length, 224);
  assert.equal(ecmwfEntries[0].var, '2t');
  assert.equal(ecmwfEntries[0].forecastTime, '3');
  assert.equal(ecmwfEntries[0].referenceDate.toISOString(), '2026-06-10T00:00:00.000Z');
  assert.deepEqual(ecmwfEntries[0].keys, {
    param: '2t',
    time: '0000',
    levtype: 'sfc',
    step: '3',
    domain: 'g',
    date: '20260610',
  });

  const zarrValues = api.decodeZarrChunk(PEVAP_FIXTURE);
  assert.ok(zarrValues instanceof Float64Array);
  assert.deepEqual(Array.from(zarrValues), Array.from(pevapMessage.data));
  assert.deepEqual(Array.from(api.decodeZarrChunk(PEVAP_FIXTURE, 'latitude')), Array.from(pevapMessage.latlng.latitude));
  assert.deepEqual(Array.from(api.decodeZarrChunk(PEVAP_FIXTURE, 'longitude')), Array.from(pevapMessage.latlng.longitude));
  assert.deepEqual(
    Array.from(api.decodeZarrChunk(PEVAP_FIXTURE, undefined, false, true)),
    expectedNorthData,
  );

  const zarr = await importPackage(`${upstream}/zarr`);
  for (const name of ['GribberishCodec', 'loadGribberishCodec', 'registerGribberishCodec']) {
    assert.equal(typeof zarr[name], 'function', `missing zarr export ${name}`);
  }
  const CodecClass = await zarr.loadGribberishCodec();
  assert.equal(CodecClass, zarr.GribberishCodec);
  const codec = new zarr.GribberishCodec(
    { var: null, adjust_longitude_range: false, north_up: false },
    { dataType: 'float64', shape: [2, 4] },
  );
  const decoded = codec.decode(PEVAP_FIXTURE);
  assert.deepEqual(decoded.shape, [2, 4]);
  assert.deepEqual(decoded.stride, [4, 1]);
  assert.ok(decoded.data instanceof Float64Array);
  assert.deepEqual(Array.from(decoded.data), Array.from(pevapMessage.data));
  const float32Codec = new zarr.GribberishCodec({}, { dataType: 'float32', shape: [2, 4] });
  const float32Decoded = float32Codec.decode(PEVAP_FIXTURE);
  assert.ok(float32Decoded.data instanceof Float32Array);
  assert.equal(float32Decoded.data.length, 8);
  assert.throws(() => codec.encode(), /read-only/i);
  assert.throws(
    () => new zarr.GribberishCodec({ unknown: true }, { dataType: 'float64', shape: [2, 4] }),
    /Unknown gribberish codec configuration key: unknown/,
  );
  assert.throws(
    () => new zarr.GribberishCodec({}, { dataType: 'int32', shape: [2, 4] }),
    /float32 or float64/,
  );
  const registry = new Map();
  zarr.registerGribberishCodec(registry);
  assert.equal(registry.has('gribberish'), true);
  assert.equal(await registry.get('gribberish')({}), zarr.GribberishCodec);

  const browserZarr = await import(pathToFileURL(join(packageDir, 'zarr.browser.mjs')).href);
  await browserZarr.loadGribberishCodec({
    wasmUrl: readFileSync(join(packageDir, 'wasm/gribberish_bg.wasm')),
  });
  const browserCodec = new browserZarr.GribberishCodec({}, { dataType: 'float64', shape: [2, 4] });
  const browserDecoded = browserCodec.decode(PEVAP_FIXTURE);
  assert.deepEqual(Array.from(browserDecoded.data), Array.from(pevapMessage.data));

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      pevapVar: pevapMessage.varAbbrev,
      pevapShape: pevapMessage.gridShape,
      pevapDataLength: pevapMessage.data.length,
      grib1Messages: grib1Messages.length,
      grib1FirstVar: grib1Messages[0].varAbbrev,
      indexEntries: noaaEntries.length + ecmwfEntries.length,
      zarrValues: zarrValues.length,
      wasmValues: browserDecoded.data.length,
    },
    assets: [],
  };
}
