// @test-platforms: openharmony
// @test-platform-reason: This port ships a source-built OpenHarmony arm64 addon; upstream publishes desktop prebuilds only for macOS and Windows and builds from source on Linux, so functional verification targets OpenHarmony while installs remain portable.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MockZooKeeperServer } from './mock-zk-server.mjs';

const upstream = 'zookeeper';
const portPackage = '@ohos-npm-ports/zookeeper';

function withTimeout(promise, label, ms = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function assertElfAarch64(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

async function connectClient(zk) {
  const ready = new Promise((resolve, reject) => {
    const onConnect = () => {
      zk.removeListener('error', onError);
      resolve();
    };
    const onError = (error) => {
      zk.removeListener('connect', onConnect);
      reject(error);
    };
    zk.once('connect', onConnect);
    zk.once('error', onError);
  });
  zk.init();
  await withTimeout(ready, 'zookeeper connect');
}

async function closeClient(zk) {
  if (!zk) return;
  const closed = new Promise((resolve) => zk.once('close', resolve));
  try {
    zk.close();
  } catch {
    return;
  }
  await withTimeout(closed, 'zookeeper close', 3000).catch(() => {});
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const addonPath = join(
    packageDir,
    'prebuilds',
    `${process.platform}-${process.arch}`,
    `node.abi${process.versions.modules}.node`,
  );

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'build and install scripts must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be declared');
    assert.ok(pkg.files.includes('lib'), 'lib must be published');
    assert.ok(pkg.files.includes('prebuilds'), 'prebuilds must be published');
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    assert.ok(!pkg.files.includes('deps'), 'build-only dependencies must not be published');
    for (const name of ['nan', 'shelljs', 'tar']) {
      assert.equal(pkg.dependencies?.[name], undefined, `unexpected build dependency: ${name}`);
    }
    assert.equal(typeof pkg.dependencies?.async, 'string');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    assert.ok(existsSync(addonPath), `missing packaged OpenHarmony addon: ${addonPath}`);
    assertElfAarch64(addonPath);
  }

  const ZooKeeper = requirePackage(upstream);
  const constants = requirePackage(`${upstream}/lib/constants`);
  const base = requirePackage(`${upstream}/lib/zookeeper`);
  assert.equal(typeof ZooKeeper, 'function');
  assert.equal(ZooKeeper.Promise, ZooKeeper);
  assert.equal(ZooKeeper.ZooKeeper, base);

  if (mode === 'overrides') {
    const packageRequire = createRequire(manifestPath);
    const resolvedAddon = packageRequire.resolve(addonPath);
    assert.ok(
      packageRequire.cache[resolvedAddon],
      `loader did not select the packaged OpenHarmony addon: ${resolvedAddon}`,
    );
  }

  const expectedConstants = {
    ZOK: 0,
    ZSYSTEMERROR: -1,
    ZCONNECTIONLOSS: -4,
    ZBADARGUMENTS: -8,
    ZAPIERROR: -100,
    ZNONODE: -101,
    ZBADVERSION: -103,
    ZNODEEXISTS: -110,
    ZNOTEMPTY: -111,
    ZOO_PERM_READ: 1,
    ZOO_PERM_WRITE: 2,
    ZOO_PERM_CREATE: 4,
    ZOO_PERM_DELETE: 8,
    ZOO_PERM_ADMIN: 16,
    ZOO_PERM_ALL: 31,
    ZOO_CONNECTING_STATE: 1,
    ZOO_ASSOCIATING_STATE: 2,
    ZOO_CONNECTED_STATE: 3,
    ZOO_EXPIRED_SESSION_STATE: -112,
    ZOO_AUTH_FAILED_STATE: -113,
    ZOO_PERSISTENT: 0,
    ZOO_EPHEMERAL: 1,
    ZOO_SEQUENCE: 2,
    ZOO_CREATED_EVENT: 1,
    ZOO_DELETED_EVENT: 2,
    ZOO_CHANGED_EVENT: 3,
    ZOO_CHILD_EVENT: 4,
    ZOO_SESSION_EVENT: -1,
    ZOO_NOTWATCHING_EVENT: -2,
    ZOO_CONFIG_NODE: '/zookeeper/config',
  };
  for (const [name, value] of Object.entries(expectedConstants)) {
    assert.equal(constants[name], value, `unexpected constant ${name}`);
  }
  for (const [name, value] of Object.entries(expectedConstants)) {
    if (name === 'ZOO_PERSISTENT') continue;
    assert.equal(ZooKeeper[name], value, `unexpected static constant ${name}`);
  }
  assert.deepEqual(constants.ZOO_OPEN_ACL_UNSAFE, { perms: 31, scheme: 'world', auth: 'anyone' });
  assert.deepEqual(constants.ZOO_READ_ACL_UNSAFE, { perms: 1, scheme: 'world', auth: 'anyone' });
  assert.deepEqual(constants.ZOO_CREATOR_ALL_ACL, { perms: 31, scheme: 'auth', auth: '' });
  assert.equal(constants.on_connected, 'connect');
  assert.equal(constants.on_closed, 'close');

  for (const name of [
    'create',
    'exists',
    'pathExists',
    'get',
    'set',
    'delete_',
    'get_children',
    'get_children2',
    'get_acl',
    'set_acl',
    'add_auth',
    'mkdirp',
    'sync',
    'getconfig',
    'reconfig',
    'w_exists',
    'w_get',
    'w_get_children',
    'w_get_children2',
    'w_getconfig',
    'init',
    'connect',
    'close',
  ]) {
    assert.equal(typeof ZooKeeper.prototype[name], 'function', `missing API method: ${name}`);
  }

  const NativeZk = createRequire(manifestPath)('node-gyp-build')(packageDir).ZooKeeper;
  const unconnected = new ZooKeeper({});
  assert.ok(unconnected.native instanceof NativeZk);
  assert.throws(() => unconnected.native.add_auth('digest'), /expected 3 arguments/);
  assert.throws(() => unconnected.native.add_auth('digest', 'user:'), /expected 3 arguments/);
  assert.throws(() => unconnected.setLogger(42), /InvalidArgument/);

  const server = new MockZooKeeperServer();
  let zk;
  try {
    const port = await server.listen();
    zk = new ZooKeeper({
      connect: `127.0.0.1:${port}`,
      timeout: 10000,
      debug_level: constants.ZOO_LOG_LEVEL_ERROR,
      host_order_deterministic: true,
    });
    zk.setLogger(false);
    await connectClient(zk);
    assert.equal(zk.state, constants.ZOO_CONNECTED_STATE);
    assert.equal(zk.timeout, 10000);
    assert.equal(zk.client_id, '1122334455667788');
    assert.equal(zk.client_password, '5A'.repeat(16));
    assert.ok(zk.native instanceof NativeZk);

    const created = await zk.create('/port-test', Buffer.from('hello'), constants.ZOO_PERSISTENT);
    assert.equal(created, '/port-test');
    const [stat, data] = await zk.get('/port-test', false);
    assert.equal(stat.version, 0);
    assert.equal(stat.dataLength, 5);
    assert.ok(Buffer.isBuffer(data));
    assert.equal(data.toString('utf8'), 'hello');

    const updated = await zk.set('/port-test', 'world', 0);
    assert.equal(updated.version, 1);
    zk.setEncoding('utf8');
    const [, text] = await zk.get('/port-test', false);
    assert.equal(text, 'world');
    zk.setEncoding(null);
    assert.equal(zk.data_as_buffer, true);

    const exists = await zk.exists('/port-test', false);
    assert.equal(exists.version, 1);
    assert.equal(await zk.pathExists('/missing-node', false), false);
    await assert.rejects(() => zk.exists('/missing-node', false), /-101/);

    await new Promise((resolve, reject) => {
      zk.mkdirp('/port-test/branch/leaf', (error) => (error ? reject(error) : resolve()));
    });
    assert.deepEqual(await zk.get_children('/port-test/branch', false), ['leaf']);
    const [children, childStat] = await zk.get_children2('/port-test', false);
    assert.deepEqual([...children].sort(), ['branch']);
    assert.equal(childStat.numChildren, 1);

    await zk.set_acl('/port-test', 0, [
      { perms: constants.ZOO_PERM_READ, scheme: 'world', auth: 'anyone' },
    ]);
    const [acl, aclStat] = await zk.get_acl('/port-test');
    assert.deepEqual(acl, [{ perms: constants.ZOO_PERM_READ, scheme: 'world', auth: 'anyone' }]);
    assert.equal(aclStat.aversion, 1);

    let resolveWatch;
    const watchEvent = new Promise((resolve) => {
      resolveWatch = resolve;
    });
    const watchedStat = await zk.w_exists('/port-test', (type, state, path) => {
      resolveWatch({ type, state, path });
    });
    assert.equal(watchedStat.version, 1);
    server.notify(constants.ZOO_CHANGED_EVENT, constants.ZOO_CONNECTED_STATE, '/port-test');
    assert.deepEqual(
      await withTimeout(watchEvent, 'zookeeper watch', 3000),
      {
        type: constants.ZOO_CHANGED_EVENT,
        state: constants.ZOO_CONNECTED_STATE,
        path: '/port-test',
      },
    );

    await assert.rejects(() => zk.delete_('/port-test/branch', -1), /-111/);
    await assert.rejects(() => zk.delete_('/port-test', 0), /-103/);
    await zk.delete_('/port-test/branch/leaf', -1);
    await zk.delete_('/port-test/branch', -1);
    await zk.delete_('/port-test', 1);
    assert.equal(await zk.pathExists('/port-test', false), false);

    const authRc = await withTimeout(
      new Promise((resolve, reject) => {
        zk.add_auth('digest', 'user:password', (rc, error) => {
          if (rc === constants.ZOK) resolve(rc);
          else reject(new Error(`${rc} ${error}`));
        });
      }),
      'zookeeper auth',
    );
    assert.equal(authRc, 0);

    const closed = new Promise((resolve) => zk.once('close', resolve));
    zk.close();
    await withTimeout(closed, 'zookeeper close');
  } finally {
    await closeClient(zk);
    await server.close();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      addon: mode === 'overrides' ? 'prebuilds/openharmony-arm64' : 'upstream',
      connected: true,
      operations: ['create', 'exists', 'get', 'set', 'delete', 'get_children2', 'get_acl', 'set_acl', 'mkdirp'],
      watch: true,
      auth: true,
    },
    assets: [],
  };
}
