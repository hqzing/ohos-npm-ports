// @test-platforms: openharmony
// @test-platform-reason: The port bundles a source-built OpenHarmony arm64 native server at build/wetty_server.openharmony-arm64.node while desktop override consumers keep upstream platform packages, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'wetty';
const portPackage = '@ohos-npm-ports/wetty';
const nativeRelative = 'build/wetty_server.openharmony-arm64.node';
const upstreamOptionalPackages = [
  '@wettyoss/wetty-darwin-arm64',
  '@wettyoss/wetty-darwin-x64',
  '@wettyoss/wetty-freebsd-x64',
  '@wettyoss/wetty-linux-arm-gnueabihf',
  '@wettyoss/wetty-linux-arm-musleabihf',
  '@wettyoss/wetty-linux-arm64-gnu',
  '@wettyoss/wetty-linux-arm64-musl',
  '@wettyoss/wetty-linux-x64-gnu',
  '@wettyoss/wetty-linux-x64-musl',
  '@wettyoss/wetty-netbsd-x64',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
  const bytes = readFileSync(file);
  const header = bytes.subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
  assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')), 'addon must expose the N-API entry point');
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function parseSseBlock(block) {
  let event = 'message';
  const data = [];
  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.startsWith(':')) continue;
    if (line.startsWith('event: ')) event = line.slice(7);
    else if (line.startsWith('data: ')) data.push(line.slice(6));
  }
  return data.length === 0 ? null : { event, data: data.join('\n') };
}

function createSseReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  async function next() {
    for (;;) {
      const index = buffer.indexOf('\n\n');
      if (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const event = parseSseBlock(block);
        if (event) return event;
        continue;
      }
      if (finished) return null;
      const { value, done } = await reader.read();
      if (done) {
        finished = true;
        const event = parseSseBlock(buffer);
        buffer = '';
        return event;
      }
      buffer += decoder.decode(value, { stream: true });
    }
  }
  return {
    next,
    async cancel() {
      try {
        await reader.cancel();
      } catch {
        // Already cancelled by an aborted fetch.
      }
    },
  };
}

async function nextSseEvent(stream, timeoutMs = 10000) {
  const pending = stream.next();
  pending.catch(() => {});
  let timer;
  try {
    return await Promise.race([
      pending,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out waiting for a server-sent event')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function connectWebSocket({ port, path = '/ws', origin }) {
  const key = randomBytes(16).toString('base64');
  const headers = {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': key,
  };
  if (origin !== undefined) headers.Origin = origin;
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers });
    request.once('upgrade', (response, socket, head) => {
      try {
        assert.equal(response.statusCode, 101);
        const accept = createHash('sha1')
          .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest('base64');
        assert.equal(response.headers['sec-websocket-accept'], accept);
        resolve(createWebSocketSession(socket, head));
      } catch (error) {
        socket.destroy();
        reject(error);
      }
    });
    request.once('response', (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        resolve({
          statusCode: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    request.once('error', reject);
    request.end();
  });
}

function encodeClientFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const mask = randomBytes(4);
  let header;
  if (data.length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | data.length]);
  } else if (data.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  const masked = Buffer.alloc(data.length);
  for (let index = 0; index < data.length; index += 1) {
    masked[index] = data[index] ^ mask[index % 4];
  }
  return Buffer.concat([header, mask, masked]);
}

function createWebSocketSession(socket, head) {
  let buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  const queue = [];
  let waiter = null;
  let closed = false;

  const deliver = (frame) => {
    if (waiter) {
      const { resolve, timer } = waiter;
      waiter = null;
      clearTimeout(timer);
      resolve(frame);
    } else {
      queue.push(frame);
    }
  };

  const readFrames = () => {
    for (;;) {
      if (buffer.length < 2) return;
      const first = buffer[0];
      const second = buffer[1];
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      let mask;
      if (masked) {
        if (buffer.length < offset + 4) return;
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      if (mask) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4];
        }
      }
      buffer = buffer.subarray(offset + length);
      if (opcode === 0x9) {
        socket.write(encodeClientFrame(0x0a, payload));
        continue;
      }
      if (opcode === 0x0a) continue;
      if (opcode === 0x8) closed = true;
      deliver({
        opcode,
        fin,
        payload,
        text: opcode === 0x1 ? payload.toString('utf8') : undefined,
      });
      if (opcode === 0x8) return;
    }
  };

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    readFrames();
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    closed = true;
    if (waiter) {
      const { reject, timer } = waiter;
      waiter = null;
      clearTimeout(timer);
      reject(new Error('WebSocket closed before the expected frame arrived'));
    }
  });

  const nextFrame = (timeoutMs = 10000) => {
    if (queue.length > 0) return Promise.resolve(queue.shift());
    if (closed) return Promise.reject(new Error('WebSocket is closed'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiter = null;
        reject(new Error('timed out waiting for a WebSocket frame'));
      }, timeoutMs);
      waiter = { resolve, reject, timer };
    });
  };

  return {
    socket,
    nextFrame,
    sendText(text) {
      socket.write(encodeClientFrame(0x1, Buffer.from(text)));
    },
    sendBinary(data) {
      socket.write(encodeClientFrame(0x2, data));
    },
    close() {
      try {
        socket.write(encodeClientFrame(0x8, Buffer.alloc(0)));
      } catch {
        // Already closed.
      }
      socket.destroy();
    },
  };
}

export default async function test({
  importPackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const entryPath = resolvePackage(upstream);
  const packageRoot = dirname(dirname(entryPath));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeRelative), 'published files must include the OpenHarmony addon');
    assert.ok(pkg.files.includes('build/') && pkg.files.includes('conf/'), 'upstream client and configuration must stay published');
    assert.equal(pkg.packageManager, undefined, 'packageManager pin must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.equal(pkg.bin, './build/main.js');
    assert.equal(pkg.exports, './build/server.js');
    assert.equal(pkg.license, 'MIT');
    const optional = pkg.optionalDependencies ?? {};
    assert.deepEqual(Object.keys(optional).sort(), [...upstreamOptionalPackages].sort(), 'desktop optional platform packages must be preserved');
    for (const name of upstreamOptionalPackages) {
      assert.equal(optional[name], version, `optionalDependencies["${name}"] must track ${version}`);
    }
    const binaryPath = join(packageRoot, nativeRelative);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony addon');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'build/server/native/addon.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must route OpenHarmony to the bundled addon');
    assert.ok(loader.includes('wetty_server.openharmony-arm64.node'), 'loader must name the bundled OpenHarmony addon');
  }

  const api = await importPackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), ['getLogger', 'start']);
  assert.equal(typeof api.start, 'function');
  assert.equal(typeof api.getLogger, 'function');

  const cli = join(packageRoot, pkg.bin);
  assert.ok(existsSync(cli), 'installed package must include the CLI entry point');
  const help = run(process.execPath, [cli, '--help'], { capture: true });
  assert.match(help.stdout, /--allowed-origin/);
  assert.match(help.stdout, /--transport/);
  assert.match(help.stdout, /--command/);
  const cliVersion = run(process.execPath, [cli, '--version'], { capture: true });
  assert.equal(cliVersion.stdout.trim(), expectedVersion);
  const invalidOrigin = run(
    process.execPath,
    [cli, '--host', '127.0.0.1', '--port', '0', '--allowed-origin', 'https://terminal.example/path'],
    { capture: true, allowExitCodes: [1] },
  );
  assert.equal(invalidOrigin.code, 1);
  assert.match(`${invalidOrigin.stdout}\n${invalidOrigin.stderr}`, /Invalid allowed origin/);

  const { setLevel } = await import(
    pathToFileURL(join(packageRoot, 'build/server/observability/logger.js')).href
  );
  setLevel('error');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const handle = await api.start(
    {
      user: '',
      host: 'localhost',
      auth: 'password',
      port: 22,
      knownHosts: '/dev/null',
      allowRemoteHosts: false,
      allowRemoteCommand: false,
    },
    {
      base: '/',
      port,
      host: '127.0.0.1',
      socket: false,
      title: 'WeTTY OpenHarmony Test',
      allowIframe: false,
      frameAncestors: [],
      pingInterval: 1000,
      pingTimeout: 3000,
      transport: 'auto',
      allowedOrigins: [origin],
      allowMissingOrigin: false,
    },
    'sh',
    false,
  );

  try {
    const shared = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
      file.replaceAll('\\', '/'),
    );
    assert.ok(
      shared.some((file) => file.endsWith(`/${nativeRelative}`)),
      `loader did not select the bundled OpenHarmony addon: ${shared.join(', ')}`,
    );

    const page = await fetch(`${origin}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
    assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer-when-downgrade');
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /frame-ancestors 'self'/);
    assert.ok(csp.includes(`connect-src 'self' ws://127.0.0.1:${port}`), csp);
    const html = await page.text();
    assert.ok(html.includes('<title>WeTTY OpenHarmony Test</title>'));
    assert.ok(html.includes('/client/wetty.js'));
    assert.ok(html.includes('/client/wetty.css'));

    const redirect = await fetch(`${origin}/ssh/alice/?x=1`, { redirect: 'manual' });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get('location'), '/ssh/alice?x=1');

    const asset = await fetch(`${origin}/client/wetty.js`);
    assert.equal(asset.status, 200);
    assert.ok((await asset.text()).length > 1000);
    const stylesheet = await fetch(`${origin}/client/wetty.css`);
    assert.equal(stylesheet.status, 200);
    assert.ok((await stylesheet.text()).length > 1000);
    const serviceWorker = await fetch(`${origin}/sw.js`);
    assert.equal(serviceWorker.status, 200);
    const editor = await fetch(`${origin}/client/xterm_config/index.html`);
    assert.equal(editor.status, 200);

    const userPage = await fetch(`${origin}/ssh/alice-secret`);
    assert.equal(userPage.status, 200);
    assert.ok((await userPage.text()).includes('<title>WeTTY OpenHarmony Test</title>'));

    const metrics = await fetch(`${origin}/metrics`);
    assert.equal(metrics.status, 200);
    assert.match(metrics.headers.get('content-type') ?? '', /^text\/plain/);
    const metricsText = await metrics.text();
    assert.ok(metricsText.includes('http_server_requests_total'));
    assert.ok(metricsText.includes('http_route="/ssh/{user}"'));
    assert.ok(!metricsText.includes('alice-secret'));

    const missing = await fetch(`${origin}/nothing-here`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'not-found');

    const refusedEvents = await fetch(`${origin}/events`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(refusedEvents.status, 403);
    assert.equal((await refusedEvents.json()).code, 'origin-not-allowed');
    const missingOrigin = await fetch(`${origin}/events`);
    assert.equal(missingOrigin.status, 403);
    assert.equal((await missingOrigin.json()).code, 'origin-not-allowed');
    const refusedInput = await fetch(`${origin}/input`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
      body: 'x',
    });
    assert.equal(refusedInput.status, 403);
    assert.equal((await refusedInput.json()).code, 'origin-not-allowed');

    const refusedSocket = await connectWebSocket({
      port,
      origin: 'https://evil.example.com',
    });
    assert.equal(refusedSocket.statusCode, 403);
    assert.equal(JSON.parse(refusedSocket.body).code, 'origin-not-allowed');
    const originlessSocket = await connectWebSocket({ port });
    assert.equal(originlessSocket.statusCode, 403);
    assert.equal(JSON.parse(originlessSocket.body).code, 'origin-not-allowed');

    const websocket = await connectWebSocket({ port, origin, path: '/ws?page=%2F' });
    try {
      websocket.sendText(JSON.stringify({ type: 'resize', cols: 100, rows: 30 }));
      websocket.sendBinary(Buffer.from("printf 'WETTY_WS_%s|%s\\n' ok \"$(stty size)\"\r"));
      let sawLogin = false;
      let output = '';
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline && !(sawLogin && output.includes('WETTY_WS_ok|30 100'))) {
        const frame = await websocket.nextFrame(Math.max(1, deadline - Date.now()));
        if (frame.opcode === 0x1) {
          const control = JSON.parse(frame.text);
          if (control.type === 'login') sawLogin = true;
          if (control.type === 'logout') break;
        } else if (frame.opcode === 0x2) {
          output += frame.payload.toString('utf8');
        }
      }
      assert.ok(sawLogin, 'WebSocket session must report login');
      assert.ok(output.includes('WETTY_WS_ok|30 100'), `unexpected WebSocket PTY output: ${JSON.stringify(output)}`);
    } finally {
      websocket.close();
    }

    const controller = new AbortController();
    const eventsResponse = await fetch(`${origin}/events`, {
      headers: { Origin: origin },
      signal: controller.signal,
    });
    assert.equal(eventsResponse.status, 200);
    assert.match(eventsResponse.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.equal(eventsResponse.headers.get('cache-control'), 'no-cache, no-transform');
    assert.equal(eventsResponse.headers.get('x-accel-buffering'), 'no');
    assert.equal(eventsResponse.headers.get('content-encoding'), null);
    const events = createSseReader(eventsResponse);
    try {
      const session = await nextSseEvent(events);
      assert.equal(session.event, 'session');
      assert.match(session.data, /^[0-9a-f]{32}$/);
      const token = session.data;
      let sawLogin = false;
      const loginDeadline = Date.now() + 10000;
      while (Date.now() < loginDeadline && !sawLogin) {
        const event = await nextSseEvent(events, Math.max(1, loginDeadline - Date.now()));
        assert.ok(event, 'event stream closed before login');
        if (event.event === 'login') sawLogin = true;
      }
      assert.ok(sawLogin, 'event stream session must report login');

      const unknown = await fetch(`${origin}/input`, {
        method: 'POST',
        headers: { Origin: origin, 'x-wetty-session': '0'.repeat(32) },
        body: 'x',
      });
      assert.equal(unknown.status, 404);
      assert.equal((await unknown.json()).code, 'session-not-found');

      const resized = await fetch(`${origin}/control`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'x-wetty-session': token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ type: 'resize', cols: 90, rows: 25 }),
      });
      assert.equal(resized.status, 204);
      const posted = await fetch(`${origin}/input`, {
        method: 'POST',
        headers: { Origin: origin, 'x-wetty-session': token },
        body: "printf 'WETTY_SSE_%s|%s\\n' ok \"$(stty size)\"\r",
      });
      assert.equal(posted.status, 204);
      let output = '';
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline && !output.includes('WETTY_SSE_ok|25 90')) {
        const event = await nextSseEvent(events, Math.max(1, deadline - Date.now()));
        assert.ok(event, 'event stream closed before output');
        if (event.event === 'data') output += JSON.parse(event.data);
        if (event.event === 'logout') break;
      }
      assert.ok(output.includes('WETTY_SSE_ok|25 90'), `unexpected SSE PTY output: ${JSON.stringify(output)}`);
    } finally {
      controller.abort();
      await events.cancel();
    }
  } finally {
    handle.close();
    await handle.wait();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      cli: true,
      nativeLoaded: true,
      http: true,
      assets: true,
      securityHeaders: true,
      metrics: true,
      originGuard: true,
      websocketPty: true,
      eventStreamPty: true,
    },
    assets: [],
  };
}
