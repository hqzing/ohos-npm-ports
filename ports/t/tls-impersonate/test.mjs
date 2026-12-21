import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { dirname, join } from 'node:path';

const upstream = 'tls-impersonate';
const portPackage = '@ohos-npm-ports/tls-impersonate';
const openHarmonyPrebuild = 'prebuilds/openharmony-arm64/tls-impersonate.node';

const serverKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgi3GjorHf0KUVHmw3
PIrkrehTwDDLJ55BPrGRMeRx78+hRANCAAT8ABPcMMiKBcZ/4KkDxp4pBMQrshaz
NZXLR14W3lz9ZHFo45G6WUCdZPtBmmj0yihjG4zuCpiGuFRifJjTz011
-----END PRIVATE KEY-----`;

const serverCert = `-----BEGIN CERTIFICATE-----
MIIBezCCASCgAwIBAgIUBA79VbJHPifxbMuivyKRp3Z/nAkwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIyMTAzNTgzNVoYDzIxMjYxMTI3
MDM1ODM1WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAAT8ABPcMMiKBcZ/4KkDxp4pBMQrshazNZXLR14W3lz9ZHFo45G6WUCd
ZPtBmmj0yihjG4zuCpiGuFRifJjTz011o04wTDAdBgNVHQ4EFgQUZ75x8grMmTIq
eaa8VQLQQueP3n0wDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhv
c3SHBH8AAAEwCgYIKoZIzj0EAwIDSQAwRgIhAITX+YQcuKU5dvv33JJ/Z8s+v7y3
MfDpsJP57FG6kUMHAiEA5IQsM/JhtUnNEz+Vl3Nnix3RdjgrYfAaYXN2pGX1bvE=
-----END CERTIFICATE-----`;

const spec = {
  cipherSuites: [0x1302, 0x1301, 0x1303, 0xc02b, 0xc02f, 0xc030, 0xcca8, 0xcca9],
  extensions: [
    { type: 0 },
    { type: 23 },
    { type: 65281 },
    { type: 10 },
    { type: 11 },
    { type: 35 },
    { type: 16 },
    { type: 5 },
    { type: 13 },
    { type: 18 },
    { type: 51 },
    { type: 45 },
    { type: 49 },
    { type: 43 },
    { type: 27 },
    { type: 0x1a2b, data: Buffer.from([1, 2, 3, 4]) },
    { type: 21 },
  ],
  supportedGroups: [0x001d, 0x0017, 0x0018],
  keyShareGroups: [0x001d, 0x0017],
  signatureAlgorithms: [0x0403, 0x0804, 0x0401, 0x0201, 0x0503, 0x0805],
  supportedVersions: [0x0304, 0x0303],
  ecPointFormats: [0],
  alpnProtocols: ['h2', 'http/1.1'],
};

function parseClientHello(handshake) {
  assert.equal(handshake[0], 1, 'first handshake message must be ClientHello');
  const messageLength = handshake.readUIntBE(1, 3);
  assert.ok(handshake.length >= 4 + messageLength, 'incomplete ClientHello handshake');
  let offset = 4;
  const legacyVersion = handshake.readUInt16BE(offset);
  offset += 2;
  offset += 32;
  const sessionIdLength = handshake[offset];
  offset += 1 + sessionIdLength;
  const cipherLength = handshake.readUInt16BE(offset);
  offset += 2;
  const cipherSuites = [];
  for (let index = 0; index < cipherLength; index += 2) {
    cipherSuites.push(handshake.readUInt16BE(offset + index));
  }
  offset += cipherLength;
  const compressionLength = handshake[offset];
  offset += 1 + compressionLength;
  const extensionsLength = handshake.readUInt16BE(offset);
  offset += 2;
  const extensionsEnd = offset + extensionsLength;
  const extensions = [];
  while (offset < extensionsEnd) {
    const type = handshake.readUInt16BE(offset);
    const length = handshake.readUInt16BE(offset + 2);
    offset += 4;
    const data = handshake.subarray(offset, offset + length);
    offset += length;
    extensions.push({ type, data });
  }
  assert.equal(offset, extensionsEnd, 'extension list length mismatch');
  return { legacyVersion, cipherSuites, extensions };
}

function extractClientHello(chunks) {
  const data = Buffer.concat(chunks);
  const handshakeParts = [];
  let offset = 0;
  for (;;) {
    if (offset + 5 > data.length) return null;
    assert.equal(data[offset], 22, 'expected TLS handshake record');
    const recordLength = data.readUInt16BE(offset + 3);
    if (offset + 5 + recordLength > data.length) return null;
    handshakeParts.push(data.subarray(offset + 5, offset + 5 + recordLength));
    offset += 5 + recordLength;
    const handshake = Buffer.concat(handshakeParts);
    if (handshake.length < 4) continue;
    const messageLength = handshake.readUIntBE(1, 3);
    if (handshake.length >= 4 + messageLength) {
      return parseClientHello(handshake.subarray(0, 4 + messageLength));
    }
  }
}

function captureClientHello(tlsOptions) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      const chunks = [];
      socket.on('data', (chunk) => {
        chunks.push(chunk);
        try {
          const hello = extractClientHello(chunks);
          if (!hello) return;
          socket.destroy();
          server.close();
          resolve(hello);
        } catch (error) {
          socket.destroy();
          server.close();
          reject(error);
        }
      });
      socket.on('error', () => {});
    });
    server.on('error', reject);
    const timer = setTimeout(() => {
      server.close();
      reject(new Error('timed out capturing ClientHello'));
    }, 5000);
    timer.unref?.();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const socket = tls.connect({
        host: '127.0.0.1',
        port,
        servername: 'localhost',
        rejectUnauthorized: false,
        ...tlsOptions,
      });
      socket.on('error', () => {});
    });
  });
}

function connectEcho(tlsOptions) {
  return new Promise((resolve, reject) => {
    const server = tls.createServer({
      key: serverKey,
      cert: serverCert,
      ALPNProtocols: ['http/1.1'],
    }, (socket) => {
      socket.on('data', (chunk) => socket.write(chunk));
      socket.on('error', () => {});
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const socket = tls.connect({
        host: '127.0.0.1',
        port,
        servername: 'localhost',
        rejectUnauthorized: false,
        ...tlsOptions,
      }, () => {
        const protocol = socket.getProtocol();
        const alpn = socket.alpnProtocol;
        const payload = Buffer.from('tls-impersonate-openharmony');
        let received = Buffer.alloc(0);
        socket.on('data', (chunk) => {
          received = Buffer.concat([received, chunk]);
          if (received.length < payload.length) return;
          socket.end();
          server.close();
          resolve({ protocol, alpn, echoed: received.subarray(0, payload.length).toString() });
        });
        socket.write(payload);
      });
      socket.on('error', (error) => {
        server.close();
        reject(error);
      });
    });
  });
}

function parseVector(data) {
  const length = data.readUInt16BE(0);
  assert.equal(data.length, 2 + length, 'unexpected vector length');
  const values = [];
  for (let offset = 2; offset < 2 + length; offset += 2) {
    values.push(data.readUInt16BE(offset));
  }
  return values;
}

function parseVersions(data) {
  const length = data[0];
  assert.equal(data.length, 1 + length, 'unexpected supported_versions length');
  const versions = [];
  for (let offset = 1; offset < 1 + length; offset += 2) {
    versions.push(data.readUInt16BE(offset));
  }
  return versions;
}

function parseAlpn(data) {
  const length = data.readUInt16BE(0);
  const protocols = [];
  let offset = 2;
  while (offset < 2 + length) {
    const size = data[offset];
    offset += 1;
    protocols.push(data.subarray(offset, offset + size).toString());
    offset += size;
  }
  return protocols;
}

function parseKeyShares(data) {
  const length = data.readUInt16BE(0);
  assert.equal(data.length, 2 + length, 'unexpected key_share length');
  const groups = [];
  let offset = 2;
  while (offset < 2 + length) {
    groups.push(data.readUInt16BE(offset));
    const keyLength = data.readUInt16BE(offset + 2);
    offset += 4 + keyLength;
  }
  assert.equal(offset, 2 + length, 'key_share entry length mismatch');
  return groups;
}

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const packageDir = dirname(manifestPath);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.os.includes('openharmony'), 'published package must allow OpenHarmony installs');
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts?.install, undefined);
    assert.ok(pkg.files.includes('prebuilds'));
    assert.ok(!pkg.files.includes('binding.gyp'));
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    const prebuildPath = join(packageDir, openHarmonyPrebuild);
    assert.ok(existsSync(prebuildPath), 'missing OpenHarmony arm64 prebuild');
    const header = readFileSync(prebuildPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const api = await importPackage(upstream);
  assert.equal(typeof api.impersonate, 'function');
  assert.equal(typeof api.impersonateFromClientHello, 'function');
  assert.equal(typeof api.isSupported, 'function');
  assert.equal(typeof api.CannotImpersonateError, 'function');
  assert.equal(api.isSupported(), true, 'native binding did not resolve node::crypto::GetSSLCtx');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${openHarmonyPrebuild}`)),
      `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const native = await importPackage(`${upstream}/dist/native.js`);
  assert.equal(native.getSSLCtxAvailable(), true);
  assert.equal(native.isPredefinedExtension(0), true);
  assert.equal(native.isPredefinedExtension(0x1a2b), false);
  assert.ok(native.constants.SSL_EXT_CLIENT_HELLO > 0);
  assert.ok(native.constants.SSL_EXT_TLS1_3_ENCRYPTED_EXTENSIONS > 0);
  assert.equal(typeof native.setCiphersuites, 'function');
  assert.equal(typeof native.getCiphers, 'function');
  assert.equal(typeof native.setSecurityLevel, 'function');
  assert.equal(typeof native.getSecurityLevel, 'function');
  assert.equal(typeof native.installSecureSigalgCallback, 'function');

  const nativeContext = tls.createSecureContext();
  native.setCiphersuites(nativeContext, 'TLS_AES_256_GCM_SHA384:TLS_AES_128_GCM_SHA256');
  const configured = native.getCiphers(nativeContext);
  assert.ok(configured.includes(0x1301));
  assert.ok(configured.includes(0x1302));
  assert.ok(configured.indexOf(0x1302) < configured.indexOf(0x1301));
  native.setSecurityLevel(nativeContext, 1);
  assert.equal(native.getSecurityLevel(nativeContext), 1);
  assert.throws(() => native.setSecurityLevel(nativeContext, 6), /between 0 and 5/);
  assert.throws(() => native.getCiphers({}), /SecureContext/);
  native.setOptions(nativeContext, 0);
  native.clearOptions(nativeContext, 0);
  native.enablePostHandshakeAuth(nativeContext);
  native.installSecureSigalgCallback(nativeContext);

  const result = api.impersonate(spec);
  assert.ok(result.tlsOptions.secureContext);
  assert.deepEqual(result.tlsOptions.ALPNProtocols, ['h2', 'http/1.1']);
  assert.equal(result.tlsOptions.requestOCSP, true);
  assert.ok(Array.isArray(result.unsupported));

  const hello = await captureClientHello(result.tlsOptions);
  assert.equal(hello.legacyVersion, 0x0303);
  assert.deepEqual(hello.cipherSuites, spec.cipherSuites);

  const extensions = new Map(hello.extensions.map((extension) => [extension.type, extension.data]));
  for (const type of [0, 5, 10, 11, 13, 16, 23, 27, 43, 45, 49, 51, 0x1a2b]) {
    assert.ok(extensions.has(type), `missing ClientHello extension 0x${type.toString(16)}`);
  }
  assert.deepEqual(extensions.get(0x1a2b), Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(parseVector(extensions.get(10)), spec.supportedGroups);
  assert.deepEqual(parseVector(extensions.get(13)), spec.signatureAlgorithms);
  assert.deepEqual(parseVersions(extensions.get(43)), spec.supportedVersions);
  assert.deepEqual(parseAlpn(extensions.get(16)), spec.alpnProtocols);
  assert.deepEqual(parseKeyShares(extensions.get(51)), spec.keyShareGroups);
  assert.equal(extensions.get(49).length, 0);

  const echo = await connectEcho(result.tlsOptions);
  assert.equal(echo.protocol, 'TLSv1.3');
  assert.equal(echo.alpn, 'http/1.1');
  assert.equal(echo.echoed, 'tls-impersonate-openharmony');

  const parsedHello = {
    cipherSuites: spec.cipherSuites,
    extensions: [
      { id: 10, data: { groups: spec.supportedGroups } },
      { id: 13, data: { algorithms: spec.signatureAlgorithms } },
      { id: 16, data: { protocols: spec.alpnProtocols } },
      { id: 43, data: { versions: spec.supportedVersions } },
      { id: 51, data: { entries: spec.keyShareGroups.map((group) => ({ group })) } },
      { id: 11, data: { formats: spec.ecPointFormats } },
    ],
    version: 0x0303,
  };
  const fromHello = api.impersonateFromClientHello(parsedHello);
  assert.ok(fromHello.tlsOptions.secureContext);
  assert.deepEqual(fromHello.tlsOptions.ALPNProtocols, spec.alpnProtocols);

  assert.throws(
    () => api.impersonate({
      cipherSuites: [0x1301],
      extensions: [],
      supportedGroups: [],
      signatureAlgorithms: [],
      supportedVersions: [0x0301],
    }),
    (error) => error instanceof api.CannotImpersonateError &&
      error.name === 'CannotImpersonateError' &&
      error.code === 'ERR_CANNOT_IMPERSONATE' &&
      Array.isArray(error.unsupported),
  );
  assert.throws(
    () => api.impersonate(spec, { security: 'invalid' }),
    RangeError,
  );

  return {
    result: {
      nativeSupported: true,
      nativeApi: true,
      cipherOrder: true,
      extensionTypes: true,
      customExtension: true,
      signatureAlgorithms: true,
      alpn: true,
      keyShares: true,
      postHandshakeAuth: true,
      tlsHandshake: true,
      impersonateFromClientHello: true,
      cannotImpersonate: true,
    },
    assets: [],
  };
}
