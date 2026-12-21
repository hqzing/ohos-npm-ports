import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';

const upstream = '@glidemq/speedkey';
const portPackage = '@ohos-npm-ports/glidemq-speedkey';
const nativeRelative = 'build-ts/speedkey.openharmony-arm64.node';

const simple = (value) => Buffer.from(`+${value}\r\n`);
const failure = (value) => Buffer.from(`-${value}\r\n`);
const integer = (value) => Buffer.from(`:${value}\r\n`);
const bulk = (value) => {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  return Buffer.concat([Buffer.from(`$${data.length}\r\n`), data, Buffer.from('\r\n')]);
};
const nil = () => Buffer.from('_\r\n');
const respArray = (items) => Buffer.concat([Buffer.from(`*${items.length}\r\n`), ...items]);
const HELLO_REPLY = Buffer.from(
  '%7\r\n' +
  '$6\r\nserver\r\n$5\r\nredis\r\n' +
  '$7\r\nversion\r\n$5\r\n7.4.0\r\n' +
  '$5\r\nproto\r\n:3\r\n' +
  '$2\r\nid\r\n:1\r\n' +
  '$4\r\nmode\r\n$10\r\nstandalone\r\n' +
  '$4\r\nrole\r\n$6\r\nmaster\r\n' +
  '$7\r\nmodules\r\n*0\r\n',
);
const REPLICATION_INFO = Buffer.from('# Replication\r\nrole:master\r\nconnected_slaves:0\r\n');

function parseFrame(buffer, offset = 0) {
  if (offset >= buffer.length) return null;
  const marker = String.fromCharCode(buffer[offset]);
  const lineEnd = buffer.indexOf('\r\n', offset);
  if (lineEnd < 0) return null;
  const line = buffer.subarray(offset + 1, lineEnd).toString();
  const next = lineEnd + 2;
  if (marker === '*') {
    const count = Number(line);
    if (!Number.isInteger(count) || count < 0) throw new Error(`invalid RESP array length ${line}`);
    const items = [];
    let position = next;
    for (let index = 0; index < count; index += 1) {
      const item = parseFrame(buffer, position);
      if (!item) return null;
      items.push(item.value);
      position = item.next;
    }
    return { marker, value: items, next: position };
  }
  if (marker === '$') {
    const length = Number(line);
    if (!Number.isInteger(length)) throw new Error(`invalid RESP bulk length ${line}`);
    if (length < 0) return { marker, value: null, next };
    if (buffer.length < next + length + 2) return null;
    return { marker, value: buffer.subarray(next, next + length), next: next + length + 2 };
  }
  if (marker === '+') return { marker, value: line, next };
  if (marker === ':') return { marker, value: Number(line), next };
  if (marker === '_') return { marker, value: null, next };
  throw new Error(`unsupported client RESP marker ${marker}`);
}

async function startMockServer() {
  const store = new Map();
  const commands = [];
  const sockets = new Set();

  const execute = (args) => {
    const name = args[0].toString().toUpperCase();
    const text = args.slice(1).map((value) => value.toString());
    commands.push([name, ...text]);
    if (name === 'HELLO') return HELLO_REPLY;
    if (name === 'CLIENT') return simple('OK');
    if (name === 'SELECT') return simple('OK');
    if (name === 'INFO') return bulk(REPLICATION_INFO);
    if (name === 'PING') return args.length > 1 ? bulk(args[1]) : simple('PONG');
    if (name === 'ECHO') return bulk(args[1]);
    if (name === 'SET') {
      store.set(text[0], Buffer.from(args[2]));
      return simple('OK');
    }
    if (name === 'GET') {
      const value = store.get(text[0]);
      return value === undefined ? nil() : bulk(value);
    }
    if (name === 'DEL') {
      let removed = 0;
      for (const key of text) if (store.delete(key)) removed += 1;
      return integer(removed);
    }
    if (name === 'EXISTS') {
      let found = 0;
      for (const key of text) if (store.has(key)) found += 1;
      return integer(found);
    }
    if (name === 'MSET') {
      for (let index = 0; index < text.length; index += 2) {
        store.set(text[index], Buffer.from(args[index + 2]));
      }
      return simple('OK');
    }
    if (name === 'MGET') {
      return respArray(text.map((key) => {
        const value = store.get(key);
        return value === undefined ? nil() : bulk(value);
      }));
    }
    if (name === 'INCR') {
      const current = Number(store.get(text[0])?.toString() ?? '0') + 1;
      store.set(text[0], Buffer.from(String(current)));
      return integer(current);
    }
    return failure(`ERR unsupported mock command '${name}'`);
  };

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let pending = Buffer.alloc(0);
    let transaction = null;
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const parsed = parseFrame(pending);
        if (!parsed) break;
        pending = pending.subarray(parsed.next);
        const args = parsed.value;
        if (!Array.isArray(args) || args.length === 0) continue;
        const name = args[0].toString().toUpperCase();
        if (transaction !== null) {
          if (name === 'EXEC') {
            const queued = transaction;
            transaction = null;
            socket.write(respArray(queued.map(execute)));
          } else if (name === 'DISCARD') {
            transaction = null;
            socket.write(simple('OK'));
          } else {
            transaction.push(args.map((value) => Buffer.from(value)));
            socket.write(simple('QUEUED'));
          }
          continue;
        }
        if (name === 'MULTI') {
          transaction = [];
          socket.write(simple('OK'));
          continue;
        }
        socket.write(execute(args));
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server,
    port: server.address().port,
    commands,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export default async function test({ mode, version, revision, requirePackage, resolvePackage }) {
  const entry = resolvePackage(upstream);
  const packageRoot = dirname(dirname(entry));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'build-ts/index.js');
  assert.equal(pkg.module, 'build-ts/index.js');
  assert.equal(pkg.types, 'build-ts/index.d.ts');
  assert.equal(pkg.type, 'commonjs');
  assert.equal(pkg.dependencies?.long, '5');
  assert.equal(pkg.dependencies?.protobufjs, '^7.6.3');
  const optional = pkg.optionalDependencies ?? {};
  assert.equal(Object.keys(optional).length, 7);
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith('@glidemq/speedkey-'), `unexpected optional dependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
  }

  const nativeSource = readFileSync(join(packageRoot, 'build-ts/native.js'), 'utf8');
  assert.ok(nativeSource.includes("process.platform === 'openharmony'"));
  assert.ok(nativeSource.includes("require('./speedkey.openharmony-arm64.node')"));
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeRelative), 'published files must include the OpenHarmony binding');
    const binary = join(packageRoot, nativeRelative);
    const stat = lstatSync(binary);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binary).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.GlideClient, 'function');
  assert.equal(typeof api.GlideClient.createClient, 'function');
  assert.equal(typeof api.GlideClusterClient, 'function');
  assert.equal(typeof api.Batch, 'function');
  assert.equal(typeof api.Script, 'function');
  assert.equal(typeof api.ClusterScanCursor, 'function');
  assert.equal(typeof api.CreateDirectClient, 'function');
  assert.equal(api.MAX_REQUEST_ARGS_LEN, 4096);
  assert.equal(api.DEFAULT_REQUEST_TIMEOUT_IN_MILLISECONDS, 250);
  assert.equal(api.DEFAULT_CONNECTION_TIMEOUT_IN_MILLISECONDS, 2000);
  assert.equal(api.ProtocolVersion.RESP3, 0);
  assert.equal(api.ProtocolVersion.RESP2, 1);
  assert.equal(api.GlideClientConfiguration.PubSubChannelModes.Exact, 0);
  assert.equal(api.GlideClientConfiguration.PubSubChannelModes.Pattern, 1);

  const error = new api.ConfigurationError('invalid test configuration');
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'ConfigurationError');
  assert.equal(error.message, 'invalid test configuration');

  const script = new api.Script('return 1');
  const scriptHash = script.getHash();
  assert.equal(scriptHash, createHash('sha1').update('return 1').digest('hex'));
  script.release();
  const secondScript = new api.Script(Buffer.from('return 2'));
  assert.equal(secondScript.getHash(), createHash('sha1').update('return 2').digest('hex'));
  secondScript.release();
  const cursor = new api.ClusterScanCursor();
  assert.equal(cursor.getCursor(), '');
  assert.equal(cursor.isFinished(), false);
  assert.equal(new api.ClusterScanCursor('cursor-id').getCursor(), 'cursor-id');
  assert.equal(new api.ClusterScanCursor('finished').isFinished(), true);
  const statistics = api.getStatistics();
  for (const field of [
    'total_connections',
    'total_clients',
    'total_values_compressed',
    'total_values_decompressed',
    'total_original_bytes',
    'total_bytes_compressed',
    'total_bytes_decompressed',
    'compression_skipped_count',
    'subscription_out_of_sync_count',
    'subscription_last_sync_timestamp',
  ]) {
    assert.equal(typeof statistics[field], 'string', `missing statistics field ${field}`);
  }

  const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    loaded.some((file) => basename(file).startsWith('speedkey.') && file.endsWith('.node')),
    `native binding was not loaded: ${loaded.join(', ')}`,
  );
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const expected = join(packageRoot, nativeRelative).replaceAll('\\', '/');
    assert.ok(loaded.includes(expected), `loader did not select the packaged OpenHarmony binding ${expected}: ${loaded.join(', ')}`);
  }

  const mock = await startMockServer();
  let client;
  const operations = {};
  try {
    client = await api.GlideClient.createClient({
      addresses: [{ host: '127.0.0.1', port: mock.port }],
      connectionTimeout: 3000,
      requestTimeout: 3000,
      nodeDiscoveryMode: 'static',
      protocol: api.ProtocolVersion.RESP3,
    });
    assert.ok(mock.commands.some(([name]) => name === 'HELLO'));
    assert.ok(mock.commands.some(([name, subcommand]) => name === 'INFO' && subcommand === 'REPLICATION'));

    operations.set = await client.set('port:greeting', 'hello');
    operations.get = await client.get('port:greeting');
    operations.exists = await client.exists(['port:greeting']);
    operations.echo = await client.echo('speedkey');
    operations.ping = await client.ping();
    operations.incr = [await client.incr('port:counter'), await client.incr('port:counter')];
    operations.mset = await client.mset({ 'port:a': 'one', 'port:b': 'two' });
    operations.mget = await client.mget(['port:a', 'port:b', 'port:missing']);
    const pipeline = new api.Batch(false)
      .set('port:batch', 'pipeline')
      .get('port:batch')
      .del(['port:batch']);
    operations.pipeline = await client.exec(pipeline);
    const transaction = new api.Batch(true)
      .set('port:tx', 'atomic')
      .get('port:tx');
    operations.transaction = await client.exec(transaction);
    operations.del = await client.del(['port:greeting']);
    operations.getAfterDelete = await client.get('port:greeting');

    assert.equal(operations.set, 'OK');
    assert.equal(operations.get, 'hello');
    assert.equal(operations.exists, 1);
    assert.equal(operations.echo, 'speedkey');
    assert.equal(operations.ping, 'PONG');
    assert.deepEqual(operations.incr, [1, 2]);
    assert.equal(operations.mset, 'OK');
    assert.deepEqual(operations.mget, ['one', 'two', null]);
    assert.deepEqual(operations.pipeline, ['OK', 'pipeline', 1]);
    assert.deepEqual(operations.transaction, ['OK', 'atomic']);
    assert.equal(operations.del, 1);
    assert.equal(operations.getAfterDelete, null);
  } finally {
    if (client) client.close();
    await mock.close();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      scriptHash,
      operations,
      nativeLoaded: true,
    },
    assets: [],
  };
}
