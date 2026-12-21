// @test-platforms: openharmony
// @test-platform-reason: ibm_db's OpenHarmony binding uses the bundled unixODBC driver manager because IBM publishes no linux-arm64 clidriver; the OpenHarmony test uses a locally installed SQLite ODBC driver while upstream desktop prebuilds are shipped unchanged.
// @test-setup: true
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function setup({ run }) {
  // The test driver is only a consumer dependency; it is not shipped by the port.
  run('brew', ['install', '-y', 'sqliteodbc']);
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage('ibm_db/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? '@ohos-npm-ports/ibm_db' : 'ibm_db');
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const bundleDir = join(packageDir, 'prebuilds', 'openharmony-arm64');
  for (const name of ['odbc_bindings.node', 'libodbc.so.2', 'libltdl.so.7']) {
    const stat = lstatSync(join(bundleDir, name));
    assert.equal(stat.isFile(), true, `${name} must be a regular file`);
    assert.equal(stat.isSymbolicLink(), false, `${name} must not be a symbolic link`);
    assert.ok(stat.size > 0, `${name} must not be empty`);
  }

  const sqliteodbcPrefix = run('brew', ['--prefix', 'sqliteodbc'], { capture: true }).stdout.trim();
  const configDir = mkdtempSync(join(tmpdir(), 'ibm-db-port-test-'));
  const databasePath = join(configDir, 'port-test.sqlite');
  writeFileSync(
    join(configDir, 'odbcinst.ini'),
    `[SQLite3]\nDescription=SQLite3 ODBC Driver\nDriver=${join(sqliteodbcPrefix, 'lib', 'libsqlite3odbc.so')}\n`
  );
  writeFileSync(
    join(configDir, 'odbc.ini'),
    `[ibm_db_port_test]\nDriver=SQLite3\nDatabase=${databasePath}\n`
  );
  process.env.ODBCSYSINI = configDir;
  process.env.ODBCINI = join(configDir, 'odbc.ini');

  let connection;
  let pool;
  try {
    const ibmdb = requirePackage('ibm_db');
    assert.equal(typeof ibmdb, 'function');
    assert.equal(typeof ibmdb.open, 'function');
    assert.equal(typeof ibmdb.openSync, 'function');
    assert.equal(typeof ibmdb.Database, 'function');
    assert.equal(typeof ibmdb.Pool, 'function');
    assert.equal(typeof ibmdb.ODBC, 'function');
    assert.equal(ibmdb.SQL_ATTR_PARAMSET_SIZE, 22);
    assert.equal(ibmdb.SQL_FILE_OVERWRITE, 16);
    assert.equal(ibmdb.FETCH_OBJECT, 4);
    assert.equal(ibmdb.FETCH_ARRAY, 3);

    const loadedMaps = readFileSync('/proc/self/maps', 'utf8');
    assert.ok(
      loadedMaps.includes(join(bundleDir, 'libodbc.so.2')),
      'bundled unixODBC driver manager was not loaded'
    );

    let missingError;
    try {
      await ibmdb.open('DSN=ibm_db_port_missing;');
    } catch (error) {
      missingError = error;
    }
    assert.ok(missingError, 'connection to a missing DSN must fail');
    assert.ok(missingError instanceof Error);
    assert.equal(missingError.sqlstate, 'IM002');
    assert.match(missingError.message, /Data source name not found/i);
    assert.match(missingError.error, /SQL_ERROR/);

    connection = await ibmdb.open('DSN=ibm_db_port_test;');
    assert.equal(connection.connected, true);

    await connection.query('CREATE TABLE port_items (id INTEGER PRIMARY KEY, name VARCHAR(32), value INTEGER)');

    const insertStmt = connection.prepareSync('INSERT INTO port_items (name, value) VALUES (?, ?)');
    assert.equal(insertStmt.bindSync(['alpha', 42]), true);
    const insertResult = insertStmt.executeSync();
    assert.equal(insertResult.constructor.name, 'ODBCResult');
    insertResult.closeSync();
    insertStmt.closeSync();

    const insertStmtAsync = await connection.prepare('INSERT INTO port_items (name, value) VALUES (?, ?)');
    try {
      assert.equal(await insertStmtAsync.executeNonQuery(['beta', 7]), 1);
    } finally {
      insertStmtAsync.closeSync();
    }

    const selected = await connection.query(
      'SELECT id, name, value FROM port_items WHERE name = ?',
      ['alpha']
    );
    assert.deepEqual(selected, [{ id: 1, name: 'alpha', value: 42 }]);

    connection.fetchMode = ibmdb.FETCH_ARRAY;
    const arrayRows = connection.querySync('SELECT id, name, value FROM port_items ORDER BY id');
    assert.deepEqual(arrayRows, [[1, 'alpha', 42], [2, 'beta', 7]]);
    connection.fetchMode = ibmdb.FETCH_OBJECT;

    const [cursor] = await connection.queryResult('SELECT id, name FROM port_items ORDER BY id');
    try {
      assert.deepEqual(cursor.getColumnNamesSync(), ['id', 'name']);
      assert.deepEqual(cursor.fetchAllSync(), [{ id: 1, name: 'alpha' }, { id: 2, name: 'beta' }]);
    } finally {
      cursor.closeSync();
    }

    await connection.beginTransaction();
    await connection.query('INSERT INTO port_items (name, value) VALUES (?, ?)', ['rolled-back', 99]);
    await connection.rollbackTransaction();
    const rollbackRows = await connection.query(
      'SELECT COUNT(*) AS total FROM port_items WHERE name = ?',
      ['rolled-back']
    );
    assert.equal(Number(rollbackRows[0].total), 0);

    const tables = await connection.tables(null, null, 'port_items', null);
    assert.ok(tables.some((row) => row.TABLE_NAME === 'port_items'));
    const columns = await connection.columns(null, null, 'port_items', null);
    assert.deepEqual(columns.map((column) => column.COLUMN_NAME), ['id', 'name', 'value']);

    const dbmsName = connection.getInfoSync(ibmdb.SQL_DBMS_NAME, 100);
    assert.equal(typeof dbmsName, 'string');
    assert.match(dbmsName, /sqlite/i);
    const typeInfo = connection.getTypeInfoSync(ibmdb.INTEGER);
    assert.ok(Array.isArray(typeInfo) && typeInfo.length > 0);
    assert.equal(connection.getFunctionsSync(ibmdb.SQLALLOCHANDLE), true);

    let queryError;
    try {
      await connection.query('SELECT * FROM missing_table_for_port');
    } catch (error) {
      queryError = error;
    }
    assert.ok(queryError, 'querying a missing table must fail');
    assert.ok(typeof queryError.sqlstate === 'string' && queryError.sqlstate.length > 0);
    assert.equal(typeof queryError.sqlcode, 'number');
    assert.ok(queryError.message.length > 0);

    await connection.close();
    connection = null;

    const syncConnection = ibmdb.openSync('DSN=ibm_db_port_test;');
    try {
      assert.equal(syncConnection.connected, true);
      const syncRows = syncConnection.querySync('SELECT COUNT(*) AS total FROM port_items');
      assert.equal(Number(syncRows[0].total), 2);
    } finally {
      syncConnection.closeSync();
    }

    pool = new ibmdb.Pool({ maxPoolSize: 2, idleTimeout: 1000 });
    const pooled = await pool.open('DSN=ibm_db_port_test;');
    try {
      const pooledRows = await pooled.query('SELECT COUNT(*) AS total FROM port_items');
      assert.equal(Number(pooledRows[0].total), 2);
    } finally {
      await pooled.close();
    }
    pool.closeSync();
    pool = null;

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeBinding: true,
        bundledDriverManager: true,
        missingDsnState: missingError.sqlstate,
        queriedRow: selected[0].name,
        statementTotal: arrayRows[0][2],
        cursorRows: 2,
        rollbackRemovedRow: true,
        metadataTables: tables.length,
        syncQuery: true,
        poolQuery: true,
      },
      assets: [],
    };
  } finally {
    if (pool) {
      try {
        pool.closeSync();
      } catch {
        // Ignore cleanup errors after a failed assertion.
      }
    }
    if (connection) {
      try {
        await connection.close();
      } catch {
        // Ignore cleanup errors after a failed assertion.
      }
    }
    rmSync(configDir, { recursive: true, force: true });
  }
}
