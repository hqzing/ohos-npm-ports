import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'lmdb';
const portPackage = '@ohos-npm-ports/lmdb';

async function exercise(lmdb) {
  const directory = mkdtempSync(join(tmpdir(), 'lmdb-port-'));
  try {
    let db = lmdb.open({ path: directory });
    try {
      await db.put('greeting', { text: 'hello', count: 2 });
      await db.put(10, 'ten');
      await db.put('a', [1, 2, 3]);
      await db.put('b', { nested: true });
      assert.deepEqual(await db.get('greeting'), { text: 'hello', count: 2 });
      assert.equal(await db.get(10), 'ten');
      assert.equal(await db.get('missing'), undefined);
      const result = await db.transaction(() => {
        db.put('c', 3);
        db.put('d', 4);
        assert.equal(db.get('c'), 3, 'reads must see uncommitted transaction writes');
        return 'committed';
      });
      assert.equal(result, 'committed');
      const entries = [...db.getRange({ start: 'a', end: 'e' })].map(({ key, value }) => [key, value]);
      assert.deepEqual(entries, [
        ['a', [1, 2, 3]],
        ['b', { nested: true }],
        ['c', 3],
        ['d', 4],
      ]);
      assert.equal(await db.remove('b'), true);
      assert.equal(await db.get('b'), undefined);
      assert.deepEqual([...db.getRange({ start: 'c', end: 'e', limit: 1 })].map(({ key }) => key), ['c']);
    } finally {
      await db.close();
    }
    db = lmdb.open({ path: directory });
    try {
      assert.deepEqual(await db.get('greeting'), { text: 'hello', count: 2 });
      assert.equal(await db.get('d'), 4);
    } finally {
      await db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export default async function test({ projectDir, requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const cjs = requirePackage(upstream);
  assert.equal(typeof cjs.open, 'function');
  assert.match(cjs.version.versionString, /^LMDB /);
  await exercise(cjs);

  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const esm = await import(pathToFileURL(join(packageRoot, 'node-index.js')).href);
  assert.equal(typeof esm.open, 'function');
  assert.equal(esm.version.versionString, cjs.version.versionString);
  await exercise(esm);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      crud: true,
      transaction: true,
      range: true,
      persistence: true,
      cjs: true,
      esm: true,
    },
    assets: [],
  };
}
