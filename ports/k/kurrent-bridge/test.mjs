import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';

const upstream = '@kurrent/bridge';
const portPackage = '@ohos-npm-ports/kurrent-bridge';
const slotPackage = '@ohos-npm-ports/kurrent-bridge-openharmony-arm64';

async function closedLocalPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startRejectingTlsServer() {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.destroy();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: server.address().port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function collectEvents(iterable) {
  const events = [];
  for await (const batch of iterable) events.push(...batch);
  return events;
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
    if (name === slotPackage) {
      assert.equal(mode, 'overrides');
      assert.equal(range, expectedVersion);
      continue;
    }
    assert.match(name, /^@kurrent\/bridge-/);
    assert.equal(range, version);
  }

  const { createClient } = requirePackage(upstream);
  assert.equal(typeof createClient, 'function');
  const loader = requirePackage(join(packageRoot, 'lib', 'load.js'));
  assert.equal(typeof loader.createClient, 'function');
  assert.equal(typeof loader.readStreamNext, 'function');

  if (process.platform === 'openharmony') {
    const slotEntry = resolvePackage(slotPackage);
    assert.equal(lstatSync(slotEntry).isFile(), true);
    const slotPkg = JSON.parse(readFileSync(join(dirname(slotEntry), 'package.json'), 'utf8'));
    assert.equal(slotPkg.name, slotPackage);
    assert.equal(slotPkg.version, expectedVersion);
    assert.equal(slotPkg.main, 'index.node');
    assert.deepEqual(slotPkg.os, ['openharmony']);
    assert.deepEqual(slotPkg.cpu, ['arm64']);
    const slotAddon = requirePackage(slotPackage);
    assert.equal(slotAddon, loader);
    assert.equal(typeof slotAddon.createClient, 'function');
    assert.equal(typeof slotAddon.readStreamNext, 'function');
  }

  const validProtocols = [
    'esdb://localhost:2113',
    'kurrentdb://localhost:2113',
    'kurrent://localhost:2113',
    'kdb://localhost:2113',
    'esdb+discover://localhost:2113',
    'kurrentdb+discover://localhost:2113',
    'kurrent+discover://localhost:2113',
    'kdb+discover://localhost:2113',
  ];
  for (const connectionString of validProtocols) {
    const client = createClient(connectionString);
    assert.equal(typeof client.readStream, 'function');
    assert.equal(typeof client.readAll, 'function');
  }

  assert.throws(
    () => createClient('unknownprotocol://localhost:2113'),
    (error) => {
      assert.equal(error.name, 'ParseError');
      assert.equal(error.message, 'Unknown URL scheme: unknownprotocol');
      return true;
    },
  );
  assert.throws(
    () => createClient('kurrentdb://localhost:2113?defaultDeadline=-10'),
    (error) => {
      assert.equal(error.name, 'ParseError');
      assert.match(error.message, /Invalid defaultDeadline of -10/);
      return true;
    },
  );

  const closedPort = await closedLocalPort();
  const client = createClient(`kurrentdb://127.0.0.1:${closedPort}?tls=false&defaultDeadline=1500`);
  for (const [credentials, message] of [
    [{ username: 'admin' }, 'credentials must include either { bearerToken } or { username, password }'],
    [{ bearerToken: 123 }, 'credentials.bearerToken must be a string'],
  ]) {
    await assert.rejects(
      () => collectEvents(client.readStream('port-test', { maxCount: 1n, credentials })),
      (error) => {
        assert.equal(error.name, 'TypeError');
        assert.equal(error.message, message);
        return true;
      },
    );
  }
  await assert.rejects(
    () => collectEvents(client.readStream('port-test', { fromRevision: 'invalid', maxCount: 1n })),
    (error) => {
      assert.match(error.message, /invalid fromRevision value: 'invalid'/);
      return true;
    },
  );
  await assert.rejects(
    () => collectEvents(client.readStream('port-test', { maxCount: 1n })),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, 'UnavailableError');
      return true;
    },
  );
  await assert.rejects(
    () => collectEvents(client.readAll({ maxCount: 1n })),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, 'UnavailableError');
      return true;
    },
  );

  const tlsServer = await startRejectingTlsServer();
  try {
    const tlsClient = createClient(`kurrentdb://127.0.0.1:${tlsServer.port}?tls=true&defaultDeadline=1500`);
    await assert.rejects(
      () => collectEvents(tlsClient.readStream('port-test', { maxCount: 1n })),
      (error) => error instanceof Error,
    );
  } finally {
    await tlsServer.close();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      loader: true,
      protocols: validProtocols.length,
      parseErrors: 2,
      typeErrors: 2,
      optionError: true,
      unavailableErrors: 2,
      tlsFailure: true,
      openharmonySlot: process.platform === 'openharmony',
    },
    assets: [],
  };
}
