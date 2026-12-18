import assert from 'node:assert/strict';

export default function test({ requirePackage, mode, version, revision }) {
  const pkg = requirePackage('better-sqlite3/package.json');
  assert.equal(pkg.name, mode === 'overrides' ? '@ohos-npm-ports/better-sqlite3' : 'better-sqlite3');
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const Database = requirePackage('better-sqlite3');
  assert.equal(typeof Database, 'function');
  assert.equal(typeof Database.SqliteError, 'function');

  const db = new Database(':memory:');
  try {
    const sqliteVersion = db.prepare('SELECT sqlite_version() AS version').pluck().get();
    assert.match(sqliteVersion, /^3\.\d+\.\d+$/);

    db.exec('CREATE TABLE ports (name TEXT PRIMARY KEY, value INTEGER, payload BLOB)');
    const insert = db.prepare('INSERT INTO ports (name, value, payload) VALUES (@name, @value, @payload)');
    const insertMany = db.transaction((rows) => {
      for (const row of rows) insert.run(row);
    });
    insertMany([
      { name: 'answer', value: 42, payload: Buffer.from('OpenHarmony') },
      { name: 'null-value', value: null, payload: null },
    ]);

    const answer = db.prepare('SELECT name, value, payload FROM ports WHERE name = ?').get('answer');
    assert.deepEqual(answer, { name: 'answer', value: 42, payload: Buffer.from('OpenHarmony') });
    assert.deepEqual(
      [...db.prepare('SELECT name FROM ports ORDER BY name').pluck().iterate()],
      ['answer', 'null-value'],
    );

    // Verify rollback restores the database state.
    const failTransaction = db.transaction(() => {
      insert.run({ name: 'rolled-back', value: 0, payload: null });
      throw new Error('rollback sentinel');
    });
    assert.throws(() => failTransaction(), /rollback sentinel/);
    assert.equal(db.prepare('SELECT count(*) FROM ports WHERE name = ?').pluck().get('rolled-back'), 0);

    // User-defined functions and pragmas exercise the native callback path.
    db.function('triple', (value) => value * 3);
    assert.equal(db.prepare('SELECT triple(14) AS value').pluck().get(), 42);
    db.pragma('user_version = 7');
    assert.equal(db.pragma('user_version', { simple: true }), 7);

    // Serialization round-trip loads a second native database from a Buffer.
    const snapshot = db.serialize();
    const restored = new Database(snapshot);
    try {
      assert.equal(restored.prepare('SELECT count(*) FROM ports').pluck().get(), 2);
    } finally {
      restored.close();
    }

    assert.throws(
      () => db.prepare('SELECT * FROM missing_table'),
      (error) => error instanceof Database.SqliteError && error.code === 'SQLITE_ERROR',
    );

    let directEntrypoint = false;
    if (process.platform === 'openharmony') {
      const DirectDatabase = requirePackage('better-sqlite3/openharmony-arm64');
      const direct = new DirectDatabase(':memory:');
      try {
        assert.equal(direct.prepare('SELECT 6 * 7 AS value').pluck().get(), 42);
      } finally {
        direct.close();
      }
      directEntrypoint = true;
    }

    return {
      result: {
        sqliteVersion,
        crud: true,
        transactionRollback: true,
        userFunction: true,
        serializeRoundTrip: true,
        directEntrypoint,
      },
      assets: [],
    };
  } finally {
    db.close();
  }
}
