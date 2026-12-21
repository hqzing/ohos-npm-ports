// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 0.5.1 publishes native Node and SQLite extension packages only for Linux and macOS, so win32 has no binding for either the upstream baseline or this port; functional verification covers Linux, macOS, and OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const upstream = '@russellthehippo/honker-node';
const portPackage = '@ohos-npm-ports/russellthehippo-honker-node';
const nativeBinary = 'honker.openharmony-arm64.node';
const extensionLibrary = 'libhonker_ext.so';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(16), 3, `${file} must be a shared object`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'wrapper.js');
  assert.equal(pkg.types, 'wrapper.d.ts');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of [nativeBinary, extensionLibrary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    for (const script of ['preinstall', 'install', 'postinstall', 'prepare', 'prepublishOnly']) {
      assert.equal(Object.hasOwn(pkg.scripts ?? {}, script), false, `unexpected lifecycle script: ${script}`);
    }
    const optional = pkg.optionalDependencies ?? {};
    const nodePlatform = Object.entries(optional).filter(([name]) =>
      name.startsWith('@russellthehippo/honker-node-'));
    const extensionPlatform = Object.entries(optional).filter(([name]) =>
      name.startsWith('@russellthehippo/honker-ext-'));
    assert.equal(nodePlatform.length, 4, 'upstream desktop native packages must remain');
    assert.equal(extensionPlatform.length, 4, 'upstream desktop extension packages must remain');
    for (const [name, range] of nodePlatform) assert.equal(range, version, name);
    for (const [name, range] of extensionPlatform) assert.match(range, /^\d+\.\d+\.\d+$/, name);
    assertAarch64Elf(join(packageDir, nativeBinary));
    assertAarch64Elf(join(packageDir, extensionLibrary));
    const nativeLoader = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.ok(nativeLoader.includes("process.platform === 'openharmony'"));
    assert.ok(nativeLoader.includes(`require('./${nativeBinary}')`));
    const extensionLoader = readFileSync(join(packageDir, 'extension.js'), 'utf8');
    assert.ok(extensionLoader.includes("process.platform === 'openharmony'"));
    assert.ok(extensionLoader.includes('path.join(__dirname, filename)'));
  }

  const api = requirePackage(upstream);
  const extension = requirePackage(`${upstream}/extension`);
  for (const name of [
    'open',
    'Database',
    'Transaction',
    'UpdateEvents',
    'Queue',
    'Outbox',
    'Job',
    'ClaimWaker',
    'Stream',
    'StreamEvent',
    'StreamSubscription',
    'CheckpointMigrationError',
    'Listener',
    'Scheduler',
    'Lock',
    'native',
  ]) {
    assert.ok(api[name] !== undefined, `missing export: ${name}`);
  }
  assert.equal(typeof api.open, 'function');
  assert.equal(typeof api.Database, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedAddons = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedAddons.length > 0, 'native addon was not loaded');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(
      loadedAddons.some((file) => resolve(file) === resolve(packageDir, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loadedAddons.join(', ')}`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'honker-node-port-'));
  try {
    const db = api.open(join(workDir, 'honker.db'));
    try {
      let tx = db.transaction();
      tx.execute('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)');
      tx.execute('INSERT INTO items (name) VALUES (?)', ['first']);
      tx.commit();
      assert.deepEqual(db.query('SELECT name FROM items'), [{ name: 'first' }]);

      tx = db.transaction();
      tx.execute('INSERT INTO items (name) VALUES (?)', ['rolled-back']);
      tx.rollback();
      assert.deepEqual(db.query('SELECT COUNT(*) AS count FROM items'), [{ count: 1 }]);

      const queue = db.queue('orders');
      const queued = queue.enqueue({ order: 42 });
      assert.ok(queued > 0);
      const pendingRow = queue.getJob(queued);
      assert.equal(pendingRow.state, 'pending');
      assert.deepEqual(JSON.parse(pendingRow.payload), { order: 42 });
      const job = queue.claimOne('worker-1');
      assert.equal(job.id, queued);
      assert.deepEqual(job.payload, { order: 42 });
      assert.equal(job.workerId, 'worker-1');
      assert.equal(job.heartbeat(60), true);
      assert.equal(job.ack(), true);
      assert.equal(queue.getJob(queued), null);

      const batchQueue = db.queue('batch');
      batchQueue.enqueue({ n: 1 });
      batchQueue.enqueue({ n: 2 });
      const jobs = batchQueue.claimBatch('worker-2', 2);
      assert.equal(jobs.length, 2);
      assert.equal(batchQueue.ackBatch(jobs.map((entry) => entry.id), 'worker-2'), 2);

      const retryQueue = db.queue('retry', { maxAttempts: 2 });
      retryQueue.enqueue({ attempt: 1 });
      const firstAttempt = retryQueue.claimOne('worker-3');
      assert.equal(firstAttempt.retry(0, 'transient'), true);
      const secondAttempt = retryQueue.claimOne('worker-4');
      assert.equal(secondAttempt.attempts, 2);
      assert.equal(secondAttempt.fail('permanent'), true);
      assert.deepEqual(db.query('SELECT COUNT(*) AS count FROM _honker_dead'), [{ count: 1 }]);

      const txQueue = db.queue('tx-atomic');
      tx = db.transaction();
      tx.execute('INSERT INTO items (name) VALUES (?)', ['batch-rollback']);
      txQueue.enqueueTx(tx, { value: 'dropped' });
      tx.rollback();
      assert.deepEqual(db.query("SELECT COUNT(*) AS count FROM _honker_live WHERE queue='tx-atomic'"), [{ count: 0 }]);

      const stream = db.stream('events');
      const offsetOne = stream.publish({ event: 1 });
      const offsetTwo = stream.publishWithKey('key-2', { event: 2 });
      assert.ok(offsetTwo > offsetOne);
      const events = stream.readSince(0, 10);
      assert.equal(events.length, 2);
      assert.deepEqual(events[0].payload, { event: 1 });
      assert.deepEqual(events[1].payload, { event: 2 });
      assert.equal(events[1].key, 'key-2');
      assert.equal(stream.saveOffset('consumer-1', offsetOne), true);
      assert.equal(stream.getOffset('consumer-1'), offsetOne);
      const unpublished = stream.readFromConsumer('consumer-1', 10);
      assert.equal(unpublished.length, 1);
      assert.equal(unpublished[0].offset, offsetTwo);

      const scheduler = db.scheduler();
      scheduler.add({
        name: 'periodic',
        queue: 'orders',
        schedule: '@every 1s',
        payload: { kind: 'tick' },
      });
      const scheduleRows = scheduler.list();
      assert.equal(scheduleRows.length, 1);
      assert.equal(scheduleRows[0].name, 'periodic');
      assert.equal(scheduleRows[0].enabled, true);
      const soonest = scheduler.soonest();
      assert.ok(soonest > 0);
      assert.equal(scheduler.pause('periodic'), true);
      assert.equal(scheduler.pause('periodic'), false);
      const future = Math.max(Math.floor(Date.now() / 1000) + 5, soonest + 5);
      assert.equal(scheduler.tick(future).length, 0);
      assert.equal(scheduler.resume('periodic'), true);
      const fires = scheduler.tick(future);
      assert.ok(fires.length >= 1, 'resumed scheduler must emit a due fire');
      assert.equal(scheduler.update('periodic', { priority: 5 }), true);
      assert.equal(scheduler.remove('periodic'), 1);

      const lock = db.tryLock('resource', 'owner-a', 60);
      assert.ok(lock);
      assert.equal(db.tryLock('resource', 'owner-b', 60), null);
      assert.equal(lock.heartbeat(60), true);
      assert.equal(lock.release(), true);
      assert.equal(lock.release(), false);
      assert.ok(db.tryLock('resource', 'owner-b', 60));

      assert.equal(db.tryRateLimit('limit', 2, 60), true);
      assert.equal(db.tryRateLimit('limit', 2, 60), true);
      assert.equal(db.tryRateLimit('limit', 2, 60), false);
      assert.ok(db.sweepRateLimits(0) >= 0);

      db.saveResult(42, '{"ok":true}', 60);
      assert.equal(db.getResult(42), '{"ok":true}');
      assert.ok(db.sweepResults() >= 0);

      const listener = db.listen('notifications', { fallbackPollS: 0.01 });
      const waiting = listener.next();
      db.notify('notifications', { id: 7 });
      try {
        const result = await waiting;
        assert.equal(result.done, false);
        assert.equal(result.value.channel, 'notifications');
        assert.deepEqual(result.value.payload, { id: 7 });
      } finally {
        listener.close();
      }
    } finally {
      db.close();
    }

    assert.equal(extension.EXTENSION_ENTRYPOINT, 'sqlite3_honkerext_init');
    const extensionInfo = extension.extensionInfo();
    assert.equal(extensionInfo.entrypoint, 'sqlite3_honkerext_init');
    assert.ok(extensionInfo.path.length > 0, 'extension path must be reported');
    if (mode === 'overrides' && process.platform === 'openharmony') {
      assert.equal(resolve(extensionInfo.path), resolve(packageDir, extensionLibrary));
      assertAarch64Elf(extensionInfo.path);
    }
    assert.ok(lstatSync(extensionInfo.path).isFile(), 'extension path must point to a file');

    const sqlite = new DatabaseSync(':memory:', { allowExtension: true });
    try {
      sqlite.loadExtension(extensionInfo.path);
      assert.equal(sqlite.prepare('SELECT honker_bootstrap() AS bootstrapped').get().bootstrapped, 1);

      const sqlQueueId = sqlite.prepare(
        "SELECT honker_enqueue('ext-queue', ?, NULL, NULL, 0, 3, NULL) AS id",
      ).get(JSON.stringify({ from: 'extension' })).id;
      assert.ok(sqlQueueId > 0);
      const claimed = JSON.parse(
        sqlite.prepare("SELECT honker_claim_batch('ext-queue', 'sql-worker', 1, 30) AS rows").get().rows,
      );
      assert.equal(claimed.length, 1);
      assert.equal(claimed[0].id, sqlQueueId);
      assert.deepEqual(JSON.parse(claimed[0].payload), { from: 'extension' });
      assert.equal(
        sqlite.prepare("SELECT honker_ack_batch(?, 'sql-worker') AS acked").get(JSON.stringify([sqlQueueId])).acked,
        1,
      );

      sqlite.exec('BEGIN IMMEDIATE');
      sqlite.prepare(
        "SELECT honker_enqueue('ext-rollback', '{\"dropped\":true}', NULL, NULL, 0, 3, NULL) AS id",
      ).get();
      sqlite.exec('ROLLBACK');
      assert.equal(
        sqlite.prepare("SELECT COUNT(*) AS count FROM _honker_live WHERE queue='ext-rollback'").get().count,
        0,
      );

      const streamOffset = sqlite.prepare(
        "SELECT honker_stream_publish('ext-topic', 'k', '{\"event\":9}') AS offset",
      ).get().offset;
      const streamRows = JSON.parse(
        sqlite.prepare("SELECT honker_stream_read_since('ext-topic', 0, 10) AS rows").get().rows,
      );
      assert.equal(streamRows.length, 1);
      assert.equal(streamRows[0].offset, streamOffset);
      assert.deepEqual(JSON.parse(streamRows[0].payload), { event: 9 });
      sqlite.prepare(
        "SELECT honker_scheduler_register('ext-schedule', 'ext-queue', '@every 1s', '{}', 0, NULL, 3)",
      ).get();
      assert.equal(JSON.parse(sqlite.prepare('SELECT honker_scheduler_list() AS rows').get().rows).length, 1);
      assert.equal(
        sqlite.prepare("SELECT honker_lock_acquire('ext-lock', 'ext-owner', 60) AS acquired").get().acquired,
        1,
      );
      assert.equal(
        sqlite.prepare("SELECT honker_lock_release('ext-lock', 'ext-owner') AS released").get().released,
        1,
      );
    } finally {
      sqlite.close();
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  return {
    result: {
      exportsVerified: true,
      transactionAtomicity: true,
      queueLifecycle: true,
      streamOffsets: true,
      schedulerFires: 1,
      locksAndLimits: true,
      extensionEntrypoint: extension.EXTENSION_ENTRYPOINT,
      extensionBootstrap: 1,
      extensionQueue: true,
      extensionRollback: true,
    },
    assets: [],
  };
}
