import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@number0/iroh';
const portPackage = '@ohos-npm-ports/number0-iroh';
const nativeBinary = 'iroh.openharmony-arm64.node';
const FAKE_API_SECRET =
  'servicesaaqaobyha4dqobyha4dqobyha4dqobyha4dqobyha4dqobyha4dqob' +
  '75c4sdqwvay5nwj63yzvqc7iozsh66x53lcpcy5vyc5ledl2pwdaaa';
const ALPN = Array.from(Buffer.from('number0-iroh/port-test/0', 'utf8'));

async function bindLoopback({ Endpoint, presetMinimal }) {
  const builder = Endpoint.builder();
  presetMinimal(builder);
  builder.bindAddr('127.0.0.1:0');
  builder.alpns([ALPN]);
  return await builder.bind();
}

export default async function test({
  requirePackage,
  resolvePackage,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  for (const field of ['main', 'types']) {
    assert.ok(existsSync(join(packageRoot, pkg[field])), `${field} points at a missing file`);
  }
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(!('packageManager' in pkg), 'packageManager must not be published');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'));
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing the OpenHarmony binding');
    assert.deepEqual(
      [...readFileSync(binaryPath).subarray(0, 4)],
      [0x7f, 0x45, 0x4c, 0x46],
      'OpenHarmony binding must be an ELF binary',
    );
  }

  const iroh = requirePackage(upstream);
  const {
    Endpoint,
    EndpointId,
    EndpointTicket,
    RelayMap,
    RelayMode,
    SecretKey,
    ServicesClient,
    Signature,
    presetIrohServices,
    presetMinimal,
  } = iroh;

  const keyString = '523c7996bad77424e96786cf7a7205115337a5b4565cd25506a0f297b191a5ea';
  const keyBytes = EndpointId.fromString(keyString).toBytes();
  const endpointId = EndpointId.fromBytes(keyBytes);
  assert.equal(endpointId.toString(), keyString);
  assert.equal(endpointId.fmtShort(), '523c7996ba');
  assert.ok(endpointId.equals(EndpointId.fromString(keyString)));
  assert.throws(() => EndpointId.fromBytes([1, 2, 3]));

  const secret = SecretKey.generate();
  const rawSecret = secret.toBytes();
  assert.equal(rawSecret.length, 32);
  const restored = SecretKey.fromBytes(rawSecret);
  assert.deepEqual(restored.toBytes(), rawSecret);
  const message = Array.from(Buffer.from('number0 iroh port test', 'utf8'));
  const signature = secret.sign(message);
  const rawSignature = signature.toBytes();
  assert.equal(rawSignature.length, 64);
  assert.match(signature.toString(), /^[0-9a-f]{128}$/);
  const parsedSignature = Signature.fromBytes(rawSignature);
  assert.deepEqual(parsedSignature.toBytes(), rawSignature);
  secret.public().verify(message, parsedSignature);
  assert.throws(() =>
    secret.public().verify(Array.from(Buffer.from('tampered', 'utf8')), signature),
  );

  const relayMap = RelayMap.empty();
  assert.ok(relayMap.isEmpty());
  const relayConfig = {
    url: 'https://relay.example.org/',
    quicPort: 7842,
    authToken: 'port-test-token',
  };
  relayMap.insert(relayConfig);
  assert.equal(relayMap.len(), 1);
  assert.ok(relayMap.contains(relayConfig.url));
  const storedRelay = relayMap.get(relayConfig.url);
  assert.equal(storedRelay.url, relayConfig.url);
  assert.equal(storedRelay.quicPort, relayConfig.quicPort);
  assert.equal(storedRelay.authToken, relayConfig.authToken);
  assert.deepEqual(relayMap.urls(), [relayConfig.url]);
  assert.ok(relayMap.remove(relayConfig.url));
  assert.ok(relayMap.isEmpty());
  RelayMode.disabled();
  RelayMode.defaultMode();
  RelayMode.staging();
  RelayMode.custom(relayMap);
  RelayMode.customFromUrls(['https://relay.example.org/']);

  const endpoint = await bindLoopback(iroh);
  assert.ok(endpoint.id().toString().length > 0);
  assert.ok(endpoint.addr().id().equals(endpoint.id()));
  assert.ok(endpoint.boundSockets().length > 0);
  assert.deepEqual(endpoint.secretKey().public().toBytes(), endpoint.id().toBytes());

  const ticket = EndpointTicket.fromAddr(endpoint.addr());
  const ticketString = ticket.toString();
  assert.ok(ticketString.startsWith('endpoint'));
  const parsedTicket = EndpointTicket.fromString(ticketString);
  assert.ok(parsedTicket.endpointAddr().id().equals(endpoint.id()));
  assert.throws(() => EndpointTicket.fromString('not-a-ticket'));

  const addrWatch = endpoint.watchAddr(() => {});
  const relayWatch = endpoint.watchHomeRelay(() => {});
  const networkWatch = endpoint.watchNetworkChange(() => {});
  await addrWatch.stop();
  await relayWatch.stop();
  await networkWatch.stop();
  await endpoint.close();
  assert.ok(endpoint.isClosed());

  const consumedBuilder = Endpoint.builder();
  presetMinimal(consumedBuilder);
  const consumedEndpoint = await consumedBuilder.bind();
  await consumedEndpoint.close();
  await assert.rejects(() => consumedBuilder.bind(), /already consumed/);

  const server = await bindLoopback(iroh);
  const serverTask = (async () => {
    const incoming = await server.acceptNext();
    assert.ok(incoming);
    const conn = await (await incoming.accept()).connect();
    assert.deepEqual(conn.alpn(), ALPN);
    const bi = await conn.acceptBi();
    const received = await bi.recv.readToEnd(64);
    assert.equal(Buffer.from(received).toString('utf8'), 'hello iroh');
    await bi.send.writeAll(received);
    await bi.send.finish();
    const datagram = await conn.readDatagram();
    conn.sendDatagram(datagram);
    await conn.closed();
  })();
  const client = await bindLoopback(iroh);
  const conn = await client.connect(server.addr(), ALPN);
  assert.ok(conn.remoteId().equals(server.id()));
  assert.ok(conn.paths().length > 0);
  const pathsWatch = conn.watchPaths(() => {});
  const pathEventsWatch = conn.watchPathEvents(() => {});
  await pathsWatch.stop();
  await pathEventsWatch.stop();
  const bi = await conn.openBi();
  await bi.send.writeAll(Array.from(Buffer.from('hello iroh', 'utf8')));
  await bi.send.finish();
  const echoed = await bi.recv.readToEnd(64);
  assert.equal(Buffer.from(echoed).toString('utf8'), 'hello iroh');
  conn.sendDatagram(Array.from(Buffer.from('ping', 'utf8')));
  const pong = await conn.readDatagram();
  assert.equal(Buffer.from(pong).toString('utf8'), 'ping');
  assert.ok(conn.stats().udpTxDatagrams > 0);
  conn.close(0n, Array.from(Buffer.from('bye', 'utf8')));
  await serverTask;
  await client.close();
  await server.close();

  const servicesEndpoint = await bindLoopback(iroh);
  await assert.rejects(ServicesClient.create(servicesEndpoint, {}));
  await assert.rejects(
    ServicesClient.create(servicesEndpoint, {
      apiSecret: FAKE_API_SECRET,
      apiSecretFromEnv: true,
    }),
  );
  assert.throws(() => presetIrohServices(Endpoint.builder(), { relays: ['https://relay.example.org/'] }));
  assert.throws(() =>
    presetIrohServices(Endpoint.builder(), {
      relays: ['https://relay.example.org/'],
      apiSecret: FAKE_API_SECRET,
      apiSecretFromEnv: true,
    }),
  );
  await servicesEndpoint.close();

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.includes(join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  return {
    result: {
      packageManifest: true,
      keys: true,
      relay: true,
      endpoint: true,
      watch: true,
      localEcho: true,
      localDatagram: true,
      servicesValidation: true,
    },
    assets: [],
  };
}
