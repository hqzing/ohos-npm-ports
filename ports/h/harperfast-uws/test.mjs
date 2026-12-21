import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = '@harperfast/uws';
const portPackage = '@ohos-npm-ports/harperfast-uws';

function listen(app, uws) {
  return new Promise((resolveListen, reject) => {
    const timer = setTimeout(() => reject(new Error('listen callback timed out')), 10000);
    app.listen('127.0.0.1', 0, (socket) => {
      clearTimeout(timer);
      if (!socket) {
        reject(new Error('listen failed'));
        return;
      }
      try {
        resolveListen({ socket, port: uws.us_socket_local_port(socket) });
      } catch (error) {
        reject(error);
      }
    });
  });
}

function waitForMessage(ws) {
  return new Promise((resolveMessage, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('websocket message timed out'));
    }, 10000);
    const onMessage = (event) => {
      cleanup();
      resolveMessage(event.data);
    };
    const onError = () => {
      cleanup();
      reject(new Error('websocket error'));
    };
    function cleanup() {
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('error', onError);
    }
    ws.addEventListener('message', onMessage);
    ws.addEventListener('error', onError);
  });
}

async function openWebSocket(url) {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  await new Promise((resolveOpen, reject) => {
    const timer = setTimeout(() => reject(new Error('websocket open timed out')), 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolveOpen();
    }, { once: true });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('websocket connection failed'));
    }, { once: true });
  });
  return ws;
}

async function closeWebSocket(ws) {
  const closed = new Promise((resolveClose, reject) => {
    const timer = setTimeout(() => reject(new Error('websocket close timed out')), 10000);
    ws.addEventListener('close', () => {
      clearTimeout(timer);
      resolveClose();
    }, { once: true });
  });
  ws.close(1000, 'done');
  await closed;
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('dist'),
    'published files must include the dist directory');

  if (mode === 'overrides') {
    assert.ok(!existsSync(join(packageDir, 'build')),
      'installed port package must not contain a local build directory');
    if (process.platform === 'openharmony') {
      const addonPath = join(packageDir, 'dist', 'uws.openharmony-arm64.node');
      assert.ok(existsSync(addonPath), 'missing packaged OpenHarmony native binding');
      const stat = lstatSync(addonPath);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0,
        'OpenHarmony binding must be a non-empty regular file');
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
      const header = readFileSync(addonPath).subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
      assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
      assert.equal(header.readUInt16LE(16), 3, 'OpenHarmony binding must be a shared object');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
      const binding = requirePackage(addonPath);
      assert.equal(typeof binding.appCreate, 'function');
      assert.equal(typeof binding.resWriteStatus, 'function');
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      assert.ok(
        Object.keys(projectRequire.cache).some((file) => resolve(file) === resolve(addonPath)),
        'loader did not load the packaged OpenHarmony binding',
      );
    }
  }

  const uws = requirePackage(upstream);
  assert.equal(typeof uws.App, 'function');
  assert.equal(typeof uws.HttpRequest, 'function');
  assert.equal(typeof uws.HttpResponse, 'function');
  assert.equal(typeof uws.WebSocket, 'function');
  assert.equal(typeof uws.us_listen_socket_close, 'function');
  assert.equal(typeof uws.us_socket_local_port, 'function');
  assert.equal(uws.LIBUS_LISTEN_EXCLUSIVE_PORT, 1);
  assert.equal(uws.DISABLED, 0);
  assert.throws(() => uws.App({ key_file_name: 'key.pem' }), /TLS/);

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  assert.ok(
    Object.keys(projectRequire.cache).some((file) => file.endsWith('.node')),
    'expected the package to load its native binding',
  );

  const app = uws.App();
  app.get('/hello', (res, req) => {
    const caseSensitiveMethod = req.getCaseSensitiveMethod();
    const method = req.getMethod();
    res
      .writeStatus('200 OK')
      .writeHeader('x-query', req.getQuery() ?? '')
      .writeHeader('x-client', req.getHeader('x-client'))
      .writeHeader('x-missing', req.getHeader('x-missing'))
      .end(`${req.getUrl()}|${caseSensitiveMethod}|${method}`);
  });
  app.get('/users/:id', (res, req) => {
    res
      .writeStatus('201 Created')
      .writeHeader('x-user', req.getParameter('id'))
      .end(`role:${req.getQuery('role')}`);
  });
  app.post('/echo', (res) => {
    const chunks = [];
    res.onAborted(() => {});
    res.onData((chunk, isLast) => {
      chunks.push(Buffer.from(chunk));
      if (isLast) {
        const body = Buffer.concat(chunks);
        res
          .cork(() => res.writeStatus('200 OK').writeHeader('x-size', String(body.length)).end(`echo:${body}`));
      }
    });
  });
  app.route('get', '/batch', (res, method, url, query, headers, remoteAddress) => {
    const header = Array.isArray(headers) ? headers[headers.indexOf('x-batch-probe') + 1] : undefined;
    res.respondHeaders('200 OK', ['x-batch', 'yes'], JSON.stringify({
      method,
      url,
      query: query ?? null,
      header,
      remote: remoteAddress instanceof ArrayBuffer && remoteAddress.byteLength > 0,
    }));
  }, { remoteAddress: true });
  app.route('get', '/batch-raw', (res, method, url) => {
    res.respond('200 OK\r\nX-Batch-Raw: 1', `${method} ${url}`);
  });
  app.ws('/ws', {
    message: (ws, message, isBinary) => ws.send(message, isBinary),
  });

  let socket;
  let ws;
  try {
    ({ socket } = await listen(app, uws));
    const port = uws.us_socket_local_port(socket);
    assert.ok(Number.isInteger(port) && port > 0);
    assert.equal(uws.us_socket_local_port(socket), port);

    const hello = await fetch(`http://127.0.0.1:${port}/hello?name=harmony`, {
      headers: { 'x-client': 'yes' },
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(hello.status, 200);
    assert.equal(hello.headers.get('x-query'), 'name=harmony');
    assert.equal(hello.headers.get('x-client'), 'yes');
    assert.equal(hello.headers.get('x-missing'), '');
    assert.equal(await hello.text(), '/hello|GET|get');

    const user = await fetch(`http://127.0.0.1:${port}/users/42?role=admin`, {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(user.status, 201);
    assert.equal(user.headers.get('x-user'), '42');
    assert.equal(await user.text(), 'role:admin');

    const payload = 'openharmony-body';
    const echoed = await fetch(`http://127.0.0.1:${port}/echo`, {
      method: 'POST',
      body: payload,
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(echoed.status, 200);
    assert.equal(echoed.headers.get('x-size'), String(Buffer.byteLength(payload)));
    assert.equal(await echoed.text(), `echo:${payload}`);

    const batch = await fetch(`http://127.0.0.1:${port}/batch?x=1`, {
      headers: { 'x-batch-probe': 'probe' },
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(batch.status, 200);
    assert.equal(batch.headers.get('x-batch'), 'yes');
    assert.deepEqual(JSON.parse(await batch.text()), {
      method: 'GET',
      url: '/batch',
      query: 'x=1',
      header: 'probe',
      remote: true,
    });

    const batchRaw = await fetch(`http://127.0.0.1:${port}/batch-raw`, {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(batchRaw.status, 200);
    assert.equal(batchRaw.headers.get('x-batch-raw'), '1');
    assert.equal(await batchRaw.text(), 'GET /batch-raw');

    assert.equal(typeof WebSocket, 'function');
    ws = await openWebSocket(`ws://127.0.0.1:${port}/ws`);
    const textReply = waitForMessage(ws);
    ws.send('ping');
    assert.equal(await textReply, 'ping');
    const binaryReply = waitForMessage(ws);
    ws.send(new Uint8Array([1, 2, 3]));
    const binaryData = await binaryReply;
    assert.ok(binaryData instanceof ArrayBuffer, 'binary websocket reply must be an ArrayBuffer');
    assert.deepEqual([...new Uint8Array(binaryData)], [1, 2, 3]);
    await closeWebSocket(ws);
    ws = undefined;

    uws.us_listen_socket_close(socket);
    assert.throws(() => uws.us_socket_local_port(socket));
    const closed = app.close();
    assert.equal(closed, app);
    app.close();
    socket = undefined;
  } finally {
    if (ws) {
      try { ws.close(); } catch {}
    }
    if (socket) {
      try { uws.us_listen_socket_close(socket); } catch {}
    }
    try { app.close(); } catch {}
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      httpRoutes: true,
      routeParameters: true,
      streamedBody: true,
      batchRoutes: true,
      websocketEcho: true,
      listenSocketLifecycle: true,
      tlsRefused: true,
    },
    assets: [],
  };
}
