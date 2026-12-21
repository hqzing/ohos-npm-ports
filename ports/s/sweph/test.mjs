import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'sweph';
const portPackage = '@ohos-npm-ports/sweph';

function assertClose(actual, expected, tolerance, label) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function assertAarch64Elf(file, label) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label}: not an ELF file`);
  assert.equal(header[4], 2, `${label}: must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${label}: must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${label}: must target AArch64`);
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const pkgPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRoot = dirname(resolvePackage(upstream));
  assert.equal(packageRoot, dirname(pkgPath));

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes('prebuilds/openharmony-arm64/sweph.node'),
      'OpenHarmony prebuild must be listed in package files',
    );
    for (const platform of ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64', 'openharmony-arm64']) {
      const prebuild = join(packageRoot, 'prebuilds', platform, 'sweph.node');
      assert.ok(existsSync(prebuild), `missing ${platform} prebuild`);
      assert.equal(lstatSync(prebuild).isFile(), true, `${platform} prebuild must be a regular file`);
    }
    if (process.platform === 'openharmony') {
      const ohosPrebuild = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'sweph.node');
      const stat = lstatSync(ohosPrebuild);
      assert.equal(stat.isSymbolicLink(), false, 'OpenHarmony prebuild must be a regular file');
      assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
      assertAarch64Elf(ohosPrebuild, 'OpenHarmony prebuild');
      assert.equal(
        existsSync(join(packageRoot, 'build')),
        false,
        'the port package must not include local build outputs',
      );
    }
  }

  const sweph = requirePackage(upstream);
  assert.equal(typeof sweph.calc, 'function');
  assert.equal(typeof sweph.calc_ut, 'function');
  assert.equal(typeof sweph.julday, 'function');
  assert.equal(typeof sweph.version, 'function');
  assert.equal(sweph.default, sweph.sweph);
  assert.equal(sweph.sweph.calc, sweph.calc);
  assert.equal(sweph.constants.SE_SUN, 0);
  assert.equal(sweph.constants.SE_MOON, 1);
  assert.match(Function.prototype.toString.call(sweph.calc), /\[native code\]/);
  const libraryVersion = sweph.version();
  assert.equal(libraryVersion, '2.10.04');

  if (process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/prebuilds/openharmony-arm64/sweph.node')),
      `OpenHarmony addon was not loaded: ${JSON.stringify(loaded)}`,
    );
  }

  const c = sweph.constants;
  const jd = sweph.julday(2000, 1, 1, 12, c.SE_GREG_CAL);
  assert.equal(jd, 2451545);
  assert.deepEqual(sweph.revjul(jd, c.SE_GREG_CAL), { year: 2000, month: 1, day: 1, hour: 12 });
  assert.equal(sweph.day_of_week(jd), 5);
  const utc = sweph.utc_to_jd(2000, 1, 1, 12, 0, 0, c.SE_GREG_CAL);
  assert.equal(utc.flag, 0);
  assert.equal(utc.error, '');
  assertClose(utc.data[0], 2451545.0007428704, 1e-6, 'jd_et');
  assertClose(utc.data[1], 2451545.00000411, 1e-6, 'jd_ut');

  const flags = c.SEFLG_MOSEPH | c.SEFLG_SPEED;
  const sun = sweph.calc_ut(jd, c.SE_SUN, flags);
  assert.equal(sun.flag, flags);
  assert.equal(sun.error, '');
  assert.equal(sun.data.length, 6);
  assertClose(sun.data[0], 280.36891967534325, 1e-6, 'Sun longitude');
  assertClose(sun.data[1], 0.00023232651435007193, 1e-6, 'Sun latitude');
  assertClose(sun.data[2], 0.9833276448202024, 1e-6, 'Sun distance');
  assert.ok(sun.data[3] > 0, 'Sun longitude speed must be positive');

  const moon = sweph.calc_ut(jd, c.SE_MOON, flags);
  assert.equal(moon.flag, flags);
  assert.equal(moon.error, '');
  assertClose(moon.data[0], 223.3237754384098, 1e-6, 'Moon longitude');
  assertClose(moon.data[1], 5.170815468995209, 1e-6, 'Moon latitude');

  const houses = sweph.houses_ex2(jd, c.SE_GREG_CAL, 51.5, 0, 'P');
  assert.equal(houses.flag, 0);
  assert.equal(houses.data.houses.length, 12);
  assert.equal(houses.data.points.length, 8);
  assertClose(houses.data.houses[0], 24.287305086198064, 1e-6, 'Ascendant');
  assertClose(houses.data.points[1], 279.61108780028457, 1e-6, 'MC');

  assert.equal(sweph.house_name('P'), 'Placidus');
  assert.equal(sweph.get_planet_name(c.SE_SUN), 'Sun');
  assert.equal(sweph.get_planet_name(c.SE_MARS), 'Mars');
  assert.equal(sweph.degnorm(-90), 270);
  assert.equal(sweph.degnorm(450), 90);
  assertClose(sweph.radnorm(-Math.PI / 2), (3 * Math.PI) / 2, 1e-12, 'radnorm');
  const split = sweph.split_deg(123.456789, 1);
  assert.equal(split.degree, 123);
  assert.equal(split.minute, 27);
  assert.equal(split.second, 24);
  assert.equal(split.sign, 1);
  assertClose(sweph.deltat(jd), 0.00073876058949334, 1e-8, 'delta T');
  assertClose(sweph.get_ayanamsa_ut(jd), 24.740299994434963, 1e-6, 'ayanamsa');
  if (process.platform === 'win32') {
    assert.equal(sweph.get_library_path(), process.execPath);
  } else {
    assert.ok(sweph.get_library_path().endsWith('sweph.node'));
  }

  const invalid = sweph.calc_ut(1e20, c.SE_SUN, c.SEFLG_MOSEPH);
  assert.equal(invalid.flag, -1);
  assert.ok(invalid.error.length > 0, 'out-of-range calculation must report an error');
  assert.deepEqual(invalid.data, [0, 0, 0, 0, 0, 0]);
  assert.throws(() => sweph.calc_ut('2451545', c.SE_SUN, c.SEFLG_MOSEPH), TypeError);
  assert.throws(() => sweph.calc_ut(jd, c.SE_SUN), TypeError);

  const esm = await import(pathToFileURL(join(packageRoot, 'index.mjs')).href);
  assert.equal(typeof esm.default, 'object');
  assert.equal(esm.constants, esm.default.constants);
  assert.equal(esm.calc_ut, esm.default.calc_ut);
  assert.equal(esm.version(), libraryVersion);
  const esmSun = esm.calc_ut(jd, esm.constants.SE_SUN, flags);
  assert.equal(esmSun.flag, flags);
  assert.equal(esmSun.data[0], sun.data[0]);

  return {
    result: {
      libraryVersion,
      julianDay: jd,
      utcToJd: utc.data[1],
      sunLongitude: sun.data[0],
      moonLongitude: moon.data[0],
      ascendant: houses.data.houses[0],
      deltaT: sweph.deltat(jd),
      ayanamsa: sweph.get_ayanamsa_ut(jd),
      constants: Object.keys(c).length,
      nativeCjs: true,
      nativeEsm: true,
      errorHandling: true,
    },
    assets: [],
  };
}
