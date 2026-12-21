import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const upstream = "@zaber/motion";
const portPackage = "@ohos-npm-ports/zaber-motion";
const requireFromTest = createRequire(import.meta.url);

export default async function test({ projectDir, mode, version, revision, requirePackage, run }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/lib/index.js');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node scripts/install.js');
    for (const relative of [
      'dist/lib/gateway/bindings.ohos.js',
      'dist/binding/wasm/zaber-motion-core.wasm',
      'scripts/install.js',
    ]) {
      const file = join(packageRoot, relative);
      assert.ok(existsSync(file), `missing packaged file ${relative}`);
      const stat = statSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${relative} must be a regular file`);
      assert.ok(stat.size > 0, `${relative} must not be empty`);
    }
    if (process.platform === 'openharmony') {
      run(process.execPath, [join(packageRoot, 'scripts/install.js')], { cwd: packageRoot });
    }
  }

  const zml = requirePackage(upstream);
  assert.equal(typeof zml.Library.checkVersion, 'function');
  assert.equal(typeof zml.UnitTable.convertUnits, 'function');
  assert.equal(typeof zml.Tools.listSerialPorts, 'function');
  assert.equal(typeof zml.ascii.Connection.openSerialPort, 'function');

  zml.Library.checkVersion();
  zml.Library.setLogOutput(zml.LogOutputMode.OFF);
  assert.equal(typeof zml.Library.isDeviceDbStoreEnabled(), 'boolean');
  zml.Library.disableDeviceDbStore();
  assert.equal(zml.Library.isDeviceDbStoreEnabled(), false);
  zml.Library.setIdlePollingPeriod(50);
  zml.Library.setIdlePollingPeriod(-1);
  zml.Library.setHostApplication('ohos-npm-ports-test');

  assert.equal(zml.UnitTable.convertUnits(1, zml.Length.METRES, zml.Length.MILLIMETRES), 1000);
  assert.equal(zml.UnitTable.convertUnits(2, zml.Length.INCHES, zml.Length.MILLIMETRES), 50.8);
  assert.equal(zml.UnitTable.getSymbol(zml.Length.METRES), 'm');
  assert.equal(zml.UnitTable.getUnit('m'), zml.Length.METRES);
  assert.throws(
    () => zml.UnitTable.convertUnits(1, zml.Length.METRES, zml.Time.SECONDS),
    zml.ConversionFailedException,
  );
  assert.throws(() => zml.UnitTable.getSymbol('not-a-unit'), zml.NoValueForKeyException);

  const serialPorts = await zml.Tools.listSerialPorts();
  assert.ok(Array.isArray(serialPorts), 'listSerialPorts must resolve to an array');
  const serialPortDetails = await zml.Tools.listSerialPortsDetails();
  assert.ok(Array.isArray(serialPortDetails), 'listSerialPortsDetails must resolve to an array');

  let serialPortFailure = '';
  try {
    await zml.ascii.Connection.openSerialPort('/dev/nonexistent-zaber-motion-port');
    assert.fail('opening a nonexistent serial port must reject');
  } catch (error) {
    assert.ok(error instanceof zml.MotionLibException, `expected a Zaber exception, got ${error}`);
    serialPortFailure = error.constructor.name;
  }
  assert.ok(serialPortFailure.length > 0, 'serial port failure did not report an exception type');

  const ascii = requirePackage(`${upstream}/ascii`);
  assert.equal(ascii.Connection, zml.ascii.Connection);
  const exceptions = requirePackage(`${upstream}/exceptions`);
  assert.equal(exceptions.MotionLibException, zml.MotionLibException);

  let openharmonyWasm = false;
  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    const loaded = Object.keys(requireFromTest.cache).map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/dist/lib/gateway/bindings.ohos.js')),
      'OpenHarmony must load the WASM binding adapter',
    );
    assert.ok(
      !loaded.some((file) => file.endsWith('/dist/lib/gateway/bindings.node.js')),
      'OpenHarmony must not load the native node-pre-gyp binding',
    );
    openharmonyWasm = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      versionCheck: true,
      unitConversion: true,
      unitTable: true,
      serialPortApis: true,
      exceptionMapping: true,
      serialPortFailure,
      openharmonyWasm,
    },
    assets: [],
  };
}
