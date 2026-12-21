import assert from 'node:assert/strict';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const upstream = '@floegence/flowersec-node-native';
const portPackage = '@ohos-npm-ports/floegence-flowersec-node-native';
const slotPackage = '@ohos-npm-ports/floegence-flowersec-node-native-openharmony-arm64';
const nativeBinary = 'flowersec-node-native.openharmony-arm64.node';
const origin = 'https://client.example';

const CERTIFICATE_DER = Buffer.from(
  'MIIBjzCCAUGgAwIBAgIUW8hQEpQsUJN9a6qqF2g6hsNpSm8wBQYDK2VwMBQxEjAQBgNVBAMMCWxvY2FsaG9zdDAeFw0yNjA3MjAxOTAxMjFaFw0zNjA3MTcxOTAxMjFaMBQxEjAQBgNVBAMMCWxvY2FsaG9zdDAqMAUGAytlcAMhAAihki/Jec+1EaC6E6PsSxjMYFAazrgkNiUIlbj/+A/0o4GkMIGhMB0GA1UdDgQWBBQCuKxQmMQkAAy9KkfuD+WOmrrMbTAfBgNVHSMEGDAWgBQCuKxQmMQkAAy9KkfuD+WOmrrMbTAsBgNVHREEJTAjgglsb2NhbGhvc3SHBH8AAAGHEAAAAAAAAAAAAAAAAAAAAAEwDAYDVR0TAQH/BAIwADAOBgNVHQ8BAf8EBAMCB4AwEwYDVR0lBAwwCgYIKwYBBQUHAwEwBQYDK2VwA0EArZng3XitiH2E1pW/NTxQvEOBXJYpYE8coQmLV4yTjfI43CWHMG6lIrwk/so67oe6Z2R4iHGjUm3Tuy50Fl8hBw==',
  'base64',
);
const PRIVATE_KEY_DER = Buffer.from(
  'MC4CAQAwBQYDK2VwBCIEICxYUWHqGoh0CBBohsaNg/NThm1n3UeWCzYuq6jS+Qi6',
  'base64',
);

const bindBase = {
  host: '127.0.0.1',
  port: 0,
  certificateChainDer: [CERTIFICATE_DER],
  privateKeyDer: PRIVATE_KEY_DER,
  inboundBidirectionalStreamCapacity: 4,
  handshakeTimeoutMs: 3000,
};
const dialBase = {
  tlsMode: 'ca',
  trustRootsDer: [CERTIFICATE_DER],
  inboundBidirectionalStreamCapacity: 4,
  handshakeTimeoutMs: 3000,
};

function verifyAarch64Elf(binary) {
  const stat = lstatSync(binary);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(binary).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

function platformSupported() {
  if (process.platform === 'darwin') return ['arm64', 'x64'].includes(process.arch);
  if (process.platform === 'openharmony') return process.arch === 'arm64';
  if (process.platform === 'linux' && ['arm64', 'x64'].includes(process.arch)) {
    return typeof process.report?.getReport?.().header?.glibcVersionRuntime === 'string';
  }
  return false;
}

function executeLoader(loaderSource, { platform, arch, glibcVersion, resolve }) {
  const requests = [];
  const module = { exports: {} };
  let error;
  try {
    vm.runInNewContext(loaderSource, {
      Error,
      Object,
      module,
      process: {
        platform,
        arch,
        report: glibcVersion === undefined
          ? { getReport: () => ({ header: {} }) }
          : { getReport: () => ({ header: { glibcVersionRuntime: glibcVersion } }) },
      },
      require: (specifier) => {
        requests.push(specifier);
        return resolve ? resolve(specifier) : Object.freeze({ contractVersion: () => 5 });
      },
    }, { filename: 'flowersec-node-native/index.js' });
  } catch (cause) {
    error = cause;
  }
  return { exports: module.exports, requests, error };
}

export default async function test({ projectDir, requirePackage, resolvePackage, mode, version, revision }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-arm64-gnu', 'linux-x64-gnu']) {
    assert.equal(pkg.optionalDependencies?.[`@floegence/flowersec-node-native-${platform}`], version);
  }

  let directSlotBinding = false;
  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies?.[slotPackage], `${version}-${revision}`);
    const loaderSource = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loaderSource.includes(`"openharmony-arm64": "${slotPackage}"`));
    const loaderCase = executeLoader(loaderSource, { platform: 'openharmony', arch: 'arm64' });
    assert.equal(loaderCase.error, undefined);
    assert.deepEqual(loaderCase.requests, [slotPackage]);
    assert.equal(loaderCase.exports.contractVersion(), 5);
    const unsupportedCase = executeLoader(loaderSource, { platform: 'win32', arch: 'x64' });
    assert.equal(unsupportedCase.requests.length, 0);
    assert.equal(unsupportedCase.error?.code, 'native_transport_unavailable');
  }

  if (!platformSupported()) {
    assert.throws(() => requirePackage(upstream), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'native_transport_unavailable');
      return true;
    });
    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAvailable: false,
        unavailableError: true,
      },
      assets: [],
    };
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
    const slotRoot = dirname(slotManifestPath);
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, `${version}-${revision}`);
    assert.equal(slotManifest.license, 'MIT');
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, nativeBinary);
    assert.ok(slotManifest.files.includes(nativeBinary));
    assert.ok(slotManifest.files.includes('LICENSE'));
    assert.ok(slotManifest.files.includes('THIRD_PARTY_NOTICES.md'));
    assert.ok(slotManifest.files.includes('sbom/**'));
    const binaryPath = join(slotRoot, nativeBinary);
    verifyAarch64Elf(binaryPath);
    assert.ok(statSync(binaryPath).size > 0);
    assert.ok(readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')));
    const slot = requirePackage(slotPackage);
    assert.equal(slot.contractVersion(), 5);
    assert.equal(typeof slot.bindRawQuic, 'function');
    directSlotBinding = true;
  }

  const addon = requirePackage(upstream);
  for (const name of ['contractVersion', 'connectRawQuic', 'bindRawQuic', 'connectWebTransport', 'bindWebTransport']) {
    assert.equal(typeof addon[name], 'function', `missing native export ${name}`);
  }
  assert.equal(addon.contractVersion(), 5);

  const rawListener = await addon.bindRawQuic({ ...bindBase, path: 'direct' });
  try {
    const address = rawListener.address();
    const accepting = rawListener.accept();
    const dialing = addon.connectRawQuic({
      ...dialBase,
      path: 'direct',
      host: address.host,
      port: address.port,
      serverName: 'localhost',
    });
    const [client, server] = await Promise.all([dialing.result(), accepting.result()]);
    try {
      assert.equal(client.kind, 'raw_quic');
      assert.equal(client.path, 'direct');
      assert.equal(client.wireVersion, 5);
      assert.equal(client.inboundBidirectionalStreamCapacity, 4);
      assert.ok(client.maxDatagramSize > 0);
      assert.equal(client.peerAddress().port, address.port);

      const payload = Buffer.from('flowersec raw quic stream');
      const outgoing = await client.openStream().result();
      assert.equal(await outgoing.write(payload), payload.length);
      await outgoing.closeWrite();
      const incoming = await server.acceptStream().result();
      assert.deepEqual(Buffer.from(await incoming.read()), payload);
      assert.equal(await incoming.read(), null);

      const datagram = Buffer.from('flowersec raw quic datagram');
      assert.equal(client.sendDatagram(datagram), 'accepted');
      assert.deepEqual(Buffer.from(await server.receiveDatagram().result()), datagram);

      const first = client.waitRemoteSessionClose();
      const second = client.waitRemoteSessionClose();
      await server.close(1, 'session closed');
      assert.deepEqual(await Promise.all([first, second, client.waitTermination()]), [true, true, undefined]);
      assert.equal(await client.waitRemoteSessionClose(), true);
      assert.equal(await server.waitRemoteSessionClose(), false);
    } finally {
      client.abort();
      server.abort();
    }
  } finally {
    await rawListener.close();
  }

  const wtListener = await addon.bindWebTransport({
    ...bindBase,
    path: 'tunnel',
    authorityHost: '127.0.0.1',
    allowedOrigins: [origin],
  });
  try {
    const address = wtListener.address();
    const accepting = wtListener.accept();
    const dialing = addon.connectWebTransport({
      ...dialBase,
      path: 'tunnel',
      origin,
      url: `https://${address.host}:${address.port}/flowersec/webtransport/v5/tunnel`,
    });
    const [client, server] = await Promise.all([dialing.result(), accepting.result()]);
    try {
      assert.equal(client.kind, 'webtransport');
      assert.equal(client.path, 'tunnel');
      assert.equal(client.wireVersion, 5);
      assert.equal(client.inboundBidirectionalStreamCapacity, 4);

      const payload = Buffer.from('flowersec webtransport stream');
      const outgoing = await client.openStream().result();
      assert.equal(await outgoing.write(payload), payload.length);
      await outgoing.closeWrite();
      const incoming = await server.acceptStream().result();
      assert.deepEqual(Buffer.from(await incoming.read()), payload);
      assert.equal(await incoming.read(), null);

      const wait = client.waitRemoteSessionClose();
      await server.close(1, 'session closed');
      assert.equal(await wait, true);
    } finally {
      client.abort();
      server.abort();
    }
  } finally {
    await wtListener.close();
  }

  for (const profile of ['raw_quic', 'draft02']) {
    for (const [code, reason, expected] of [
      [1, 'session closed', true],
      [7, 'session closed', false],
      [1, 'session closed\0', false],
      [1, 'Session closed', false],
    ]) {
      const raw = profile === 'raw_quic';
      const listener = raw
        ? await addon.bindRawQuic({ ...bindBase, path: 'tunnel' })
        : await addon.bindWebTransport({
          ...bindBase,
          path: 'tunnel',
          authorityHost: '127.0.0.1',
          allowedOrigins: [origin],
        });
      let client;
      let server;
      try {
        const address = listener.address();
        const accepting = listener.accept();
        const dialing = raw
          ? addon.connectRawQuic({
            ...dialBase,
            path: 'tunnel',
            host: address.host,
            port: address.port,
            serverName: 'localhost',
          })
          : addon.connectWebTransport({
            ...dialBase,
            path: 'tunnel',
            origin,
            url: `https://${address.host}:${address.port}/flowersec/webtransport/v5/tunnel`,
          });
        [client, server] = await Promise.all([dialing.result(), accepting.result()]);
        const first = client.waitRemoteSessionClose();
        const second = client.waitRemoteSessionClose();
        await server.close(code, reason);
        assert.deepEqual(await Promise.all([first, second, client.waitTermination()]), [expected, expected, undefined]);
        assert.equal(await client.waitRemoteSessionClose(), expected);
        assert.equal(await server.waitRemoteSessionClose(), false);
      } finally {
        client?.abort();
        server?.abort();
        await listener.close();
      }
    }
  }

  const localListener = await addon.bindWebTransport({
    ...bindBase,
    path: 'tunnel',
    authorityHost: '127.0.0.1',
    allowedOrigins: [origin],
  });
  try {
    const address = localListener.address();
    const accepting = localListener.accept();
    const dialing = addon.connectWebTransport({
      ...dialBase,
      path: 'tunnel',
      origin,
      url: `https://${address.host}:${address.port}/flowersec/webtransport/v5/tunnel`,
    });
    const [client, server] = await Promise.all([dialing.result(), accepting.result()]);
    try {
      const remoteClose = client.waitRemoteSessionClose();
      await server.close();
      assert.deepEqual(await Promise.all([remoteClose, client.waitTermination()]), [false, undefined]);
      assert.equal(await client.waitRemoteSessionClose(), false);
      assert.equal(await server.waitRemoteSessionClose(), false);
    } finally {
      client.abort();
      server.abort();
    }
  } finally {
    await localListener.close();
  }

  assert.throws(() => addon.connectWebTransport({
    ...dialBase,
    path: 'tunnel',
    origin,
    url: 'https://127.0.0.1/flowersec/webtransport/v5/tunnel',
    profile: 'native_h3',
  }), /profile was removed/);
  await assert.rejects(
    addon.bindWebTransport({
      ...bindBase,
      path: 'tunnel',
      authorityHost: '127.0.0.1',
      allowedOrigins: [origin],
      profile: 'native_h3',
    }),
    /profile was removed/,
  );
  await assert.rejects(addon.bindRawQuic({ ...bindBase, path: 'invalid' }), /invalid_path/);
  assert.throws(
    () => addon.connectRawQuic({
      ...dialBase,
      path: 'direct',
      host: '127.0.0.1',
      port: 1,
      serverName: 'localhost',
      trustRootsDer: undefined,
    }),
    /invalid_tls_policy/,
  );

  const loadedObjects = (process.report?.getReport?.().sharedObjects ?? [])
    .filter((file) => typeof file === 'string')
    .map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    loadedObjects.some((file) => /\/flowersec-node-native\.[^/]+\.node$/.test(file)),
    `the native flowersec addon was not loaded: ${loadedObjects.join(', ')}`,
  );
  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.ok(
      loadedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `the OpenHarmony slot binding was not loaded: ${loadedObjects.join(', ')}`,
    );
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeAvailable: true,
      contractVersion: addon.contractVersion(),
      rawQuicStream: true,
      rawQuicDatagram: true,
      webTransportStream: true,
      remoteCloseClassification: true,
      localShutdownClassification: true,
      errorValidation: true,
      nativeLoaded: true,
      directSlotBinding,
    },
    assets: [],
  };
}
