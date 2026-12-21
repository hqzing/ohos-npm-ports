import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';

const upstream = "@ngrok/ngrok";
const portPackage = "@ohos-npm-ports/ngrok-ngrok";

const caPem = `-----BEGIN CERTIFICATE-----
MIIBfzCCASagAwIBAgIULrsktR+hVkISUA7quC3+gbyHcvQwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSbmdyb2stcG9ydC10ZXN0LWNhMCAXDTIwMDEwMTAwMDAwMFoY
DzIxMjAwMTAxMDAwMDAwWjAdMRswGQYDVQQDDBJuZ3Jvay1wb3J0LXRlc3QtY2Ew
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQQXMX+SW5trVXKsZfOao7+RFBTY47W
Ls6o5OBBEf8r1VqiQIyrzrks6OjRt87UInu6W1LFX16xtx7244i1d/tCo0IwQDAd
BgNVHQ4EFgQUQVDU5mkQkYW84X47XkdkLhNrLNQwDwYDVR0TAQH/BAUwAwEB/zAO
BgNVHQ8BAf8EBAMCAQYwCgYIKoZIzj0EAwIDRwAwRAIgS8ygabRxl6XBrt9AJhS9
7lOirXWKMcsAt9ojS7kIaSQCIHxQpciA7QOffxHuKG4duF28EDM7APJIjPSU/q1L
PGqD
-----END CERTIFICATE-----
`;

const leafCertPem = `-----BEGIN CERTIFICATE-----
MIIBhDCCASmgAwIBAgIUBhfny54MSNXHDTGK7eblFFsTLD8wCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSbmdyb2stcG9ydC10ZXN0LWNhMCAXDTIwMDEwMTAwMDAwMFoY
DzIxMjAwMTAxMDAwMDAwWjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjO
PQIBBggqhkjOPQMBBwNCAATQ6ePMBvg18ZDKeDhQb4UnBC9kXc2UoPemensryC9D
X8vPRWt8985LVlU5pMqighLSG1H4PKVCvZ6ceRkR86zQo04wTDAJBgNVHRMEAjAA
MA4GA1UdDwEB/wQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAaBgNVHREEEzAR
gglsb2NhbGhvc3SHBH8AAAEwCgYIKoZIzj0EAwIDSQAwRgIhAKrZBIxHn/YbYMQP
2gMl8lMGcsM3d1NdtW6DEHCYQ5YDAiEAiqQGEUyZKtA97/lilBONPGW8K/k3wSon
1Z9dtgJy+RM=
-----END CERTIFICATE-----
`;

const leafKeyPem = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIMv4yjzARQifji8JOrpytHk5aaaCOWwUOTPXzguNxPdfoAoGCCqGSM49
AwEHoUQDQgAE0OnjzAb4NfGQyng4UG+FJwQvZF3NlKD3pnp7K8gvQ1/Lz0VrfPfO
S1ZVOaTKooIS0htR+DylQr2enHkZEfOs0A==
-----END EC PRIVATE KEY-----
`;

async function unusedPort() {
  const server = createNetServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose, rejectClose) => server.close((error) => (error ? rejectClose(error) : resolveClose())));
  return port;
}

async function verifyTlsHandshake(ngrok, caPath) {
  const sockets = new Set();
  let handshakes = 0;
  let clientBytes = 0;
  let clientTlsError = null;
  const server = createTlsServer({ key: leafKeyPem, cert: leafCertPem }, (socket) => {
    handshakes += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', (chunk) => {
      clientBytes = chunk.length;
      socket.destroy();
    });
  });
  server.on('tlsClientError', (error) => {
    clientTlsError = error.code ?? error.message;
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  try {
    const port = server.address().port;
    const builder = new ngrok.SessionBuilder();
    builder.rootCas(caPath).serverAddr(`127.0.0.1:${port}`).reconnectMaxAttempts(1);
    await assert.rejects(builder.connect(), (error) => {
      assert.match(error.message, /^failed to connect session:/);
      return true;
    });
    assert.equal(handshakes, 1, 'client did not complete a TLS handshake with the local server');
    assert.equal(clientTlsError, null, `server reported TLS error: ${clientTlsError}`);
    assert.ok(clientBytes > 0, 'client did not send the session startup frame');
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

export default async function test({ projectDir, resolvePackage, requirePackage, mode, version, revision }) {
  assert.ok(projectDir);
  const pkgDir = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
    assert.ok(name.startsWith('@ngrok/ngrok-'), `unexpected optional dependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must track ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('ngrok.openharmony-arm64.node'));
    assert.equal(pkg.packageManager, undefined, 'packageManager must be removed');
    for (const script of ['preinstall', 'install', 'postinstall', 'prepare', 'publish', 'prepublish', 'prepublishOnly']) {
      assert.equal(pkg.scripts?.[script], undefined, `unexpected lifecycle script ${script}`);
    }
    const indexSource = readFileSync(join(pkgDir, 'index.js'), 'utf8');
    assert.match(indexSource, /case 'openharmony':/);
    assert.match(indexSource, /ngrok\.openharmony-arm64\.node/);
  }

  const ngrok = requirePackage(upstream);
  const exportNames = [
    'connect', 'forward', 'disconnect', 'kill', 'Listener', 'listeners',
    'getListener', 'getListenerByUrl', 'HttpListenerBuilder',
    'TcpListenerBuilder', 'TlsListenerBuilder', 'LabeledListenerBuilder',
    'loggingCallback', 'authtoken', 'SessionBuilder', 'Session', 'UpdateRequest',
    'consoleLog', 'listen', 'listenable',
  ];
  for (const name of exportNames) {
    assert.ok(name in ngrok, `missing export ${name}`);
  }
  for (const name of ['Listener', 'SessionBuilder', 'Session', 'HttpListenerBuilder', 'TcpListenerBuilder', 'TlsListenerBuilder', 'LabeledListenerBuilder']) {
    assert.equal(typeof ngrok[name], 'function', `${name} must be a constructor`);
  }
  const loadedNative = Object.keys(createRequire(import.meta.url).cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedNative.length > 0, 'no native binding was loaded');
  if (process.platform === 'openharmony') {
    const expected = resolve(pkgDir, 'ngrok.openharmony-arm64.node');
    assert.ok(loadedNative.some((file) => resolve(file) === expected), `loader did not select ${expected}`);
  }

  const builder = new ngrok.SessionBuilder();
  assert.equal(builder.authtoken('test-token'), builder);
  assert.equal(builder.authtokenFromEnv(), builder);
  assert.equal(builder.metadata('port-test'), builder);
  assert.equal(builder.heartbeatInterval(10000), builder);
  assert.equal(builder.heartbeatTolerance(5000), builder);
  assert.equal(builder.reconnectBackoff(100, 1000), builder);
  assert.equal(builder.reconnectJitter(false), builder);
  assert.equal(builder.reconnectMaxAttempts(1), builder);
  assert.equal(builder.clientInfo('ngrok-ngrok-test', version), builder);
  assert.equal(builder.caCert(Buffer.from(caPem)), builder);
  for (const name of ['rootCas', 'serverAddr', 'handleDisconnection', 'handleStopCommand', 'handleRestartCommand', 'handleUpdateCommand', 'handleHeartbeat']) {
    assert.equal(typeof builder[name], 'function', `SessionBuilder.${name} missing`);
  }
  const validationChecks = [
    [() => builder.reconnectBackoff(0, 1000), /start must be at least 1 ms/],
    [() => builder.reconnectBackoff(1000, 500), /start must not be above the cap/],
    [() => builder.reconnectBackoff(1.5, 1000), /must be a whole number/],
    [() => builder.reconnectMaxAttempts(0), /attempts must be a whole number/],
    [() => builder.reconnectMaxAttempts(2.5), /attempts must be a whole number/],
    [() => builder.serverAddr('bad host'), /invalid server address/],
    [() => builder.rootCas(join(tmpdir(), 'ngrok-port-missing-ca.pem')), /./],
  ];
  for (const [operation, pattern] of validationChecks) {
    assert.throws(operation, pattern);
  }
  for (const name of ['listen', 'listenAndForward', 'listenAndServe', 'metadata', 'allowCidr', 'trafficPolicy', 'domain', 'scheme', 'compression', 'requestHeader']) {
    assert.equal(typeof ngrok.HttpListenerBuilder.prototype[name], 'function', `HttpListenerBuilder.${name} missing`);
  }
  for (const name of ['listen', 'listenAndForward', 'listenAndServe', 'remoteAddr', 'poolingEnabled']) {
    assert.equal(typeof ngrok.TcpListenerBuilder.prototype[name], 'function', `TcpListenerBuilder.${name} missing`);
  }
  for (const name of ['listen', 'listenAndForward', 'listenAndServe', 'domain', 'termination', 'mutualTlsca']) {
    assert.equal(typeof ngrok.TlsListenerBuilder.prototype[name], 'function', `TlsListenerBuilder.${name} missing`);
  }
  for (const name of ['listen', 'listenAndForward', 'listenAndServe', 'label', 'appProtocol']) {
    assert.equal(typeof ngrok.LabeledListenerBuilder.prototype[name], 'function', `LabeledListenerBuilder.${name} missing`);
  }
  for (const name of ['url', 'id', 'proto', 'labels', 'forwardsTo', 'metadata', 'forward', 'join', 'close']) {
    assert.equal(typeof ngrok.Listener.prototype[name], 'function', `Listener.${name} missing`);
  }
  for (const name of ['httpEndpoint', 'tcpEndpoint', 'tlsEndpoint', 'labeledListener', 'listeners', 'closeListener', 'close']) {
    assert.equal(typeof ngrok.Session.prototype[name], 'function', `Session.${name} missing`);
  }

  try {
    assert.throws(() => ngrok.loggingCallback(() => {}, 'BOGUS'), /Unknown log level/);
    assert.equal(ngrok.consoleLog(), undefined);
  } finally {
    ngrok.loggingCallback();
  }

  assert.deepEqual(await ngrok.listeners(), []);
  assert.equal(await ngrok.getListener('missing-listener-id'), null);
  assert.equal(await ngrok.getListenerByUrl('https://missing.invalid'), null);
  assert.equal(await ngrok.disconnect(), undefined);
  assert.equal(await ngrok.kill(), undefined);

  await assert.rejects(ngrok.forward({ port: 'not-a-number' }), /port must be a number/);
  await assert.rejects(ngrok.forward({ server_addr: 'bad host' }), /invalid server address/);

  const closedPort = await unusedPort();
  const tcpBuilder = new ngrok.SessionBuilder();
  tcpBuilder.serverAddr(`127.0.0.1:${closedPort}`).reconnectMaxAttempts(1);
  await assert.rejects(tcpBuilder.connect(), (error) => {
    assert.match(error.message, /^failed to connect session: failed to establish tcp connection/);
    assert.equal(error.errorCode, undefined);
    return true;
  });

  const temporary = mkdtempSync(join(tmpdir(), 'ngrok-port-test-'));
  try {
    const caPath = join(temporary, 'ca.pem');
    writeFileSync(caPath, caPem);
    await verifyTlsHandshake(ngrok, caPath);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  assert.equal(await ngrok.authtoken('test-token'), undefined);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: exportNames.length,
      nativeBindingLoaded: true,
      validationChecks: validationChecks.length,
      tlsHandshake: true,
    },
    assets: [],
  };
}
