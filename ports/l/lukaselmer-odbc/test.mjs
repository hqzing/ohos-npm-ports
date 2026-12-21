// @test-platforms: openharmony
// @test-platform-reason: @lukaselmer/odbc requires the platform's unixODBC driver manager and upstream publishes no OpenHarmony or linux-arm64 prebuilt; the OpenHarmony test uses a locally installed SQLite ODBC driver while verified desktop prebuilds are shipped unchanged.
// @test-setup: true
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@lukaselmer/odbc';
const portPackage = '@ohos-npm-ports/lukaselmer-odbc';

export function setup({ run }) {
  // The test driver is only a consumer dependency; it is not shipped by the port.
  run('brew', ['install', '-y', 'sqliteodbc']);
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const bundleDir = join(packageDir, 'prebuilds', 'openharmony-arm64');
  for (const name of ['@lukaselmer+odbc.node', 'libodbc.so.2', 'libltdl.so.7']) {
    const stat = lstatSync(join(bundleDir, name));
    assert.equal(stat.isFile(), true, `${name} must be a regular file`);
    assert.equal(stat.isSymbolicLink(), false, `${name} must not be a symbolic link`);
    assert.ok(stat.size > 0, `${name} must not be empty`);
  }

  const sqliteodbcPrefix = run('brew', ['--prefix', 'sqliteodbc'], { capture: true }).stdout.trim();
  const configDir = mkdtempSync(join(tmpdir(), 'lukaselmer-odbc-port-test-'));
  const databasePath = join(configDir, 'port-test.sqlite');
  writeFileSync(
    join(configDir, 'odbcinst.ini'),
    `[SQLite3]\nDescription=SQLite3 ODBC Driver\nDriver=${join(sqliteodbcPrefix, 'lib', 'libsqlite3odbc.so')}\n`
  );
  writeFileSync(
    join(configDir, 'odbc.ini'),
    `[lukaselmer_odbc_port_test]\nDriver=SQLite3\nDatabase=${databasePath}\n`
  );
  process.env.ODBCSYSINI = configDir;
  process.env.ODBCINI = join(configDir, 'odbc.ini');

  const odbc = requirePackage(upstream);
  assert.equal(typeof odbc.connect, 'function');
  assert.equal(typeof odbc.pool, 'function');
  assert.equal(odbc.ODBCVER, 896);
  assert.equal(odbc.SQL_CHAR, 1);
  assert.equal(odbc.SQL_VARCHAR, 12);
  assert.equal(odbc.SQL_INTEGER, 4);
  assert.equal(odbc.SQL_BIGINT, -5);
  assert.equal(odbc.SQL_DOUBLE, 8);
  assert.equal(odbc.SQL_BIT, -7);
  assert.equal(odbc.SQL_TYPE_TIMESTAMP, 93);
  assert.equal(odbc.SQL_NO_NULLS, 0);
  assert.equal(odbc.SQL_COMMIT, 0);
  assert.equal(odbc.SQL_ROLLBACK, 1);

  const loadedMaps = readFileSync('/proc/self/maps', 'utf8');
  assert.ok(
    loadedMaps.includes(join(bundleDir, 'libodbc.so.2')),
    'bundled unixODBC driver manager was not loaded'
  );

  let connection;
  let pool;
  try {
    let missingError;
    try {
      await odbc.connect('DSN=lukaselmer_odbc_port_missing');
    } catch (error) {
      missingError = error;
    }
    assert.ok(missingError, 'connection to a missing DSN must fail');
    assert.ok(Array.isArray(missingError.odbcErrors) && missingError.odbcErrors.length > 0);
    assert.equal(missingError.odbcErrors[0].state, 'IM002');
    assert.match(missingError.message, /Error connecting to the database/);

    const callbackError = await new Promise((resolve) => {
      odbc.connect('DSN=lukaselmer_odbc_port_missing', (error, callbackConnection) => {
        assert.equal(callbackConnection, null);
        resolve(error);
      });
    });
    assert.equal(callbackError.odbcErrors[0].state, 'IM002');

    connection = await odbc.connect('DSN=lukaselmer_odbc_port_test;');
    assert.equal(connection.connected, true);

    let syntaxError;
    try {
      await connection.query('SELECT * FROM');
    } catch (error) {
      syntaxError = error;
    }
    assert.ok(syntaxError, 'invalid SQL must reject');
    assert.ok(Array.isArray(syntaxError.odbcErrors) && syntaxError.odbcErrors.length > 0);
    for (const diagnostic of syntaxError.odbcErrors) {
      assert.equal(typeof diagnostic.state, 'string');
      assert.equal(typeof diagnostic.message, 'string');
      assert.notEqual(diagnostic.message, '<No error information available>');
    }

    await connection.query(
      'CREATE TABLE ports (id INTEGER PRIMARY KEY, name VARCHAR(32), value INTEGER)'
    );
    const inserted = await connection.query(
      'INSERT INTO ports (name, value) VALUES (?, ?)',
      ['alpha', 42]
    );
    assert.equal(inserted.count, 1);
    const secondInsert = await connection.query(
      'INSERT INTO ports (name, value) VALUES (?, ?)',
      ['beta', 7]
    );
    assert.equal(secondInsert.count, 1);

    const selected = await connection.query(
      'SELECT id, name, value FROM ports WHERE name = ?',
      ['alpha']
    );
    assert.equal(selected.length, 1);
    assert.equal(selected[0].name, 'alpha');
    assert.equal(selected[0].value, 42);
    assert.deepEqual(
      selected.columns.map((column) => column.name),
      ['id', 'name', 'value']
    );
    assert.equal(selected.columns[1].dataType, odbc.SQL_VARCHAR);
    assert.deepEqual(selected.parameters, ['alpha']);

    const callbackRows = await new Promise((resolve, reject) => {
      connection.query(
        'SELECT value FROM ports WHERE name = ?',
        ['alpha'],
        (error, rows) => (error ? reject(error) : resolve(rows))
      );
    });
    assert.equal(callbackRows[0].value, 42);

    const statement = await connection.createStatement();
    try {
      await statement.prepare('SELECT ? + ? AS total');
      await statement.bind([19, 23]);
      const computed = await statement.execute();
      assert.equal(computed[0].total, 42);
      assert.deepEqual(computed.parameters, [19, 23]);
    } finally {
      await statement.close();
    }

    const cursor = await connection.query(
      'SELECT id, name FROM ports ORDER BY id',
      [],
      { fetchSize: 1 }
    );
    let cursorNoData = false;
    try {
      const first = await cursor.fetch();
      assert.equal(first.length, 1);
      assert.equal(first[0].name, 'alpha');
      const second = await cursor.fetch();
      assert.equal(second.length, 1);
      assert.equal(second[0].name, 'beta');
      const end = await cursor.fetch();
      assert.equal(end.length, 0);
      cursorNoData = cursor.noData;
      assert.equal(cursorNoData, true);
    } finally {
      await cursor.close();
    }

    await connection.beginTransaction();
    await connection.query(
      'INSERT INTO ports (name, value) VALUES (?, ?)',
      ['rolled-back', 99]
    );
    await connection.rollback();
    const rollbackRows = await connection.query(
      'SELECT count(*) AS total FROM ports WHERE name = ?',
      ['rolled-back']
    );
    assert.equal(rollbackRows[0].total, 0);

    const tables = await connection.tables(null, null, null, null);
    assert.ok(tables.some((row) => row.TABLE_NAME === 'ports'));

    await connection.close();
    connection = null;

    pool = await odbc.pool({
      connectionString: 'DSN=lukaselmer_odbc_port_test;',
      initialSize: 1,
      incrementSize: 1,
      maxSize: 2,
    });
    const pooled = await pool.connect();
    try {
      const pooledRows = await pooled.query('SELECT count(*) AS total FROM ports');
      assert.equal(pooledRows[0].total, 2);
    } finally {
      await pooled.close();
    }
    await pool.close();
    pool = null;

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeBinding: true,
        bundledDriverManager: true,
        missingDsnState: missingError.odbcErrors[0].state,
        diagnosticCount: syntaxError.odbcErrors.length,
        queriedRow: selected[0].name,
        statementTotal: 42,
        cursorNoData,
        rollbackRemovedRow: true,
        poolQuery: true,
      },
      assets: [],
    };
  } finally {
    if (pool) await pool.close().catch(() => {});
    if (connection) await connection.close().catch(() => {});
    rmSync(configDir, { recursive: true, force: true });
  }
}
