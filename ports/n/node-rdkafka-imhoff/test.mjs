// @test-platforms: openharmony
// @test-platform-reason: Upstream compiles librdkafka from source with desktop system dependencies and publishes a v-prefixed package.json version that does not match the registry baseline; this port ships a source-built OpenHarmony ARM64 addon with statically linked dependencies.
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const upstream = 'node-rdkafka-imhoff';
const portPackage = '@ohos-npm-ports/node-rdkafka-imhoff';
const prebuildRelative = 'prebuilds/openharmony-arm64/node-librdkafka.node';

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function connectClient(client) {
  return withTimeout(
    new Promise((resolveConnect, reject) => {
      client.connect({ timeout: 10000 }, (err, data) => (err ? reject(err) : resolveConnect(data)));
    }),
    15000,
    'connect',
  );
}

function disconnectClient(client) {
  return withTimeout(
    new Promise((resolveDisconnect) => client.disconnect(() => resolveDisconnect())),
    15000,
    'disconnect',
  );
}

function flushProducer(producer) {
  return withTimeout(
    new Promise((resolveFlush, reject) => {
      producer.flush(5000, (err) => (err ? reject(err) : resolveFlush()));
    }),
    15000,
    'flush',
  );
}

function deliverySlot() {
  let resolveDelivery;
  let rejectDelivery;
  const promise = new Promise((res, rej) => {
    resolveDelivery = res;
    rejectDelivery = rej;
  });
  return { promise, resolve: resolveDelivery, reject: rejectDelivery };
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony prebuild must be ELF');
  assert.equal(header[4], 2, 'OpenHarmony prebuild must be 64-bit');
  assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
}

function loadedSharedObjects() {
  return process.report.getReport().sharedObjects.map((file) => resolve(file).replaceAll('\\', '/'));
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const prebuiltPath = join(packageDir, ...prebuildRelative.split('/'));
  assert.ok(existsSync(prebuiltPath), `missing packaged prebuild: ${prebuiltPath}`);
  assertAarch64Elf(prebuiltPath);
  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'install and build scripts must be removed');
    assert.equal(pkg.dependencies?.nan, undefined, 'nan build dependency must be removed');
    assert.ok(pkg.dependencies?.bindings, 'bindings fallback dependency must remain');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'), 'prebuilds must be published');
    assert.ok(pkg.files.includes('librdkafka.js'), 'librdkafka.js must be published');
    assert.ok(pkg.files.includes('lib'), 'lib must be published');
    assert.ok(!existsSync(join(packageDir, 'build')), 'OpenHarmony package must not carry local build outputs');
  }
  const loaderSource = readFileSync(join(packageDir, 'librdkafka.js'), 'utf8');
  assert.ok(loaderSource.includes('prebuilds'), 'loader must look for packaged prebuilds');
  assert.ok(loaderSource.includes("require('bindings')('node-librdkafka')"), 'loader must keep the bindings fallback');

  const sdk = requirePackage(upstream);
  assert.equal(typeof sdk.Producer, 'function');
  assert.equal(typeof sdk.KafkaConsumer, 'function');
  assert.equal(typeof sdk.HighLevelProducer, 'function');
  assert.equal(typeof sdk.AdminClient.create, 'function');
  assert.equal(typeof sdk.createReadStream, 'function');
  assert.equal(typeof sdk.createWriteStream, 'function');
  assert.equal(typeof sdk.Topic, 'function');
  assert.equal(typeof sdk.CODES.ERRORS, 'object');
  assert.equal(sdk.librdkafkaVersion, pkg.librdkafka);
  const featureList = [...sdk.features];
  for (const feature of ['gzip', 'snappy', 'ssl', 'sasl', 'lz4', 'zstd']) {
    assert.ok(featureList.includes(feature), `missing librdkafka feature: ${feature}`);
  }
  assert.ok(
    loadedSharedObjects().includes(resolve(prebuiltPath).replaceAll('\\', '/')),
    `loader did not select the packaged OpenHarmony prebuild: ${prebuiltPath}`,
  );
  const directAddon = requirePackage(prebuiltPath);
  assert.equal(typeof directAddon.Producer, 'function');
  assert.equal(typeof directAddon.KafkaConsumer, 'function');
  assert.equal(typeof directAddon.AdminClient, 'function');

  const topic = 'ohos-port-topic';
  const payload = Buffer.from('hello-openharmony');
  const delivery = deliverySlot();
  const producer = new sdk.Producer({
    'metadata.broker.list': 'localhost:1',
    'test.mock.num.brokers': 1,
    'acks': 'all',
    'compression.codec': 'gzip',
    'dr_cb': (err, report) => (err ? delivery.reject(err) : delivery.resolve(report)),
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

    const headers = [{ 'x-header': Buffer.from('header-value') }];
    assert.equal(producer.produce(topic, 0, payload, 'key-1', 1234567890, 'opaque-1', headers), true);
    await flushProducer(producer);
    report = await withTimeout(delivery.promise, 15000, 'delivery report');
    assert.equal(report.topic, topic);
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
    consumer.setDefaultConsumeTimeout(10000);
    await connectClient(consumer);
    consumer.assign([{ topic, partition: 0, offset: 'earliest' }]);
    const messages = await withTimeout(
      new Promise((resolveConsume, reject) => {
        consumer.consume(1, (err, batch) => (err ? reject(err) : resolveConsume(batch)));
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
    assert.equal(message.timestamp, 1234567890);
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
    const codecDelivery = deliverySlot();
    const codecProducer = new sdk.Producer({
      'metadata.broker.list': 'localhost:1',
      'test.mock.num.brokers': 1,
      'acks': 'all',
      'compression.codec': codec,
      'dr_cb': (err, codecReport) =>
        (err ? codecDelivery.reject(err) : codecDelivery.resolve(codecReport)),
    }, {});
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
      loader: {
        prebuild: prebuildRelative,
        loaded: true,
      },
      features: {
        gzip: featureList.includes('gzip'),
        snappy: featureList.includes('snappy'),
        ssl: featureList.includes('ssl'),
        sasl: featureList.includes('sasl'),
        lz4: featureList.includes('lz4'),
        zstd: featureList.includes('zstd'),
      },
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
        timestamp: message.timestamp,
        header: header['x-header'].toString(),
      },
      codecs,
    },
    assets: [],
  };
}
