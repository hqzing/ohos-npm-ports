import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = 'pulsar-client';
const portPackage = '@ohos-npm-ports/pulsar-client';
const requireCache = createRequire(import.meta.url).cache;

const prebuildPlatforms = [
  'darwin-unknown-arm64',
  'darwin-unknown-x64',
  'linux-glibc-arm64',
  'linux-glibc-x64',
  'linux-musl-arm64',
  'linux-musl-x64',
  'win32-unknown-ia32',
  'win32-unknown-x64',
  'openharmony-arm64',
];

function testMessageId(Pulsar) {
  const earliest = Pulsar.MessageId.earliest();
  const latest = Pulsar.MessageId.latest();
  assert.equal(typeof earliest.serialize, 'function');
  const serialized = earliest.serialize();
  assert.ok(Buffer.isBuffer(serialized) && serialized.length > 0);
  const deserialized = Pulsar.MessageId.deserialize(serialized);
  assert.equal(deserialized.toString(), earliest.toString());
  assert.notEqual(latest.toString(), earliest.toString());
}

function testAuthenticationAndSchema(Pulsar) {
  const basic = new Pulsar.AuthenticationBasic({ username: 'user', password: 'secret' });
  const token = new Pulsar.AuthenticationToken({ token: 'port-test-token' });
  const tls = new Pulsar.AuthenticationTls({
    certificatePath: '/tmp/port-test-cert.pem',
    privateKeyPath: '/tmp/port-test-key.pem',
  });
  assert.ok(basic && token && tls);
  const root = Pulsar.ProtobufNativeSchema.createRootFromJson({
    nested: { TestMessage: { fields: { id: { type: 'int32', id: 1 } } } },
  });
  const schema = Pulsar.ProtobufNativeSchema.createSchemaInfoFromRoot({
    root,
    rootMessageTypeName: 'TestMessage',
    rootFileDescriptorName: 'test.proto',
  });
  assert.equal(schema.schemaType, 'ProtobufNative');
  assert.equal(schema.name, 'TestMessage');
  assert.ok(schema.schema.length > 0);
}

async function testClientLifecycle(Pulsar, basic) {
  const client = new Pulsar.Client({
    serviceUrl: 'pulsar://127.0.0.1:1',
    operationTimeoutSeconds: 1,
    authentication: basic,
  });
  const failoverClient = new Pulsar.Client({
    serviceUrlProvider: {
      primary: 'pulsar://127.0.0.1:1',
      secondary: ['pulsar://127.0.0.1:2'],
      checkIntervalMs: 500,
      failoverThreshold: 1,
      switchBackThreshold: 1,
    },
  });
  assert.throws(() => new Pulsar.Client({}), /Service URL is required/);
  assert.throws(
    () => new Pulsar.Client({
      serviceUrl: 'pulsar://127.0.0.1:1',
      serviceUrlProvider: {
        primary: 'pulsar://127.0.0.1:1',
        secondary: ['pulsar://127.0.0.1:2'],
      },
    }),
    /Only one of serviceUrl or serviceUrlProvider/,
  );
  await assert.rejects(() => client.createProducer({}), /Topic is required/);
  await assert.rejects(
    () => client.subscribe({ subscription: 'sub' }),
    /Topic, topics or topicsPattern is required/,
  );
  await assert.rejects(
    () => client.subscribe({ topic: 'persistent://public/default/test' }),
    /Subscription is required/,
  );
  assert.equal(await client.close(), null);
  assert.equal(await failoverClient.close(), null);
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('pulsar-client/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const certPath = join(packageDir, 'src', 'cert.pem');
  assert.ok(existsSync(certPath), 'missing packaged src/cert.pem');
  assert.match(readFileSync(certPath, 'utf8'), /-----BEGIN CERTIFICATE-----/);

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.binary, undefined);
    for (const name of ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'prepublishOnly']) {
      assert.equal(pkg.scripts?.[name], undefined, `unexpected lifecycle script: ${name}`);
    }
    for (const name of ['@mapbox/node-pre-gyp', 'bindings', 'node-addon-api']) {
      assert.equal(pkg.dependencies?.[name], undefined, `unexpected dependency: ${name}`);
    }
    assert.ok(pkg.dependencies?.protobufjs, 'protobufjs dependency must remain');
    assert.equal(existsSync(join(packageDir, 'binding.gyp')), false);
    for (const platform of prebuildPlatforms) {
      const prebuild = join(packageDir, 'prebuilds', platform, 'pulsar.node');
      assert.ok(existsSync(prebuild), `missing prebuild: ${platform}`);
    }
    const openharmonyDir = join(packageDir, 'prebuilds', 'openharmony-arm64');
    assert.ok(lstatSync(resolve(openharmonyDir, 'pulsar.node')).isFile(), 'OpenHarmony addon must be a regular file');
    assert.ok(lstatSync(resolve(openharmonyDir, 'libpulsar.so')).isFile(), 'bundled libpulsar.so must be a regular file');
  }

  const Pulsar = requirePackage('pulsar-client');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const openharmonyDir = join(packageDir, 'prebuilds', 'openharmony-arm64');
    const addonPath = resolve(openharmonyDir, 'pulsar.node');
    const pulsarLibrary = resolve(openharmonyDir, 'libpulsar.so');
    assert.ok(
      Object.keys(requireCache).includes(addonPath),
      'loader did not load the packaged OpenHarmony addon',
    );
    const maps = readFileSync('/proc/self/maps', 'utf8');
    assert.ok(maps.includes(pulsarLibrary), 'bundled libpulsar.so was not loaded');
    assert.ok(maps.includes(resolve(openharmonyDir, 'libprotobuf.so')), 'bundled libprotobuf was not loaded');
  }
  assert.equal(typeof Pulsar.Client, 'function');
  assert.equal(typeof Pulsar.Message, 'function');
  assert.equal(typeof Pulsar.MessageId, 'function');
  assert.equal(typeof Pulsar.CryptoKeyReader, 'function');
  assert.equal(typeof Pulsar.AuthenticationTls, 'function');
  assert.equal(typeof Pulsar.AuthenticationAthenz, 'function');
  assert.equal(typeof Pulsar.AuthenticationToken, 'function');
  assert.equal(typeof Pulsar.AuthenticationOauth2, 'function');
  assert.equal(typeof Pulsar.AuthenticationBasic, 'function');
  assert.equal(typeof Pulsar.ProtobufNativeSchema.createSchemaInfoFromRoot, 'function');
  assert.deepEqual(
    { DEBUG: Pulsar.LogLevel.DEBUG, INFO: Pulsar.LogLevel.INFO, WARN: Pulsar.LogLevel.WARN, ERROR: Pulsar.LogLevel.ERROR },
    { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 },
  );
  assert.equal(Pulsar.LogLevel.toString(Pulsar.LogLevel.INFO), 'INFO');
  Pulsar.Client.setLogHandler(null);

  testMessageId(Pulsar);
  testAuthenticationAndSchema(Pulsar);
  const basic = new Pulsar.AuthenticationBasic({ username: 'user', password: 'secret' });
  await testClientLifecycle(Pulsar, basic);

  return {
    result: {
      native: true,
      certPem: true,
      messageId: true,
      authentication: true,
      protobufSchema: true,
      clientLifecycle: true,
    },
    assets: [],
  };
}
