import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

const upstream = '@tursodatabase/sync';
const portPackage = '@ohos-npm-ports/tursodatabase-sync';
const nativeBinary = 'sync.openharmony-arm64.node';

function hostSuffix() {
  if (process.platform === 'openharmony') return `openharmony-${process.arch}`;
  if (process.platform === 'darwin') return `darwin-${process.arch}`;
  if (process.platform === 'win32') return `win32-${process.arch}-msvc`;
  if (process.platform === 'linux') {
    const glibc = process.report?.getReport?.()?.header?.glibcVersionRuntime;
    return `linux-${process.arch}-${glibc ? 'gnu' : 'musl'}`;
  }
  return `${process.platform}-${process.arch}`;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function removeDatabaseFiles(path) {
  for (const suffix of ['', '-wal', '-info', '-changes', '-wal-revert']) {
    try {
      unlinkSync(`${path}${suffix}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './dist/promise.js');
  assert.equal(pkg.module, './dist/promise.js');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'], './dist/promise.js');
  assert.equal(typeof pkg.dependencies?.['@tursodatabase/database-common'], 'string');
  assert.equal(typeof pkg.dependencies?.['@tursodatabase/sync-common'], 'string');

  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length > 0, 'desktop optional dependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith('@tursodatabase/sync-'), `unexpected optionalDependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must keep ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the port manifest');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
  }

  const api = await importPackage(upstream);
  for (const name of ['Database', 'Transaction', 'connect', 'retryFetch']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => file.split(sep).join('/'));
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = join(packageRoot, nativeBinary).split(sep).join('/');
    assert.ok(
      loadedBindings.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not load the packaged binding: ${loadedBindings.join(', ')}`,
    );
    assert.ok(loadedBindings.some((file) => file === expected), `unexpected loaded binding path: ${loadedBindings.join(', ')}`);
  } else {
    const expected = `sync.${hostSuffix()}.node`;
    assert.ok(
      loadedBindings.some((file) => file.endsWith(`/${expected}`)),
      `native binding for ${expected} was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  // Validates the retry helper re-exported by the sync package.
  let attempts = 0;
  const retryingFetch = api.retryFetch({
    attempts: 3,
    delayMs: 1,
    backoff: 2,
    fetch: async () => {
      attempts += 1;
      return new Response('unavailable', { status: 503 });
    },
  });
  const retryResponse = await retryingFetch('http://127.0.0.1/unavailable');
  assert.equal(retryResponse.status, 503);
  assert.equal(attempts, 3);

  // Local (non-sync) database through the native Turso database binding.
  const memory = await api.connect({ path: ':memory:' });
  try {
    assert.ok(memory instanceof api.Database);
    assert.deepEqual(await memory.get('SELECT 1 AS one'), { one: 1 });
    await memory.exec(`
      CREATE TABLE ports (
        id INTEGER PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        value INTEGER,
        payload BLOB,
        note TEXT
      )
    `);
    const insert = await memory.prepare('INSERT INTO ports (name, value, payload, note) VALUES (?, ?, ?, ?)');
    const firstInsert = await insert.run('answer', 42, Buffer.from('OpenHarmony'), 'Résumé');
    assert.equal(firstInsert.changes, 1);
    assert.equal(firstInsert.lastInsertRowid, 1);
    const secondInsert = await insert.run('null-value', null, null, null);
    assert.equal(secondInsert.changes, 1);
    assert.equal(secondInsert.lastInsertRowid, 2);
    await insert.close();

    const rows = await (await memory.prepare('SELECT name, value, payload, note FROM ports ORDER BY id')).all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].name, 'answer');
    assert.equal(rows[0].value, 42);
    assert.equal(Buffer.from(rows[0].payload).toString(), 'OpenHarmony');
    assert.equal(rows[0].note, 'Résumé');
    assert.deepEqual(rows[1], { name: 'null-value', value: null, payload: null, note: null });

    const selectOne = await memory.prepare('SELECT name, value FROM ports WHERE name = ?');
    assert.deepEqual(await selectOne.get('answer'), { name: 'answer', value: 42 });
    assert.equal(await selectOne.get('missing'), undefined);
    await selectOne.close();

    const plucked = await memory.prepare('SELECT value FROM ports WHERE name = ?');
    assert.equal(await plucked.pluck().get('answer'), 42);
    await plucked.close();

    const iterated = [];
    const iterator = await memory.prepare('SELECT name FROM ports ORDER BY id');
    for await (const row of iterator.iterate()) iterated.push(row.name);
    await iterator.close();
    assert.deepEqual(iterated, ['answer', 'null-value']);

    const update = await memory.prepare('UPDATE ports SET value = :value, note = :note WHERE name = :name');
    const updated = await update.run({ name: 'answer', value: 43, note: 'updated' });
    assert.equal(updated.changes, 1);
    await update.close();
    assert.deepEqual(await memory.get('SELECT value, note FROM ports WHERE name = ?', 'answer'), { value: 43, note: 'updated' });

    await memory.pragma('user_version = 7');
    const pragmaRows = await memory.pragma('user_version');
    assert.equal(Object.values(pragmaRows[0])[0], 7);

    const batchRows = await memory.batch([
      { sql: 'INSERT INTO ports (name, value) VALUES (?, ?)', args: ['batch-a', 5] },
      { sql: 'SELECT name, value FROM ports WHERE name = ?', args: ['batch-a'] },
    ], { mode: 'write' });
    assert.equal(batchRows.length, 2);
    assert.equal(batchRows[0].rowsAffected, 1);
    assert.deepEqual(batchRows[1].rows, [{ name: 'batch-a', value: 5 }]);

    const insertTransaction = memory.transactionAsync(async (txn, entries) => {
      const stmt = await txn.prepare('INSERT INTO ports (name, value) VALUES (?, ?)');
      try {
        for (const [name, value] of entries) await stmt.run(name, value);
      } finally {
        await stmt.close();
      }
      return entries.length;
    });
    assert.equal(await insertTransaction([['tx-a', 1], ['tx-b', 2]]), 2);
    const failingTransaction = memory.transactionAsync(async (txn) => {
      await txn.run('INSERT INTO ports (name, value) VALUES (?, ?)', 'tx-rollback', 99);
      await txn.run('INSERT INTO ports (name, value) VALUES (?, ?)', 'answer', 100);
    });
    await assert.rejects(() => failingTransaction(), /UNIQUE|constraint/i);
    assert.equal((await memory.get('SELECT count(*) AS count FROM ports WHERE name = ?', 'tx-rollback')).count, 0);
    assert.equal((await memory.get('SELECT count(*) AS count FROM ports')).count, 5);

    await assert.rejects(() => memory.get('SELECT * FROM missing_table'), /no such table/i);
    await assert.rejects(() => memory.pull(), /sync is disabled as database was opened without sync support/);
    await assert.rejects(() => memory.stats(), /sync is disabled as database was opened without sync support/);
  } finally {
    await memory.close();
  }

  const databaseFile = join(projectDir, 'tursodatabase-sync-test.db');
  removeDatabaseFiles(databaseFile);
  try {
    const fileDb = await api.connect({ path: databaseFile });
    try {
      await fileDb.exec('CREATE TABLE persisted (id INTEGER PRIMARY KEY, value TEXT)');
      await fileDb.run('INSERT INTO persisted (value) VALUES (?)', 'on-disk');
    } finally {
      await fileDb.close();
    }
    const reopened = await api.connect({ path: databaseFile });
    try {
      assert.deepEqual(await reopened.get('SELECT value FROM persisted WHERE id = 1'), { value: 'on-disk' });
    } finally {
      await reopened.close();
    }
  } finally {
    removeDatabaseFiles(databaseFile);
  }

  // Deferred sync mode initializes the native SyncEngine and keeps local
  // writes working while the remote URL is intentionally absent.
  let remoteUrl = null;
  const syncDb = await api.connect({
    path: ':memory:',
    url: () => remoteUrl,
    clientName: 'openharmony-port-test',
    fetch: async () => {
      throw new Error('unexpected network request in deferred sync test');
    },
  });
  let cdcOperations;
  try {
    await syncDb.exec('CREATE TABLE synced (id INTEGER PRIMARY KEY, value TEXT)');
    await syncDb.run('INSERT INTO synced (value) VALUES (?)', 'local');
    assert.deepEqual(await syncDb.get('SELECT value FROM synced WHERE id = 1'), { value: 'local' });
    const stats = await syncDb.stats();
    assert.equal(stats.networkSentBytes, 0);
    assert.equal(stats.networkReceivedBytes, 0);
    assert.equal(stats.revision ?? null, null);
    assert.equal(typeof stats.cdcOperations, 'number');
    assert.ok(stats.cdcOperations > 0, 'local writes must be tracked as CDC operations');
    cdcOperations = stats.cdcOperations;
    await assert.rejects(() => syncDb.pull(), /url is empty - sync is paused/);
    await syncDb.checkpoint();
  } finally {
    await syncDb.close();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: hostSuffix(),
      databaseApi: true,
      sqlCrud: true,
      preparedStatements: true,
      transactions: true,
      batch: true,
      pragma: true,
      filePersistence: true,
      deferredSync: true,
      cdcOperations,
      retryFetch: true,
    },
    assets: [],
  };
}
