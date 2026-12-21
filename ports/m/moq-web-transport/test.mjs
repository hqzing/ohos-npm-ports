import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = '@moq/web-transport';
const portPackage = '@ohos-npm-ports/moq-web-transport';
const nativeBinary = 'web-transport.openharmony-arm64.node';

const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIBeDCCAR6gAwIBAgIUA4ipYJKu7g297epKoyjbAFoHLtkwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyMTEzMzI1OVoXDTM2MTIxODEz
MzI1OVowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAEfCrgIrpvGSgdvNPOxVnplK1+Z6fH0qmmFF2MUTHd37eJQDvBvpeueQCY
qkBphWbTXR+48f7ZvvuIb5wIjl1wgaNOMEwwHQYDVR0OBBYEFJX7ejSsPzoUeJwe
IvOMf5guq7RIMA8GA1UdEwEB/wQFMAMBAf8wGgYDVR0RBBMwEYIJbG9jYWxob3N0
hwR/AAABMAoGCCqGSM49BAMCA0gAMEUCIQC961QmTvExsfhld5BShakalgeiHEmC
wEb5idpnF+5AKgIgYCMQVbSaOLwqGCSQDLHn0wfw6WHumhYimxZQ7g4C3IA=
-----END CERTIFICATE-----`;
const KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgMdIwS2fn3Dtzu/h7
2C+UvwkGPizCn/nukqfFx3fw1aChRANCAAR8KuAium8ZKB28087FWemUrX5np8fS
qaYUXYxRMd3ft4lAO8G+l655AJiqQGmFZtNdH7jx/tm++4hvnAiOXXCB
-----END PRIVATE KEY-----`;

const timeout = (promise, ms, label) => {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms);
      timer.unref?.();
    }),
  ]);
};

async function rejection(promise, label) {
  try {
    await timeout(promise, 10000, label);
  } catch (error) {
    assert.ok(
      error instanceof WebTransportError,
      `${label}: expected WebTransportError, got ${error?.name}: ${error?.message}`,
    );
    assert.ok(error instanceof DOMException);
    assert.equal(error.name, 'WebTransportError');
    return error;
  }
  throw new Error(`${label}: expected rejection`);
}

const rejectionOf = (promise, label) => promise.then(
  () => {
    throw new Error(`${label}: expected rejection`);
  },
  (error) => error,
);

async function freePort() {
  const socket = createSocket('udp4');
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function readAll(readable) {
  const reader = readable.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await timeout(reader.read(), 10000, 'readAll');
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

async function readChunk(readable) {
  const reader = readable.getReader();
  const { done, value } = await timeout(reader.read(), 10000, 'readChunk');
  assert.equal(done, false);
  return { reader, value: Buffer.from(value) };
}

let WebTransportError;

export default async function test({ projectDir, mode, version, revision, importPackage }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'], mode === 'overrides' ? './dist/index.js' : './src/index.ts');
  assert.equal(pkg.types, './src/index.ts');
  const optional = pkg.optionalDependencies ?? {};
  for (const platform of ['darwin-x64', 'darwin-arm64', 'win32-x64-msvc', 'linux-x64-gnu', 'linux-arm64-gnu']) {
    const name = `@moq/web-transport-${platform}`;
    assert.equal(optional[name], version, `optionalDependencies[${name}] must keep the upstream version`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes('dist'), 'published files must include the compiled JavaScript');
    assert.ok(pkg.files.includes(nativeBinary), `published files must include ${nativeBinary}`);
    for (const file of ['index.js', 'session.js', 'server.js', 'request.js', 'datagrams.js', 'error.js']) {
      const compiled = readFileSync(join(packageDir, 'dist', file), 'utf8');
      assert.ok(compiled.length > 0, `compiled module dist/${file} is empty`);
      assert.ok(!/\bfrom\s+["']\.{1,2}\/[^"']+\.ts["']/.test(compiled), `dist/${file} must not import TypeScript sources`);
    }
    const nativePath = join(packageDir, nativeBinary);
    const stat = lstatSync(nativePath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const contents = readFileSync(nativePath);
    const header = contents.subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
    assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
    assert.ok(contents.includes(Buffer.from('.note.ohos.ident')), 'binding must carry the OpenHarmony ELF note');
  }

  if (mode === 'baseline') {
    const { registerHooks, stripTypeScriptTypes } = await import('node:module');
    if (typeof registerHooks === 'function' && typeof stripTypeScriptTypes === 'function') {
      registerHooks({
        load(url, context, nextLoad) {
          if (url.endsWith('.ts') && url.includes('/node_modules/')) {
            const source = readFileSync(fileURLToPath(url), 'utf8');
            return {
              format: 'module',
              source: stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: url }),
              shortCircuit: true,
            };
          }
          return nextLoad(url, context);
        },
      });
    }
  }
  const api = await importPackage(upstream);
  const Session = api.default;
  WebTransportError = api.WebTransportError;
  const { install, Server, Request } = api;
  assert.equal(typeof Session, 'function');
  assert.equal(typeof install, 'function');
  assert.equal(typeof Server, 'function');
  assert.equal(typeof Request, 'function');
  assert.equal(typeof WebTransportError, 'function');

  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.some((file) => /\/web-transport\.[^/]+\.node$/.test(file)),
    `WebTransport native binding was not loaded: ${sharedObjects.join(', ')}`,
  );
  if (mode === 'overrides' && process.platform === 'openharmony' && process.arch === 'arm64') {
    const nativePath = join(packageDir, nativeBinary);
    const resolvedNative = realpathSync(nativePath).replaceAll('\\', '/');
    assert.ok(
      sharedObjects.some((file) => {
        try {
          return realpathSync(file).replaceAll('\\', '/') === resolvedNative;
        } catch {
          return false;
        }
      }),
      `loader did not select the packaged OpenHarmony binding: ${sharedObjects.join(', ')}`,
    );
  }

  const savedGlobals = {
    WebTransport: Object.getOwnPropertyDescriptor(globalThis, 'WebTransport'),
    WebTransportError: Object.getOwnPropertyDescriptor(globalThis, 'WebTransportError'),
  };
  let polyfillInstalled = false;
  try {
    delete globalThis.WebTransport;
    delete globalThis.WebTransportError;
    polyfillInstalled = install();
    assert.equal(polyfillInstalled, true);
    assert.equal(globalThis.WebTransport, Session);
    assert.equal(globalThis.WebTransportError, WebTransportError);
    assert.equal(install(), false);
  } finally {
    for (const [name, descriptor] of Object.entries(savedGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }

  const code = (streamErrorCode) => new WebTransportError('', { streamErrorCode }).streamErrorCode;
  assert.equal(code(-1), 0);
  assert.equal(code(2 ** 32), 0xffffffff);
  assert.equal(code(2.5), 2);
  assert.equal(code(3.5), 4);
  assert.equal(code(Number.NaN), 0);
  const defaultError = new WebTransportError('default');
  assert.equal(defaultError.source, 'stream');
  assert.equal(defaultError.streamErrorCode, null);
  const sessionError = new WebTransportError('session', { source: 'session', streamErrorCode: 3 });
  assert.equal(sessionError.source, 'session');
  assert.equal(sessionError.streamErrorCode, 3);

  const port = await freePort();
  const origin = `https://127.0.0.1:${port}`;
  const server = Server.bind(`127.0.0.1:${port}`, Buffer.from(CERT_PEM), Buffer.from(KEY_PEM));

  async function connect(path, options = {}) {
    const client = new Session(`${origin}${path}`, { serverCertificateDisableVerify: true, ...options });
    const request = await timeout(server.accept(), 10000, 'server.accept');
    assert.ok(request);
    assert.ok(request instanceof Request);
    assert.equal(await timeout(request.url, 10000, 'request.url'), `${origin}${path}`);
    const peer = await timeout(request.ok(), 10000, 'request.ok');
    await timeout(client.ready, 10000, 'client.ready');
    return { client, peer };
  }

  let results = {};
  try {
    {
      const requestPromise = server.accept();
      const client = new Session(`${origin}/reject`, { serverCertificateDisableVerify: true });
      const request = await timeout(requestPromise, 10000, 'reject accept');
      assert.ok(request instanceof Request);
      await timeout(request.reject(404), 10000, 'request.reject');
      await assert.rejects(
        timeout(client.ready, 10000, 'ready after reject'),
        (error) => error instanceof Error,
      );
      const closeInfo = await timeout(client.closed, 10000, 'closed after reject');
      assert.equal(closeInfo.closeCode, 0);
      assert.ok(closeInfo.reason.length > 0);
      results.rejection = true;
    }

    {
      const { client, peer } = await connect('/echo', { protocols: ['moqt-16'] });
      assert.equal(client.protocol, '');
      assert.equal(client.congestionControl, 'default');
      assert.ok(client.datagrams.maxDatagramSize > 0);
      assert.ok(peer.datagrams.maxDatagramSize > 0);

      const clientDatagramWriter = client.datagrams.writable.getWriter();
      await timeout(clientDatagramWriter.write(new Uint8Array([1, 2, 3])), 10000, 'client datagram write');
      const { value: peerDatagram } = await readChunk(peer.datagrams.readable);
      assert.deepEqual(peerDatagram, Buffer.from([1, 2, 3]));
      const peerDatagramWriter = peer.datagrams.writable.getWriter();
      await timeout(peerDatagramWriter.write(new Uint8Array([4, 5])), 10000, 'peer datagram write');
      const { value: clientDatagram } = await readChunk(client.datagrams.readable);
      assert.deepEqual(clientDatagram, Buffer.from([4, 5]));

      const uni = await timeout(client.createUnidirectionalStream(), 10000, 'createUni');
      const uniWriter = uni.getWriter();
      await timeout(uniWriter.write(new TextEncoder().encode('uni-from-client')), 10000, 'uni write');
      await timeout(uniWriter.close(), 10000, 'uni close');
      const peerUni = (
        await timeout(peer.incomingUnidirectionalStreams.getReader().read(), 10000, 'peer uni read')
      ).value;
      assert.ok(peerUni);
      assert.equal((await readAll(peerUni)).toString(), 'uni-from-client');

      const peerUniSend = await timeout(peer.createUnidirectionalStream(), 10000, 'peer createUni');
      const peerUniWriter = peerUniSend.getWriter();
      await timeout(peerUniWriter.write(new TextEncoder().encode('uni-from-peer')), 10000, 'peer uni write');
      await timeout(peerUniWriter.close(), 10000, 'peer uni close');
      const clientUni = (
        await timeout(client.incomingUnidirectionalStreams.getReader().read(), 10000, 'client uni read')
      ).value;
      assert.ok(clientUni);
      assert.equal((await readAll(clientUni)).toString(), 'uni-from-peer');

      const bi = await timeout(client.createBidirectionalStream(), 10000, 'createBi');
      const biWriter = bi.writable.getWriter();
      await timeout(biWriter.write(new TextEncoder().encode('bi-from-client')), 10000, 'bi write');
      await timeout(biWriter.close(), 10000, 'bi close');
      const peerBi = (
        await timeout(peer.incomingBidirectionalStreams.getReader().read(), 10000, 'peer bi read')
      ).value;
      assert.ok(peerBi);
      assert.equal((await readAll(peerBi.readable)).toString(), 'bi-from-client');
      const peerBiWriter = peerBi.writable.getWriter();
      await timeout(peerBiWriter.write(new TextEncoder().encode('bi-from-peer')), 10000, 'peer bi write');
      await timeout(peerBiWriter.close(), 10000, 'peer bi close');
      assert.equal((await readAll(bi.readable)).toString(), 'bi-from-peer');

      const peerBi2 = await timeout(peer.createBidirectionalStream(), 10000, 'peer createBi');
      const peerBi2Writer = peerBi2.writable.getWriter();
      await timeout(peerBi2Writer.write(new TextEncoder().encode('reverse')), 10000, 'peer reverse write');
      await timeout(peerBi2Writer.close(), 10000, 'peer reverse close');
      const clientBi2 = (
        await timeout(client.incomingBidirectionalStreams.getReader().read(), 10000, 'client bi read')
      ).value;
      assert.ok(clientBi2);
      assert.equal((await readAll(clientBi2.readable)).toString(), 'reverse');

      peer.close({ closeCode: 0, reason: '' });
      await timeout(client.closed, 10000, 'client closed after peer close');
      results.datagrams = true;
      results.streams = true;
    }

    {
      const { client, peer } = await connect('/reset');
      const writer = (await timeout(peer.createUnidirectionalStream(), 10000, 'reset uni')).getWriter();
      await timeout(writer.write(new Uint8Array([1])), 10000, 'reset write');
      const readable = (
        await timeout(client.incomingUnidirectionalStreams.getReader().read(), 10000, 'reset incoming')
      ).value;
      const reader = readable.getReader();
      const readerClosed = rejectionOf(reader.closed, 'reset reader.closed');
      assert.deepEqual(
        Buffer.from((await timeout(reader.read(), 10000, 'reset initial read')).value),
        Buffer.from([1]),
      );
      await timeout(writer.abort(new WebTransportError('cancel', { streamErrorCode: 7 })), 10000, 'reset abort');
      const err = await rejection(reader.read(), 'reset read');
      assert.equal(err.source, 'stream');
      assert.equal(err.streamErrorCode, 7);
      const closedErr = await timeout(readerClosed, 10000, 'reset reader.closed');
      assert.ok(closedErr instanceof WebTransportError);
      assert.equal(closedErr.streamErrorCode, 7);
      client.close();
      await timeout(client.closed, 10000, 'reset client closed');
      results.resetError = true;
    }

    {
      const { client, peer } = await connect('/session-close');
      const stream = await timeout(client.createBidirectionalStream(), 10000, 'close createBi');
      const reader = stream.readable.getReader();
      const writer = stream.writable.getWriter();
      const writerClosed = rejectionOf(writer.closed, 'close writer.closed');
      await timeout(writer.write(new Uint8Array([1])), 10000, 'close write');
      const peerBi = (
        await timeout(peer.incomingBidirectionalStreams.getReader().read(), 10000, 'close peer bi')
      ).value;
      const peerReader = peerBi.readable.getReader();
      assert.deepEqual(
        Buffer.from((await timeout(peerReader.read(), 10000, 'close read')).value),
        Buffer.from([1]),
      );
      peer.close({ closeCode: 1, reason: 'bye' });
      const closeInfo = await timeout(client.closed, 10000, 'session closed info');
      assert.equal(closeInfo.closeCode, 1);
      assert.equal(closeInfo.reason, 'bye');
      const errors = [
        await rejection(reader.read(), 'close reader.read'),
        await timeout(writerClosed, 10000, 'close writer.closed'),
        await rejection(client.createUnidirectionalStream(), 'close createUni'),
      ];
      for (const err of errors) {
        assert.ok(err instanceof WebTransportError, `expected WebTransportError, got ${err}`);
        assert.equal(err.source, 'session');
        assert.equal(err.streamErrorCode, null);
      }
      results.sessionClose = true;
    }
  } finally {
    server.close();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: true,
      polyfill: polyfillInstalled,
      errorClamp: true,
      requestRejection: results.rejection === true,
      datagrams: results.datagrams === true,
      streams: results.streams === true,
      resetError: results.resetError === true,
      sessionClose: results.sessionClose === true,
      nativeLoading: true,
      openharmonyBinding:
        mode === 'overrides' && process.platform === 'openharmony' && process.arch === 'arm64',
    },
    assets: [],
  };
}
