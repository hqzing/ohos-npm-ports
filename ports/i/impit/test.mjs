import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';

const upstream = 'impit';
const portPackage = '@ohos-npm-ports/impit';
const nativeBinary = 'impit-node.openharmony-arm64.node';

const tlsKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg+K+7n6KAqUYj/vuM
41PEwr7wWWvrQfuwKpWNpbNHNzWhRANCAARSnnJapbfdADHll36rgkUdP6LNGAI+
OgGfdcB2codL4cvXp++HAWrkhS20YHjocQvHkGw4OyeG2TQiZKzQB19B
-----END PRIVATE KEY-----
`;

const tlsCert = `-----BEGIN CERTIFICATE-----
MIIBdzCCAR6gAwIBAgIUZ6bK40mnI2oxQGWTkKfCpWm2s1QwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyMTE4MTYzN1oXDTQ2MTIxNjE4
MTYzN1owFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAEUp5yWqW33QAx5Zd+q4JFHT+izRgCPjoBn3XAdnKHS+HL16fvhwFq5IUt
tGB46HELx5BsODsnhtk0ImSs0AdfQaNOMEwwHQYDVR0OBBYEFJ2bB13Y/Kio1oU1
Tn/oEvrz+U8EMA8GA1UdEwEB/wQFMAMBAf8wGgYDVR0RBBMwEYIJbG9jYWxob3N0
hwR/AAABMAoGCCqGSM49BAMCA0cAMEQCIGm95Z/pKyrJIFBE56l4f4JsnmZO3jJI
noByn6IIGxg9AiAR/hT+FxGrrz0+UB5jUvP7IizQQOO4kWYKT4atkr2sHA==
-----END CERTIFICATE-----
`;

const win1250Text = Buffer.from([0x50, 0xf8, 0xed, 0x6c, 0x69, 0x9a]);
const binaryBody = Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe]);

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be an ELF file');
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

function createCookieJar() {
  const cookies = new Map();
  return {
    cookies,
    async setCookie(cookie) {
      const pair = cookie.split(';')[0];
      const separator = pair.indexOf('=');
      if (separator > 0) cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
    },
    async getCookieString() {
      return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    },
  };
}

function createHandler(state) {
  return (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/get') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ method: req.method, headers: req.headers, path: url.pathname }));
      } else if (url.pathname === '/echo') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          method: req.method,
          headers: req.headers,
          bodyBase64: body.toString('base64'),
          bodyUtf8: body.toString('utf8'),
        }));
      } else if (url.pathname === '/version') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ httpVersion: req.httpVersion }));
      } else if (url.pathname === '/gzip') {
        res.setHeader('content-type', 'text/plain');
        res.setHeader('content-encoding', 'gzip');
        res.end(gzipSync('compressed with gzip'));
      } else if (url.pathname === '/brotli') {
        res.setHeader('content-type', 'text/plain');
        res.setHeader('content-encoding', 'br');
        res.end(brotliCompressSync('compressed with brotli'));
      } else if (url.pathname === '/deflate') {
        res.setHeader('content-type', 'text/plain');
        res.setHeader('content-encoding', 'deflate');
        res.end(deflateSync('compressed with deflate'));
      } else if (url.pathname === '/bytes') {
        res.setHeader('content-type', 'application/octet-stream');
        res.end(binaryBody);
      } else if (url.pathname === '/charset') {
        res.setHeader('content-type', 'text/plain; charset=windows-1250');
        res.end(win1250Text);
      } else if (url.pathname === '/stream') {
        res.setHeader('content-type', 'text/plain');
        res.write('chunk-one');
        setTimeout(() => res.end('chunk-two'), 20);
      } else if (url.pathname === '/delay') {
        const timer = setTimeout(() => res.end('late'), 500);
        timer.unref?.();
      } else if (url.pathname === '/no-content') {
        res.writeHead(204);
        res.end();
      } else if (url.pathname === '/set-cookie') {
        res.setHeader('set-cookie', 'sid=xyz; Path=/');
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
      } else if (url.pathname === '/cookies') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ cookie: req.headers.cookie ?? '' }));
      } else if (url.pathname === '/redirect-start') {
        res.writeHead(302, { location: '/redirect-middle', 'set-cookie': 'hop1=1; Path=/' });
        res.end('redirect one');
      } else if (url.pathname === '/redirect-middle') {
        res.writeHead(302, { location: '/final', 'set-cookie': 'hop2=2; Path=/' });
        res.end('redirect two');
      } else if (url.pathname === '/final') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ cookie: req.headers.cookie ?? '', authorization: req.headers.authorization ?? '' }));
      } else if (url.pathname === '/loop') {
        res.writeHead(302, { location: '/loop' });
        res.end();
      } else if (url.pathname === '/same-start') {
        res.writeHead(302, { location: '/same-target' });
        res.end();
      } else if (url.pathname === '/same-target') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          authorization: req.headers.authorization ?? null,
          cookie: req.headers.cookie ?? null,
          keep: req.headers['x-keep'] ?? null,
        }));
      } else if (url.pathname === '/cross-start') {
        res.writeHead(302, { location: `${state.crossDestination}/cross-target` });
        res.end();
      } else if (url.pathname === '/cross-target') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          authorization: req.headers.authorization ?? null,
          cookie: req.headers.cookie ?? null,
          keep: req.headers['x-keep'] ?? null,
        }));
      } else {
        res.writeHead(404);
        res.end('missing');
      }
    });
  };
}

function startServer(server) {
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve({
        port: server.address().port,
        async close() {
          await new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
            for (const socket of sockets) socket.destroy();
          });
        },
      });
    });
  });
}

async function readResponseBody(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const packageRoot = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.wrapper.js');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.repository?.directory, 'ports/i/impit', 'repository directory must identify this port');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 8, 'upstream desktop optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith(`${upstream}-`), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'OpenHarmony binding is missing from the installed package');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const api = requirePackage(upstream);
  const esmModule = await importPackage(upstream);
  const esmApi = esmModule.default ?? esmModule;
  for (const name of ['Impit', 'ImpitResponse', 'Browser', 'HttpMethod', 'ImpitError', 'InvalidURL']) {
    assert.ok(name in api, `missing CommonJS export ${name}`);
    assert.ok(name in esmApi, `missing ESM export ${name}`);
  }
  assert.equal(typeof api.Impit, 'function');
  assert.equal(typeof api.ImpitResponse, 'function');
  assert.equal(typeof api.InvalidURL, 'function');
  assert.equal(api.Browser.Chrome, 'chrome');
  assert.equal(api.Browser.Firefox, 'firefox');
  assert.equal(api.HttpMethod.Get, 'GET');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedBindings.length > 0, 'native binding was not loaded through require');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(
      loadedBindings.includes(join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const state = { crossDestination: '' };
  const handler = createHandler(state);
  const server = await startServer(http.createServer(handler));
  const secondServer = await startServer(http.createServer(handler));
  const proxyServer = await startServer(http.createServer((req, res) => {
    res.setHeader('x-proxy', 'yes');
    res.end(`proxied:${req.url}`);
  }));
  const httpsServer = await startServer(https.createServer({ key: tlsKey, cert: tlsCert }, handler));
  const h2Server = await startServer(http2.createSecureServer({ key: tlsKey, cert: tlsCert, allowHTTP1: true }, handler));
  const base = `http://127.0.0.1:${server.port}`;
  const secondBase = `http://127.0.0.1:${secondServer.port}`;
  state.crossDestination = secondBase;

  try {
    const impit = new api.Impit();

    const getResponse = await impit.fetch(`${base}/get`, { headers: { 'X-Test': 'yes' } });
    assert.equal(getResponse.status, 200);
    assert.equal(getResponse.ok, true);
    assert.equal(getResponse.statusText, 'OK');
    assert.equal(getResponse.headers.get('content-type'), 'application/json');
    const getJson = await getResponse.json();
    assert.equal(getJson.method, 'GET');
    assert.equal(getJson.headers['x-test'], 'yes');

    const postResponse = await impit.fetch(`${base}/echo`, { method: 'POST', body: 'hello body' });
    const postJson = await postResponse.json();
    assert.equal(postJson.bodyUtf8, 'hello body');
    assert.equal(postJson.headers['content-type'], 'text/plain;charset=UTF-8');

    const formResponse = await impit.fetch(`${base}/echo`, {
      method: 'POST',
      body: new URLSearchParams({ a: '1', b: 'two' }),
    });
    const formJson = await formResponse.json();
    assert.equal(formJson.bodyUtf8, 'a=1&b=two');
    assert.equal(formJson.headers['content-type'], 'application/x-www-form-urlencoded;charset=UTF-8');

    const blobResponse = await impit.fetch(`${base}/echo`, {
      method: 'POST',
      body: new Blob(['blob-data'], { type: 'text/plain' }),
    });
    const blobJson = await blobResponse.json();
    assert.equal(blobJson.bodyUtf8, 'blob-data');
    assert.equal(blobJson.headers['content-type'], 'text/plain');

    const typedResponse = await impit.fetch(`${base}/echo`, {
      method: 'POST',
      body: new Uint8Array([0, 1, 2, 255]),
    });
    const typedJson = await typedResponse.json();
    assert.deepEqual(Buffer.from(typedJson.bodyBase64, 'base64'), Buffer.from([0, 1, 2, 255]));

    const formData = new FormData();
    formData.append('field', 'value');
    formData.append('upload', new Blob(['file-content'], { type: 'text/plain' }), 'f.txt');
    const multipartResponse = await impit.fetch(`${base}/echo`, { method: 'POST', body: formData });
    const multipartJson = await multipartResponse.json();
    assert.match(multipartJson.headers['content-type'], /^multipart\/form-data; boundary=/);
    assert.match(multipartJson.bodyUtf8, /name="field"/);
    assert.match(multipartJson.bodyUtf8, /value/);
    assert.match(multipartJson.bodyUtf8, /filename="f\.txt"/);
    assert.match(multipartJson.bodyUtf8, /file-content/);

    const streamedResponse = await impit.fetch(`${base}/echo`, {
      method: 'POST',
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('streamed-'));
          controller.enqueue(new TextEncoder().encode('body'));
          controller.close();
        },
      }),
    });
    assert.equal((await streamedResponse.json()).bodyUtf8, 'streamed-body');

    assert.equal(await (await impit.fetch(`${base}/gzip`)).text(), 'compressed with gzip');
    assert.equal(await (await impit.fetch(`${base}/brotli`)).text(), 'compressed with brotli');
    assert.equal(await (await impit.fetch(`${base}/deflate`)).text(), 'compressed with deflate');

    const bytesResponse = await impit.fetch(`${base}/bytes`);
    assert.deepEqual([...await bytesResponse.bytes()], [...binaryBody]);
    const arrayBufferResponse = await impit.fetch(`${base}/bytes`);
    assert.deepEqual([...new Uint8Array(await arrayBufferResponse.arrayBuffer())], [...binaryBody]);

    assert.equal(await (await impit.fetch(`${base}/charset`)).text(), 'Příliš');
    assert.equal(await readResponseBody(await impit.fetch(`${base}/stream`)), 'chunk-onechunk-two');
    assert.equal(await (await impit.fetch(`${base}/no-content`)).text(), '');

    const cloneSource = await impit.fetch(`${base}/get`);
    const clone = cloneSource.clone();
    assert.equal(clone.status, 200);
    assert.equal(clone.url, `${base}/get`);
    assert.equal((await cloneSource.json()).method, 'GET');
    assert.equal((await clone.text()).length > 0, true);

    const jar = createCookieJar();
    const cookieClient = new api.Impit({ cookieJar: jar });
    await cookieClient.fetch(`${base}/set-cookie`);
    assert.equal(jar.cookies.get('sid'), 'xyz');
    const cookiesJson = await (await cookieClient.fetch(`${base}/cookies`)).json();
    assert.equal(cookiesJson.cookie, 'sid=xyz');
    const overriddenCookies = await (await new api.Impit({ cookieJar: jar }).fetch(`${base}/cookies`, {
      headers: { Cookie: 'override=1' },
    })).json();
    assert.equal(overriddenCookies.cookie, 'override=1');

    const redirectJar = createCookieJar();
    const redirected = await new api.Impit({ cookieJar: redirectJar }).fetch(`${base}/redirect-start`);
    assert.equal(redirected.url, `${base}/final`);
    const redirectJson = await redirected.json();
    assert.match(redirectJson.cookie, /hop1=1/);
    assert.match(redirectJson.cookie, /hop2=2/);

    const manualResponse = await new api.Impit({ followRedirects: false }).fetch(`${base}/redirect-start`);
    assert.equal(manualResponse.status, 302);
    assert.equal(manualResponse.headers.get('location'), '/redirect-middle');
    const requestManual = await impit.fetch(`${base}/redirect-start`, { redirect: 'manual' });
    assert.equal(requestManual.status, 302);
    await assert.rejects(
      () => impit.fetch(`${base}/redirect-start`, { redirect: 'error' }),
      /redirect mode is set to 'error'/,
    );
    await assert.rejects(
      () => new api.Impit({ maxRedirects: 2 }).fetch(`${base}/loop`),
      /Maximum redirect limit \(2\) exceeded/,
    );

    const sameOrigin = new api.Impit({
      headers: { Authorization: 'Bearer secret', Cookie: 'secret=1', 'X-Keep': 'same' },
    });
    const sameJson = await (await sameOrigin.fetch(`${base}/same-start`)).json();
    assert.equal(sameJson.authorization, 'Bearer secret');
    assert.equal(sameJson.cookie, 'secret=1');
    assert.equal(sameJson.keep, 'same');
    const crossJson = await (await new api.Impit({
      headers: { Authorization: 'Bearer secret', Cookie: 'secret=1', 'X-Keep': 'cross' },
    }).fetch(`${base}/cross-start`)).json();
    assert.equal(crossJson.authorization, null);
    assert.equal(crossJson.cookie, null);
    assert.equal(crossJson.keep, 'cross');

    const browserHeaders = await (await new api.Impit({
      browser: 'chrome',
      headers: { 'X-Client': 'client', 'User-Agent': 'client-ua' },
    }).fetch(`${base}/get`, { headers: [['X-Request', 'request'], ['user-agent', 'request-ua']] })).json();
    assert.equal(browserHeaders.headers['x-client'], 'client');
    assert.equal(browserHeaders.headers['x-request'], 'request');
    assert.equal(browserHeaders.headers['user-agent'], 'request-ua');
    const chromeJson = await (await new api.Impit({ browser: 'chrome' }).fetch(`${base}/get`)).json();
    const firefoxJson = await (await new api.Impit({ browser: 'firefox' }).fetch(`${base}/get`)).json();
    assert.match(chromeJson.headers['user-agent'], /Chrome/);
    assert.match(firefoxJson.headers['user-agent'], /Firefox/);

    await assert.rejects(
      () => impit.fetch('not-a-valid-url'),
      (error) => {
        assert.ok(error instanceof api.InvalidURL);
        assert.equal(error.name, 'InvalidURL');
        return true;
      },
    );
    const closedServer = await startServer(http.createServer(handler));
    const closedPort = closedServer.port;
    await closedServer.close();
    await assert.rejects(
      () => new api.Impit({ timeout: 2000 }).fetch(`http://127.0.0.1:${closedPort}/get`),
      (error) => {
        assert.ok(error instanceof api.ImpitError);
        return true;
      },
    );
    await assert.rejects(
      () => new api.Impit({ timeout: 50 }).fetch(`${base}/delay`),
      (error) => {
        assert.ok(error instanceof api.TimeoutError);
        assert.ok(error instanceof api.ImpitError);
        return true;
      },
    );
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      () => impit.fetch(`${base}/get`, { signal: aborted.signal }),
      (error) => error.name === 'AbortError',
    );

    const proxied = await new api.Impit({ proxyUrl: `http://127.0.0.1:${proxyServer.port}` })
      .fetch('http://example.invalid/through-proxy');
    assert.equal(proxied.headers.get('x-proxy'), 'yes');
    assert.equal(await proxied.text(), 'proxied:http://example.invalid/through-proxy');

    const httpsBase = `https://127.0.0.1:${httpsServer.port}`;
    await assert.rejects(
      () => impit.fetch(`${httpsBase}/get`),
      (error) => {
        assert.ok(error instanceof api.ImpitError);
        return true;
      },
    );
    const insecure = new api.Impit({ ignoreTlsErrors: true });
    const httpsJson = await (await insecure.fetch(`${httpsBase}/get`)).json();
    assert.equal(httpsJson.path, '/get');
    const h2Base = `https://127.0.0.1:${h2Server.port}`;
    const h2Json = await (await new api.Impit({ browser: 'firefox', ignoreTlsErrors: true })
      .fetch(`${h2Base}/version`)).json();
    assert.equal(h2Json.httpVersion, '2.0');
    assert.equal(typeof new api.Impit({ http3: true }).fetch, 'function');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        exports: true,
        http: {
          get: true,
          postString: true,
          urlEncoded: true,
          blob: true,
          typedArray: true,
          multipart: true,
          streamedRequest: true,
        },
        compression: { gzip: true, brotli: true, deflate: true },
        response: {
          bytes: true,
          arrayBuffer: true,
          charset: true,
          stream: true,
          noContent: true,
          clone: true,
        },
        cookies: { jar: true, override: true, redirects: true },
        redirects: { manual: true, error: true, max: true, credentials: true },
        browserHeaders: true,
        errors: { invalidUrl: true, connect: true, timeout: true, abort: true },
        proxy: true,
        tls: { rejectSelfSigned: true, ignoreErrors: true, http2: true },
        http3Constructed: true,
      },
      assets: [],
    };
  } finally {
    await Promise.all([
      server.close(),
      secondServer.close(),
      proxyServer.close(),
      httpsServer.close(),
      h2Server.close(),
    ]);
  }
}
