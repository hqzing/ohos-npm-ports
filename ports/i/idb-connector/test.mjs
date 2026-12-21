// @test-platforms: openharmony
// @test-platform-reason: Upstream idb-connector only supports IBM i (os400) and cannot install on desktop platforms; this port adds OpenHarmony arm64 installation, a source-built N-API prebuild, and functional checks on the target platform.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = 'idb-connector';
const portPackage = '@ohos-npm-ports/idb-connector';
const prebuildRelative = 'prebuilds/openharmony-arm64/db2ia.node';

export default function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/db2a.js');

  const api = requirePackage(upstream);
  assert.equal(typeof api, 'object');
  assert.equal(typeof api.dbconn, 'undefined', 'IBM i dbconn API is not compiled outside OS400');
  assert.equal(typeof api.dbstmt, 'undefined', 'IBM i dbstmt API is not compiled outside OS400');

  const expectedConstants = {
    SQL_FALSE: 0,
    SQL_TRUE: 1,
    SQL_NTS: -3,
    SQL_SUCCESS: 0,
    SQL_SUCCESS_WITH_INFO: 1,
    SQL_NO_DATA_FOUND: 100,
    SQL_NO_DATA: 100,
    SQL_ERROR: -1,
    SQL_INVALID_HANDLE: -2,
    SQL_STILL_EXECUTING: 2,
    SQL_NULL_DATA: -1,
    SQL_PARAM_INPUT: 1,
    SQL_PARAM_OUTPUT: 2,
    SQL_PARAM_INPUT_OUTPUT: 3,
    SQL_CHAR: 1,
    SQL_VARCHAR: 12,
    SQL_BLOB: 13,
    SQL_CLOB: 14,
    SQL_BOOLEAN: 16,
    SQL_DATALINK: -400,
    SQL_INTEGER: 4,
    SQL_BIGINT: 19,
    SQL_TIMESTAMP: 93,
    SQL_TYPE_TIMESTAMP: 93,
    SQL_HANDLE_ENV: 1,
    SQL_HANDLE_DBC: 2,
    SQL_HANDLE_STMT: 3,
    SQL_ATTR_AUTOCOMMIT: 10003,
    SQL_AUTOCOMMIT: 10003,
    SQL_AUTOCOMMIT_OFF: 0,
    SQL_AUTOCOMMIT_ON: 1,
    SQL_TXN_READ_COMMITTED: 3,
    SQL_DIAG_MESSAGE_TEXT: 6,
    SQL_FETCH_NEXT: 1,
    SQL_CURSOR_FORWARD_ONLY: 0,
    SQL_BIND_BY_COLUMN: 1,
    SQL_API_SQLTRANSACT: 23,
    IN: 1,
    OUT: 2,
    INOUT: 3,
    CLOB: 0,
    CHAR: 1,
    INT: 2,
    NULL: 3,
    NUMERIC: 4,
    BOOLEAN: 5,
    BLOB: 13,
    BINARY: -2,
  };
  for (const [name, value] of Object.entries(expectedConstants)) {
    assert.equal(api[name], value, `unexpected value for ${name}`);
  }
  assert.equal(api.IN, api.SQL_PARAM_INPUT);
  assert.equal(api.OUT, api.SQL_PARAM_OUTPUT);
  assert.equal(api.INOUT, api.SQL_PARAM_INPUT_OUTPUT);
  assert.equal(api.BLOB, api.SQL_BLOB);
  assert.equal(api.BINARY, api.SQL_BINARY);
  assert.equal(api.SQL_TYPE_TIMESTAMP, api.SQL_TIMESTAMP);
  const constantNames = Object.keys(api);
  assert.ok(constantNames.length >= 700, `expected the complete SQL constant table, got ${constantNames.length}`);
  assert.ok(
    Object.values(api).every((value) => typeof value === 'number' && Number.isFinite(value)),
    'all exported API values must be finite numeric SQL constants',
  );

  let nativeLoaded = false;
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.ok(!('install' in (pkg.scripts ?? {})), 'install script must be removed');
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'), 'package os must include openharmony');
    assert.ok(pkg.os.includes('os400'), 'upstream IBM i support must be preserved');
    assert.ok(Array.isArray(pkg.files), 'package files must be an array');
    assert.ok(
      pkg.files.some((entry) => entry === 'prebuilds' || entry === 'prebuilds/'),
      'prebuilds must be published',
    );
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    assert.equal(typeof pkg.dependencies?.['node-addon-api'], 'string');
    assert.equal(existsSync(join(packageDir, 'build')), false, 'local build tree must not be published');
    assert.equal(existsSync(join(packageDir, 'binding.gyp')), false, 'binding.gyp must not be published');
    assert.equal(existsSync(join(packageDir, 'node_modules')), false, 'node_modules must not be published');
    assert.ok(existsSync(join(packageDir, 'prebuilds', 'os400-ppc64', 'db2ia.node')),
      'upstream IBM i prebuild must be preserved');

    const prebuild = join(packageDir, ...prebuildRelative.split('/'));
    assert.ok(existsSync(prebuild), `missing OpenHarmony prebuild: ${prebuild}`);
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');

    const packageRequire = createRequire(manifestPath);
    assert.ok(
      Object.keys(packageRequire.cache).some((file) => resolve(file) === resolve(prebuild)),
      'node-gyp-build did not load the packaged OpenHarmony prebuild',
    );
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.includes(resolve(prebuild).replaceAll('\\', '/')),
      `OpenHarmony prebuild is missing from loaded shared objects: ${sharedObjects.join(', ')}`,
    );

    // The non-IBM i N-API entry point has no native DB2 exports; check it in a
    // fresh process so the shared SQL constants are not already attached.
    const rawResult = run(
      process.execPath,
      [
        '-e',
        `const addon = require(${JSON.stringify(prebuild)}); process.stdout.write(JSON.stringify({ type: typeof addon, keys: Object.keys(addon) }));`,
      ],
      { capture: true },
    );
    const raw = JSON.parse(rawResult.stdout);
    assert.equal(raw.type, 'object');
    assert.deepEqual(raw.keys, [], 'non-IBM i addon must not register native DB2 classes');
    nativeLoaded = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      main: pkg.main,
      constantCount: constantNames.length,
      knownConstants: true,
      nativeLoaded,
      nativePrebuild: prebuildRelative,
    },
    assets: [],
  };
}
