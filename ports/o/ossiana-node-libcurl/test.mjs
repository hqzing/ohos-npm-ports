import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createSecureServer as createHttp2Server } from 'node:http2';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@ossiana/node-libcurl';
const portPackage = '@ohos-npm-ports/ossiana-node-libcurl';
const addonRel = 'build/Release/bao_curl_node_addon.node';

const keyPem = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgClqHdOGuDyHyoEvV
OryoQIbXSp1oP1U2irnVaYUq/I6hRANCAATmmsjtvK8loqLr8bJSYOqaQesKy4jP
+RCi4qrdQELkN148ClSGCmYwo01tNn9Yx+l0q2mXwZqU5vMIPecKvSN1
-----END PRIVATE KEY-----`;

const certPem = `-----BEGIN CERTIFICATE-----
MIIBiTCCAS6gAwIBAgIUL+N3YPsI/aVyNjvukw1GtSTFYwUwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyMTE0MDYzMloXDTM2MTIxODE0
MDYzMlowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAE5prI7byvJaKi6/GyUmDqmkHrCsuIz/kQouKq3UBC5DdePApUhgpmMKNN
bTZ/WMfpdKtpl8GalObzCD3nCr0jdaNeMFwwHQYDVR0OBBYEFHiEq6l5nbH34RT7
7HQ+6DZwlMTlMBoGA1UdEQQTMBGCCWxvY2FsaG9zdIcEfwAAATAPBgNVHRMBAf8E
BTADAQH/MA4GA1UdDwEB/wQEAwICpDAKBggqhkjOPQQDAgNJADBGAiEAtjKxyFT2
DbSNxCZqN4GMnKCLoFfIpm3WXsWV/FLmoBACIQCESfioLGHjC+W1cR0QFk/M/AKz
1xRpsyrvrYn1Y9AoGg==
-----END CERTIFICATE-----`;

const websocketServerSource = [
  "const http = require('node:http');",
  "const crypto = require('node:crypto');",
  "const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';",
  'function frame(opcode, payload) {',
  '  const length = payload.length;',
  '  let header;',
  '  if (length < 126) {',
  '    header = Buffer.from([0x80 | opcode, length]);',
  '  } else if (length <= 0xffff) {',
  '    header = Buffer.alloc(4);',
  '    header[0] = 0x80 | opcode;',
  '    header[1] = 126;',
  '    header.writeUInt16BE(length, 2);',
  '  } else {',
  '    header = Buffer.alloc(10);',
  '    header[0] = 0x80 | opcode;',
  '    header[1] = 127;',
  '    header.writeBigUInt64BE(BigInt(length), 2);',
  '  }',
  '  return Buffer.concat([header, payload]);',
  '}',
  'function parse(buffer) {',
  '  if (buffer.length < 2) return null;',
  '  const b0 = buffer[0];',
  '  const b1 = buffer[1];',
  '  let length = b1 & 0x7f;',
  '  let offset = 2;',
  '  if (length === 126) {',
  '    if (buffer.length < 4) return null;',
  '    length = buffer.readUInt16BE(2);',
  '    offset = 4;',
  '  } else if (length === 127) {',
  '    if (buffer.length < 10) return null;',
  '    length = Number(buffer.readBigUInt64BE(2));',
  '    offset = 10;',
  '  }',
  '  const masked = (b1 & 0x80) !== 0;',
  '  let mask = null;',
  '  if (masked) {',
  '    if (buffer.length < offset + 4) return null;',
  '    mask = buffer.subarray(offset, offset + 4);',
  '    offset += 4;',
  '  }',
  '  if (buffer.length < offset + length) return null;',
  '  let payload = buffer.subarray(offset, offset + length);',
  '  if (mask) {',
  '    payload = Buffer.from(payload);',
  '    for (let index = 0; index < payload.length; index += 1) {',
  '      payload[index] ^= mask[index & 3];',
  '    }',
  '  }',
  '  return { fin: (b0 & 0x80) !== 0, opcode: b0 & 0x0f, payload, consumed: offset + length };',
  '}',
  "const server = http.createServer((_request, response) => { response.statusCode = 400; response.end(); });",
  "server.on('upgrade', (request, socket, head) => {",
  "  const key = request.headers['sec-websocket-key'];",
  '  if (!key) { socket.destroy(); return; }',
  "  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');",
  "  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');",
  "  socket.on('error', () => {});",
  '  let buffer = Buffer.from(head);',
  "  socket.on('data', (chunk) => {",
  '    buffer = Buffer.concat([buffer, chunk]);',
  '    for (;;) {',
  '      const parsed = parse(buffer);',
  '      if (!parsed) break;',
  '      buffer = buffer.subarray(parsed.consumed);',
  '      if (parsed.opcode === 0x8) { socket.write(frame(0x8, parsed.payload)); socket.end(); return; }',
  '      if (parsed.opcode === 0x9) { socket.write(frame(0xa, parsed.payload)); continue; }',
  '      if (parsed.opcode === 0xa) continue;',
  '      if ((parsed.opcode === 0x1 || parsed.opcode === 0x2) && parsed.fin) socket.write(frame(parsed.opcode, parsed.payload));',
  '    }',
  '  });',
  '});',
  "server.listen(0, '127.0.0.1', () => { console.log('WS_ECHO_PORT=' + server.address().port); });",
].join('\n');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    server.close(() => resolve());
  });
}

function createAppServer() {
  let flakyCount = 0;
  const server = createHttpServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const sendJson = (status, value) => {
      response.statusCode = status;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(value));
    };
    if (url.pathname === '/json') {
      response.setHeader('x-test', 'ok');
      sendJson(200, { ok: true, method: request.method, query: Object.fromEntries(url.searchParams) });
      return;
    }
    if (url.pathname === '/text') {
      response.setHeader('content-type', 'text/plain');
      response.end('hello-libcurl');
      return;
    }
    if (url.pathname === '/headers') {
      sendJson(200, {
        ok: true,
        'x-default': request.headers['x-default'] || '',
        'x-client': request.headers['x-client'] || '',
      });
      return;
    }
    if (url.pathname === '/set-cookie') {
      response.setHeader('Set-Cookie', 'sid=test-cookie; Path=/');
      sendJson(200, { ok: true });
      return;
    }
    if (url.pathname === '/read-cookie') {
      sendJson(200, { ok: true, cookie: request.headers.cookie || '' });
      return;
    }
    if (url.pathname === '/redirect') {
      response.statusCode = 302;
      response.setHeader('location', '/json?from=redirect');
      response.end();
      return;
    }
    if (url.pathname === '/flaky') {
      flakyCount += 1;
      if (flakyCount < 3) {
        sendJson(500, { ok: false, count: flakyCount });
        return;
      }
      sendJson(200, { ok: true, count: flakyCount });
      return;
    }
    if (url.pathname === '/echo' || url.pathname === '/echo-form') {
      const chunks = [];
      request.on('data', (chunk) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const contentType = request.headers['content-type'] || '';
        let parsed;
        if (contentType.includes('application/json')) parsed = JSON.parse(body);
        else parsed = Object.fromEntries(new URLSearchParams(body));
        sendJson(200, { ok: true, method: request.method, contentType, body: parsed });
      });
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  return server;
}

async function runFetchTests(lib, baseUrl) {
  const shared = new lib.LibCurl();
  shared.setTLSVerifySigalgs([
    lib.LibCurlTLSVerifySigalgs.ml_dsa_44,
    lib.LibCurlTLSVerifySigalgs.ecdsa_secp256r1_sha256,
  ]);
  const response = await lib.fetch(`${baseUrl}/json?a=1`, {
    instance: shared,
    headers: { 'x-client': 'fetch-test' },
    tlsVerifySigalgs: [lib.LibCurlTLSVerifySigalgs.ml_dsa_65, '0x0403'],
    timeout: 10,
  });
  assert.equal(response.status(), 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.method, 'GET');
  assert.equal(payload.query.a, '1');
  const headers = await response.headers();
  assert.equal(headers.get('x-test'), 'ok');
  assert.ok(typeof response.contentLength() === 'number' && response.contentLength() >= 0);
  assert.ok(typeof response.encodedBodySize() === 'number' && response.encodedBodySize() >= 0);

  const redirectDisabled = await lib.fetch(`${baseUrl}/redirect`, { instance: shared, timeout: 10 });
  assert.equal(redirectDisabled.status(), 302);
  const redirectEnabled = await lib.fetch(`${baseUrl}/redirect`, { instance: shared, redirect: true, timeout: 10 });
  assert.equal(redirectEnabled.status(), 200);
  assert.equal((await redirectEnabled.json()).query.from, 'redirect');

  await lib.fetch(`${baseUrl}/set-cookie`, { instance: shared, timeout: 10 });
  const cookiePayload = await (await lib.fetch(`${baseUrl}/read-cookie`, { instance: shared, timeout: 10 })).json();
  assert.ok(cookiePayload.cookie.includes('sid=test-cookie'));

  const formResp = await lib.fetch(`${baseUrl}/echo-form`, {
    instance: shared,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ a: '1', b: 'two' }),
    timeout: 10,
  });
  const formPayload = await formResp.json();
  assert.equal(formPayload.body.a, '1');
  assert.equal(formPayload.body.b, 'two');

  const putResp = await lib.fetch(`${baseUrl}/echo`, {
    instance: shared,
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ putKey: 'putValue', count: 1 }),
    timeout: 10,
  });
  const putPayload = await putResp.json();
  assert.equal(putPayload.method, 'PUT');
  assert.equal(putPayload.body.putKey, 'putValue');
  assert.ok(/application\/json/i.test(putPayload.contentType));
}

async function runRequestsTests(lib, baseUrl) {
  const session = lib.requests.session({
    defaultRequestHeaders: { 'x-default': 'requests-test' },
    tlsVerifySigalgs: [lib.LibCurlTLSVerifySigalgs.ml_dsa_87, '0x0804'],
    timeout: 10,
  });
  const headersResp = await session.get(`${baseUrl}/headers`, {
    headers: { 'x-client': 'requests-client' },
    tlsVerifySigalgs: [lib.LibCurlTLSVerifySigalgs.rsa_pkcs1_sha256, '0x0805'],
  });
  assert.equal(headersResp.status, 200);
  assert.equal(headersResp.json['x-default'], 'requests-test');
  assert.equal(headersResp.json['x-client'], 'requests-client');

  const textResp = await session.get(`${baseUrl}/text`);
  assert.equal(textResp.status, 200);
  assert.equal(textResp.text, 'hello-libcurl');

  const postResp = await session.post(`${baseUrl}/echo`, { json: { foo: 'bar' } });
  assert.equal(postResp.json.ok, true);
  assert.equal(postResp.json.method, 'POST');
  assert.equal(postResp.json.body.foo, 'bar');
  assert.ok(/application\/json/i.test(postResp.json.contentType));

  const putResp = await session.put(`${baseUrl}/echo`, { json: { foo: 'baz', n: 7 } });
  assert.equal(putResp.json.method, 'PUT');
  assert.equal(putResp.json.body.foo, 'baz');
  assert.equal(putResp.json.body.n, 7);

  const formResp = await session.post(`${baseUrl}/echo-form`, {
    data: { foo: 'bar', count: 2, enabled: true, nested: { x: 1 } },
  });
  assert.equal(formResp.json.body.foo, 'bar');
  assert.equal(formResp.json.body.count, '2');
  assert.equal(formResp.json.body.enabled, 'true');
  assert.equal(formResp.json.body.nested, JSON.stringify({ x: 1 }));

  const paramsResp = await session.get(`${baseUrl}/json`, { params: { p: '1', q: 'two' } });
  assert.equal(paramsResp.json.query.p, '1');
  assert.equal(paramsResp.json.query.q, 'two');

  const staticResp = await lib.requests.get(`${baseUrl}/text`);
  assert.equal(staticResp.status, 200);
  assert.equal(staticResp.text, 'hello-libcurl');

  let retryCalls = 0;
  const retrySession = session.retry(3, (resp) => {
    retryCalls += 1;
    return !!resp && resp.status === 200;
  });
  const flakyResp = await retrySession.get(`${baseUrl}/flaky`);
  assert.equal(flakyResp.status, 200);
  assert.equal(flakyResp.json.count, 3);
  assert.ok(retryCalls >= 3);

  session.setCookie('manualCookie', 'manualValue', '127.0.0.1', '/');
  assert.equal(session.getCookie('manualCookie', '.127.0.0.1', '/'), 'manualValue');
  assert.ok(session.getCookiesMap('.127.0.0.1', '/').has('manualCookie'));
  session.deleteCookie('manualCookie', '.127.0.0.1', '/');
  assert.equal(session.getCookie('manualCookie', '.127.0.0.1', '/'), '');

  const low = new lib.LibCurl();
  low.open('GET', `${baseUrl}/json?low=1`);
  low.setRequestHeader('x-client', 'low-level');
  low.setJA3Fingerprint('chrome150');
  low.setAkamaiFingerprint('auto');
  low.setTimeout(10, 10);
  await low.send();
  assert.equal(low.getResponseStatus(), 200);
  assert.equal(JSON.parse(low.getResponseString()).query.low, '1');
}

async function runTlsAndHttp2Tests(lib, tempDir) {
  const keyFile = join(tempDir, 'localhost-key.pem');
  const certFile = join(tempDir, 'localhost-cert.pem');
  writeFileSync(keyFile, keyPem);
  writeFileSync(certFile, certPem);
  const httpsServer = createHttpsServer({ key: keyPem, cert: certPem }, (_request, response) => {
    response.end('tls-ok');
  });
  const httpsPort = await listen(httpsServer);
  try {
    const response = await lib.fetch(`https://127.0.0.1:${httpsPort}/`, {
      ja3: 'chrome150',
      akamai: 'auto',
      timeout: 10,
    });
    assert.equal(response.status(), 200);
    assert.equal(await response.text(), 'tls-ok');
  } finally {
    await closeServer(httpsServer);
  }

  const h2Server = createHttp2Server({ key: keyPem, cert: certPem, allowHTTP1: false }, (request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ httpVersion: request.httpVersion, url: request.url }));
  });
  const h2Sessions = new Set();
  h2Server.on('session', (session) => {
    h2Sessions.add(session);
    session.on('close', () => h2Sessions.delete(session));
  });
  const h2Port = await listen(h2Server);
  try {
    const session = lib.requests.session({
      httpVersion: 'http2',
      ja3: 'chrome150',
      akamai: 'auto',
      timeout: 10,
      tlsVerifySigalgs: [lib.LibCurlTLSVerifySigalgs.ml_dsa_44, '0x0403'],
    });
    const response = await session.get(`https://localhost:${h2Port}/h2`);
    assert.equal(response.status, 200);
    assert.equal(response.json.httpVersion, '2.0');
    assert.equal(response.json.url, '/h2');
  } finally {
    for (const session of h2Sessions) session.destroy();
    await closeServer(h2Server);
  }
}

async function runHttp3ClientTest(lib) {
  const socket = dgram.createSocket('udp4');
  let packets = 0;
  socket.on('message', () => { packets += 1; });
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, '127.0.0.1', resolve);
  });
  try {
    const port = socket.address().port;
    const session = lib.requests.session({
      httpVersion: 'http3_only',
      http3Fingerprint: 'auto',
      timeout: 1,
    });
    await assert.rejects(() => session.get(`https://127.0.0.1:${port}/`, { timeout: 1 }));
    const deadline = Date.now() + 500;
    while (packets === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(packets > 0, 'HTTP/3 client did not send QUIC UDP Initial packets');
  } finally {
    socket.close();
  }
}

async function startWebSocketServer(tempDir) {
  const script = join(tempDir, 'ws-echo-server.cjs');
  writeFileSync(script, websocketServerSource);
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('websocket echo server startup timeout')), 15000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/WS_ECHO_PORT=(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`websocket echo server exited with ${code}`)); });
  });
  return { child, url: `ws://127.0.0.1:${port}` };
}

async function stopWebSocketServer(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function openWebSocket(lib, url) {
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new lib.LibCurlWebSocket(url, { timeout: 10, ja3: 'chrome150' });
    } catch (error) {
      reject(error);
      return;
    }
    const timer = setTimeout(() => reject(new Error('websocket open timeout')), 10000);
    ws.onerror = (message) => {
      clearTimeout(timer);
      reject(new Error(`websocket error: ${message}`));
    };
    ws.onopen = () => {
      clearTimeout(timer);
      resolve(ws);
    };
  });
}

function echoOnce(ws, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('websocket echo timeout')), 10000);
    ws.onerror = (message) => {
      clearTimeout(timer);
      reject(new Error(`websocket error: ${message}`));
    };
    ws.onmessage = (data) => {
      clearTimeout(timer);
      resolve(Buffer.from(data));
    };
    try {
      ws.send(payload);
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

function closeWebSocket(ws) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    ws.onerror = () => {};
    ws.onclose = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      ws.close();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function runWebSocketTests(lib, tempDir) {
  const server = await startWebSocketServer(tempDir);
  let ws;
  try {
    ws = await openWebSocket(lib, server.url);
    assert.equal((await echoOnce(ws, 'hello-libcurl')).toString(), 'hello-libcurl');
    const binary = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    assert.ok((await echoOnce(ws, new Uint8Array(binary))).equals(binary));
    for (let index = 0; index < 5; index += 1) {
      const message = `seq-${index}`;
      assert.equal((await echoOnce(ws, message)).toString(), message);
    }
    await closeWebSocket(ws);
    ws = undefined;
  } finally {
    if (ws) await closeWebSocket(ws);
    await stopWebSocketServer(server.child);
  }
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${file} must be a non-empty regular file`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(16), 3, `${file} must be a shared object`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './dist/index.js');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(addonRel), 'published files must include the OpenHarmony addon');
    assert.equal(pkg.scripts, undefined, 'development and install scripts must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 5, 'upstream desktop optional packages must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@ossiana/node-libcurl-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const bindings = requirePackage(`${upstream}/scripts/bindings`);
  assert.equal(typeof bindings.BaoLibCurl, 'function');
  assert.equal(typeof bindings.processRequestHeaders, 'function');
  assert.equal(typeof bindings.processRequestHeadersV2, 'function');
  const postinstall = requirePackage(`${upstream}/scripts/postinstall`);
  assert.equal(typeof postinstall.BaoLibCurl, 'function');

  if (process.platform === 'openharmony') {
    const postinstallSource = readFileSync(join(root, 'scripts/postinstall.js'), 'utf8');
    assert.ok(postinstallSource.includes('case "openharmony"'), 'postinstall loader must handle openharmony');
    assert.ok(postinstallSource.includes('../build/Release/bao_curl_node_addon.node'), 'postinstall must load the bundled addon');
    const addonPath = join(root, addonRel);
    assertAarch64Elf(addonPath);
    const cache = Object.keys(projectRequire.cache).map((file) => realpathSync(file).replaceAll('\\', '/'));
    const expected = realpathSync(addonPath).replaceAll('\\', '/');
    assert.ok(cache.includes(expected), `OpenHarmony loader did not load the bundled addon: ${cache.join(', ')}`);
  }

  const lib = requirePackage(upstream);
  for (const name of ['LibCurl', 'LibCurlWebSocket', 'fetch', 'requests', 'LibCurlTLSVerifySigalgs']) {
    assert.ok(lib[name], `missing export ${name}`);
  }
  assert.equal(typeof lib.LibCurlTLSVerifySigalgs.ml_dsa_44, 'number');

  const tempDir = mkdtempSync(join(tmpdir(), 'ossiana-node-libcurl-port-'));
  const appServer = createAppServer();
  const basePort = await listen(appServer);
  const baseUrl = `http://127.0.0.1:${basePort}`;
  try {
    await runFetchTests(lib, baseUrl);
    await runRequestsTests(lib, baseUrl);
    await runTlsAndHttp2Tests(lib, tempDir);
    await runHttp3ClientTest(lib);
    await runWebSocketTests(lib, tempDir);
  } finally {
    await closeServer(appServer);
    rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      fetchApi: true,
      requestsApi: true,
      lowLevelApi: true,
      tls: true,
      http2: true,
      http3Client: true,
      websocket: true,
    },
    assets: [],
  };
}
