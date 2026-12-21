import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'duckdb';
const portPackage = '@ohos-npm-ports/duckdb';

const all = (connection, sql, ...params) =>
  new Promise((resolve, reject) => {
    connection.all(sql, ...params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });

const exec = (connection, sql) =>
  new Promise((resolve, reject) => {
    connection.exec(sql, (error) => (error ? reject(error) : resolve()));
  });

const run = (statement, ...params) =>
  new Promise((resolve, reject) => {
    statement.run(...params, (error) => (error ? reject(error) : resolve()));
  });

const close = (target) =>
  new Promise((resolve, reject) => {
    target.close((error) => (error ? reject(error) : resolve()));
  });

const quoteSqlString = (value) => `'${value.replaceAll('\\', '/').replaceAll("'", "''")}'`;

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './lib/duckdb.js');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node install.js');
    const bundled = join(packageRoot, 'lib', 'binding', 'openharmony-arm64', 'duckdb.node');
    const stat = lstatSync(bundled);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = Buffer.alloc(20);
    const fd = openSync(bundled, 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
    assert.equal(header[4], 2, 'binding must be 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
    if (process.platform === 'openharmony') {
      assert.equal(requirePackage(upstream), requirePackage(`${upstream}/lib/binding/openharmony-arm64/duckdb.node`));
      const loaded = realpathSync(bundled);
      const maps = readFileSync('/proc/self/maps', 'utf8');
      assert.ok(maps.includes(loaded), 'loader did not map the packaged OpenHarmony binding');
    }
  }

  const duckdb = requirePackage(upstream);
  assert.equal(typeof duckdb.Database, 'function');
  assert.equal(typeof duckdb.Connection, 'function');
  assert.equal(typeof duckdb.Statement, 'function');
  assert.equal(typeof duckdb.TokenType, 'object');
  assert.equal(duckdb.TokenType[duckdb.TokenType.KEYWORD], 'KEYWORD');

  const db = new duckdb.Database(':memory:');
  const connection = db.connect();
  try {
    const versionRows = await all(connection, 'SELECT version() AS version');
    assert.match(versionRows[0].version, new RegExp(`^v?${version.replaceAll('.', '\\.')}`));

    const tokens = db.tokenize('SELECT 1;');
    assert.deepEqual(tokens.offsets, [0, 7, 8]);
    assert.equal(tokens.types[0], duckdb.TokenType.KEYWORD);
    assert.equal(tokens.types[1], duckdb.TokenType.NUMERIC_CONSTANT);
    assert.equal(tokens.types[2], duckdb.TokenType.OPERATOR);

    await exec(connection, `
      CREATE TABLE items (
        id INTEGER,
        name VARCHAR,
        quantity INTEGER,
        price DECIMAL(12, 2),
        active BOOLEAN
      )
    `);
    const insert = connection.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?)');
    try {
      await run(insert, 1, 'alpha', 4, 12.5, true);
      await run(insert, 2, 'beta', 6, 7.25, false);
      await run(insert, 3, 'gamma', 10, 3.5, true);
    } finally {
      insert.finalize();
    }

    const lookup = connection.prepare('SELECT name, quantity, price FROM items WHERE id = ?');
    let found;
    try {
      found = await new Promise((resolve, reject) => {
        lookup.all(3, (error, rows) => (error ? reject(error) : resolve(rows)));
      });
    } finally {
      lookup.finalize();
    }
    assert.deepEqual(found, [
      { name: 'gamma', quantity: 10, price: 3.5 },
    ]);

    const summary = await all(
      connection,
      'SELECT COUNT(*)::INTEGER AS count, SUM(quantity)::INTEGER AS total, COUNT(DISTINCT name)::INTEGER AS names FROM items WHERE active',
    );
    assert.deepEqual(summary, [{ count: 2, total: 14, names: 2 }]);

    await exec(connection, 'BEGIN TRANSACTION');
    await all(connection, "INSERT INTO items VALUES (4, 'rolled-back', 1, 1.00, true)");
    await exec(connection, 'ROLLBACK');
    const afterRollback = await all(connection, 'SELECT COUNT(*)::INTEGER AS count FROM items');
    assert.deepEqual(afterRollback, [{ count: 3 }]);

    const typed = await all(
      connection,
      `SELECT TRUE AS flag, NULL::INTEGER AS missing, [1, 2, 3] AS numbers,
              {'a': 7, 'b': 'x'} AS nested, DATE '2024-01-02' AS day`,
    );
    assert.equal(typed[0].flag, true);
    assert.equal(typed[0].missing, null);
    assert.deepEqual(typed[0].numbers, [1, 2, 3]);
    assert.deepEqual(typed[0].nested, { a: 7, b: 'x' });
    assert.ok(typed[0].day instanceof Date);
    assert.equal(typed[0].day.toISOString().slice(0, 10), '2024-01-02');

    const streamed = [];
    for await (const row of connection.stream('SELECT range AS value FROM range(5)')) {
      streamed.push(Number(row.value));
    }
    assert.deepEqual(streamed, [0, 1, 2, 3, 4]);

    connection.register_udf('triple', 'integer', (value) => value * 3);
    const udfRows = await all(connection, 'SELECT triple(14) AS value');
    assert.deepEqual(udfRows, [{ value: 42 }]);
    await new Promise((resolve, reject) => {
      connection.unregister_udf('triple', (error) => (error ? reject(error) : resolve()));
    });

    const jsonRows = await all(connection, `SELECT json_extract('{"items":[1,2,3]}', '$.items[1]') AS value`);
    assert.equal(String(jsonRows[0].value), '2');

    const parquetFile = quoteSqlString(join(packageRoot, 'test', 'userdata1.parquet'));
    assert.ok(existsSync(join(packageRoot, 'test', 'userdata1.parquet')));
    const parquetRows = await all(
      connection,
      `SELECT id, first_name, last_name FROM parquet_scan(${parquetFile}) ORDER BY id LIMIT 3`,
    );
    assert.deepEqual(
      parquetRows.map((row) => [row.id, row.first_name, row.last_name]),
      [
        [1, 'Amanda', 'Jordan'],
        [2, 'Albert', 'Freeman'],
        [3, 'Evelyn', 'Morgan'],
      ],
    );

    const csvFile = quoteSqlString(join(packageRoot, 'test', 'support', 'prepare.csv'));
    const csvRows = await all(connection, `SELECT COUNT(*)::INTEGER AS count FROM read_csv_auto(${csvFile}, header=true)`);
    assert.deepEqual(csvRows, [{ count: 5000 }]);

    await assert.rejects(
      all(connection, 'SELECT * FROM missing_table'),
      (error) => error instanceof Error && /missing_table/.test(error.message),
    );

    return {
      result: {
        version: versionRows[0].version,
        crud: true,
        preparedStatement: true,
        transactionRollback: true,
        nestedTypes: true,
        streaming: streamed.length,
        userDefinedFunction: true,
        tokenize: true,
        json: true,
        parquet: parquetRows.length,
        csvRows: csvRows[0].count,
        errorPropagation: true,
      },
      assets: [],
    };
  } finally {
    await close(connection);
    await close(db);
  }
}
