// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 4.1.2 binding.gyp passes project-relative Windows library include paths that MSBuild resolves under build/, so the upstream Windows baseline cannot compile rdkafkacpp_int.h; the port fixes those paths and Windows installation is covered by the generic install matrix.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const upstream = '@platformatic/rdkafka';
const portPackage = '@ohos-npm-ports/platformatic-rdkafka';

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function connectClient(client) {
  return withTimeout(
    new Promise((resolve, reject) => {
      client.connect({ timeout: 10000 }, (err, data) => (err ? reject(err) : resolve(data)));
    }),
    15000,
    'connect',
  );
}

function disconnectClient(client) {
  return withTimeout(new Promise((resolve) => client.disconnect(() => resolve())), 15000, 'disconnect');
}

function flushProducer(producer) {
  return withTimeout(
    new Promise((resolve, reject) => {
      producer.flush(5000, (err) => (err ? reject(err) : resolve()));
    }),
    15000,
    'flush',
  );
}

function waitForDelivery(producer, label) {
  const report = new Promise((resolve, reject) => {
    producer.once('delivery-report', (err, data) => (err ? reject(err) : resolve(data)));
  });
  const poller = setInterval(() => {
    try {
      producer.poll();
    } catch {
      // The disconnect path may race with the polling interval.
    }
  }, 20);
  return withTimeout(report, 15000, `${label} delivery`).finally(() => clearInterval(poller));
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const prebuilt = join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`, 'node-librdkafka.node');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(existsSync(prebuilt), `missing packaged prebuild: ${prebuilt}`);
    const stat = lstatSync(prebuilt);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    const header = readFileSync(prebuilt).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
    assert.ok(!existsSync(join(packageDir, 'build')), 'OpenHarmony package must not keep a build directory');
    assert.equal(pkg.scripts?.install, 'node install.js');
  }

  const sdk = requirePackage(upstream);
  assert.equal(typeof sdk.Producer, 'function');
  assert.equal(typeof sdk.HighLevelProducer, 'function');
  assert.equal(typeof sdk.KafkaConsumer, 'function');
  assert.equal(typeof sdk.AdminClient.create, 'function');
  assert.equal(typeof sdk.Topic, 'function');
  assert.equal(typeof sdk.createReadStream, 'function');
  assert.equal(typeof sdk.createWriteStream, 'function');
  assert.equal(sdk.librdkafkaVersion, pkg.librdkafka);
  assert.throws(() => new sdk.Producer());

  const requiredFeatures = ['gzip', 'snappy', 'ssl', 'sasl', 'lz4', 'zstd'];
  const featureFlags = {};
  for (const feature of requiredFeatures) {
    featureFlags[feature] = sdk.features.includes(feature);
    assert.ok(featureFlags[feature], `librdkafka feature missing: ${feature}`);
  }
  for (const feature of ['sasl_plain', 'sasl_scram', 'sasl_oauthbearer']) {
    assert.ok(sdk.features.includes(feature), `librdkafka SASL feature missing: ${feature}`);
  }

  const loaded = process.report.getReport().sharedObjects.map((file) => resolve(file));
  const addonFile = loaded.find((file) => basename(file) === 'node-librdkafka.node');
  assert.ok(addonFile, 'native addon was not loaded');
  if (process.platform === 'openharmony') {
    const expected = resolve(prebuilt);
    assert.equal(addonFile, expected, `loader did not load the packaged prebuild: ${addonFile}`);
  }

  const TopicPartition = requirePackage(`${upstream}/lib/topic-partition`);
  const topicPartition = new TopicPartition('topic', 0, 'beginning');
  assert.equal(topicPartition.topic, 'topic');
  assert.equal(topicPartition.partition, 0);
  assert.equal(topicPartition.offset, sdk.Topic.OFFSET_BEGINNING);

  const payload = Buffer.from('hello-openharmony');
  const producer = new sdk.Producer({
    'metadata.broker.list': 'localhost:1',
    'test.mock.num.brokers': 1,
    'client.id': 'ohos-port-producer',
    'acks': 'all',
    'compression.codec': 'gzip',
    dr_cb: true,
  }, {});
  let consumer;
  let report;
  let message;
  let header;
  try {
    const metadata = await connectClient(producer);
    assert.equal(metadata.brokers.length, 1);
    const broker = metadata.brokers[0];
    assert.equal(typeof broker.host, 'string');
    assert.equal(typeof broker.port, 'number');
    const bootstrap = `${broker.host}:${broker.port}`;

    const admin = sdk.AdminClient.create({ 'metadata.broker.list': bootstrap });
    assert.equal(typeof admin.createTopic, 'function');
    assert.equal(typeof admin.deleteTopic, 'function');
    admin.disconnect();

    const delivery = waitForDelivery(producer, 'gzip');
    const headers = [{ 'x-header': Buffer.from('header-value') }];
    assert.equal(
      producer.produce('ohos-port-topic', 0, payload, 'key-1', 1234567890, 'opaque-1', headers),
      true,
    );
    await flushProducer(producer);
    report = await delivery;
    assert.equal(report.topic, 'ohos-port-topic');
    assert.equal(report.partition, 0);
    assert.equal(report.offset, 0);
    assert.equal(report.key.toString(), 'key-1');
    assert.equal(report.opaque, 'opaque-1');
    assert.equal(report.size, payload.length);

    consumer = new sdk.KafkaConsumer({
      'metadata.broker.list': bootstrap,
      'group.id': 'ohos-port-group',
      'auto.offset.reset': 'earliest',
      'enable.auto.commit': false,
    }, {});
    consumer.setDefaultConsumeTimeout(1000);
    await connectClient(consumer);
    consumer.assign([{ topic: 'ohos-port-topic', partition: 0, offset: 'earliest' }]);
    for (let attempt = 0; attempt < 20 && !message; attempt += 1) {
      const messages = await withTimeout(
        new Promise((resolveMessages, reject) => {
          consumer.consume(1, (err, batch) => (err ? reject(err) : resolveMessages(batch)));
        }),
        5000,
        'consume',
      );
      if (messages.length) message = messages[0];
    }
    assert.ok(message, 'consumer did not receive the produced message');
    assert.equal(message.topic, 'ohos-port-topic');
    assert.equal(message.partition, 0);
    assert.equal(message.offset, 0);
    assert.equal(message.key.toString(), 'key-1');
    assert.equal(message.value.toString(), 'hello-openharmony');
    header = message.headers.find((entry) => Object.hasOwn(entry, 'x-header'));
    assert.ok(header, 'consumer header was not preserved');
    assert.equal(header['x-header'].toString(), 'header-value');
    await disconnectClient(consumer);
    consumer = null;
  } finally {
    if (consumer) {
      await disconnectClient(consumer);
    }
    await disconnectClient(producer);
  }

  const codecs = {};
  for (const codec of ['snappy', 'lz4', 'zstd']) {
    const codecProducer = new sdk.Producer({
      'metadata.broker.list': 'localhost:1',
      'test.mock.num.brokers': 1,
      'acks': 'all',
      'compression.codec': codec,
      dr_cb: true,
    }, {});
    try {
      const metadata = await connectClient(codecProducer);
      assert.equal(metadata.brokers.length, 1);
      const codecTopic = `ohos-port-${codec}-topic`;
      const codecPayload = Buffer.from(`payload-${codec}`);
      const delivery = waitForDelivery(codecProducer, codec);
      assert.equal(
        codecProducer.produce(codecTopic, 0, codecPayload, `${codec}-key`, 1234567890),
        true,
      );
      await flushProducer(codecProducer);
      const codecReport = await delivery;
      assert.equal(codecReport.topic, codecTopic);
      assert.equal(codecReport.partition, 0);
      assert.equal(codecReport.offset, 0);
      assert.equal(codecReport.key.toString(), `${codec}-key`);
      assert.equal(codecReport.size, codecPayload.length);
      codecs[codec] = {
        topic: codecReport.topic,
        partition: codecReport.partition,
        offset: codecReport.offset,
        size: codecReport.size,
      };
    } finally {
      await disconnectClient(codecProducer);
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      librdkafkaVersion: sdk.librdkafkaVersion,
      features: featureFlags,
      producer: {
        topic: report.topic,
        partition: report.partition,
        offset: report.offset,
        key: report.key.toString(),
        opaque: report.opaque,
        size: report.size,
      },
      consumer: {
        topic: message.topic,
        partition: message.partition,
        offset: message.offset,
        key: message.key.toString(),
        value: message.value.toString(),
        header: header['x-header'].toString(),
      },
      admin: { connected: true },
      codecs,
    },
    assets: [],
  };
}
