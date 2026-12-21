import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@currentspace/http3';
const portPackage = '@ohos-npm-ports/currentspace-http3';
const nativeBinary = 'http3.openharmony-arm64.node';

const tlsKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgwuOYUvzBDXuXx0MQ
bwLZVB8qJQHdObFy4P03zfyHQu2hRANCAAQ4nX4fYnoZolOYKxHPa8kIDqUWNEGG
Dp+NvxDfsGZ3RohML7pxLhLLVy2sjgruACH3HG+khUBYNEqBIVdFZSGz
-----END PRIVATE KEY-----
`;

const tlsCert = `-----BEGIN CERTIFICATE-----
MIIBfjCCASSgAwIBAgIUeA2It3iwwVcRHE4GNg5xrG7v9acwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSaHR0cDMgcG9ydCB0ZXN0IENBMB4XDTI2MTIyMTA4NDE0N1oX
DTQ2MTIxNjA4NDE0N1owFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0C
AQYIKoZIzj0DAQcDQgAEOJ1+H2J6GaJTmCsRz2vJCA6lFjRBhg6fjb8Q37Bmd0aI
TC+6cS4Sy1ctrI4K7gAh9xxvpIVAWDRKgSFXRWUhs6NLMEkwFAYDVR0RBA0wC4IJ
bG9jYWxob3N0MAwGA1UdEwEB/wQCMAAwDgYDVR0PAQH/BAQDAgeAMBMGA1UdJQQM
MAoGCCsGAQUFBwMBMAoGCCqGSM49BAMCA0gAMEUCIQDimthQuT3ycot/DOeVbS6o
qpnl0lezdcSfzIwP20KWuQIgTZD6UWsrDCsNM9r3UrOqCwi1dCIFNQbmN81UIeYW
jJE=
-----END CERTIFICATE-----
`;

const tlsCa = `-----BEGIN CERTIFICATE-----
MIIBfjCCASSgAwIBAgIUSx/n24qxIUMblKR4x9U7i8mdNJwwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSaHR0cDMgcG9ydCB0ZXN0IENBMB4XDTI2MTIyMTA4NDE0N1oX
DTQ2MTIxNjA4NDE0N1owHTEbMBkGA1UEAwwSaHR0cDMgcG9ydCB0ZXN0IENBMFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE8s+li45uzYLU4LQeRHnx0tYyVhjbGoJt
WeP5URGRZpa7g0V/DTMQUx9W9pMb773uISN6Np+hLFByp/0LUXL8jqNCMEAwHQYD
VR0OBBYEFObQfC7Su658MLCpV9gVpBIV9dUZMA8GA1UdEwEB/wQFMAMBAf8wDgYD
VR0PAQH/BAQDAgEGMAoGCCqGSM49BAMCA0gAMEUCIDQwpcloX+zFDjCEqXalA+ji
pGBCkVsmZsMlMkodwU0iAiEAnwz6yY4/q22avLXEqBWBg179xnG0eQpKKaqVxzlG
I3Y=
-----END CERTIFICATE-----
`;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function listen(server, port, host) {
  return withTimeout(new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen(port, host);
    } catch (error) {
      server.off('error', onError);
      server.off('listening', onListening);
      reject(error);
    }
  }), 15000, `listen on ${host}:${port}`);
}

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function findPackageRoot(entryPoint) {
  let directory = dirname(entryPoint);
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory);
    assert.notEqual(parent, directory, 'installed package manifest was not found');
    directory = parent;
  }
  return directory;
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
}) {
  const packageRoot = findPackageRoot(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');
  assert.equal(pkg.bin?.http3, 'bin/http3.cjs');

  const optional = pkg.optionalDependencies ?? {};
  assert.equal(Object.keys(optional).length, 6, 'upstream desktop optional platform packages must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith(`${upstream}-`), `unexpected optionalDependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
  }

  const nativeBinaryPath = join(packageRoot, nativeBinary);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal('packageManager' in pkg, false, 'packageManager pin must be removed');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.repository?.directory, 'ports/c/currentspace-http3');
    assert.ok(existsSync(join(packageRoot, 'dist', 'wasm', 'http3_client.wasm')), 'bundled WASM artifact is missing');
    const stat = lstatSync(nativeBinaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(nativeBinaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(16), 3, 'OpenHarmony binding must be a shared object');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const api = requirePackage(upstream);
  const esmModule = await importPackage(upstream);
  const esmApi = esmModule.default ?? esmModule;
  for (const name of [
    'createSecureServer',
    'connect',
    'connectAsync',
    'createQuicServer',
    'connectQuic',
    'connectQuicAsync',
    'createSseStream',
    'createDevTls',
    'Http3Error',
    'constants',
  ]) {
    assert.equal(typeof api[name], name === 'constants' ? 'object' : 'function', `missing export ${name}`);
    assert.equal(typeof esmApi[name], name === 'constants' ? 'object' : 'function', `missing ESM export ${name}`);
  }
  const fetchModule = await importPackage(`${upstream}/fetch`);
  const fetchApi = fetchModule.default ?? fetchModule;
  assert.equal(typeof fetchApi.createFetchHandler, 'function');
  assert.equal(typeof fetchApi.createSseFetchResponse, 'function');
  assert.equal(typeof fetchApi.serveFetch, 'function');
  const sseModule = await importPackage(`${upstream}/sse`);
  const sseApi = sseModule.default ?? sseModule;
  assert.equal(typeof sseApi.createSseStream, 'function');

  const cliPath = join(packageRoot, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.http3);
  const cli = run(process.execPath, [cliPath, '--help'], { cwd: projectDir, capture: true });
  assert.match(cli.stdout, /Usage: http3 dev-cert/);

  const runtimeOptions = process.platform === 'openharmony'
    ? { runtimeMode: 'portable', fallbackPolicy: 'error' }
    : { runtimeMode: 'auto' };
  const server = api.createSecureServer({ key: tlsKey, cert: tlsCert, ...runtimeOptions }, (stream, headers) => {
    const path = headers[':path'];
    if (path === '/echo') {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        stream.respond({
          ':status': '200',
          'content-type': 'application/octet-stream',
          'x-echo': 'yes',
        });
        stream.end(Buffer.concat(chunks));
      });
      return;
    }
    if (path === '/sse') {
      const sse = api.createSseStream(stream);
      sse.send({ id: '42', event: 'greet', data: ['line one', 'line two'] })
        .then(() => sse.close())
        .catch((error) => stream.destroy(error));
      return;
    }
    stream.respond({ ':status': '200', 'content-type': 'text/plain', 'x-path': path });
    stream.end(`hello ${path}`);
  });

  let session;
  let nativeRuntime;
  try {
    await listen(server, 0, '127.0.0.1');
    const address = server.address();
    assert.ok(address && address.port > 0);
    assert.ok(server.runtimeInfo && typeof server.runtimeInfo.selectedMode === 'string');
    nativeRuntime = server.runtimeInfo.selectedMode !== 'wasm';

    session = await withTimeout(api.connectAsync(`https://127.0.0.1:${address.port}`, {
      servername: 'localhost',
      ca: tlsCa,
      rejectUnauthorized: true,
      ...runtimeOptions,
    }), 20000, 'HTTP/3 connect');
    assert.ok(session.runtimeInfo && typeof session.runtimeInfo.selectedMode === 'string');

    if (process.platform === 'openharmony' && mode === 'overrides') {
      assert.equal(server.runtimeInfo.selectedMode, 'portable');
      assert.equal(server.runtimeInfo.driver, 'poll');
      assert.equal(session.runtimeInfo.selectedMode, 'portable');
      assert.equal(session.runtimeInfo.driver, 'poll');
      assert.equal(nativeRuntime, true, 'OpenHarmony must use the native binding');
      const sharedObjects = process.report.getReport().sharedObjects
        .filter((file) => existsSync(file))
        .map((file) => realpathSync(file).replaceAll('\\', '/'));
      const expected = realpathSync(nativeBinaryPath).replaceAll('\\', '/');
      assert.ok(sharedObjects.includes(expected),
        `OpenHarmony loader did not select the packaged binding: ${sharedObjects.join(', ')}`);
    }

    const helloRequest = await withTimeout(session.requestAsync({
      ':method': 'GET',
      ':scheme': 'https',
      ':authority': `localhost:${address.port}`,
      ':path': '/hello',
    }, { endStream: true }), 15000, 'GET /hello');
    let helloHeaders;
    helloRequest.once('response', (headers) => { helloHeaders = headers; });
    const helloBody = await withTimeout(readAll(helloRequest), 15000, 'GET /hello body');
    assert.equal(helloHeaders?.[':status'], '200');
    assert.equal(helloHeaders?.['content-type'], 'text/plain');
    assert.equal(helloHeaders?.['x-path'], '/hello');
    assert.equal(helloBody.toString(), 'hello /hello');

    const echoRequest = await withTimeout(session.requestAsync({
      ':method': 'POST',
      ':scheme': 'https',
      ':authority': `localhost:${address.port}`,
      ':path': '/echo',
    }), 15000, 'POST /echo');
    let echoHeaders;
    echoRequest.once('response', (headers) => { echoHeaders = headers; });
    echoRequest.write('streamed ');
    echoRequest.end('request body');
    const echoBody = await withTimeout(readAll(echoRequest), 15000, 'POST /echo body');
    assert.equal(echoHeaders?.[':status'], '200');
    assert.equal(echoHeaders?.['x-echo'], 'yes');
    assert.equal(echoBody.toString(), 'streamed request body');

    const sseRequest = await withTimeout(session.requestAsync({
      ':method': 'GET',
      ':scheme': 'https',
      ':authority': `localhost:${address.port}`,
      ':path': '/sse',
    }, { endStream: true }), 15000, 'GET /sse');
    const sseText = (await withTimeout(readAll(sseRequest), 15000, 'GET /sse body')).toString();
    assert.match(sseText, /(?:^|\n)event: greet\n/);
    assert.match(sseText, /(?:^|\n)id: 42\n/);
    assert.match(sseText, /(?:^|\n)data: line one\n/);
    assert.match(sseText, /(?:^|\n)data: line two\n/);
  } finally {
    if (session) await withTimeout(session.close(), 15000, 'HTTP/3 session close');
    await withTimeout(server.close(), 15000, 'HTTP/3 server close');
  }

  const quicServer = api.createQuicServer({ key: tlsKey, cert: tlsCert, ...runtimeOptions });
  quicServer.on('session', (serverSession) => {
    serverSession.on('stream', (stream) => {
      stream.on('data', (chunk) => stream.write(chunk));
      stream.on('end', () => stream.end());
    });
  });
  let quicSession;
  try {
    const quicAddress = await withTimeout(quicServer.listen(0, '127.0.0.1'), 15000, 'QUIC listen');
    quicSession = await withTimeout(api.connectQuicAsync(`127.0.0.1:${quicAddress.port}`, {
      servername: 'localhost',
      ca: tlsCa,
      rejectUnauthorized: true,
      ...runtimeOptions,
    }), 20000, 'QUIC connect');
    const stream = quicSession.openStream();
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    const finished = new Promise((resolve, reject) => {
      stream.once('end', resolve);
      stream.once('error', reject);
    });
    stream.end('ping-quic');
    await withTimeout(finished, 15000, 'QUIC echo');
    assert.equal(Buffer.concat(chunks).toString(), 'ping-quic');
  } finally {
    if (quicSession) await withTimeout(quicSession.close(), 15000, 'QUIC session close');
    await withTimeout(quicServer.close(), 15000, 'QUIC server close');
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: true,
      subpathExports: true,
      http3Get: true,
      http3PostEcho: true,
      http3Sse: true,
      rawQuicEcho: true,
      cliHelp: true,
      nativeRuntime,
    },
    assets: [],
  };
}
