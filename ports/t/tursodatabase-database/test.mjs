import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@tursodatabase/database';
const portPackage = '@ohos-npm-ports/tursodatabase-database';

export default async function test({ projectDir, importPackage, resolvePackage, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const { connect, Database, SqliteError, Transaction } = await importPackage(upstream);
  assert.equal(typeof connect, 'function');
  assert.equal(typeof Database, 'function');
  assert.equal(typeof SqliteError, 'function');
  assert.equal(typeof Transaction, 'function');

  let bundledBinding = false;
  if (process.platform === 'openharmony') {
    const packageRoot = dirname(dirname(resolvePackage(upstream)));
    assert.ok(existsSync(join(packageRoot, 'dist', 'promise.js')));
    assert.ok(existsSync(join(packageRoot, 'turso.openharmony-arm64.node')));
    bundledBinding = true;
  }

  const db = await connect(':memory:');
  let batchCount = 0;
  try {
    await db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, quantity INTEGER, payload BLOB)');
    const insert = await db.prepare('INSERT INTO items (name, quantity, payload) VALUES (?, ?, ?)');
    const firstInfo = await insert.run('alpha', 7, Buffer.from([1, 2, 3]));
    assert.equal(firstInfo.changes, 1);
    assert.equal(firstInfo.lastInsertRowid, 1);
    await insert.run('beta', null, null);

    const rows = await db.all('SELECT id, name, quantity, payload FROM items ORDER BY id');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].name, 'alpha');
    assert.equal(rows[0].quantity, 7);
    assert.deepEqual(Buffer.from(rows[0].payload), Buffer.from([1, 2, 3]));
    assert.equal(rows[1].name, 'beta');
    assert.equal(rows[1].quantity, null);

    const second = await db.get('SELECT name, quantity FROM items WHERE id = ?', 2);
    assert.deepEqual(second, { name: 'beta', quantity: null });

    const names = [];
    for await (const row of db.iterate('SELECT name FROM items ORDER BY name')) names.push(row.name);
    assert.deepEqual(names, ['alpha', 'beta']);

    const insertTransaction = db.transactionAsync(async (txn, name, quantity) => {
      await txn.run('INSERT INTO items (name, quantity) VALUES (?, ?)', name, quantity);
    });
    await insertTransaction('gamma', 3);
    assert.equal((await db.get('SELECT count(*) AS count FROM items')).count, 3);

    const failingTransaction = db.transactionAsync(async (txn) => {
      await txn.run('INSERT INTO items (name, quantity) VALUES (?, ?)', 'rolled-back', 1);
      throw new Error('rollback sentinel');
    });
    await assert.rejects(failingTransaction(), /rollback sentinel/);
    assert.equal((await db.get('SELECT count(*) AS count FROM items WHERE name = ?', 'rolled-back')).count, 0);

    const batchResults = await db.batch([
      { sql: 'INSERT INTO items (name, quantity) VALUES (?, ?)', args: ['delta', 4] },
      { sql: 'SELECT count(*) AS count FROM items' },
    ], 'immediate');
    assert.equal(batchResults.length, 2);
    assert.equal(batchResults[0].rowsAffected, 1);
    batchCount = batchResults[1].rows[0].count;
    assert.equal(batchCount, 4);

    await assert.rejects(
      db.all('SELECT * FROM missing_table'),
      (error) => error instanceof SqliteError && /no such table/.test(error.message),
    );
  } finally {
    await db.close();
  }

  const directory = mkdtempSync(join(tmpdir(), 'tursodatabase-port-'));
  try {
    const path = join(directory, 'persist.db');
    const writer = await connect(path);
    try {
      await writer.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');
      await writer.run('INSERT INTO notes (body) VALUES (?)', 'persisted');
    } finally {
      await writer.close();
    }
    const reader = await connect(path, { readonly: true });
    try {
      assert.deepEqual(await reader.all('SELECT body FROM notes'), [{ body: 'persisted' }]);
      await assert.rejects(reader.exec("INSERT INTO notes (body) VALUES ('blocked')"), /readonly/i);
    } finally {
      await reader.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  const { Database: CompatDatabase } = await importPackage(`${upstream}/compat`);
  const compat = new CompatDatabase(':memory:');
  try {
    compat.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1), (2), (3)');
    assert.deepEqual(compat.prepare('SELECT x FROM t WHERE x % 2 = ?').all([1]), [{ x: 1 }, { x: 3 }]);
    assert.deepEqual(compat.prepare('SELECT x FROM t ORDER BY x').pluck(true).all(), [1, 2, 3]);
  } finally {
    compat.close();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      memoryCrud: true,
      transactionRollback: true,
      batchCount,
      persistence: true,
      compat: true,
      bundledBinding,
    },
    assets: [],
  };
}
