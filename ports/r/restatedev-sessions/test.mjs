// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 0.14.1 publishes native addons only for Linux (x64/arm64 glibc) and macOS arm64; this port adds the source-built OpenHarmony arm64 slot, while Windows has no binding.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@restatedev/sessions';
const portPackage = '@ohos-npm-ports/restatedev-sessions';
const slotPackage = '@ohos-npm-ports/restatedev-sessions-openharmony-arm64';
const nativeBinary = 'sessions.node';

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
}

function memoryStore(map) {
  return {
    get: async (key) => map.get(key),
    set: (key, value) => {
      map.set(key, Uint8Array.from(value));
    },
    clear: (key) => {
      map.delete(key);
    },
    sync: async () => {},
    keys: async () => [...map.keys()],
  };
}

function makeHost({ Stop, map, service, key = 'alice', id, sends = [] }) {
  return {
    key,
    request: {
      id,
      target: { service, key, handler: 'h' },
      attempt: 1,
      attemptCompletedSignal: new AbortController().signal,
    },
    stop: new Stop(),
    store: memoryStore(map),
    call: () => {
      throw new Error('unexpected RPC during local functional test');
    },
    send: (send) => {
      sends.push(send);
    },
    cancel: () => {},
  };
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  importPackage,
  requirePackage,
  resolvePackage,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'].default, './dist/index.js');
  assert.equal(pkg.exports['./internal'].default, './dist/internal.js');
  assert.ok(pkg.files.includes('dist'));
  assert.ok(pkg.files.includes('src'));

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.optionalDependencies?.[slotPackage], expectedVersion);
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name.startsWith('@restatedev/sessions-') && name !== slotPackage) {
        assert.equal(range, version, `${name} must retain the upstream version`);
      }
    }
    const loader = readFileSync(join(packageRoot, 'dist', 'addon.js'), 'utf8');
    assert.ok(loader.includes("machine === 'openharmony-arm64'"), 'loader must branch on OpenHarmony');
    assert.ok(loader.includes(slotPackage), 'loader must resolve the OpenHarmony slot package');
  }

  const restate = await importPackage(upstream);
  for (const name of [
    'sessionObject',
    'serve',
    'connect',
    'served',
    'remote',
    'TerminalError',
    'CancelledError',
    'serde',
  ]) {
    assert.ok(name in restate, `missing main export ${name}`);
  }
  assert.equal(typeof restate.sessionObject, 'function');

  const internal = await importPackage(`${upstream}/internal`);
  for (const name of [
    'open',
    'contextOf',
    'invoke',
    'Attempt',
    'withAttempt',
    'Stop',
    'Vm',
    'manifestV6',
    'HEAD_KEY',
  ]) {
    assert.ok(name in internal, `missing internal export ${name}`);
  }
  assert.equal(typeof internal.Stop, 'function');
  assert.equal(typeof internal.Vm, 'function');
  const { Stop } = internal;

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
    const slotPkg = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotPkg.name, slotPackage);
    assert.equal(slotPkg.version, expectedVersion);
    assert.deepEqual(slotPkg.os, ['openharmony']);
    assert.deepEqual(slotPkg.cpu, ['arm64']);
    assert.equal(slotPkg.main, nativeBinary);
    assert.ok(slotPkg.files.includes(nativeBinary));
    assert.ok(slotPkg.files.includes('LICENSE'));
    const bindingPath = join(dirname(slotManifestPath), nativeBinary);
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertAarch64Elf(bindingPath);
    const binding = requirePackage(slotPackage);
    for (const name of ['open', 'openOnVm', 'Vm', 'Identity', 'explicitRecoveryProtocolRange']) {
      assert.equal(typeof binding[name], 'function', `missing native binding export ${name}`);
    }
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${slotPackage}/${nativeBinary}`)),
      `loader did not load the OpenHarmony slot addon: ${sharedObjects.join(', ')}`,
    );
  }

  // Native SQL database over a JavaScript store, including a committed
  // transaction, rollback, and a second session reading the stored state.
  const stored = new Map();
  const namespace = `PortTest/${version}/${Math.random().toString(36).slice(2)}`;
  const db = await internal.open(namespace, memoryStore(stored));
  try {
    await db.execute(
      'CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount INTEGER NOT NULL, payload BLOB)',
    );
    await db.execute('INSERT INTO items VALUES(?, ?, ?, ?)', [1, 'alpha', 10, Uint8Array.from([1, 2, 3])]);
    await db.execute('INSERT INTO items VALUES(?, ?, ?, ?)', [2, 'beta', 20, null]);
    assert.deepEqual(await db.get('SELECT id, name, amount FROM items WHERE id = ?', [1]), {
      id: 1,
      name: 'alpha',
      amount: 10,
    });
    assert.deepEqual(await db.values('SELECT id, name FROM items ORDER BY id'), [
      [1, 'alpha'],
      [2, 'beta'],
    ]);
    const inserted = await db.transaction(async (tx) => {
      await tx.execute('INSERT INTO items VALUES(?, ?, ?, ?)', [3, 'gamma', 30, null]);
      return (await tx.get('SELECT amount FROM items WHERE id = ?', [3])).amount;
    });
    assert.equal(inserted, 30);
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute('UPDATE items SET amount = amount + 1 WHERE id = ?', [1]);
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assert.equal((await db.get('SELECT amount FROM items WHERE id = ?', [1])).amount, 10);
  } finally {
    await db.save();
  }
  const reopened = await internal.open(namespace, memoryStore(stored));
  try {
    assert.deepEqual(await reopened.values('SELECT count(*) FROM items'), [[3]]);
    assert.deepEqual(await reopened.values('PRAGMA integrity_check'), [['ok']]);
    assert.equal(reopened.isUsable(), true);
  } finally {
    await reopened.save();
  }

  // A session object with schema migration, transactional writes, a
  // transaction-local send, a read-only view, idempotent replay, and rollback.
  const audit = restate.service({
    name: 'PortAudit',
    handlers: { record: async (_ctx, entry) => entry },
  });
  const ledger = restate.sessionObject({
    name: 'PortLedger',
    schema: [
      'CREATE TABLE accounts(id TEXT PRIMARY KEY, balance INTEGER NOT NULL)',
      'CREATE TABLE transfers(id TEXT PRIMARY KEY, from_id TEXT NOT NULL, to_id TEXT NOT NULL, amount INTEGER NOT NULL)',
    ],
    handlers: {
      deposit: async (ctx, { id, amount }) => {
        await ctx.db.execute(
          'INSERT INTO accounts(id, balance) VALUES(?, ?) ' +
            'ON CONFLICT(id) DO UPDATE SET balance = balance + excluded.balance',
          [id, amount],
        );
        return (await ctx.db.get('SELECT balance FROM accounts WHERE id = ?', [id])).balance;
      },
      transfer: (ctx, { id, from, to, amount }) =>
        ctx.db.transaction(async (tx) => {
          const previous = await tx.get('SELECT id FROM transfers WHERE id = ?', [id]);
          if (previous !== undefined) {
            return (await tx.get('SELECT balance FROM accounts WHERE id = ?', [from])).balance;
          }
          await tx.execute('UPDATE accounts SET balance = balance - ? WHERE id = ?', [amount, from]);
          await tx.execute('UPDATE accounts SET balance = balance + ? WHERE id = ?', [amount, to]);
          await tx.execute('INSERT INTO transfers(id, from_id, to_id, amount) VALUES(?, ?, ?, ?)', [
            id,
            from,
            to,
            amount,
          ]);
          tx.send(audit).record({ id, from, to, amount });
          return (await tx.get('SELECT balance FROM accounts WHERE id = ?', [from])).balance;
        }),
      rollback: (ctx) =>
        ctx.db.transaction(async (tx) => {
          await tx.execute("UPDATE accounts SET balance = 0 WHERE id = 'a'");
          tx.send(audit).record({ id: 'rolled-back' });
          throw new restate.TerminalError('rollback requested');
        }),
    },
    views: {
      balance: async (ctx, id) =>
        (await ctx.db.get('SELECT balance FROM accounts WHERE id = ?', [id]))?.balance ?? 0,
    },
  });
  const host = (map, { key = 'alice', id, sends = [] } = {}) =>
    makeHost({ Stop, map, service: 'PortLedger', key, id, sends });

  const state = new Map();
  assert.equal(await internal.invoke(ledger, 'deposit', host(state, { id: 'd1' }), { id: 'a', amount: 100 }), 100);
  assert.equal(await internal.invoke(ledger, 'deposit', host(state, { id: 'd2' }), { id: 'b', amount: 20 }), 20);
  const sends = [];
  assert.equal(
    await internal.invoke(ledger, 'transfer', host(state, { id: 't1', sends }), {
      id: 't1',
      from: 'a',
      to: 'b',
      amount: 30,
    }),
    70,
  );
  assert.equal(sends.length, 1);
  assert.equal(sends[0].service, 'PortAudit');
  assert.equal(sends[0].method, 'record');
  assert.equal(await internal.invoke(ledger, 'balance', host(state, { id: 'v1' }), 'a'), 70);
  assert.equal(await internal.invoke(ledger, 'balance', host(state, { id: 'v2' }), 'b'), 50);

  // Replaying the same transfer attempt is idempotent and sends nothing again.
  assert.equal(
    await internal.invoke(ledger, 'transfer', host(state, { id: 't1', sends }), {
      id: 't1',
      from: 'a',
      to: 'b',
      amount: 30,
    }),
    70,
  );
  assert.equal(sends.length, 1);
  await assert.rejects(
    internal.invoke(ledger, 'rollback', host(state, { id: 'r1', sends })),
    /rollback requested/,
  );
  assert.equal(await internal.invoke(ledger, 'balance', host(state, { id: 'v3' }), 'a'), 70);
  assert.equal(sends.length, 1);
  assert.equal(await internal.invoke(ledger, 'balance', host(new Map(), { key: 'empty', id: 'v4' }), 'a'), 0);

  const endpoint = restate.endpoint().bind(ledger);
  const manifest = internal.manifestV6(endpoint, 'BIDI_STREAM');
  assert.equal(manifest.protocolMode, 'BIDI_STREAM');
  assert.ok(manifest.explicitRecoveryProtocol, 'manifest must carry the explicit recovery protocol range');
  assert.ok(manifest.explicitRecoveryProtocol.minVersion <= manifest.explicitRecoveryProtocol.maxVersion);
  const service = manifest.services.find((entry) => entry.name === 'PortLedger');
  assert.ok(service, 'manifest must contain the session object');
  assert.equal(service.enableLazyState, true);
  assert.deepEqual(service.eagerStateKeysWhitelist, [internal.HEAD_KEY]);
  for (const handler of service.handlers) {
    assert.equal(handler.protocolFamily, 'EXPLICIT_RECOVERY');
  }
  assert.throws(() => internal.manifestV6(restate.endpoint().bind(ledger), 'REQUEST_RESPONSE'), /bidirectional/);

  return {
    result: {
      platform: process.platform,
      arch: process.arch,
      mainExports: true,
      internalExports: true,
      native: process.platform === 'openharmony' && mode === 'overrides' ? 'slot' : 'upstream',
      sqlRows: 3,
      transactionRollback: true,
      sessionBalance: 70,
      sessionSendCount: sends.length,
      manifestProtocol: manifest.explicitRecoveryProtocol,
    },
    assets: [],
  };
}
