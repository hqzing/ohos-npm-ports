import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'better-sqlite3-multiple-ciphers';
const portPackage = '@ohos-npm-ports/better-sqlite3-multiple-ciphers';

function exerciseEncryption(Database, directory) {
  const encryptedFile = join(directory, 'encrypted.db');
  const marker = 'port-encryption-marker';

  let db = new Database(encryptedFile);
  try {
    db.pragma("rekey='sqleet-passphrase'");
    db.exec('CREATE TABLE secrets (label TEXT NOT NULL, value INTEGER NOT NULL)');
    db.prepare('INSERT INTO secrets (label, value) VALUES (?, ?)').run(marker, 7);
  } finally {
    db.close();
  }

  const raw = readFileSync(encryptedFile);
  assert.equal(raw.includes(Buffer.from(marker)), false, 'encrypted database must not contain plaintext');

  db = new Database(encryptedFile);
  try {
    assert.throws(
      () => db.prepare('SELECT count(*) FROM secrets').pluck().get(),
      (error) => error instanceof Database.SqliteError && error.code === 'SQLITE_NOTADB',
    );
  } finally {
    db.close();
  }

  db = new Database(encryptedFile);
  try {
    db.pragma("key='incorrect-passphrase'");
    assert.throws(
      () => db.prepare('SELECT label FROM secrets').get(),
      (error) => error instanceof Database.SqliteError && error.code === 'SQLITE_NOTADB',
    );
  } finally {
    db.close();
  }

  db = new Database(encryptedFile);
  try {
    db.pragma("key='sqleet-passphrase'");
    assert.deepEqual(db.prepare('SELECT label, value FROM secrets').get(), { label: marker, value: 7 });
  } finally {
    db.close();
  }

  const keyedFile = join(directory, 'keyed.db');
  db = new Database(keyedFile);
  try {
    db.pragma("cipher='aes256cbc'");
    assert.equal(db.key(Buffer.from('first-key')), 0);
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
    db.prepare('INSERT INTO items (name) VALUES (?)').run('bonjour');
    assert.equal(db.rekey(Buffer.from('second-key')), 0);
  } finally {
    db.close();
  }

  db = new Database(keyedFile);
  try {
    db.pragma("cipher='aes256cbc'");
    assert.equal(db.key(Buffer.from('second-key')), 0);
    assert.equal(db.prepare('SELECT name FROM items').pluck().get(), 'bonjour');
  } finally {
    db.close();
  }
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const Database = requirePackage(upstream);
  assert.equal(typeof Database, 'function');
  assert.equal(typeof Database.SqliteError, 'function');
  assert.equal(typeof Database.prototype.key, 'function');
  assert.equal(typeof Database.prototype.rekey, 'function');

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

    const failTransaction = db.transaction(() => {
      insert.run({ name: 'rolled-back', value: 0, payload: null });
      throw new Error('rollback sentinel');
    });
    assert.throws(() => failTransaction(), /rollback sentinel/);
    assert.equal(db.prepare('SELECT count(*) FROM ports WHERE name = ?').pluck().get('rolled-back'), 0);

    db.function('triple', (value) => value * 3);
    assert.equal(db.prepare('SELECT triple(14) AS value').pluck().get(), 42);
    db.pragma('user_version = 7');
    assert.equal(db.pragma('user_version', { simple: true }), 7);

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

    const directory = mkdtempSync(join(tmpdir(), 'bs3mc-port-'));
    try {
      exerciseEncryption(Database, directory);

      let directEntrypoint = false;
      let packagedPrebuild = false;
      if (process.platform === 'openharmony') {
        const packageRoot = dirname(resolvePackage(`${upstream}/package.json`));
        assert.ok(existsSync(join(packageRoot, 'prebuilds', 'openharmony-arm64.node')));
        assert.equal(pkg.exports?.['./openharmony-arm64'], './lib/openharmony-arm64.js');
        packagedPrebuild = true;

        const DirectDatabase = requirePackage(`${upstream}/openharmony-arm64`);
        const direct = new DirectDatabase(':memory:');
        try {
          assert.equal(direct.prepare('SELECT 6 * 7 AS value').pluck().get(), 42);
          assert.equal(typeof direct.key, 'function');
          assert.equal(typeof direct.rekey, 'function');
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
          encryption: true,
          keyRekey: true,
          packagedPrebuild,
          directEntrypoint,
        },
        assets: [],
      };
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  } finally {
    db.close();
  }
}
