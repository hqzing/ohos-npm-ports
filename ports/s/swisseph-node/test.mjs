// @test-platforms: win32,darwin,openharmony
// @test-platform-reason: Upstream 1.6.0 publishes prebuilds only for darwin-arm64, linux-x64, and win32-x64; this port adds openharmony-arm64, but the generic Linux consumer job also covers linux-arm64 where the upstream baseline has no binding, so functional verification runs on the platforms with matching prebuilds.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@swisseph/node';
const portPackage = '@ohos-npm-ports/swisseph-node';
const addonName = 'swisseph.node';
const prebuilds = [
  'prebuilds/darwin-arm64/swisseph.node',
  'prebuilds/linux-x64/swisseph.node',
  'prebuilds/win32-x64/swisseph.node',
];
const exportedFunctions = [
  'setEphemerisPath',
  'julianDay',
  'dateToJulianDay',
  'julianDayToDate',
  'calculatePosition',
  'calculateHouses',
  'findNextLunarEclipse',
  'findNextSolarEclipse',
  'solarEclipseWhere',
  'solarEclipseHow',
  'findNextSolarEclipseAt',
  'lunarEclipseHow',
  'findNextLunarEclipseAt',
  'horizontalCoordinates',
  'siderealTime',
  'getCelestialBodyName',
  'setSiderealMode',
  'setTopocentric',
  'getAyanamsa',
  'getAyanamsaExUt',
  'calculateRiseTransitSet',
  'calculateNodesAndApsides',
  'calculateFixedStar',
  'getFixedStarMagnitude',
  'close',
];
const nativeFunctions = [
  'set_ephe_path',
  'julday',
  'revjul',
  'calc_ut',
  'close',
  'get_planet_name',
  'lun_eclipse_when',
  'sol_eclipse_when_glob',
  'houses',
  'set_sid_mode',
  'set_topo',
  'get_ayanamsa_ut',
  'get_ayanamsa_ex_ut',
  'rise_trans',
  'sol_eclipse_where',
  'sol_eclipse_how',
  'sol_eclipse_when_loc',
  'lun_eclipse_how',
  'lun_eclipse_when_loc',
  'azalt',
  'sidtime',
  'nod_aps_ut',
  'fixstar2_ut',
  'fixstar2_mag',
];

function assertClose(actual, expected, tolerance, label) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function assertAarch64Elf(file, label) {
  const elf = readFileSync(file);
  assert.deepEqual([...elf.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label}: not an ELF file`);
  assert.equal(elf[4], 2, `${label}: must be a 64-bit ELF`);
  assert.equal(elf[5], 1, `${label}: must be little-endian`);
  assert.equal(elf.readUInt16LE(16), 3, `${label}: must be a shared object`);
  assert.equal(elf.readUInt16LE(18), 183, `${label}: must target AArch64`);
  assert.ok(elf.includes(Buffer.from('.note.ohos.ident')), `${label}: not linked for OpenHarmony`);
}

export default async function test({ requirePackage, resolvePackage, importPackage, mode, version, revision }) {
  const packageDir = dirname(dirname(resolvePackage(upstream)));
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'package.json files must be an array');
    for (const entry of ['dist', 'ephemeris', 'README.md', 'prebuilds']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    for (const entry of ['binding', 'binding.gyp', 'libswe', 'scripts']) {
      assert.ok(!pkg.files.includes(entry), `build-only entry must not be published: ${entry}`);
      assert.equal(existsSync(join(packageDir, entry)), false, `build-only entry must not be installed: ${entry}`);
    }
    assert.equal(pkg.scripts, undefined, 'build and lifecycle scripts must be removed');
    for (const dependency of ['node-addon-api', 'node-gyp-build', '@swisseph/core']) {
      assert.ok(pkg.dependencies?.[dependency], `runtime dependency missing: ${dependency}`);
    }
    for (const file of [...prebuilds, 'prebuilds/openharmony-arm64/swisseph.node']) {
      const fullPath = join(packageDir, file);
      assert.ok(existsSync(fullPath), `missing packaged prebuild: ${file}`);
      const stat = lstatSync(fullPath);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
      assert.ok(stat.size > 0, `${file} is empty`);
    }
    assert.equal(existsSync(join(packageDir, 'build')), false, 'local build tree must not be published');
  }

  if (process.platform === 'openharmony') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', addonName);
    const stat = lstatSync(prebuild);
    assert.equal(stat.isSymbolicLink(), false, 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    assertAarch64Elf(prebuild, 'OpenHarmony prebuild');
  }

  const swisseph = requirePackage(upstream);
  for (const name of exportedFunctions) {
    assert.equal(typeof swisseph[name], 'function', `missing API export: ${name}`);
  }

  const selectedPrebuild = join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`, addonName);
  assert.ok(existsSync(selectedPrebuild), `missing ${process.platform}-${process.arch} prebuild`);
  const native = requirePackage(selectedPrebuild);
  for (const name of nativeFunctions) {
    assert.equal(typeof native[name], 'function', `missing native binding: ${name}`);
  }
  assert.match(Function.prototype.toString.call(native.julday), /\[native code\]/);
  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.some((file) => file.endsWith(`/prebuilds/${process.platform}-${process.arch}/${addonName}`)),
    `native addon was not loaded from prebuilds: ${JSON.stringify(sharedObjects)}`,
  );

  assert.equal(swisseph.CalendarType.Gregorian, 1);
  assert.equal(swisseph.CalendarType.Julian, 0);
  assert.equal(swisseph.Planet.Sun, 0);
  assert.equal(swisseph.Planet.Moon, 1);
  assert.equal(swisseph.Asteroid.Chiron, 15);

  const jd = swisseph.julianDay(2000, 1, 1, 12, swisseph.CalendarType.Gregorian);
  assert.equal(jd, 2451545);
  assert.equal(swisseph.julianDay(2000, 1, 1, 12), jd);
  assert.equal(swisseph.dateToJulianDay(new Date('2000-01-01T12:00:00Z')), jd);
  const date = swisseph.julianDayToDate(jd);
  assert.equal(date.year, 2000);
  assert.equal(date.month, 1);
  assert.equal(date.day, 1);
  assert.equal(date.hour, 12);
  assert.equal(date.calendarType, swisseph.CalendarType.Gregorian);

  const moshierFlags = swisseph.CalculationFlag.MoshierEphemeris | swisseph.CalculationFlag.Speed;
  const sunMoshier = swisseph.calculatePosition(jd, swisseph.Planet.Sun, moshierFlags);
  assert.equal(sunMoshier.flags, moshierFlags);
  assertClose(sunMoshier.longitude, 280.36891967534325, 1e-6, 'Moshier Sun longitude');
  assertClose(sunMoshier.latitude, 0.00023232651435007193, 1e-6, 'Moshier Sun latitude');
  assertClose(sunMoshier.distance, 0.9833276448202024, 1e-6, 'Moshier Sun distance');
  assert.ok(sunMoshier.longitudeSpeed > 0, 'Sun longitude speed must be positive');

  const sun = swisseph.calculatePosition(jd, swisseph.Planet.Sun);
  assert.equal(sun.flags, swisseph.CommonCalculationFlags.DefaultSwissEphemeris);
  assertClose(sun.longitude, 280.3689186985535, 1e-6, 'Swiss Sun longitude');
  assertClose(sun.latitude, 0.00022741094526745014, 1e-6, 'Swiss Sun latitude');
  const moon = swisseph.calculatePosition(jd, swisseph.Planet.Moon);
  assertClose(moon.longitude, 223.3237512189285, 1e-6, 'Moon longitude');
  assertClose(moon.latitude, 5.170740644050405, 1e-6, 'Moon latitude');
  assertClose(moon.distance, 0.002689989157427101, 1e-6, 'Moon distance');
  const mars = swisseph.calculatePosition(jd, swisseph.Planet.Mars);
  assertClose(mars.longitude, 327.9633025592857, 1e-6, 'Mars longitude');
  const chiron = swisseph.calculatePosition(jd, swisseph.Asteroid.Chiron);
  assertClose(chiron.longitude, 251.61762351799186, 1e-6, 'Chiron longitude');

  const houses = swisseph.calculateHouses(jd, 51.5, 0, swisseph.HouseSystem.Placidus);
  assert.equal(houses.houseSystem, 'P');
  assert.equal(houses.cusps.length, 13);
  assertClose(houses.cusps[1], 24.287305086198064, 1e-6, 'Ascendant cusp');
  assertClose(houses.cusps[10], 279.61108780028457, 1e-6, 'MC cusp');
  assertClose(houses.ascendant, 24.287305086198064, 1e-6, 'Ascendant');
  assertClose(houses.mc, 279.61108780028457, 1e-6, 'MC');
  assertClose(houses.armc, 280.457072438026, 1e-6, 'ARMC');
  assertClose(houses.vertex, 188.47110559952188, 1e-6, 'Vertex');
  const wholeSign = swisseph.calculateHouses(jd, 40.7128, -74.006, swisseph.HouseSystem.WholeSign);
  assert.equal(wholeSign.houseSystem, 'W');
  assert.deepEqual(wholeSign.cusps.slice(1), [270, 300, 330, 0, 30, 60, 90, 120, 150, 180, 210, 240]);

  const lunarEclipse = swisseph.findNextLunarEclipse(swisseph.julianDay(2025, 1, 1));
  assertClose(lunarEclipse.maximum, 2460748.790811284, 1e-6, 'lunar eclipse maximum');
  assert.equal(lunarEclipse.isTotal(), true);
  assertClose(lunarEclipse.getTotalityDuration(), 1.0888797640800476, 1e-6, 'lunar totality duration');
  const solarEclipse = swisseph.findNextSolarEclipse(swisseph.julianDay(2025, 1, 1));
  assertClose(solarEclipse.maximum, 2460763.949601466, 1e-6, 'solar eclipse maximum');
  assert.equal(solarEclipse.isPartial(), true);
  assert.equal(solarEclipse.isTotal(), false);

  const solarWhere = swisseph.solarEclipseWhere(solarEclipse.maximum);
  assert.equal(solarWhere.type, 18);
  assertClose(solarWhere.longitude, -77.2128962440674, 1e-6, 'solar eclipse longitude');
  assertClose(solarWhere.latitude, 61.184259776461325, 1e-6, 'solar eclipse latitude');
  assert.equal(solarWhere.attributes.sarosSeries, 149);
  assertClose(solarWhere.attributes.nasaMagnitude, 0.9379800776303603, 1e-6, 'solar eclipse magnitude');

  const eclipsePlace = { longitude: 32.64, latitude: 25.69 };
  const localSolar = swisseph.findNextSolarEclipseAt(swisseph.julianDay(2027, 7, 1), eclipsePlace);
  assert.equal(localSolar.type, 8068);
  assertClose(localSolar.maximum, 2461619.9203576753, 1e-6, 'local solar eclipse maximum');
  assert.equal(localSolar.isTotal(), true);
  assert.equal(localSolar.isAnnular(), false);
  assert.equal(localSolar.isVisible(), true);
  assertClose(localSolar.centralDuration(), 380.74856847524643, 1e-3, 'local solar totality duration');
  assert.equal(localSolar.attributes.sarosSeries, 136);
  assert.equal(localSolar.attributes.sarosMember, 38);

  const solarHow = swisseph.solarEclipseHow(localSolar.maximum, eclipsePlace);
  assert.equal(solarHow.type, 133);
  assertClose(solarHow.attributes.magnitude, 1.0356117841043697, 1e-6, 'local solar magnitude');
  assertClose(solarHow.attributes.obscuration, 1.1663682489286067, 1e-6, 'local solar obscuration');

  const lunarHow = swisseph.lunarEclipseHow(lunarEclipse.maximum);
  assert.equal(lunarHow.type, 0);
  assertClose(lunarHow.attributes.umbralMagnitude, 1.1780582157185575, 1e-6, 'lunar umbral magnitude');
  assertClose(lunarHow.attributes.penumbralMagnitude, 2.259730266629505, 1e-6, 'lunar penumbral magnitude');
  assert.equal(lunarHow.attributes.sarosSeries, 123);

  const localLunar = swisseph.findNextLunarEclipseAt(swisseph.julianDay(2025, 1, 1), eclipsePlace);
  assert.equal(localLunar.type, 8384);
  assertClose(localLunar.maximum, 2460748.665623175, 1e-6, 'local lunar eclipse maximum');
  assert.equal(localLunar.isVisible(), true);
  assert.equal(localLunar.attributes.sarosSeries, 123);

  const horizontal = swisseph.horizontalCoordinates(
    jd,
    { longitude: 0, latitude: 51.5, altitude: 0 },
    [sunMoshier.longitude, sunMoshier.latitude, sunMoshier.distance],
  );
  assertClose(horizontal.azimuth, 179.21576983136106, 1e-6, 'azimuth');
  assertClose(horizontal.altitude, 15.464075606140511, 1e-6, 'altitude');
  assertClose(horizontal.apparentAltitude, 15.521977543564644, 1e-6, 'apparent altitude');
  assertClose(swisseph.siderealTime(jd), 18.697138162535065, 1e-6, 'sidereal time');

  assert.equal(swisseph.getCelestialBodyName(swisseph.Planet.Sun), 'Sun');
  assert.equal(swisseph.getCelestialBodyName(swisseph.Planet.Mars), 'Mars');
  assert.equal(swisseph.getCelestialBodyName(swisseph.Asteroid.Chiron), 'Chiron');

  swisseph.setSiderealMode(swisseph.SiderealMode.Lahiri);
  const ayanamsa = swisseph.getAyanamsa(jd);
  assertClose(ayanamsa, 23.85709235370888, 1e-6, 'ayanamsa');
  assertClose(swisseph.getAyanamsaExUt(jd, swisseph.CalculationFlag.SwissEphemeris), 23.85322248602912, 1e-6, 'extended ayanamsa');
  const siderealSun = swisseph.calculatePosition(
    jd,
    swisseph.Planet.Sun,
    swisseph.CalculationFlag.Sidereal | swisseph.CalculationFlag.Speed,
  );
  assert.equal(siderealSun.flags, 65858);
  assertClose(siderealSun.longitude, 256.51569621252435, 1e-6, 'sidereal Sun longitude');

  swisseph.setTopocentric(-74.006, 40.7128, 10);
  const topocentricMoon = swisseph.calculatePosition(
    jd,
    swisseph.Planet.Moon,
    swisseph.CalculationFlag.Topocentric | swisseph.CalculationFlag.Speed,
  );
  assert.equal(topocentricMoon.flags, 33026);
  assertClose(topocentricMoon.longitude, 223.71769104536438, 1e-6, 'topocentric Moon longitude');
  assertClose(topocentricMoon.latitude, 4.548221190476074, 1e-6, 'topocentric Moon latitude');

  const rise = swisseph.calculateRiseTransitSet(jd, swisseph.Planet.Sun, swisseph.RiseTransitFlag.Rise, -74.006, 40.7128, 10);
  assertClose(rise.time, 2451545.013716307, 1e-6, 'Sun rise time');
  assert.equal(rise.eventType, 0);
  const transit = swisseph.calculateRiseTransitSet(jd, swisseph.Planet.Sun, swisseph.RiseTransitFlag.UpperTransit, -74.006, 40.7128, 10);
  assertClose(transit.time, 2451545.2079223543, 1e-6, 'Sun transit time');
  assert.throws(
    () => swisseph.calculateRiseTransitSet(jd, swisseph.Planet.Sun, swisseph.RiseTransitFlag.Rise, 0, 89, 0),
    /circumpolar/,
  );

  const plutoNodes = swisseph.calculateNodesAndApsides(jd, swisseph.Planet.Pluto);
  assertClose(plutoNodes.ascendingNode.longitude, 110.53119170910837, 1e-6, 'Pluto ascending node');
  assertClose(plutoNodes.descendingNode.longitude, 289.9968917936022, 1e-6, 'Pluto descending node');
  assertClose(plutoNodes.perihelion.longitude, 226.609669846076, 1e-6, 'Pluto perihelion');
  assertClose(plutoNodes.aphelion.longitude, 44.02835447458288, 1e-6, 'Pluto aphelion');
  const marsOsculating = swisseph.calculateNodesAndApsides(
    jd,
    swisseph.Planet.Mars,
    swisseph.NodApsMethod.Osculating,
  );
  assertClose(marsOsculating.ascendingNode.longitude, 7.676947191042419, 1e-6, 'osculating Mars node');
  assertClose(marsOsculating.perihelion.longitude, 313.31416203241116, 1e-6, 'osculating Mars perihelion');

  const regulus = swisseph.calculateFixedStar('Regulus', jd);
  assert.equal(regulus.name, 'Regulus,alLeo');
  assert.equal(regulus.flags, swisseph.CommonCalculationFlags.DefaultSwissEphemeris);
  assertClose(regulus.longitude, 149.82904083405435, 1e-6, 'Regulus longitude');
  assertClose(regulus.latitude, 0.4648132184650942, 1e-6, 'Regulus latitude');
  const siriusMagnitude = swisseph.getFixedStarMagnitude('Sirius');
  assertClose(siriusMagnitude, -1.46, 1e-6, 'Sirius magnitude');
  assert.throws(() => swisseph.calculateFixedStar('NonexistentStar', jd), /could not find star name/i);

  swisseph.setEphemerisPath(join(packageDir, 'ephemeris'));
  assertClose(
    swisseph.calculatePosition(jd, swisseph.Planet.Sun).longitude,
    280.3689186985535,
    1e-6,
    'Sun longitude with explicit ephemeris path',
  );
  swisseph.setEphemerisPath(null);
  assertClose(
    swisseph.calculatePosition(jd, swisseph.Planet.Sun).longitude,
    280.3689186985535,
    1e-6,
    'Sun longitude with bundled ephemeris path',
  );

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.julianDay, 'function');
  assert.equal(esm.julianDay(2000, 1, 1, 12), jd);
  assert.equal(esm.Planet.Sun, 0);
  assert.equal(esm.default.julianDay(2000, 1, 1, 12), jd);

  assert.throws(() => swisseph.julianDay(Number.NaN, 1, 1), TypeError);
  assert.throws(() => swisseph.dateToJulianDay(new Date('invalid')), TypeError);

  const siderealTime = swisseph.siderealTime(jd);
  swisseph.close();

  return {
    result: {
      native: true,
      apiFunctions: exportedFunctions.length,
      julianDay: jd,
      sunLongitude: sunMoshier.longitude,
      swissSunLongitude: sun.longitude,
      moonLongitude: moon.longitude,
      marsLongitude: mars.longitude,
      chironLongitude: chiron.longitude,
      ascendant: houses.ascendant,
      lunarEclipseMaximum: lunarEclipse.maximum,
      solarEclipseMaximum: solarEclipse.maximum,
      localSolarDuration: localSolar.centralDuration(),
      fixedStar: regulus.name,
      fixedStarMagnitude: siriusMagnitude,
      ayanamsa,
      siderealTime,
      nodesAndApsides: true,
      riseTransitSet: true,
      esm: true,
      errors: true,
    },
    assets: [],
  };
}
