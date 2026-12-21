import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { CA_PEM, CERT_PEM, KEY_PEM } from './test-fixtures.mjs';

const upstream = '@passcod/faith';
const portPackage = '@ohos-npm-ports/passcod-faith';
const nativeBinary = 'faith.openharmony-arm64.node';

const revocationOff = { onecrl: false, crlite: false, upki: false };

function listen(server) {
  const sockets = new Set();
  const track = (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  };
  server.on('connection', track);
  server.on('secureConnection', track);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      close: () => new Promise((done) => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        server.close(() => done());
        setTimeout(done, 500).unref();
      }),
    }));
  });
}

function createHttpFixture() {
  return createHttpServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/json') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-faith-test': 'ok' });
      res.end(JSON.stringify({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        marker: 'json-response',
      }));
      return;
    }
    if (url.pathname === '/echo' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          body: Buffer.concat(chunks).toString('utf8'),
          contentType: req.headers['content-type'] ?? null,
        }));
      });
      return;
    }
    if (url.pathname === '/redirect') {
      res.writeHead(302, { location: '/json?from=redirect' });
      res.end();
      return;
    }
    if (url.pathname === '/gzip') {
      const compressed = gzipSync(Buffer.from('gzip payload'));
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-encoding': 'gzip',
        'content-length': compressed.length,
      });
      res.end(compressed);
      return;
    }
    if (url.pathname === '/bytes') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(Buffer.from([0, 1, 2, 254, 255]));
      return;
    }
    if (url.pathname === '/stream') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('alpha-');
      setTimeout(() => {
        try {
          if (!res.writableEnded) res.end('omega');
        } catch {
          // The client may have torn down the connection first.
        }
      }, 10);
      return;
    }
    if (url.pathname === '/cookie') {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'set-cookie': ['session=abc123; Path=/; HttpOnly', 'theme=dark; Path=/'],
      });
      res.end('cookie set');
      return;
    }
    if (url.pathname === '/slow') {
      setTimeout(() => {
        try {
          if (!res.destroyed) {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('slow');
          }
        } catch {
          // The client may have aborted or timed out.
        }
      }, 1000);
      return;
    }
    if (url.pathname === '/status/404') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('missing');
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('unknown');
  });
}

function createHttpsFixture() {
  return createHttpsServer({
    key: KEY_PEM,
    cert: CERT_PEM,
    ALPNProtocols: ['http/1.1'],
  }, (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      secure: true,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
    }));
  });
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const entryPath = resolvePackage(upstream);
  const packageRoot = dirname(entryPath);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));

  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'wrapper.js');
  assert.equal(pkg.module, 'wrapper.mjs');
  assert.equal(pkg.types, 'wrapper.d.ts');

  const faith = requirePackage(upstream);
  for (const name of ['Agent', 'Response', 'StreamBody', 'StreamBodySender', 'createStreamBodyPair', 'fetch']) {
    assert.equal(typeof faith[name], 'function', `${name} must be callable`);
  }
  for (const name of ['CacheMode', 'CacheStore', 'Credentials', 'Duplex', 'Http3Congestion', 'Redirect']) {
    assert.ok(faith[name] && typeof faith[name] === 'object', `${name} must be an enum object`);
  }
  assert.equal(typeof faith.ERROR_CODES, 'object');
  for (const code of ['Aborted', 'Closed', 'InvalidUrl', 'ResponseAlreadyDisturbed', 'Timeout']) {
    assert.equal(faith.ERROR_CODES[code], code, `missing error code ${code}`);
  }
  assert.equal(faith.FAITH_VERSION, version);
  assert.match(faith.USER_AGENT, /^Faith\//);
  assert.equal(typeof faith.REQWEST_VERSION, 'string');
  assert.ok(faith.REQWEST_VERSION.length > 0);

  const loaded = (process.report?.getReport?.().sharedObjects ?? [])
    .map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    loaded.some((file) => /\/faith\.[^/]+\.node$/.test(file)),
    `Faith native binding was not loaded from a package: ${loaded.join(', ')}`,
  );

  const esm = await import(pathToFileURL(join(packageRoot, 'wrapper.mjs')).href);
  assert.equal(esm.default, faith);
  assert.equal(esm.FAITH_VERSION, faith.FAITH_VERSION);
  assert.equal(esm.USER_AGENT, faith.USER_AGENT);
  assert.equal(esm.Response, faith.Response);
  assert.equal(typeof esm.Agent, 'function');
  assert.equal(typeof esm.fetch, 'function');

  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length > 0, 'desktop platform packages must remain available');
  for (const [name, range] of Object.entries(optional)) {
    assert.equal(range, version, `${name} must track upstream ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'OpenHarmony binding must be published');
    assert.equal(pkg.scripts, undefined, 'upstream build scripts must not be published');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'OpenHarmony binding is missing from the installed package');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    if (process.platform === 'openharmony') {
      assert.ok(
        loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
        'OpenHarmony loader must select the bundled binding',
      );
      const direct = requirePackage(binaryPath);
      assert.equal(typeof direct.faithFetch, 'function');
      assert.equal(typeof direct.errorCodes, 'function');
      assert.equal(direct.FAITH_VERSION, version);
    }
  }

  const httpFixture = await listen(createHttpFixture());
  const httpsFixture = await listen(createHttpsFixture());
  const temporary = mkdtempSync(join(tmpdir(), 'faith-port-'));
  const base = `http://127.0.0.1:${httpFixture.port}`;
  const secureBase = `https://127.0.0.1:${httpsFixture.port}`;
  const agents = [];

  try {
    const makeAgent = (options = {}) => {
      const agent = new faith.Agent({
        ...options,
        tls: { revocation: revocationOff, ...(options.tls ?? {}) },
      });
      agents.push(agent);
      return agent;
    };

    const agent = makeAgent({
      headers: [{ name: 'x-faith-agent', value: 'port-test' }],
    });

    const getUrl = `${base}/json?name=faith&x=1`;
    const jsonResponse = await faith.fetch(getUrl, {
      agent,
      headers: { 'x-request': 'yes' },
    });
    assert.equal(jsonResponse.status, 200);
    assert.equal(jsonResponse.statusText, 'OK');
    assert.equal(jsonResponse.ok, true);
    assert.equal(jsonResponse.type, 'basic');
    assert.equal(jsonResponse.redirected, false);
    assert.equal(jsonResponse.url, getUrl);
    assert.equal(jsonResponse.headers.get('x-faith-test'), 'ok');
    assert.equal(jsonResponse.headers.get('content-type'), 'application/json');
    const payload = await jsonResponse.json();
    assert.equal(payload.method, 'GET');
    assert.equal(payload.path, '/json');
    assert.deepEqual(payload.query, { name: 'faith', x: '1' });
    assert.equal(payload.headers['x-request'], 'yes');
    assert.equal(payload.headers['x-faith-agent'], 'port-test');
    assert.equal(payload.marker, 'json-response');
    assert.equal(jsonResponse.bodyUsed, true);

    const cloneSource = await faith.fetch(`${base}/json`, { agent });
    const cloneTarget = cloneSource.clone();
    assert.notEqual(cloneSource, cloneTarget);
    const [sourceText, cloneText] = await Promise.all([cloneSource.text(), cloneTarget.text()]);
    assert.equal(sourceText, cloneText);
    assert.equal(cloneSource.bodyUsed, true);
    assert.equal(cloneTarget.bodyUsed, true);
    await assert.rejects(
      () => cloneSource.text(),
      (error) => error.code === faith.ERROR_CODES.ResponseAlreadyDisturbed,
    );

    const postResponse = await faith.fetch(`${base}/echo`, {
      agent,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    });
    assert.deepEqual(await postResponse.json(), {
      body: '{"hello":"world"}',
      contentType: 'application/json',
    });

    const formResponse = await faith.fetch(`${base}/echo`, {
      agent,
      method: 'POST',
      body: new URLSearchParams({ a: '1', b: 'two words' }),
    });
    const formPayload = await formResponse.json();
    assert.equal(formPayload.body, 'a=1&b=two+words');
    assert.match(formPayload.contentType, /^application\/x-www-form-urlencoded/);

    const redirectResponse = await faith.fetch(`${base}/redirect`, { agent });
    assert.equal(redirectResponse.status, 200);
    assert.equal(redirectResponse.redirected, true);
    assert.ok(redirectResponse.url.endsWith('/json?from=redirect'));
    assert.equal((await redirectResponse.json()).query.from, 'redirect');

    const gzipResponse = await faith.fetch(`${base}/gzip`, { agent });
    assert.equal(await gzipResponse.text(), 'gzip payload');

    const bytesResponse = await faith.fetch(`${base}/bytes`, { agent });
    assert.deepEqual(
      [...new Uint8Array(await bytesResponse.arrayBuffer())],
      [0, 1, 2, 254, 255],
    );

    const blobResponse = await faith.fetch(`${base}/bytes`, { agent });
    const blob = await blobResponse.blob();
    assert.equal(blob.size, 5);
    assert.deepEqual(
      [...new Uint8Array(await blob.arrayBuffer())],
      [0, 1, 2, 254, 255],
    );

    const streamResponse = await faith.fetch(`${base}/stream`, { agent });
    const chunks = [];
    for await (const chunk of streamResponse.body) chunks.push(Buffer.from(chunk));
    assert.equal(Buffer.concat(chunks).toString('utf8'), 'alpha-omega');

    const fileResponse = await faith.fetch(`${base}/bytes`, { agent });
    const destination = join(temporary, 'body.bin');
    const written = await fileResponse.toFile(destination);
    assert.equal(written.bytesWritten, 5);
    assert.deepEqual([...readFileSync(destination)], [0, 1, 2, 254, 255]);
    assert.equal(fileResponse.bodyUsed, true);
    await assert.rejects(
      () => fileResponse.bytes(),
      (error) => error.code === faith.ERROR_CODES.ResponseAlreadyDisturbed,
    );

    const notFoundResponse = await faith.fetch(`${base}/status/404`, { agent });
    assert.equal(notFoundResponse.status, 404);
    assert.equal(notFoundResponse.ok, false);
    assert.equal(await notFoundResponse.text(), 'missing');

    const cookieAgent = makeAgent({ cookies: true });
    assert.equal(await (await faith.fetch(`${base}/cookie`, { agent: cookieAgent })).text(), 'cookie set');
    const cookieEcho = await (await faith.fetch(`${base}/json`, { agent: cookieAgent })).json();
    assert.match(cookieEcho.headers.cookie ?? '', /session=abc123/);
    assert.match(cookieEcho.headers.cookie ?? '', /theme=dark/);
    cookieAgent.addCookie(base, 'manual=yes; Path=/');
    const manualEcho = await (await faith.fetch(`${base}/json`, { agent: cookieAgent })).json();
    assert.match(manualEcho.headers.cookie ?? '', /manual=yes/);
    assert.match(cookieAgent.getCookie(`${base}/`) ?? '', /manual=yes/);

    const statsAgent = makeAgent();
    const statsBefore = statsAgent.stats();
    assert.equal(statsBefore.requestsSent, 0);
    assert.equal(statsBefore.responsesReceived, 0);
    assert.equal(statsBefore.bodiesStarted, 0);
    assert.equal(statsBefore.bodiesFinished, 0);
    assert.equal(statsBefore.onecrl, null);
    assert.equal(statsBefore.crlite, null);
    await (await faith.fetch(`${base}/json`, { agent: statsAgent })).text();
    const stats = statsAgent.stats();
    assert.equal(stats.requestsSent, 1);
    assert.equal(stats.responsesReceived, 1);
    assert.equal(stats.bodiesStarted, 1);
    assert.equal(stats.bodiesFinished, 1);
    assert.ok(Array.isArray(statsAgent.connections()));
    statsAgent.close();
    statsAgent.close();
    await assert.rejects(
      () => faith.fetch(`${base}/json`, { agent: statsAgent }),
      (error) => error.code === faith.ERROR_CODES.Closed,
    );

    const abortAgent = makeAgent();
    const controller = new AbortController();
    const aborted = faith.fetch(`${base}/slow`, { agent: abortAgent, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(
      aborted,
      (error) => error.name === 'AbortError' && error.code === faith.ERROR_CODES.Aborted,
    );

    const timeoutAgent = makeAgent();
    await assert.rejects(
      () => faith.fetch(`${base}/slow`, { agent: timeoutAgent, timeout: 50 }),
      (error) => error.name === 'AbortError' && error.code === faith.ERROR_CODES.Timeout,
    );

    await assert.rejects(
      () => faith.fetch('http://example .com', { agent }),
      (error) => error.code === faith.ERROR_CODES.InvalidUrl,
    );

    const secureAgent = makeAgent({
      tls: { extraRoots: [CA_PEM] },
    });
    const secureResponse = await faith.fetch(`${secureBase}/secure?via=tls`, { agent: secureAgent });
    assert.equal(secureResponse.status, 200);
    assert.equal(secureResponse.url, `${secureBase}/secure?via=tls`);
    assert.deepEqual(await secureResponse.json(), {
      secure: true,
      path: '/secure',
      query: { via: 'tls' },
    });
    const peer = secureResponse.peer;
    assert.ok(peer, 'HTTPS response must expose peer information');
    assert.ok(Buffer.isBuffer(peer.certificate), 'HTTPS response must expose the peer certificate');
    assert.ok(peer.certificate.length > 100);
    assert.equal(peer.certificate[0], 0x30);

    await assert.rejects(async () => {
      const strictAgent = makeAgent();
      await faith.fetch(`${secureBase}/secure`, { agent: strictAgent });
    }, (error) => error.name === 'NetworkError' || error.code === 'Config');
  } finally {
    for (const agent of agents) {
      try { agent.close(); } catch { /* Already closed. */ }
    }
    rmSync(temporary, { recursive: true, force: true });
    await Promise.all([httpFixture.close(), httpsFixture.close()]);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeLoaded: true,
      exports: true,
      esm: true,
      httpGet: true,
      defaultHeaders: true,
      queryParams: true,
      clone: true,
      postJson: true,
      formBody: true,
      redirect: true,
      gzip: true,
      bytes: true,
      blob: true,
      stream: true,
      toFile: true,
      notFound: true,
      cookies: true,
      agentStats: true,
      agentClosed: true,
      abort: true,
      timeout: true,
      invalidUrl: true,
      https: true,
      httpsCertificate: true,
      httpsRejectedWithoutRoot: true,
    },
    assets: [],
  };
}
