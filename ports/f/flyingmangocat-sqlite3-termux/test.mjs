import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@flyingmangocat/sqlite3-termux';
const portPackage = '@ohos-npm-ports/flyingmangocat-sqlite3-termux';
const prebuilds = [
  'darwin-arm64/node_sqlite3.node',
  'darwin-x64/node_sqlite3.node',
  'linux-arm64/node_sqlite3.glibc.node',
  'linux-arm64/node_sqlite3.musl.node',
  'linux-x64/node_sqlite3.glibc.node',
  'linux-x64/node_sqlite3.musl.node',
  'win32-ia32/node_sqlite3.node',
  'win32-x64/node_sqlite3.node',
  'openharmony-arm64/node_sqlite3.node',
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

function serialize(db, callback) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      const done = (error) => (error ? reject(error) : resolve());
      try {
        callback(done);
      } catch (error) {
        reject(error);
      }
    });
  });
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision, projectDir }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const sqlite3 = requirePackage(upstream);
  assert.equal(typeof sqlite3, 'object');
  assert.equal(typeof sqlite3.Database, 'function');
  assert.equal(typeof sqlite3.Statement, 'function');
  assert.equal(typeof sqlite3.Backup, 'function');
  assert.equal(typeof sqlite3.OPEN_READWRITE, 'number');

  if (mode === 'overrides') {
    const root = dirname(manifestPath);
    for (const prebuild of prebuilds) {
      const file = join(root, 'prebuilds', ...prebuild.split('/'));
      assert.ok(existsSync(file), `missing packaged prebuild: ${prebuild}`);
      assert.ok(lstatSync(file).isFile(), `prebuild must be a regular file: ${prebuild}`);
    }
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/'));
    assert.ok(pkg.dependencies?.['node-gyp-build']);
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.equal(pkg.dependencies?.['@mapbox/node-pre-gyp'], undefined);
    for (const name of ['preinstall', 'postinstall', 'prepare']) {
      assert.equal(pkg.scripts?.[name], undefined, `unexpected lifecycle script: ${name}`);
    }
    for (const name of ['build', 'build:debug', 'pack']) {
      assert.equal(pkg.scripts?.[name], undefined, `unexpected packaging script: ${name}`);
    }

    if (process.platform === 'openharmony') {
      assert.equal(process.arch, 'arm64');
      const prebuild = join(root, 'prebuilds', 'openharmony-arm64', 'node_sqlite3.node');
      const header = readFileSync(prebuild).subarray(0, 20);
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
      assert.equal(header[5], 1);
      assert.equal(header.readUInt16LE(18), 183);
      const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        sharedObjects.some((file) => file.endsWith('/prebuilds/openharmony-arm64/node_sqlite3.node')),
        `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
      );
    }
  }

  const memory = await openDatabase(sqlite3, ':memory:');
  let sqliteVersion;
  try {
    const versionRow = await get(memory, 'SELECT sqlite_version() AS version');
    assert.equal(versionRow.version, sqlite3.VERSION);
    assert.match(versionRow.version, /^3\.\d+\.\d+$/);
    sqliteVersion = versionRow.version;

    await exec(memory, `
      CREATE TABLE ports (
        name TEXT PRIMARY KEY,
        value INTEGER,
        payload BLOB,
        note TEXT
      )
    `);
    const firstInsert = await run(
      memory,
      'INSERT INTO ports (name, value, payload, note) VALUES (?, ?, ?, ?)',
      ['answer', 42, Buffer.from('OpenHarmony'), null],
    );
    assert.equal(firstInsert.changes, 1);
    assert.equal(firstInsert.lastID, 1);

    const statement = memory.prepare(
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

    const answer = await get(memory, 'SELECT name, value, payload, note FROM ports WHERE name = ?', ['answer']);
    assert.deepEqual(answer, {
      name: 'answer',
      value: 42,
      payload: Buffer.from('OpenHarmony'),
      note: null,
    });
    const unicode = await get(memory, 'SELECT value, payload, note FROM ports WHERE name = ?', ['unicode']);
    assert.equal(unicode.value, 7);
    assert.deepEqual(unicode.payload, Buffer.from([0, 1, 2, 255]));
    assert.equal(unicode.note, 'Résumé');

    assert.deepEqual(
      (await all(memory, 'SELECT name FROM ports ORDER BY name')).map((row) => row.name),
      ['answer', 'unicode'],
    );
    const eachRows = await each(memory, 'SELECT name FROM ports ORDER BY name');
    assert.deepEqual(eachRows.map((row) => row.name), ['answer', 'unicode']);

    await serialize(memory, (done) => {
      memory.run('BEGIN');
      memory.run('INSERT INTO ports (name, value) VALUES (?, ?)', ['rolled-back', 0]);
      memory.run('ROLLBACK');
      memory.run('INSERT INTO ports (name, value) VALUES (?, ?)', ['committed', 1], done);
    });
    assert.equal(await get(memory, 'SELECT count(*) AS count FROM ports WHERE name = ?', ['rolled-back']).then((row) => row.count), 0);
    assert.equal(await get(memory, 'SELECT count(*) AS count FROM ports WHERE name = ?', ['committed']).then((row) => row.count), 1);

    const features = await get(memory, `
      SELECT
        json_extract('{"answer":42}', '$.answer') AS json_answer,
        pow(2, 5) AS math_answer,
        sqrt(144) AS sqrt_answer
    `);
    assert.deepEqual(features, { json_answer: 42, math_answer: 32, sqrt_answer: 12 });

    await exec(memory, 'CREATE VIRTUAL TABLE docs USING fts5(content)');
    await run(memory, 'INSERT INTO docs (content) VALUES (?)', ['OpenHarmony SQLite port']);
    const match = await get(memory, "SELECT content FROM docs WHERE docs MATCH 'OpenHarmony'");
    assert.equal(match.content, 'OpenHarmony SQLite port');

    await exec(memory, 'CREATE VIRTUAL TABLE legacy_docs USING fts4(content)');
    await run(memory, 'INSERT INTO legacy_docs (content) VALUES (?)', ['legacy search']);
    const legacy = await get(memory, "SELECT content FROM legacy_docs WHERE legacy_docs MATCH 'legacy'");
    assert.equal(legacy.content, 'legacy search');

    await exec(memory, 'CREATE VIRTUAL TABLE boxes USING rtree(id, minX, maxX, minY, maxY)');
    await run(memory, 'INSERT INTO boxes VALUES (1, 0, 10, 0, 10)');
    const box = await get(memory, 'SELECT id FROM boxes WHERE minX <= 5 AND maxX >= 5');
    assert.equal(box.id, 1);

    await assert.rejects(
      () => get(memory, 'SELECT * FROM missing_table'),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(error.code, 'SQLITE_ERROR');
        return true;
      },
    );
  } finally {
    await closeDatabase(memory);
  }

  const databaseFile = join(projectDir, 'flyingmangocat-sqlite3-termux-test.db');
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
      serializeTransaction: true,
      json: true,
      math: true,
      fts4: true,
      fts5: true,
      rtree: true,
      errorHandling: true,
      filePersistence: true,
    },
    assets: [],
  };
}
