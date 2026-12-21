import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@appthreat/sqlite3';
const portPackage = '@ohos-npm-ports/appthreat-sqlite3';
const prebuilds = [
  'darwin-arm64/@appthreat+sqlite3.node',
  'darwin-x64/@appthreat+sqlite3.node',
  'linux-arm64/@appthreat+sqlite3.glibc.node',
  'linux-arm64/@appthreat+sqlite3.musl.node',
  'linux-x64/@appthreat+sqlite3.glibc.node',
  'linux-x64/@appthreat+sqlite3.musl.node',
  'win32-arm64/@appthreat+sqlite3.node',
  'win32-x64/@appthreat+sqlite3.node',
  'openharmony-arm64/@appthreat+sqlite3.node',
];

function openDatabase(sqlite3, file, openMode) {
  return new Promise((resolve, reject) => {
    const callback = (error) => {
      if (error) reject(error);
      else resolve(db);
    };
    const db = openMode === undefined
      ? new sqlite3.Database(file, callback)
      : new sqlite3.Database(file, openMode, callback);
  });
}

function closeDatabase(db) {
  return new Promise((resolve, reject) => {
    db.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) reject(error);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => {
      if (error) reject(error);
      else resolve(row);
    });
  });
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

function exec(db, sql) {
  return new Promise((resolve, reject) => {
    db.exec(sql, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function each(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    const rows = [];
    db.each(sql, params, (error, row) => {
      if (error) reject(error);
      else rows.push(row);
    }, (error) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

export default async function test({ resolvePackage, importPackage, mode, version, revision, projectDir }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const root = dirname(manifestPath);
    for (const prebuild of prebuilds) {
      const file = join(root, 'prebuilds', ...prebuild.split('/'));
      assert.ok(existsSync(file), `missing packaged prebuild: ${prebuild}`);
      assert.ok(lstatSync(file).isFile(), `prebuild must be a regular file: ${prebuild}`);
    }
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/'));
    assert.equal(pkg.packageManager, undefined);
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    for (const name of ['preinstall', 'postinstall', 'prepare']) {
      assert.equal(pkg.scripts?.[name], undefined, `unexpected lifecycle script: ${name}`);
    }
    assert.ok(pkg.dependencies?.['node-addon-api']);
    assert.ok(pkg.dependencies?.['node-gyp-build']);
    assert.equal(pkg.dependencies?.bindings, undefined);
    assert.equal(pkg.dependencies?.['prebuild-install'], undefined);

    const openharmonyPrebuild = join(root, 'prebuilds', 'openharmony-arm64', '@appthreat+sqlite3.node');
    const header = readFileSync(openharmonyPrebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);

  }

  const imported = await importPackage(upstream);
  const sqlite3 = imported.default ?? imported;
  assert.equal(typeof sqlite3, 'object');
  assert.equal(typeof sqlite3.Database, 'function');
  assert.equal(typeof sqlite3.Statement, 'function');
  assert.equal(typeof sqlite3.Backup, 'function');
  assert.equal(typeof sqlite3.Session, 'function');
  assert.equal(typeof sqlite3.Blob, 'function');
  assert.equal(typeof sqlite3.OPEN_READWRITE, 'number');
  assert.equal(typeof sqlite3.VERSION, 'string');
  assert.match(sqlite3.VERSION, /^3\.\d+\.\d+$/);
  assert.equal(sqlite3.NATIVE_INTERFACE_VERSION, 1);

  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.equal(process.arch, 'arm64');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/prebuilds/openharmony-arm64/@appthreat+sqlite3.node')),
      `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  // Callback API: prepared statements, named parameters, blobs and unicode.
  const callbackDb = await openDatabase(sqlite3, ':memory:');
  let sqliteVersion;
  try {
    const versionRow = await get(callbackDb, 'SELECT sqlite_version() AS version');
    assert.equal(versionRow.version, sqlite3.VERSION);
    sqliteVersion = versionRow.version;

    await exec(callbackDb, `
      CREATE TABLE ports (
        name TEXT PRIMARY KEY,
        value INTEGER,
        payload BLOB,
        note TEXT
      )
    `);
    const firstInsert = await run(
      callbackDb,
      'INSERT INTO ports (name, value, payload, note) VALUES (?, ?, ?, ?)',
      ['answer', 42, Buffer.from('OpenHarmony'), null],
    );
    assert.equal(firstInsert.changes, 1);
    assert.equal(firstInsert.lastID, 1);

    const statement = callbackDb.prepare(
      'INSERT INTO ports (name, value, payload, note) VALUES ($name, $value, $payload, $note)',
    );
    try {
      await new Promise((resolve, reject) => {
        statement.run(
          { $name: 'unicode', $value: 7, $payload: Buffer.from([0, 1, 2, 255]), $note: 'Résumé' },
          (error) => (error ? reject(error) : resolve()),
        );
      });
    } finally {
      await new Promise((resolve, reject) => statement.finalize((error) => (error ? reject(error) : resolve())));
    }

    const answer = await get(callbackDb, 'SELECT name, value, payload, note FROM ports WHERE name = ?', ['answer']);
    assert.deepEqual(answer, {
      name: 'answer',
      value: 42,
      payload: Buffer.from('OpenHarmony'),
      note: null,
    });
    const unicode = await get(callbackDb, 'SELECT value, payload, note FROM ports WHERE name = ?', ['unicode']);
    assert.equal(unicode.value, 7);
    assert.deepEqual(unicode.payload, Buffer.from([0, 1, 2, 255]));
    assert.equal(unicode.note, 'Résumé');

    assert.deepEqual(
      (await all(callbackDb, 'SELECT name FROM ports ORDER BY name')).map((row) => row.name),
      ['answer', 'unicode'],
    );
    assert.deepEqual(
      (await each(callbackDb, 'SELECT name FROM ports ORDER BY name')).map((row) => row.name),
      ['answer', 'unicode'],
    );
    assert.deepEqual(
      callbackDb.allSync('SELECT name FROM ports ORDER BY name').map((row) => row.name),
      ['answer', 'unicode'],
    );

    const features = await get(callbackDb, `
      SELECT
        json_extract('{"answer":42}', '$.answer') AS json_answer,
        pow(2, 5) AS math_answer,
        sqrt(144) AS sqrt_answer
    `);
    assert.deepEqual(features, { json_answer: 42, math_answer: 32, sqrt_answer: 12 });

    await exec(callbackDb, 'CREATE VIRTUAL TABLE docs USING fts5(content)');
    await run(callbackDb, 'INSERT INTO docs (content) VALUES (?)', ['OpenHarmony SQLite port']);
    const match = await get(callbackDb, "SELECT content FROM docs WHERE docs MATCH 'OpenHarmony'");
    assert.equal(match.content, 'OpenHarmony SQLite port');

    await exec(callbackDb, 'CREATE VIRTUAL TABLE boxes USING rtree(id, minX, maxX, minY, maxY)');
    await run(callbackDb, 'INSERT INTO boxes VALUES (1, 0, 10, 0, 10)');
    const box = await get(callbackDb, 'SELECT id FROM boxes WHERE minX <= 5 AND maxX >= 5');
    assert.equal(box.id, 1);

    await assert.rejects(
      () => get(callbackDb, 'SELECT * FROM missing_table'),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(error.code, 'SQLITE_ERROR');
        return true;
      },
    );
  } finally {
    await closeDatabase(callbackDb);
  }

  // Promise API: transactions, async iteration, UDFs, pragmas and snapshots.
  const promiseDb = await sqlite3.open(':memory:');
  let snapshotRounds;
  try {
    await promiseDb.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, value INTEGER)');
    const inserted = await promiseDb.run('INSERT INTO items (name, value) VALUES (?, ?)', 'first', 1);
    assert.equal(inserted.changes, 1);
    assert.equal(inserted.lastID, 1);
    assert.equal(inserted.lastIDBigInt, 1n);

    const committed = await promiseDb.transaction(async (tx) => {
      await tx.run('INSERT INTO items (name, value) VALUES (?, ?)', 'committed', 2);
      return 'committed';
    });
    assert.equal(committed, 'committed');
    await assert.rejects(
      () => promiseDb.transaction(async (tx) => {
        await tx.run('INSERT INTO items (name, value) VALUES (?, ?)', 'rolled-back', 3);
        throw new Error('rollback sentinel');
      }),
      /rollback sentinel/,
    );
    assert.equal(
      (await promiseDb.get('SELECT count(*) AS count FROM items WHERE name = ?', 'rolled-back')).count,
      0,
    );

    const iterated = [];
    for await (const row of promiseDb.iterate('SELECT name FROM items ORDER BY id')) {
      iterated.push(row.name);
    }
    assert.deepEqual(iterated, ['first', 'committed']);

    await promiseDb.function('triple', (value) => value * 3);
    assert.equal((await promiseDb.get('SELECT triple(14) AS value')).value, 42);
    await promiseDb.pragma('user_version = 7');
    assert.equal(await promiseDb.pragma('user_version', { simple: true }), 7);

    const snapshot = await promiseDb.serializeToBytes();
    assert.ok(snapshot instanceof Uint8Array);
    const restored = await sqlite3.deserializeFromBytes(snapshot);
    try {
      snapshotRounds = (await restored.get('SELECT count(*) AS count FROM items')).count;
      assert.equal(snapshotRounds, 2);
    } finally {
      await restored.close();
    }
  } finally {
    await promiseDb.close();
  }

  // On-disk persistence exercises real file descriptors and reopen flags.
  const databaseFile = join(projectDir, 'appthreat-sqlite3-test.db');
  try {
    unlinkSync(databaseFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    const fileDb = await openDatabase(sqlite3, databaseFile);
    try {
      await exec(fileDb, 'CREATE TABLE persisted (id INTEGER PRIMARY KEY, value TEXT)');
      await run(fileDb, 'INSERT INTO persisted (value) VALUES (?)', ['on-disk']);
    } finally {
      await closeDatabase(fileDb);
    }
    const reopened = await openDatabase(sqlite3, databaseFile, sqlite3.OPEN_READWRITE);
    try {
      const row = await get(reopened, 'SELECT value FROM persisted WHERE id = 1');
      assert.equal(row.value, 'on-disk');
    } finally {
      await closeDatabase(reopened);
    }
  } finally {
    try {
      unlinkSync(databaseFile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      sqliteVersion,
      crud: true,
      preparedStatement: true,
      namedParameters: true,
      each: true,
      syncQuery: true,
      promiseTransactions: true,
      asyncIteration: true,
      userFunction: true,
      pragma: true,
      snapshotRoundTrip: true,
      json: true,
      math: true,
      fts5: true,
      rtree: true,
      errorHandling: true,
      filePersistence: true,
    },
    assets: [],
  };
}
