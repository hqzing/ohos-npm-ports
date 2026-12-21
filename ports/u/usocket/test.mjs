// @test-platforms: openharmony,linux,darwin
// @test-platform-reason: usocket uses Unix domain sockets and SCM_RIGHTS descriptor passing, which upstream does not implement on Windows.
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'usocket';
const portPackage = '@ohos-npm-ports/usocket';
const timeoutMs = 15000;

function withTimeout(promise, label, ms = timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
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

function once(emitter, event, label, ms = timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`${label} timed out after ${ms}ms`)), ms);
    const onEvent = (...args) => finish(null, args.length === 1 ? args[0] : args);
    const onError = (error) => finish(error);
    function finish(error, value) {
      clearTimeout(timer);
      emitter.off(event, onEvent);
      emitter.off('error', onError);
      if (error) reject(error);
      else resolve(value);
    }
    emitter.once(event, onEvent);
    emitter.once('error', onError);
  });
}

function guardErrors(emitter, errors) {
  emitter.on('error', (error) => {
    errors.push(error);
  });
}

function readBytes(stream, length, ms = timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const timer = setTimeout(() => finish(new Error(`timed out reading ${length} bytes`)), ms);
    function finish(error, value) {
      clearTimeout(timer);
      stream.off('readable', onReadable);
      stream.off('end', onEnd);
      stream.off('error', onError);
      if (error) reject(error);
      else resolve(value);
    }
    function onReadable() {
      let chunk;
      while ((chunk = stream.read()) !== null) {
        if (chunk.length === 0) continue;
        chunks.push(Buffer.from(chunk));
        total += chunk.length;
        if (total >= length) {
          const buffer = Buffer.concat(chunks);
          if (buffer.length > length) stream.unshift(buffer.subarray(length));
          finish(null, buffer.subarray(0, length));
          return;
        }
      }
    }
    function onEnd() {
      finish(new Error(`stream ended after ${total} of ${length} bytes`));
    }
    function onError(error) {
      finish(error);
    }
    stream.on('readable', onReadable);
    stream.on('end', onEnd);
    stream.on('error', onError);
    onReadable();
  });
}

function readMessageWithFds(stream, length, fdCount, expectedFds, ms = timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`timed out reading message with ${expectedFds} fds`)), ms);
    function finish(error, value) {
      clearTimeout(timer);
      stream.off('readable', attempt);
      stream.off('error', onError);
      if (error) reject(error);
      else resolve(value);
    }
    function onError(error) {
      finish(error);
    }
    function attempt() {
      let message;
      try {
        message = stream.read(length, fdCount);
      } catch (error) {
        finish(error);
        return;
      }
      if (!message) return;
      if (!Buffer.isBuffer(message.data) || message.data.length !== length) {
        finish(new Error(`expected ${length} data bytes, received ${message.data?.length ?? 0}`));
        return;
      }
      if (!Array.isArray(message.fds) || message.fds.length !== expectedFds) {
        finish(new Error(`expected ${expectedFds} descriptors, received ${message.fds?.length ?? 0}`));
        return;
      }
      finish(null, message);
    }
    stream.on('readable', attempt);
    stream.on('error', onError);
    attempt();
  });
}

async function connectPair(usocket, socketPath, errors) {
  const server = new usocket.UServer();
  const client = new usocket.USocket();
  guardErrors(server, errors);
  guardErrors(client, errors);
  const listening = once(server, 'listening', 'server listening');
  server.listen(socketPath, 8);
  await listening;
  assert.ok(Number.isInteger(server.fd) && server.fd >= 0, 'listening server must expose its descriptor');

  const connectionPromise = once(server, 'connection', 'server connection');
  const connectedPromise = once(client, 'connected', 'client connected');
  client.connect(socketPath);
  const [connection] = await Promise.all([connectionPromise, connectedPromise]);
  guardErrors(connection, errors);
  return { server, client, connection };
}

async function testDescriptorPassing(usocket, directory) {
  const socketPath = join(directory, 'fds.sock');
  const payloadA = 'first descriptor payload\n';
  const payloadB = 'second descriptor payload\n';
  const pathA = join(directory, 'payload-a.txt');
  const pathB = join(directory, 'payload-b.txt');
  writeFileSync(pathA, payloadA);
  writeFileSync(pathB, payloadB);

  const errors = [];
  let pair;
  try {
    pair = await connectPair(usocket, socketPath, errors);
    pair.client.read(0);
    const messagePromise = readMessageWithFds(pair.client, 7, null, 2);
    const fds = [openSync(pathA, 'r'), openSync(pathB, 'r')];
    let fdsClosed = false;
    const closeFds = () => {
      if (fdsClosed) return;
      fdsClosed = true;
      for (const fd of fds) closeSync(fd);
    };
    let sentChunk;
    try {
      sentChunk = await withTimeout(new Promise((resolve, reject) => {
        try {
          pair.connection.write({
            data: Buffer.from('payload'),
            fds,
            callback: (chunk) => {
              closeFds();
              resolve(chunk);
            },
          });
        } catch (error) {
          closeFds();
          reject(error);
        }
      }), 'descriptor write');
    } finally {
      closeFds();
    }
    assert.ok(sentChunk && Buffer.isBuffer(sentChunk.data));
    const message = await withTimeout(messagePromise, 'descriptor read');
    try {
      assert.equal(message.data.toString('utf8'), 'payload');
      assert.equal(message.fds.length, 2);
      assert.equal(readFileSync(message.fds[0], 'utf8'), payloadA);
      assert.equal(readFileSync(message.fds[1], 'utf8'), payloadB);
    } finally {
      for (const fd of message.fds) closeSync(fd);
    }
    assert.deepEqual(errors, []);

    const closed = once(pair.client, 'close', 'client close');
    pair.connection.end();
    pair.client.end();
    await closed;
  } finally {
    if (pair) {
      pair.connection.destroy();
      pair.client.destroy();
      pair.server.close();
    }
  }
}

async function testStreamRoundTrip(usocket, directory) {
  const socketPath = join(directory, 'stream.sock');
  const errors = [];
  let pair;
  try {
    pair = await connectPair(usocket, socketPath, errors);
    const serverRead = readBytes(pair.connection, 11);
    pair.connection.read(0);
    await withTimeout(new Promise((resolve, reject) => {
      pair.client.write(Buffer.from('hello world'), (error) => (error ? reject(error) : resolve()));
    }), 'client write');
    assert.equal((await serverRead).toString('utf8'), 'hello world');

    const clientRead = readBytes(pair.client, 10);
    pair.client.read(0);
    await withTimeout(new Promise((resolve, reject) => {
      pair.connection.write('reply text', (error) => (error ? reject(error) : resolve()));
    }), 'server write');
    assert.equal((await clientRead).toString('utf8'), 'reply text');
    assert.deepEqual(errors, []);

    const closed = once(pair.client, 'close', 'client close');
    pair.connection.end();
    pair.client.end();
    await closed;
  } finally {
    if (pair) {
      pair.connection.destroy();
      pair.client.destroy();
      pair.server.close();
    }
  }
}

async function testConnectError(usocket, directory) {
  const client = new usocket.USocket();
  try {
    const error = await withTimeout(new Promise((resolve, reject) => {
      client.once('error', resolve);
      try {
        client.connect(join(directory, 'missing.sock'));
      } catch (cause) {
        reject(cause);
      }
    }), 'connection error');
    assert.equal(error.code, 'ENOENT');
    return error.code;
  } finally {
    client.destroy();
  }
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('usocket/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.deepEqual(pkg.os, ['linux', 'darwin', 'openharmony']);
    assert.ok(Array.isArray(pkg.files), 'published files whitelist is missing');
    for (const entry of ['index.js', 'install.js', 'binding.gyp', 'src', 'prebuilds']) {
      assert.ok(pkg.files.includes(entry), `missing published file entry: ${entry}`);
    }
    assert.equal(pkg.scripts?.install, 'node install.js');
    const packageDir = dirname(manifestPath);
    if (process.platform === 'openharmony') {
      const prebuilt = join(packageDir, 'prebuilds', 'openharmony-arm64', 'uwrap.node');
      assert.ok(existsSync(prebuilt), 'missing OpenHarmony arm64 prebuilt addon');
      assert.ok(statSync(prebuilt).size > 0, 'OpenHarmony prebuilt addon is empty');
      assert.equal(statSync(prebuilt).mode & 0o111, 0, 'native addon must not be executable');
      assert.equal(existsSync(join(packageDir, 'build')), false, 'OpenHarmony install must not rebuild the addon');
    }
  }

  const usocket = requirePackage('usocket');
  assert.equal(typeof usocket.USocket, 'function');
  assert.equal(typeof usocket.UServer, 'function');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/prebuilds/openharmony-arm64/uwrap.node')),
      `loader did not load the packaged OpenHarmony addon: ${sharedObjects.join(', ')}`,
    );
  }

  const base = existsSync('/tmp') ? '/tmp' : tmpdir();
  const directory = mkdtempSync(join(base, 'us-'));
  try {
    await testDescriptorPassing(usocket, directory);
    await testStreamRoundTrip(usocket, directory);
    const connectError = await testConnectError(usocket, directory);
    return {
      result: {
        descriptorPassing: true,
        descriptorCount: 2,
        streamRoundTrip: true,
        connectError,
      },
      assets: [],
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
