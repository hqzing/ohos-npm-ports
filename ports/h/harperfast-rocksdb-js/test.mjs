import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@harperfast/rocksdb-js';
const portPackage = '@ohos-npm-ports/harperfast-rocksdb-js';
const slotPackage = '@ohos-npm-ports/harperfast-rocksdb-js-openharmony-arm64';

function installedRoot(projectDir, name) {
  for (const base of [
    join(projectDir, 'node_modules'),
    join(projectDir, 'node_modules', 'consumer-deps', 'node_modules'),
  ]) {
    const candidate = join(base, ...name.split('/'));
    if (existsSync(join(candidate, 'package.json'))) return candidate;
  }
  throw new Error(`Cannot locate installed package ${name}`);
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = installedRoot(projectDir, upstream);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  for (const lifecycle of ['preinstall', 'install', 'postinstall', 'prepare', 'prepublishOnly']) {
    assert.equal(pkg.scripts?.[lifecycle], undefined, `unexpected install lifecycle script: ${lifecycle}`);
  }
  assert.equal(pkg.bin?.['rocksdb-js'], './bin/rocksdb-js.mjs');
  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies?.[slotPackage], expectedVersion);
  }

  const openHarmony = process.platform === 'openharmony';
  let slotRoot;
  if (openHarmony) {
    assert.equal(mode, 'overrides');
    slotRoot = installedRoot(projectDir, slotPackage);
    const slotManifest = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, './rocksdb-js.node');
    assert.deepEqual(slotManifest.files, ['rocksdb-js.node', 'LICENSE']);
    const addonPath = join(slotRoot, 'rocksdb-js.node');
    const addonStat = lstatSync(addonPath);
    assert.ok(addonStat.isFile() && !addonStat.isSymbolicLink(), 'addon must be a regular file');
    assert.ok(statSync(addonPath).size > 0, 'addon must not be empty');
    const header = readFileSync(addonPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
    const native = requirePackage(slotPackage);
    assert.equal(typeof native.Database, 'function');
    assert.equal(typeof native.Transaction, 'function');
    assert.equal(typeof native.TransactionLog, 'function');
    assert.equal(typeof native.BackgroundError, 'function');
    assert.equal(native.fatalAsserts, false);
    for (const algorithm of ['none', 'lz4', 'zstd', 'zlib', 'bzip2']) {
      assert.ok(native.supportedCompression.includes(algorithm), `missing compression ${algorithm}`);
    }
  }

  const cjs = requirePackage(upstream);
  assert.equal(typeof cjs.RocksDatabase, 'function');
  assert.equal(typeof cjs.Transaction, 'function');
  assert.equal(typeof cjs.TransactionLog, 'function');
  assert.equal(typeof cjs.BackgroundError, 'function');
  assert.equal(typeof cjs.backups, 'object');
  assert.equal(typeof cjs.supportedCompression, 'object');
  assert.ok(Array.isArray(cjs.supportedCompression));
  assert.ok(Object.isFrozen(cjs.supportedCompression));
  assert.ok(cjs.supportedCompression.includes('none'));
  assert.equal(cjs.versions['rocksdb-js'], version);
  assert.match(cjs.versions.rocksdb, /^\d+\.\d+\.\d+$/);
  if (pkg.rocksdb?.version) {
    assert.equal(cjs.versions.rocksdb, pkg.rocksdb.version);
  }
  if (openHarmony) {
    const addonPath = resolve(slotRoot, 'rocksdb-js.node');
    const loaded = Object.keys(createRequire(import.meta.url).cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => resolve(file) === addonPath),
      `OpenHarmony native binding was not loaded from ${slotPackage}: ${loaded.join(', ')}`,
    );
  }

  const compression = cjs.supportedCompression.includes('lz4')
    ? 'lz4'
    : cjs.supportedCompression.find((name) => name !== 'none') ?? 'none';
  const root = mkdtempSync(join(tmpdir(), 'harperfast-rocksdb-js-port-'));
  try {
    const dbPath = join(root, 'db');
    let db = cjs.RocksDatabase.open(dbPath, { compression });
    try {
      await db.put('alpha', { count: 1, tags: ['x', 'y'] });
      db.putSync('beta', 'two');
      db.putSync('gamma', 'three');
      assert.deepEqual(await db.get('alpha'), { count: 1, tags: ['x', 'y'] });
      assert.equal(db.getSync('beta'), 'two');
      assert.equal(await db.get('missing'), undefined);
      assert.equal(db.compression.algorithm, compression);

      assert.equal(await db.remove('beta'), undefined);
      assert.equal(db.getSync('beta'), undefined);
      const committed = await db.transaction(async (txn) => {
        await txn.put('delta', { n: 4 });
        assert.deepEqual(await txn.get('delta'), { n: 4 });
        return 'committed';
      });
      assert.equal(committed, 'committed');
      assert.deepEqual(await db.get('delta'), { n: 4 });
      await assert.rejects(
        db.transaction(async (txn) => {
          await txn.put('rolled-back', 'nope');
          throw new Error('rollback sentinel');
        }),
        /rollback sentinel/,
      );
      assert.equal(db.getSync('rolled-back'), undefined);
      db.transactionSync((txn) => {
        txn.putSync('epsilon', 'five');
      });
      assert.equal(db.getSync('epsilon'), 'five');

      assert.deepEqual(
        [...db.getRange({ start: 'a', end: 'z' })].map(({ key }) => key),
        ['alpha', 'delta', 'epsilon', 'gamma'],
      );
      assert.deepEqual(await db.getMany(['alpha', 'missing', 'gamma']), [
        { count: 1, tags: ['x', 'y'] },
        undefined,
        'three',
      ]);
      db.flushSync();
      db.compactSync();
    } finally {
      db.close();
    }

    const reopened = cjs.RocksDatabase.open(dbPath);
    try {
      assert.deepEqual(await reopened.get('alpha'), { count: 1, tags: ['x', 'y'] });
      assert.equal(reopened.getSync('delta').n, 4);
      assert.equal(reopened.getSync('epsilon'), 'five');
      const events = cjs.RocksDatabase.open(dbPath, { name: 'events' });
      try {
        events.putSync('e1', { ok: true });
        assert.deepEqual(events.getSync('e1'), { ok: true });
      } finally {
        events.close();
      }
    } finally {
      reopened.close();
    }

    const esmEntry = pathToFileURL(join(packageRoot, 'dist', 'index.mjs')).href;
    const esmProbe = run(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `import assert from 'node:assert/strict';
import { RocksDatabase, versions } from ${JSON.stringify(esmEntry)};
assert.equal(typeof RocksDatabase, 'function');
assert.equal(versions['rocksdb-js'], ${JSON.stringify(version)});
const db = RocksDatabase.open(${JSON.stringify(join(root, 'esm'))});
try {
  db.putSync('esm-key', 'esm-value');
  assert.equal(db.getSync('esm-key'), 'esm-value');
} finally {
  db.close();
}
console.log(JSON.stringify({ api: true, rocksdb: versions.rocksdb }));`,
      ],
      { cwd: projectDir, capture: true },
    );
    const esmInfo = JSON.parse(esmProbe.stdout.trim());
    assert.equal(esmInfo.api, true);
    assert.equal(esmInfo.rocksdb, cjs.versions.rocksdb);

    const cliPath = join(packageRoot, 'bin', 'rocksdb-js.mjs');
    const cliVersion = run(process.execPath, [cliPath, '--version', '--json'], {
      cwd: projectDir,
      capture: true,
    });
    assert.equal(cliVersion.code, 0);
    const versionInfo = JSON.parse(cliVersion.stdout.trim());
    assert.equal(versionInfo['rocksdb-js'], version);
    assert.equal(versionInfo.rocksdb, cjs.versions.rocksdb);
    const cliHelp = run(process.execPath, [cliPath, '--help'], {
      cwd: projectDir,
      capture: true,
    });
    assert.equal(cliHelp.code, 0);
    assert.match(cliHelp.stdout, /rocksdb-js/);

    return {
      result: {
        api: true,
        cjsAndEsm: true,
        compression,
        supportedCompression: [...cjs.supportedCompression].sort(),
        transactions: true,
        ranges: true,
        persistence: true,
        columnFamily: true,
        cli: true,
        openHarmonySlot: openHarmony,
      },
      assets: [],
    };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
