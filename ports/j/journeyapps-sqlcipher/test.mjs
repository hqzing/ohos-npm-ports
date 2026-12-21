// @test-platforms: openharmony
// @test-platform-reason: The published port ships a source-built OpenHarmony arm64 addon with bundled OpenSSL and no install-time compilation; upstream builds only from source on desktop and publishes no desktop prebuilt binaries for override consumers.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@journeyapps/sqlcipher';
const portPackage = '@ohos-npm-ports/journeyapps-sqlcipher';

function openDatabase(sqlite3, filename) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filename, (error) => {
      if (error) reject(error);
      else resolve(db);
    });
  });
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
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

function close(db) {
  return new Promise((resolve, reject) => {
    db.close((error) => error ? reject(error) : resolve());
  });
}

function finalize(statement) {
  return new Promise((resolve, reject) => {
    statement.finalize((error) => error ? reject(error) : resolve());
  });
}

async function expectError(promise, predicate, message) {
  let error;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, message);
  predicate(error);
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const nativePath = join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`, 'node_sqlite3.node');
  assert.ok(existsSync(nativePath), `missing packaged addon: ${nativePath}`);

  const sqlite3 = requirePackage(upstream);
  assert.equal(typeof sqlite3.Database, 'function');
  assert.equal(typeof sqlite3.Statement, 'function');
  assert.equal(typeof sqlite3.Backup, 'function');

  const packageRequire = createRequire(manifestPath);
  assert.ok(packageRequire.cache[packageRequire.resolve(nativePath)], 'loader must load the packaged OpenHarmony addon');
  const nativeDir = dirname(nativePath);
  const cryptoLibrary = readdirSync(nativeDir).find((name) => name.startsWith('libcrypto.so.'));
  assert.ok(cryptoLibrary, 'bundled OpenSSL library is missing');
  const maps = readFileSync('/proc/self/maps', 'utf8');
  assert.ok(maps.includes(join(nativeDir, cryptoLibrary)), 'bundled OpenSSL library was not loaded');

  const directory = mkdtempSync(join(tmpdir(), 'sqlcipher-port-'));
  const databasePath = join(directory, 'encrypted.db');
  try {
    let cipherVersion;
    let db = await openDatabase(sqlite3, databasePath);
    try {
      await run(db, 'PRAGMA cipher_compatibility = 4');
      await run(db, "PRAGMA key = 'correct horse battery staple'");
      const provider = await get(db, 'PRAGMA cipher_provider');
      assert.equal(provider.cipher_provider, 'openssl');
      const cipher = await get(db, 'PRAGMA cipher_version');
      assert.match(cipher.cipher_version, /^\d+\.\d+\.\d+/);
      cipherVersion = cipher.cipher_version;
      assert.match(sqlite3.VERSION, /^3\.\d+\.\d+$/);

      await run(db, 'CREATE TABLE secrets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, payload BLOB)');
      const inserted = await run(db, 'INSERT INTO secrets (name, payload) VALUES (?, ?)', ['alpha', Buffer.from('OpenHarmony')]);
      assert.equal(inserted.lastID, 1);
      assert.equal(inserted.changes, 1);
      await run(db, 'INSERT INTO secrets (name, payload) VALUES (?, ?)', ['beta', null]);

      const statement = db.prepare('INSERT INTO secrets (name, payload) VALUES (?, ?)');
      const prepared = await new Promise((resolve, reject) => {
        statement.run('gamma', Buffer.from([1, 2, 3, 4]), function (error) {
          if (error) reject(error);
          else resolve({ lastID: this.lastID, changes: this.changes });
        });
      });
      assert.equal(prepared.lastID, 3);
      assert.equal(prepared.changes, 1);
      await finalize(statement);

      const rows = await all(db, 'SELECT id, name, payload FROM secrets ORDER BY id');
      assert.deepEqual(rows, [
        { id: 1, name: 'alpha', payload: Buffer.from('OpenHarmony') },
        { id: 2, name: 'beta', payload: null },
        { id: 3, name: 'gamma', payload: Buffer.from([1, 2, 3, 4]) },
      ]);
      const changed = await run(db, 'UPDATE secrets SET payload = ? WHERE name = ?', [Buffer.from('updated'), 'alpha']);
      assert.equal(changed.changes, 1);
      await expectError(
        run(db, 'INSERT INTO secrets (name, payload) VALUES (?, ?)', ['alpha', Buffer.from('duplicate')]),
        (error) => assert.equal(error.code, 'SQLITE_CONSTRAINT'),
        'duplicate key must fail',
      );
    } finally {
      await close(db);
    }

    const encryptedHeader = readFileSync(databasePath).subarray(0, 16).toString('utf8');
    assert.notEqual(encryptedHeader, 'SQLite format 3\0');
    assert.ok(!encryptedHeader.startsWith('SQLite format 3'));

    db = await openDatabase(sqlite3, databasePath);
    try {
      await expectError(
        get(db, 'SELECT count(*) AS count FROM secrets'),
        (error) => {
          assert.equal(error.code, 'SQLITE_NOTADB');
          assert.equal(error.errno, sqlite3.NOTADB);
        },
        'opening an encrypted database without a key must fail',
      );
    } finally {
      await close(db);
    }

    db = await openDatabase(sqlite3, databasePath);
    try {
      await run(db, "PRAGMA key = 'wrong key'");
      await expectError(
        get(db, 'SELECT count(*) AS count FROM secrets'),
        (error) => assert.equal(error.code, 'SQLITE_NOTADB'),
        'opening an encrypted database with the wrong key must fail',
      );
    } finally {
      await close(db);
    }

    db = await openDatabase(sqlite3, databasePath);
    try {
      await run(db, 'PRAGMA cipher_compatibility = 4');
      await run(db, "PRAGMA key = 'correct horse battery staple'");
      const rows = await all(db, 'SELECT name, payload FROM secrets ORDER BY id');
      assert.deepEqual(rows, [
        { name: 'alpha', payload: Buffer.from('updated') },
        { name: 'beta', payload: null },
        { name: 'gamma', payload: Buffer.from([1, 2, 3, 4]) },
      ]);
      assert.match(sqlite3.VERSION, /^3\.\d+\.\d+$/);
    } finally {
      await close(db);
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        cipherVersion,
        cipherProvider: 'openssl',
        crud: true,
        preparedStatement: true,
        encrypted: true,
        wrongKeyRejected: true,
        binding: `prebuilds/${process.platform}-${process.arch}/node_sqlite3.node`,
        bundledCrypto: cryptoLibrary,
      },
      assets: [],
    };
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
