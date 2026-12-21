import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'node-libcurl';
const portPackage = '@ohos-npm-ports/node-libcurl';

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

const serverSource = [
  "const http = require('node:http');",
  "const https = require('node:https');",
  "const http2 = require('node:http2');",
  "const crypto = require('node:crypto');",
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "const zlib = require('node:zlib');",
  '',
  "const key = fs.readFileSync(path.join(__dirname, 'key.pem'));",
  "const cert = fs.readFileSync(path.join(__dirname, 'cert.pem'));",
  '',
  "const binaryPayload = Buffer.from([0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);",
  "let flakyCount = 0;",
  '',
  'function handler(request, response) {',
  "  const url = new URL(request.url, 'http://127.0.0.1');",
  '  const chunks = [];',
  "  request.on('data', (chunk) => chunks.push(chunk));",
  "  request.on('end', () => {",
  '    const raw = Buffer.concat(chunks);',
  "    const body = raw.toString('utf8');",
  '    const sendJson = (status, value) => {',
  '      response.statusCode = status;',
  "      response.setHeader('content-type', 'application/json');",
  '      response.end(JSON.stringify(value));',
  '    };',
  "    if (url.pathname === '/text') {",
  "      response.setHeader('content-type', 'text/plain');",
  "      response.setHeader('x-test', 'ok');",
  "      response.end('hello-libcurl');",
  '      return;',
  '    }',
  "    if (url.pathname === '/json') {",
  "      response.setHeader('x-test', 'ok');",
  '      sendJson(200, {',
  '        ok: true,',
  '        method: request.method,',
  '        query: Object.fromEntries(url.searchParams),',
  "        client: request.headers['x-client'] || '',",
  "        defaultHeader: request.headers['x-default'] || '',",
  '      });',
  '      return;',
  '    }',
  "    if (url.pathname === '/echo') {",
  '      sendJson(200, {',
  '        ok: true,',
  '        method: request.method,',
  "        contentType: request.headers['content-type'] || '',",
  '        length: raw.length,',
  '        body,',
  '      });',
  '      return;',
  '    }',
  "    if (url.pathname === '/headers') {",
  '      sendJson(200, {',
  '        ok: true,',
  "        client: request.headers['x-client'] || '',",
  "        defaultHeader: request.headers['x-default'] || '',",
  '      });',
  '      return;',
  '    }',
  "    if (url.pathname === '/set-cookie') {",
  "      response.setHeader('Set-Cookie', 'sid=test-cookie; Path=/');",
  '      sendJson(200, { ok: true });',
  '      return;',
  '    }',
  "    if (url.pathname === '/read-cookie') {",
  "      sendJson(200, { ok: true, cookie: request.headers.cookie || '' });",
  '      return;',
  '    }',
  "    if (url.pathname === '/redirect') {",
  '      response.statusCode = 302;',
  "      response.setHeader('location', '/json?from=redirect');",
  '      response.end();',
  '      return;',
  '    }',
  "    if (url.pathname === '/status') {",
  "      const code = Number(url.searchParams.get('code') || '500');",
  '      sendJson(code, { ok: false, code });',
  '      return;',
  '    }',
  "    if (url.pathname === '/flaky') {",
  '      flakyCount += 1;',
  '      if (flakyCount < 2) {',
  '        sendJson(500, { ok: false, count: flakyCount });',
  '        return;',
  '      }',
  '      sendJson(200, { ok: true, count: flakyCount });',
  '      return;',
  '    }',
  "    if (url.pathname === '/gzip') {",
  "      response.setHeader('content-type', 'text/plain');",
  "      const accepts = request.headers['accept-encoding'] || '';",
  "      if (accepts.includes('gzip')) {",
  "        response.setHeader('content-encoding', 'gzip');",
  "        response.end(zlib.gzipSync('hello-gzip'));",
  '      } else {',
  "        response.end('hello-gzip');",
  '      }',
  '      return;',
  '    }',
  "    if (url.pathname === '/binary') {",
  "      response.setHeader('content-type', 'application/octet-stream');",
  '      response.end(binaryPayload);',
  '      return;',
  '    }',
  "    if (url.pathname === '/multipart') {",
  '      sendJson(200, {',
  '        ok: true,',
  "        contentType: request.headers['content-type'] || '',",
  '        body,',
  '      });',
  '      return;',
  '    }',
  '    response.statusCode = 404;',
  "    response.end('not found');",
  '  });',
  '}',
  '',
  'const httpServer = http.createServer(handler);',
  "const httpsServer = https.createServer({ key, cert }, handler);",
  "const h2Server = http2.createSecureServer({ key, cert, allowHTTP1: false }, (request, response) => {",
  "  response.setHeader('content-type', 'application/json');",
  '  response.end(JSON.stringify({ httpVersion: request.httpVersion, url: request.url }));',
  '});',
  '',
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
  '',
  'function parseFrame(buffer) {',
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
  '',
  "const wsServer = http.createServer((_request, response) => { response.statusCode = 400; response.end(); });",
  "wsServer.on('upgrade', (request, socket, head) => {",
  "  const keyHeader = request.headers['sec-websocket-key'];",
  '  if (!keyHeader) { socket.destroy(); return; }',
  "  const accept = crypto.createHash('sha1').update(keyHeader + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');",
  "  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');",
  "  socket.on('error', () => {});",
  '  let buffer = Buffer.from(head);',
  "  socket.on('data', (chunk) => {",
  '    buffer = Buffer.concat([buffer, chunk]);',
  '    for (;;) {',
  '      const parsed = parseFrame(buffer);',
  '      if (!parsed) break;',
  '      buffer = buffer.subarray(parsed.consumed);',
  '      if (parsed.opcode === 0x8) { socket.write(frame(0x8, parsed.payload)); socket.end(); return; }',
  '      if (parsed.opcode === 0x9) { socket.write(frame(0xa, parsed.payload)); continue; }',
  '      if (parsed.opcode === 0xa) continue;',
  '      if ((parsed.opcode === 0x1 || parsed.opcode === 0x2) && parsed.fin) socket.write(frame(parsed.opcode, parsed.payload));',
  '    }',
  '  });',
  '});',
  '',
  'function listen(server) {',
  '  return new Promise((resolve, reject) => {',
  "    server.once('error', reject);",
  "    server.listen(0, '127.0.0.1', () => resolve(server.address().port));",
  '  });',
  '}',
  '',
  '(async () => {',
  '  const httpPort = await listen(httpServer);',
  '  const httpsPort = await listen(httpsServer);',
  '  const h2Port = await listen(h2Server);',
  '  const wsPort = await listen(wsServer);',
  "  console.log('SERVER_PORTS=' + JSON.stringify({ httpPort, httpsPort, h2Port, wsPort }));",
  '})().catch((error) => {',
  '  console.error(error);',
  '  process.exit(1);',
  '});',
].join('\n');

function getHeader(headers, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function performCurl(curl) {
  return new Promise((resolve, reject) => {
    curl.once('end', (status, data, headers) => resolve({ status, data, headers }));
    curl.once('error', (error, errorCode) => {
      const wrapped = error instanceof Error ? error : new Error(String(error));
      wrapped.errorCode = errorCode;
      reject(wrapped);
    });
    curl.perform();
  });
}

function startServer(tempDir) {
  writeFileSync(join(tempDir, 'key.pem'), keyPem);
  writeFileSync(join(tempDir, 'cert.pem'), certPem);
  const script = join(tempDir, 'server.cjs');
  writeFileSync(script, serverSource);
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  const ports = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`test server startup timeout: ${stderr}`)), 15000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/SERVER_PORTS=(\{.*\})/);
      if (match) {
        clearTimeout(timer);
        resolve(JSON.parse(match[1]));
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`test server exited with ${code}: ${stderr}`));
    });
  });
  return { child, ports };
}

async function stopServer(child) {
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

function assertElfAarch64(file) {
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

async function runEasyTests(lib, baseUrl) {
  const easy = new lib.Easy();
  const chunks = [];
  easy.setOpt('URL', `${baseUrl}/text`);
  easy.setOpt('WRITEFUNCTION', (buffer, size, nmemb) => {
    chunks.push(Buffer.from(buffer.subarray(0, size * nmemb)));
    return size * nmemb;
  });
  assert.equal(easy.perform(), lib.CurlCode.CURLE_OK);
  assert.equal(easy.getInfo(lib.Curl.info.RESPONSE_CODE).data, 200);
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'hello-libcurl');

  easy.setOpt('URL', `${baseUrl}/echo`);
  easy.setOpt('POSTFIELDS', 'field=value');
  easy.setOpt('HTTPHEADER', ['Content-Type: application/x-www-form-urlencoded']);
  chunks.length = 0;
  assert.equal(easy.perform(), lib.CurlCode.CURLE_OK);
  const posted = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.equal(posted.method, 'POST');
  assert.equal(posted.body, 'field=value');

  easy.setOpt('NOPROGRESS', false);
  easy.setOpt('XFERINFOFUNCTION', () => 1);
  assert.equal(easy.perform(), lib.CurlCode.CURLE_ABORTED_BY_CALLBACK);
  let progressCalls = 0;
  easy.setOpt('XFERINFOFUNCTION', () => {
    progressCalls += 1;
    return 0;
  });
  assert.equal(easy.perform(), lib.CurlCode.CURLE_OK);
  assert.ok(progressCalls > 0, 'progress callback was not invoked after reusing the handle');
  easy.close();
}

function runShareTests(lib) {
  const share = new lib.Share();
  assert.equal(share.setOpt(lib.CurlShareOption.SHARE, lib.CurlShareLock.DataCookie), lib.CurlShareCode.CURLSHE_OK);
  const easy = new lib.Easy();
  easy.setOpt('SHARE', share);
  assert.throws(() => share.close(), /in use/i);
  easy.setOpt('SHARE', null);
  share.close();
  easy.close();
}

async function runCurlTests(lib, baseUrl, httpsUrl, h2Url) {
  let curl = new lib.Curl();
  curl.setOpt('URL', `${baseUrl}/json?a=1`);
  curl.setOpt('HTTPHEADER', ['x-client: low-level']);
  let response = await performCurl(curl);
  assert.equal(response.status, 200);
  let payload = JSON.parse(response.data);
  assert.equal(payload.method, 'GET');
  assert.equal(payload.query.a, '1');
  assert.equal(payload.client, 'low-level');
  assert.equal(getHeader(response.headers[0], 'x-test'), 'ok');
  assert.equal(curl.getInfo(lib.Curl.info.RESPONSE_CODE), 200);
  curl.close();

  curl = new lib.Curl();
  curl.setOpt('URL', `${baseUrl}/echo`);
  curl.setOpt('POSTFIELDS', JSON.stringify({ hello: 'world', n: 2 }));
  curl.setOpt('HTTPHEADER', ['Content-Type: application/json']);
  response = await performCurl(curl);
  assert.equal(response.status, 200);
  payload = JSON.parse(response.data);
  assert.equal(payload.method, 'POST');
  assert.equal(payload.body, JSON.stringify({ hello: 'world', n: 2 }));
  assert.match(payload.contentType, /application\/json/);
  curl.close();

  curl = new lib.Curl();
  curl.setOpt('URL', `${baseUrl}/redirect`);
  response = await performCurl(curl);
  assert.equal(response.status, 302);
  curl.setOpt('FOLLOWLOCATION', true);
  response = await performCurl(curl);
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.data).query.from, 'redirect');
  curl.close();

  curl = new lib.Curl();
  curl.setOpt('COOKIEFILE', '');
  curl.setOpt('URL', `${baseUrl}/set-cookie`);
  response = await performCurl(curl);
  assert.equal(response.status, 200);
  curl.setOpt('URL', `${baseUrl}/read-cookie`);
  response = await performCurl(curl);
  assert.ok(JSON.parse(response.data).cookie.includes('sid=test-cookie'));
  curl.close();

  curl = new lib.Curl();
  curl.setOpt('ACCEPT_ENCODING', 'gzip');
  curl.setOpt('URL', `${baseUrl}/gzip`);
  response = await performCurl(curl);
  assert.equal(response.status, 200);
  assert.equal(response.data, 'hello-gzip');
  curl.close();

  curl = new lib.Curl();
  curl.enable(lib.CurlFeature.NoDataParsing);
  curl.setOpt('URL', `${baseUrl}/binary`);
  response = await performCurl(curl);
  assert.ok(Buffer.isBuffer(response.data), 'NoDataParsing must return a Buffer');
  assert.deepEqual([...response.data], [0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);
  curl.close();

  curl = new lib.Curl();
  curl.setOpt('URL', `${baseUrl}/status?code=500`);
  curl.setOpt('FAILONERROR', true);
  await assert.rejects(performCurl(curl), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.errorCode, lib.CurlCode.CURLE_HTTP_RETURNED_ERROR);
    return true;
  });
  curl.close();

  curl = new lib.Curl();
  curl.setOpt('URL', `${httpsUrl}/text`);
  curl.setOpt('SSL_VERIFYPEER', false);
  curl.setOpt('SSL_VERIFYHOST', 0);
  response = await performCurl(curl);
  assert.equal(response.status, 200);
  assert.equal(response.data, 'hello-libcurl');
  curl.close();

  curl = new lib.Curl();
  curl.setOpt('URL', `${h2Url}/h2`);
  curl.setOpt('HTTP_VERSION', lib.CurlHttpVersion.V2_0);
  curl.setOpt('SSL_VERIFYPEER', false);
  curl.setOpt('SSL_VERIFYHOST', 0);
  response = await performCurl(curl);
  assert.equal(response.status, 200);
  payload = JSON.parse(response.data);
  assert.equal(payload.httpVersion, '2.0');
  assert.equal(payload.url, '/h2');
  curl.close();
}

async function runMultiTests(lib, baseUrl) {
  const multi = new lib.Multi();
  const easy = new lib.Easy();
  let body = '';
  easy.setOpt('URL', `${baseUrl}/text`);
  easy.setOpt('WRITEFUNCTION', (buffer, size, nmemb) => {
    body += buffer.toString('utf8', 0, size * nmemb);
    return size * nmemb;
  });
  try {
    const completed = await multi.perform(easy);
    assert.equal(completed, easy);
    assert.equal(body, 'hello-libcurl');
    assert.equal(easy.getInfo(lib.Curl.info.RESPONSE_CODE).data, 200);
  } finally {
    try { multi.removeHandle(easy); } catch {}
    easy.close();
    multi.close();
  }
  const failedMulti = new lib.Multi();
  const failingEasy = new lib.Easy();
  let failed = false;
  failingEasy.setOpt('URL', `${baseUrl}/status?code=500`);
  failingEasy.setOpt('FAILONERROR', true);
  try {
    await failedMulti.perform(failingEasy);
  } catch (error) {
    failed = error instanceof Error;
  } finally {
    try { failedMulti.removeHandle(failingEasy); } catch {}
    failingEasy.close();
    failedMulti.close();
  }
  assert.equal(failed, true, 'Multi.perform must reject failed transfers');
}

async function runCurlyTests(lib, baseUrl) {
  const text = await lib.curly.get(`${baseUrl}/text`);
  assert.equal(text.statusCode, 200);
  assert.equal(text.data, 'hello-libcurl');
  assert.ok(Array.isArray(text.headers));
  assert.equal(getHeader(text.headers[0], 'x-test'), 'ok');

  const posted = await lib.curly.post(`${baseUrl}/echo`, {
    postFields: JSON.stringify({ curly: true }),
    httpHeader: ['Content-Type: application/json'],
  });
  assert.equal(posted.statusCode, 200);
  assert.equal(posted.data.method, 'POST');
  assert.equal(posted.data.body, '{"curly":true}');

  const raw = await lib.curly.get(`${baseUrl}/binary`, { curlyResponseBodyParser: false });
  assert.equal(raw.statusCode, 200);
  assert.ok(Buffer.isBuffer(raw.data));
  assert.deepEqual([...raw.data], [0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);

  const custom = lib.curly.create({ httpHeader: ['x-client: curly-default'] });
  const withDefault = await custom.get(`${baseUrl}/json`);
  assert.equal(withDefault.statusCode, 200);
  assert.equal(withDefault.data.client, 'curly-default');

  const flaky = await lib.curly.get(`${baseUrl}/flaky`);
  assert.equal(flaky.statusCode, 500);
}

async function runMimeTests(lib, baseUrl, tempDir) {
  const uploadFile = join(tempDir, 'upload.txt');
  writeFileSync(uploadFile, 'file-content');
  const curl = new lib.Curl();
  const mime = new lib.CurlMime(curl);
  mime.addPart().setName('username').setData('john_doe');
  mime.addPart().setName('file').setFileData(uploadFile).setType('text/plain');
  curl.setOpt('URL', `${baseUrl}/multipart`);
  curl.setOpt('MIMEPOST', mime);
  const response = await performCurl(curl);
  assert.equal(response.status, 200);
  const payload = JSON.parse(response.data);
  assert.match(payload.contentType, /^multipart\/form-data; boundary=/);
  assert.ok(payload.body.includes('name="username"'));
  assert.ok(payload.body.includes('john_doe'));
  assert.ok(payload.body.includes('name="file"'));
  assert.ok(payload.body.includes('file-content'));
  curl.close();
}

async function runWebSocketTests(lib, wsUrl) {
  const easy = new lib.Easy();
  easy.setOpt('URL', `${wsUrl}/`);
  easy.setOpt('CONNECT_ONLY', 2);
  assert.equal(easy.perform(), lib.CurlCode.CURLE_OK);
  const receive = async (expectedOpcode) => {
    const buffer = Buffer.alloc(4096);
    const deadline = Date.now() + 5000;
    for (;;) {
      const result = easy.wsRecv(buffer);
      if (result.code === lib.CurlCode.CURLE_OK) {
        assert.ok(result.meta, 'missing WebSocket frame metadata');
        assert.notEqual(result.meta.flags & expectedOpcode, 0);
        return Buffer.from(buffer.subarray(0, result.bytesReceived));
      }
      if (result.code !== lib.CurlCode.CURLE_AGAIN) {
        throw new Error(`wsRecv failed with ${result.code}`);
      }
      if (Date.now() > deadline) throw new Error('WebSocket receive timeout');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    const text = Buffer.from('hello-websocket');
    const sentText = easy.wsSend(text, lib.CurlWs.Text);
    assert.equal(sentText.code, lib.CurlCode.CURLE_OK);
    assert.equal(sentText.bytesSent, text.length);
    assert.equal((await receive(lib.CurlWs.Text)).toString('utf8'), 'hello-websocket');

    const binary = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    const sentBinary = easy.wsSend(binary, lib.CurlWs.Binary);
    assert.equal(sentBinary.code, lib.CurlCode.CURLE_OK);
    assert.ok((await receive(lib.CurlWs.Binary)).equals(binary));

    const sentClose = easy.wsSend(Buffer.alloc(0), lib.CurlWs.Close);
    assert.equal(sentClose.code, lib.CurlCode.CURLE_OK);
  } finally {
    easy.close();
  }
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './dist/index.js');

  if (mode === 'overrides') {
    assert.deepEqual(pkg.files, ['dist', 'lib']);
    assert.equal(pkg.scripts, undefined, 'lifecycle scripts must be removed');
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.binary, undefined);
    for (const name of ['@mapbox/node-pre-gyp', 'env-paths', 'node-addon-api', 'node-gyp', 'npmlog', 'rimraf']) {
      assert.equal(pkg.dependencies?.[name], undefined, `build dependency must be removed: ${name}`);
    }
    assert.equal(typeof pkg.dependencies?.tslib, 'string', 'tslib runtime dependency is missing');
    assert.ok(!existsSync(join(root, 'binding.gyp')), 'binding.gyp must not be published');
    for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-arm64-glibc', 'linux-x64-glibc', 'linux-x64-musl', 'openharmony-arm64', 'win32-x64']) {
      const addon = join(root, 'lib', 'binding', platform, 'node_libcurl.node');
      const stat = lstatSync(addon);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${addon} must be a regular file`);
      assert.equal(stat.mode & 0o111, 0, `${addon} must not be executable`);
    }
    const openharmonyAddon = join(root, 'lib', 'binding', 'openharmony-arm64', 'node_libcurl.node');
    assertElfAarch64(openharmonyAddon);
  }

  const lib = requirePackage(upstream);
  for (const name of ['Curl', 'Easy', 'Multi', 'Share', 'CurlMime', 'CurlMimePart', 'curly', 'CurlCode', 'CurlFeature', 'CurlHttpVersion', 'CurlWs', 'CurlShareLock', 'CurlShareOption']) {
    assert.ok(lib[name], `missing export ${name}`);
  }
  assert.equal(lib.CurlCode.CURLE_OK, 0);
  assert.equal(lib.Curl.option.URL, 10002);
  assert.equal(lib.Curl.info.RESPONSE_CODE, 2097154);
  assert.match(lib.Curl.getVersion(), /^libcurl\/\d+\.\d+/);
  assert.ok(lib.Curl.VERSION_NUM > 0);
  const versionInfo = lib.Curl.getVersionInfo();
  assert.equal(typeof versionInfo.version, 'string');
  assert.ok(versionInfo.versionNumber > 0);
  assert.ok(lib.Curl.isVersionGreaterOrEqualThan(7, 86, 0));

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedAddons = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('node_libcurl.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  assert.ok(loadedAddons.length > 0, 'node_libcurl.node was not loaded through require()');
  if (process.platform === 'openharmony') {
    assert.ok(loadedAddons.some((file) => file.endsWith('/lib/binding/openharmony-arm64/node_libcurl.node')));
    const expected = realpathSync(join(root, 'lib', 'binding', 'openharmony-arm64', 'node_libcurl.node')).replaceAll('\\', '/');
    assert.ok(loadedAddons.includes(expected), `OpenHarmony loader did not load the bundled addon: ${loadedAddons.join(', ')}`);
    const shared = process.report.getReport().sharedObjects.map((file) => realpathSync(file).replaceAll('\\', '/'));
    assert.ok(shared.includes(expected), `bundled OpenHarmony addon was not mapped: ${shared.join(', ')}`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'node-libcurl-port-'));
  const server = startServer(tempDir);
  try {
    const { httpPort, httpsPort, h2Port, wsPort } = await server.ports;
    const baseUrl = `http://127.0.0.1:${httpPort}`;
    const httpsUrl = `https://127.0.0.1:${httpsPort}`;
    const h2Url = `https://127.0.0.1:${h2Port}`;
    const wsUrl = `ws://127.0.0.1:${wsPort}`;
    await runEasyTests(lib, baseUrl);
    runShareTests(lib);
    await runCurlTests(lib, baseUrl, httpsUrl, h2Url);
    await runMultiTests(lib, baseUrl);
    await runCurlyTests(lib, baseUrl);
    await runMimeTests(lib, baseUrl, tempDir);
    await runWebSocketTests(lib, wsUrl);
  } finally {
    await stopServer(server.child);
    rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      easyApi: true,
      shareApi: true,
      curlApi: true,
      multiApi: true,
      curlyApi: true,
      mimeApi: true,
      tls: true,
      http2: true,
      gzip: true,
      websocket: true,
      errors: true,
    },
    assets: [],
  };
}
