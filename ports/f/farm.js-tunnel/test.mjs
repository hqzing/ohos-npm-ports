import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { dirname, join } from 'node:path';

const upstream = '@farm.js/tunnel';
const portPackage = '@ohos-npm-ports/farm.js-tunnel';
const nativeBinary = 'tunnel.openharmony-arm64.node';

function createFrame(opcode, payload = Buffer.alloc(0)) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

class RelaySocket {
  constructor(socket, head) {
    this.socket = socket;
    this.buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
    this.messages = [];
    this.waiters = [];
    this.closeFrames = [];
    this.socket.on('data', (chunk) => this.onData(chunk));
    this.socket.on('error', () => {});
    if (this.buffer.length > 0) this.onData(Buffer.alloc(0));
  }

  onData(chunk) {
    if (chunk.length > 0) this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      let length = this.buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < offset + 2) return;
        length = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (this.buffer.length < offset + 8) return;
        length = Number(this.buffer.readBigUInt64BE(offset));
        offset += 8;
      }
      let mask = null;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        mask = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (this.buffer.length < offset + length) return;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length));
      if (masked) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4];
        }
      }
      this.buffer = this.buffer.subarray(offset + length);
      if (opcode === 0x1) {
        const message = JSON.parse(payload.toString('utf8'));
        const waiter = this.waiters.findIndex((entry) => entry.predicate(message));
        if (waiter !== -1) {
          const [entry] = this.waiters.splice(waiter, 1);
          entry.resolve(message);
        } else {
          this.messages.push(message);
        }
      } else if (opcode === 0x8) {
        this.closeFrames.push(payload);
        if (!this.closeSent) {
          this.closeSent = true;
          this.socket.write(createFrame(0x8, payload.subarray(0, 2)));
        }
      } else if (opcode === 0x9) {
        this.socket.write(createFrame(0xa, payload));
      }
    }
  }

  nextMessage(predicate = () => true, timeoutMs = 5000) {
    const index = this.messages.findIndex(predicate);
    if (index !== -1) {
      const [message] = this.messages.splice(index, 1);
      return Promise.resolve(message);
    }
    return new Promise((resolve, reject) => {
      const entry = {
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      };
      const timer = setTimeout(() => {
        const position = this.waiters.indexOf(entry);
        if (position !== -1) this.waiters.splice(position, 1);
        reject(new Error('Timed out waiting for a relay WebSocket message'));
      }, timeoutMs);
      this.waiters.push(entry);
    });
  }

  sendJson(value) {
    this.socket.write(createFrame(0x1, Buffer.from(JSON.stringify(value))));
  }

  sendClose(code, reason) {
    this.closeSent = true;
    const reasonBytes = Buffer.from(reason, 'utf8');
    const payload = Buffer.alloc(2 + reasonBytes.length);
    payload.writeUInt16BE(code, 0);
    reasonBytes.copy(payload, 2);
    this.socket.write(createFrame(0x8, payload));
  }

  destroy() {
    this.socket.destroy();
  }
}

function createRelayServer() {
  const sockets = new Set();
  const connections = [];
  const connectionWaiters = [];
  const server = createHttpServer((request, response) => {
    response.writeHead(404);
    response.end();
  });
  server.on('upgrade', (request, socket, head) => {
    const key = request.headers['sec-websocket-key'];
    assert.equal(typeof key, 'string');
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'));
    const relaySocket = new RelaySocket(socket, head);
    sockets.add(relaySocket);
    const waiter = connectionWaiters.shift();
    if (waiter) waiter(relaySocket);
    else connections.push(relaySocket);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        nextConnection(timeoutMs = 5000) {
          if (connections.length > 0) return Promise.resolve(connections.shift());
          return new Promise((resolveConnection, reject) => {
            const timer = setTimeout(() => {
              reject(new Error('Timed out waiting for the tunnel agent WebSocket connection'));
            }, timeoutMs);
            connectionWaiters.push((relaySocket) => {
              clearTimeout(timer);
              resolveConnection(relaySocket);
            });
          });
        },
        async close() {
          for (const relaySocket of sockets) relaySocket.destroy();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

function createTargetServer() {
  const requests = [];
  const server = createHttpServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: request.method, url: request.url, headers: request.headers, body });
      if (request.url === '/large') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('x'.repeat(256));
        return;
      }
      response.writeHead(201, { 'content-type': 'text/plain', 'x-target': 'yes' });
      response.end(`reply:${request.method}:${request.url}:${body}`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

async function startSession(api, relay, target, sessionId, maxResponseBodyBytes) {
  const connection = relay.nextConnection();
  const sessionPromise = api.startPreviewAgent(
    `ws://127.0.0.1:${relay.port}/agent`,
    'openharmony-port-test',
    `http://127.0.0.1:${target.port}/`,
  );
  const socket = await connection;
  const register = await socket.nextMessage();
  assert.deepEqual(register, { type: 'register', name: 'openharmony-port-test' });
  socket.sendJson({
    type: 'ready',
    sessionId,
    publicUrl: `https://preview.example.test/${sessionId}`,
    ...(maxResponseBodyBytes === undefined ? {} : { maxResponseBodyBytes }),
  });
  const session = await sessionPromise;
  return { socket, session };
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const binaryPath = join(dirname(manifestPath), nativeBinary);
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const api = requirePackage(upstream);
  for (const name of [
    'startPreviewAgent',
    'stopPreviewAgent',
    'waitPreviewAgent',
    'waitPreviewAgentExit',
    'activePreviewAgentCount',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.equal(api.activePreviewAgentCount(), 0);

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `the OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  await assert.rejects(
    () => api.startPreviewAgent('ws://127.0.0.1:9', 'invalid', 'not a valid url'),
    /Invalid local target URL/,
  );

  const relay = await createRelayServer();
  const target = await createTargetServer();
  let activeSession = null;
  try {
    const first = await startSession(api, relay, target, 'session-stop', 64);
    activeSession = first.session;
    assert.equal(first.session.sessionId, 'session-stop');
    assert.equal(first.session.publicUrl, 'https://preview.example.test/session-stop');
    assert.equal(api.activePreviewAgentCount(), 1);

    const responsePromise = first.socket.nextMessage((message) => message.type === 'response' && message.id === 'request-echo');
    first.socket.sendJson({
      type: 'request',
      id: 'request-echo',
      method: 'POST',
      path: '/echo?from=tunnel',
      headers: {
        'content-type': 'text/plain',
        host: 'ignored.example',
        connection: 'keep-alive',
      },
      body: Buffer.from('hello tunnel').toString('base64'),
    });
    const response = await responsePromise;
    assert.equal(response.status, 201);
    assert.equal(Buffer.from(response.body, 'base64').toString('utf8'), 'reply:POST:/echo?from=tunnel:hello tunnel');
    assert.equal(response.headers['x-target'], 'yes');
    assert.equal(response.headers.connection, undefined);
    assert.equal(target.requests.length, 1);
    assert.equal(target.requests[0].method, 'POST');
    assert.equal(target.requests[0].url, '/echo?from=tunnel');
    assert.equal(target.requests[0].body, 'hello tunnel');
    assert.equal(target.requests[0].headers['content-type'], 'text/plain');

    const limitPromise = first.socket.nextMessage((message) => message.type === 'response' && message.id === 'request-large');
    first.socket.sendJson({
      type: 'request',
      id: 'request-large',
      method: 'GET',
      path: '/large',
      headers: {},
    });
    const limited = await limitPromise;
    assert.equal(limited.status, 502);
    assert.match(Buffer.from(limited.body, 'base64').toString('utf8'), /64 byte limit/);

    assert.equal(await api.stopPreviewAgent('session-stop'), true);
    activeSession = null;
    assert.equal(await api.stopPreviewAgent('session-stop'), false);
    assert.equal(api.activePreviewAgentCount(), 0);

    const second = await startSession(api, relay, target, 'session-close');
    activeSession = second.session;
    assert.equal(api.activePreviewAgentCount(), 1);
    second.socket.sendClose(1000, 'Preview expired');
    const exit = await api.waitPreviewAgentExit('session-close');
    activeSession = null;
    assert.deepEqual(exit, { closeCode: 1000, closeReason: 'Preview expired' });
    assert.equal(api.activePreviewAgentCount(), 0);
    assert.equal(await api.waitPreviewAgentExit('session-close'), null);

    const third = await startSession(api, relay, target, 'session-wait');
    activeSession = third.session;
    third.socket.sendClose(1000, 'Finished');
    assert.equal(await api.waitPreviewAgent('session-wait'), true);
    activeSession = null;
    assert.equal(await api.waitPreviewAgent('session-wait'), false);
    assert.equal(api.activePreviewAgentCount(), 0);
  } finally {
    if (activeSession) {
      await api.stopPreviewAgent(activeSession.sessionId).catch(() => {});
    }
    await relay.close();
    await target.close();
  }

  return {
    result: {
      exports: true,
      register: true,
      forwardedRequest: true,
      responseHeaders: true,
      bodyLimit: true,
      stopAgent: true,
      closeDetails: true,
      waitBoolean: true,
      activeCount: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
