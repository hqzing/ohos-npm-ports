import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@confluentinc/kafka-javascript';
const portPackage = '@ohos-npm-ports/confluentinc-kafka-javascript';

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
  return withTimeout(
    new Promise((resolve) => client.disconnect(() => resolve())),
    15000,
    'disconnect',
  );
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

function deliverySlot() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export default async function test({ projectDir, resolvePackage, requirePackage, mode, version, revision }) {
  const pkg = JSON.parse(
    readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'),
  );
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const loader = resolvePackage(`${upstream}/librdkafka.js`);
    const prebuilt = join(
      dirname(loader),
      'prebuilds',
      `${process.platform}-${process.arch}`,
      `confluent-kafka-javascript-${process.versions.modules}.node`,
    );
    assert.ok(existsSync(prebuilt), `missing packaged prebuild: ${prebuilt}`);
    if (process.platform === 'win32') {
      for (const library of [
        'libcrypto-3-x64.dll',
        'libcurl.dll',
        'librdkafka.dll',
        'librdkafkacpp.dll',
        'libssl-3-x64.dll',
        'msvcp140.dll',
        'vcruntime140.dll',
        'z.dll',
        'zstd.dll',
      ]) {
        assert.ok(existsSync(join(dirname(prebuilt), library)), `missing Windows runtime library: ${library}`);
      }
    }
  }

  const sdk = requirePackage(upstream);
  assert.equal(typeof sdk.Producer, 'function');
  assert.equal(typeof sdk.KafkaConsumer, 'function');
  assert.equal(typeof sdk.AdminClient.create, 'function');
  assert.equal(typeof sdk.AdminClient.createFrom, 'function');
  assert.equal(typeof sdk.KafkaJS.Kafka, 'function');
  assert.equal(sdk.librdkafkaVersion, pkg.librdkafka);
  const featureList = sdk.features;
  for (const feature of ['gzip', 'snappy', 'ssl', 'sasl', 'lz4', 'zstd']) {
    assert.ok(featureList.includes(feature), `librdkafka feature missing: ${feature}`);
  }

  const topic = 'ohos-port-topic';
  const payload = Buffer.from('hello-openharmony');
  const delivery = deliverySlot();
  const producer = new sdk.Producer({
    'bootstrap.servers': 'localhost:1',
    'test.mock.num.brokers': 1,
    'acks': 'all',
    'compression.codec': 'gzip',
    dr_cb: (err, report) => (err ? delivery.reject(err) : delivery.resolve(report)),
  });

  let consumer;
  let kafkaJsProducer;
  let report;
  let message;
  let header;
  let topicsAfter;
  let kafkaJsResult;
  try {
    const metadata = await connectClient(producer);
    assert.equal(metadata.brokers.length, 1);
    const broker = metadata.brokers[0];
    assert.equal(typeof broker.host, 'string');
    assert.equal(typeof broker.port, 'number');
    const bootstrap = `${broker.host}:${broker.port}`;

    const admin = sdk.AdminClient.createFrom(producer);
    const topicsBefore = await withTimeout(
      new Promise((resolve, reject) => {
        admin.listTopics({ timeout: 5000 }, (err, topics) => (err ? reject(err) : resolve(topics)));
      }),
      15000,
      'listTopics before produce',
    );
    assert.ok(Array.isArray(topicsBefore));
    assert.ok(!topicsBefore.includes(topic));

    const headers = [{ 'x-header': Buffer.from('header-value') }];
    assert.equal(
      producer.produce(topic, 0, payload, 'key-1', 1234567890, 'opaque-1', headers),
      true,
    );
    await flushProducer(producer);
    report = await withTimeout(delivery.promise, 15000, 'delivery report');
    assert.equal(report.topic, topic);
    assert.equal(report.partition, 0);
    assert.equal(report.offset, 0);
    assert.equal(report.key.toString(), 'key-1');
    assert.equal(report.opaque, 'opaque-1');
    assert.equal(report.size, payload.length);

    topicsAfter = await withTimeout(
      new Promise((resolve, reject) => {
        admin.listTopics({ timeout: 5000 }, (err, topics) => (err ? reject(err) : resolve(topics)));
      }),
      15000,
      'listTopics after produce',
    );
    assert.ok(topicsAfter.includes(topic));

    consumer = new sdk.KafkaConsumer({
      'bootstrap.servers': bootstrap,
      'group.id': 'ohos-port-group',
      'auto.offset.reset': 'earliest',
      'enable.auto.commit': false,
    });
    consumer.setDefaultConsumeTimeout(10000);
    await connectClient(consumer);
    consumer.assign([{ topic, partition: 0, offset: 'earliest' }]);
    const messages = await withTimeout(
      new Promise((resolve, reject) => {
        consumer.consume(1, (err, batch) => (err ? reject(err) : resolve(batch)));
      }),
      15000,
      'consume',
    );
    assert.equal(messages.length, 1);
    message = messages[0];
    assert.equal(message.topic, topic);
    assert.equal(message.partition, 0);
    assert.equal(message.offset, 0);
    assert.equal(message.key.toString(), 'key-1');
    assert.equal(message.value.toString(), 'hello-openharmony');
    header = message.headers.find((entry) => Object.hasOwn(entry, 'x-header'));
    assert.ok(header, 'consumer header was not preserved');
    assert.equal(header['x-header'].toString(), 'header-value');
    await disconnectClient(consumer);
    consumer = null;

    const kafka = new sdk.KafkaJS.Kafka({
      'bootstrap.servers': bootstrap,
      'acks': 'all',
      kafkaJS: { logLevel: sdk.KafkaJS.logLevel.NOTHING },
    });
    kafkaJsProducer = kafka.producer();
    await withTimeout(kafkaJsProducer.connect(), 15000, 'KafkaJS connect');
    kafkaJsResult = await withTimeout(
      kafkaJsProducer.send({
        topic: 'ohos-port-kafkajs-topic',
        messages: [{ key: 'kjs-key', value: 'kjs-value', headers: { 'kjs-header': 'kjs-value' } }],
      }),
      15000,
      'KafkaJS send',
    );
    assert.equal(kafkaJsResult.length, 1);
    assert.equal(kafkaJsResult[0].topicName, 'ohos-port-kafkajs-topic');
    assert.equal(Number(kafkaJsResult[0].errorCode), 0);
    assert.equal(typeof kafkaJsResult[0].baseOffset, 'string');
    await withTimeout(kafkaJsProducer.disconnect(), 15000, 'KafkaJS disconnect');
    kafkaJsProducer = null;
  } finally {
    if (kafkaJsProducer) {
      await kafkaJsProducer.disconnect();
    }
    if (consumer) {
      await disconnectClient(consumer);
    }
    await disconnectClient(producer);
  }

  const codecs = {};
  for (const codec of ['snappy', 'lz4', 'zstd']) {
    const codecDelivery = deliverySlot();
    const codecProducer = new sdk.Producer({
      'bootstrap.servers': 'localhost:1',
      'test.mock.num.brokers': 1,
      'acks': 'all',
      'compression.codec': codec,
      dr_cb: (err, codecReport) =>
        (err ? codecDelivery.reject(err) : codecDelivery.resolve(codecReport)),
    });
    try {
      const metadata = await connectClient(codecProducer);
      assert.equal(metadata.brokers.length, 1);
      const codecTopic = `ohos-port-${codec}-topic`;
      const codecPayload = Buffer.from(`payload-${codec}`);
      assert.equal(
        codecProducer.produce(codecTopic, 0, codecPayload, `${codec}-key`, 1234567890),
        true,
      );
      await flushProducer(codecProducer);
      const codecReport = await withTimeout(
        codecDelivery.promise,
        15000,
        `${codec} delivery report`,
      );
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
      features: {
        gzip: featureList.includes('gzip'),
        snappy: featureList.includes('snappy'),
        ssl: featureList.includes('ssl'),
        sasl: featureList.includes('sasl'),
        lz4: featureList.includes('lz4'),
        zstd: featureList.includes('zstd'),
      },
      admin: { topicListed: topicsAfter.includes(topic) },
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
      kafkaJs: {
        topic: kafkaJsResult[0].topicName,
        errorCode: Number(kafkaJsResult[0].errorCode),
        baseOffset: kafkaJsResult[0].baseOffset,
      },
      codecs,
    },
    assets: [],
  };
}
