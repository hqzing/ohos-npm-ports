// @test-platforms: openharmony
// @test-platform-reason: The port ships a source-built OpenHarmony arm64 N-API addon while desktop installations keep compiling the upstream addon from source, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = 'node-firebird-native-api';
const portPackage = '@ohos-npm-ports/node-firebird-native-api';
const fixtureSource = fileURLToPath(new URL('./firebird-fixture-client.c', import.meta.url));

const namespaceExports = {
  Status: { STATE_WARNINGS: 1, STATE_ERRORS: 2, RESULT_ERROR: -1, RESULT_OK: 0 },
  PluginManager: { TYPE_PROVIDER: 1, TYPE_COUNT: 11 },
  ConfigManager: { DIR_BIN: 0, DIR_LIB: 3, DIR_COUNT: 17 },
  Statement: { PREPARE_PREFETCH_NONE: 0, FLAG_HAS_CURSOR: 1 },
  Auth: { AUTH_FAILED: -1, AUTH_SUCCESS: 0 },
  User: { OP_USER_ADD: 1, OP_USER_DROP_MAP: 6 },
  ExternalTrigger: { TYPE_BEFORE: 1, ACTION_DDL: 9 },
  XpbBuilder: { DPB: 1, TPB: 4 },
  TraceConnection: { KIND_DATABASE: 1, KIND_SERVICE: 2 },
  TraceTransaction: { ISOLATION_CONSISTENCY: 1, ISOLATION_CONCURRENCY: 2 },
  TraceTrigger: { TYPE_ALL: 0, TYPE_BEFORE: 1 },
  TracePlugin: { RESULT_SUCCESS: 0, SWEEP_STATE_PROGRESS: 4 },
  TraceFactory: { TRACE_EVENT_ATTACH: 0, TRACE_EVENT_MAX: 20 },
};

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
  run,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const prebuiltPath = join(packageDir, 'prebuilds', 'openharmony-arm64', 'addon.node');
  if (mode === 'overrides') {
    assert.equal(pkg.main, 'dist/lib/index.js');
    assert.equal(pkg.gypfile, true);
    assert.deepEqual(pkg.scripts, { install: 'node install.js' });
    for (const entry of [
      'dist/lib',
      'src/lib',
      'src/native',
      'binding.gyp',
      'install.js',
      'prebuilds',
      'README.md',
      'LICENSE.md',
    ]) {
      assert.ok(Array.isArray(pkg.files) && pkg.files.includes(entry), `missing published file entry: ${entry}`);
    }
    assert.ok(existsSync(join(packageDir, 'binding.gyp')), 'desktop source build requires binding.gyp');
    assert.ok(existsSync(join(packageDir, 'install.js')), 'install helper is missing');
    assert.equal(existsSync(join(packageDir, 'build')), false, 'local build outputs must not be published');
    assert.ok(existsSync(prebuiltPath), 'missing packaged OpenHarmony native addon');
    const stat = lstatSync(prebuiltPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    const header = readFileSync(prebuiltPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
    assert.equal(header[4], 2, 'addon must be 64-bit ELF');
    assert.equal(header[5], 1, 'addon must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');

    const loader = readFileSync(join(packageDir, 'dist', 'lib', 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes("require('../../prebuilds/openharmony-arm64/addon.node')"));
    assert.ok(loader.includes("case 'openharmony':"));
    const installer = readFileSync(join(packageDir, 'install.js'), 'utf8');
    assert.match(installer, /process\.platform === 'openharmony'/);
    assert.ok(installer.includes('prebuilds'));
  }

  const api = requirePackage(upstream);
  assert.equal(api.getDefaultLibraryFilename(), 'libfbclient.so');
  assert.equal(typeof api.getMaster, 'function');
  assert.equal(typeof api.disposeMaster, 'function');
  assert.equal(typeof api.queueEvent, 'function');
  assert.equal(typeof api.cancelEvent, 'function');
  assert.match(Function.prototype.toString.call(api.getMaster), /\[native code\]/);

  for (const [name, constants] of Object.entries(namespaceExports)) {
    assert.equal(typeof api[name], 'object', `missing runtime namespace export: ${name}`);
    for (const [key, value] of Object.entries(constants)) {
      assert.equal(api[name][key], value, `unexpected ${name}.${key}`);
    }
  }

  const loaded = process.report.getReport().sharedObjects.map((file) => {
    try {
      return realpathSync(file);
    } catch {
      return file;
    }
  });
  assert.ok(
    loaded.includes(realpathSync(prebuiltPath)),
    `loader did not select the packaged OpenHarmony addon: ${loaded.join(', ')}`,
  );

  assert.throws(
    () => api.getMaster('not-a-firebird-client-library'),
    /Cannot load Firebird client library/,
  );
  assert.throws(
    () => api.disposeMaster({}),
    /master argument must be an instance of Master/,
  );
  assert.throws(
    () => api.queueEvent({}, {}, [], () => {}),
    /master argument must be an instance of Master/,
  );

  const fixtureDir = mkdtempSync(join(projectDir, '.firebird-fixture-'));
  const fixtureLibrary = join(fixtureDir, 'libfbclient.so');
  let firstMaster;
  let secondMaster;
  let disposedMaster;
  try {
    run('cc', ['-shared', '-fPIC', '-o', fixtureLibrary, fixtureSource], {
      cwd: fixtureDir,
      capture: true,
    });
    assert.ok(existsSync(fixtureLibrary), 'failed to build the Firebird fixture client library');

    firstMaster = api.getMaster(fixtureLibrary);
    secondMaster = api.getMaster(fixtureLibrary);
    assert.equal(secondMaster.constructor.name, 'Master');
    for (const method of [
      'getStatusSync',
      'getStatusAsync',
      'getDispatcherSync',
      'getUtilInterfaceSync',
      'getProcessExitingSync',
      'serverModeSync',
    ]) {
      assert.equal(typeof secondMaster[method], 'function', `missing Master.${method}`);
    }
    const status = secondMaster.getStatusSync();
    assert.equal(status.constructor.name, 'Status');
    for (const method of ['initSync', 'getStateSync', 'disposeSync', 'cloneSync']) {
      assert.equal(typeof status[method], 'function', `missing Status.${method}`);
    }
    assert.equal(status.getStateSync(), 0);
    status.initSync();
    assert.equal(status.getStateSync(), 0);
    const clonedStatus = status.cloneSync();
    assert.equal(clonedStatus.constructor.name, 'Status');
    clonedStatus.disposeSync();
    status.disposeSync();

    const util = secondMaster.getUtilInterfaceSync();
    assert.equal(util.constructor.name, 'Util');
    for (const method of ['encodeDateSync', 'decodeDateSync', 'encodeTimeSync', 'getClientVersionSync']) {
      assert.equal(typeof util[method], 'function', `missing Util.${method}`);
    }
    assert.equal(util.encodeDateSync(2016, 10, 14), 57675);
    const year = new Uint32Array(1);
    const month = new Uint32Array(1);
    const day = new Uint32Array(1);
    util.decodeDateSync(57675, year, month, day);
    assert.deepEqual([...year, ...month, ...day], [2016, 10, 14]);
    assert.equal(util.encodeTimeSync(12, 34, 56, 789), 452960789);
    const hours = new Uint32Array(1);
    const minutes = new Uint32Array(1);
    const seconds = new Uint32Array(1);
    const fractions = new Uint32Array(1);
    util.decodeTimeSync(452960789, hours, minutes, seconds, fractions);
    assert.deepEqual(
      [...hours, ...minutes, ...seconds, ...fractions],
      [12, 34, 56, 789],
    );
    assert.equal(util.getClientVersionSync(), 5 << 8);

    const dispatcher = secondMaster.getDispatcherSync();
    assert.equal(dispatcher.constructor.name, 'Provider');
    dispatcher.addRefSync();
    assert.equal(dispatcher.releaseSync(), 1);
    assert.equal(dispatcher.releaseSync(), 0);
    assert.equal(secondMaster.serverModeSync(7), 7);
    assert.equal(secondMaster.getProcessExitingSync(), false);

    const asyncStatus = await secondMaster.getStatusAsync();
    assert.equal(asyncStatus.constructor.name, 'Status');
    assert.equal(asyncStatus.getStateSync(), 0);
    asyncStatus.disposeSync();
    assert.equal(await util.encodeDateAsync(2016, 10, 14), 57675);
    assert.equal(await util.getClientVersionAsync(), 5 << 8);

    assert.equal(api.disposeMaster(firstMaster), true);
    firstMaster = undefined;
    disposedMaster = secondMaster;
    assert.equal(api.disposeMaster(secondMaster), true);
    secondMaster = undefined;
    assert.equal(api.disposeMaster(disposedMaster), false);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeLoading: true,
        namespaceExports: Object.keys(namespaceExports).length,
        fixtureClient: true,
        encodeDate: 57675,
        decodeDate: true,
        timeRoundTrip: true,
        clientVersion: 5 << 8,
        providerRefcount: true,
        asyncApi: true,
        disposeMaster: true,
        errorHandling: true,
      },
      assets: [],
    };
  } finally {
    for (const master of [firstMaster, secondMaster]) {
      if (master) {
        try {
          api.disposeMaster(master);
        } catch {
          // Best-effort cleanup after a test failure.
        }
      }
    }
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}
