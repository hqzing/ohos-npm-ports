import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const upstream = '@signalapp/sqlcipher';
const portPackage = '@ohos-npm-ports/signalapp-sqlcipher';
const prebuildFile = '@signalapp+sqlcipher.node';

export default async function test({ projectDir, mode, version, revision, importPackage }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const hostPrebuild = join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`, prebuildFile);
  assert.ok(existsSync(hostPrebuild), `missing packaged prebuild: ${hostPrebuild}`);
  if (mode === 'overrides') {
    const ohosPrebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', prebuildFile);
    assert.ok(existsSync(ohosPrebuild), `missing packaged OpenHarmony prebuild: ${ohosPrebuild}`);
    assert.ok(!existsSync(join(packageDir, 'build')), 'override package must not contain local build outputs');
  }

  const module = await importPackage(upstream);
  const Database = typeof module.default === 'function'
    ? module.default
    : module.default?.default ?? module.Database;
  const setLogger = module.setLogger ?? module.default?.setLogger;
  assert.equal(typeof Database, 'function');
  assert.equal(typeof setLogger, 'function');

  if (process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.split('\\').join('/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/prebuilds/openharmony-arm64/@signalapp+sqlcipher.node')),
      `OpenHarmony prebuild was not loaded: ${JSON.stringify(loaded)}`,
    );
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'sqlcipher-port-'));
  let db;
  let reopened;
  try {
    const dbPath = join(tempDir, 'encrypted.sqlite');
    db = new Database(dbPath);
    db.pragma("key = 'open harmony secret'");
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.exec(`
      CREATE TABLE ports (id INTEGER PRIMARY KEY, name TEXT, value INTEGER, payload BLOB);
      INSERT INTO ports (name, value, payload) VALUES
        ('sqlcipher', 42, x'4f484f53'),
        ('fts5', 7, NULL);
    `);

    const sqliteVersion = db.prepare('SELECT sqlite_version() AS version', { pluck: true }).get();
    assert.match(sqliteVersion, /^3\.\d+\.\d+$/);
    assert.deepEqual(db.prepare('SELECT name, value, payload FROM ports WHERE id = ?').get([1]), {
      name: 'sqlcipher',
      value: 42,
      payload: Buffer.from('OHOS'),
    });
    assert.equal(
      db.prepare('SELECT count(*) FROM ports WHERE value >= $min', { pluck: true }).get({ min: 42 }),
      1,
    );

    const insert = db.prepare('INSERT INTO ports (name, value) VALUES ($name, $value)');
    assert.throws(
      () => db.transaction(() => {
        insert.run({ name: 'rolled-back', value: 1 });
        throw new Error('rollback sentinel');
      })(),
      /rollback sentinel/,
    );
    assert.equal(
      db.prepare("SELECT count(*) FROM ports WHERE name = 'rolled-back'", { pluck: true }).get(),
      0,
    );
    assert.equal(
      db.prepare('SELECT 9223372036854775807 AS max', { bigint: true }).get().max,
      9223372036854775807n,
    );

    let received;
    db.createFunction('capture', (...args) => {
      received = args;
    });
    db.prepare('SELECT capture(?, ?)').run(['OpenHarmony', 7]);
    assert.deepEqual(received, ['OpenHarmony', 7]);

    db.initTokenizer();
    assert.deepEqual(db.signalTokenize('Hello, OpenHarmony world!'), ['hello', 'openharmony', 'world']);
    db.exec('CREATE VIRTUAL TABLE documents USING fts5(content, tokenize=signal_tokenizer)');
    db.exec("INSERT INTO documents VALUES ('Hello, OpenHarmony world!')");
    assert.deepEqual(
      db.prepare('SELECT content FROM documents WHERE documents MATCH ?', { pluck: true }).all(['openharmony']),
      ['Hello, OpenHarmony world!'],
    );
    db.close();
    db = undefined;

    const ciphertext = readFileSync(dbPath);
    assert.notEqual(ciphertext.subarray(0, 15).toString('latin1'), 'SQLite format 3');
    assert.equal(ciphertext.includes(Buffer.from('OpenHarmony')), false);

    reopened = new Database(dbPath);
    reopened.pragma("key = 'open harmony secret'");
    assert.deepEqual(
      reopened.prepare('SELECT name FROM ports ORDER BY id', { pluck: true }).all(),
      ['sqlcipher', 'fts5'],
    );
    reopened.close();
    reopened = new Database(dbPath);
    assert.throws(() => reopened.prepare('SELECT count(*) FROM ports').get(), /file is not a database/);
    reopened.close();
    reopened = new Database(dbPath);
    reopened.pragma("key = 'wrong secret'");
    assert.throws(() => reopened.prepare('SELECT count(*) FROM ports').get(), /file is not a database/);
    reopened.close();
    reopened = undefined;

    return {
      result: {
        sqliteVersion,
        encryptionAtRest: true,
        parameterBinding: true,
        transactionRollback: true,
        bigint: true,
        userFunction: true,
        signalTokenizer: true,
      },
      assets: [],
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore cleanup errors.
    }
    try {
      reopened?.close();
    } catch {
      // Ignore cleanup errors.
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
}
