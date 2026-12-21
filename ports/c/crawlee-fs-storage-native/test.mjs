import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@crawlee/fs-storage-native';
const portPackage = '@ohos-npm-ports/crawlee-fs-storage-native';
const nativeBinary = 'fs-storage-native.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

async function readWebStream(stream) {
  const reader = stream.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const packageRoot = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal('scripts' in pkg, false, 'published manifest must not retain build-only scripts');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 8, 'desktop optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const binaryPath = join(packageRoot, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const api = await importPackage(upstream);
  const required = requirePackage(upstream);
  for (const name of [
    'FileSystemDatasetClient',
    'FileSystemKeyValueStoreClient',
    'FileSystemRequestQueueClient',
  ]) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
    assert.equal(typeof required[name], 'function', `require() missing export ${name}`);
  }
  assert.equal(api.NONE_CONTENT_TYPE, 'application/x-none');
  assert.equal(required.NONE_CONTENT_TYPE, api.NONE_CONTENT_TYPE);

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedBindings.length > 0, 'native binding was not loaded through require/import');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(
      loadedBindings.includes(join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const tempRoot = await mkdtemp(join(tmpdir(), 'crawlee-fs-storage-native-port-'));
  try {
    // Dataset client
    const dataset = await api.FileSystemDatasetClient.open(
      null,
      'port-dataset',
      null,
      join(tempRoot, 'storage'),
    );
    await dataset.pushData({ name: 'Alice', age: 30, tags: ['a', 'b'], nested: { ok: true } });
    await dataset.pushData([
      { name: 'Bob', age: 25 },
      { name: 'Charlie', age: 35 },
    ]);
    const datasetMeta = await dataset.getMetadata();
    assert.equal(datasetMeta.itemCount, 3);
    assert.equal(datasetMeta.name, 'port-dataset');
    assert.ok(datasetMeta.id.length > 0);
    for (const field of ['createdAt', 'modifiedAt', 'accessedAt']) {
      assert.ok(datasetMeta[field] instanceof Date, `dataset metadata ${field} must be a Date`);
      assert.equal(Number.isNaN(datasetMeta[field].getTime()), false);
    }
    const firstPage = await dataset.getData(0, 2, false, false);
    assert.equal(firstPage.count, 2);
    assert.equal(firstPage.total, 3);
    assert.equal(firstPage.desc, false);
    assert.deepEqual(firstPage.items.map((item) => item.name), ['Alice', 'Bob']);
    const secondPage = await dataset.getData(2, 2, false, false);
    assert.equal(secondPage.count, 1);
    assert.deepEqual(secondPage.items, [{ name: 'Charlie', age: 35 }]);
    const descending = await dataset.getData(0, 3, true, false);
    assert.deepEqual(descending.items.map((item) => item.name), ['Charlie', 'Bob', 'Alice']);
    const unpaged = await dataset.getData();
    assert.equal(unpaged.items.length, 3);
    await assert.rejects(
      () => api.FileSystemDatasetClient.open(null, 'dup-name', 'dup-alias', join(tempRoot, 'storage')),
      /At most one of/,
    );
    const byName = await api.FileSystemDatasetClient.open(
      null,
      'port-dataset',
      null,
      join(tempRoot, 'storage'),
    );
    assert.equal((await byName.getMetadata()).itemCount, 3);
    const byId = await api.FileSystemDatasetClient.open(
      datasetMeta.id,
      null,
      null,
      join(tempRoot, 'storage'),
    );
    assert.equal((await byId.getMetadata()).itemCount, 3);
    const aliased = await api.FileSystemDatasetClient.open(
      null,
      null,
      'port-alias',
      join(tempRoot, 'storage'),
    );
    assert.equal((await aliased.getMetadata()).name, undefined);
    assert.ok(existsSync(join(tempRoot, 'storage', 'datasets', 'port-alias')));
    await dataset.purge();
    assert.equal((await dataset.getMetadata()).itemCount, 0);
    assert.ok(existsSync(dataset.pathToMetadata));
    await dataset.pushData({ x: 1 });
    await dataset.dropStorage();
    assert.equal(existsSync(dataset.pathToDataset), false);

    // Key-value store client
    const kvs = await api.FileSystemKeyValueStoreClient.open(
      null,
      'port-kvs',
      null,
      join(tempRoot, 'storage'),
    );
    const kvsMeta = await kvs.getMetadata();
    assert.equal(kvsMeta.name, 'port-kvs');
    assert.ok(kvsMeta.createdAt instanceof Date);
    const jsonPayload = Buffer.from(JSON.stringify({ hello: 'world' }));
    await kvs.setValue('my-key', jsonPayload, 'application/json');
    const jsonRecord = await kvs.getValue('my-key');
    assert.equal(jsonRecord.key, 'my-key');
    assert.equal(jsonRecord.contentType, 'application/json');
    assert.equal(jsonRecord.size, jsonPayload.length);
    assert.ok(Buffer.isBuffer(jsonRecord.value));
    assert.deepEqual(JSON.parse(jsonRecord.value.toString('utf8')), { hello: 'world' });
    const binaryPayload = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x89, 0xff]);
    await kvs.setValue('binary-key', binaryPayload);
    const binaryRecord = await kvs.getValue('binary-key');
    assert.equal(binaryRecord.contentType, 'application/octet-stream');
    assert.deepEqual(binaryRecord.value, binaryPayload);
    assert.equal(await kvs.recordExists('binary-key'), true);
    await kvs.deleteValue('binary-key');
    assert.equal(await kvs.recordExists('binary-key'), false);
    assert.equal(await kvs.getValue('binary-key'), undefined);
    await kvs.setValue('path/to/key with spaces', Buffer.from('value'), 'text/plain');
    assert.equal((await kvs.getValue('path/to/key with spaces')).value.toString('utf8'), 'value');
    const boundPayload = Buffer.from(JSON.stringify({ x: 1 }));
    await kvs.setValue('INPUT', boundPayload, 'application/json', 'input.json');
    assert.ok(existsSync(join(kvs.pathToKvs, 'input.json')));
    assert.equal(existsSync(join(kvs.pathToKvs, 'INPUT')), false);
    assert.equal(await kvs.getPublicUrl('INPUT'), `file://${join(kvs.pathToKvs, 'input.json')}`);
    await assert.rejects(
      () => kvs.setValue('INPUT', boundPayload, 'application/json', '../escape'),
      /single path component/,
    );
    const listKvs = await api.FileSystemKeyValueStoreClient.open(
      null,
      'list-kvs',
      null,
      join(tempRoot, 'storage'),
    );
    await listKvs.setValue('alpha', Buffer.from('1'));
    await listKvs.setValue('beta', Buffer.from('2'));
    await listKvs.setValue('gamma', Buffer.from('3'));
    const page1 = await listKvs.listKeys(null, 2);
    assert.deepEqual(page1.items.map((item) => item.key), ['alpha', 'beta']);
    assert.equal(page1.count, 2);
    assert.equal(page1.limit, 2);
    assert.equal(page1.exclusiveStartKey, undefined);
    assert.equal(page1.isTruncated, true);
    assert.equal(page1.nextExclusiveStartKey, 'beta');
    const page2 = await listKvs.listKeys(page1.nextExclusiveStartKey, 2);
    assert.deepEqual(page2.items.map((item) => item.key), ['gamma']);
    assert.equal(page2.count, 1);
    assert.equal(page2.exclusiveStartKey, 'beta');
    assert.equal(page2.isTruncated, false);
    assert.equal(page2.nextExclusiveStartKey, undefined);
    await assert.rejects(
      () => listKvs.listKeys('does-not-exist', 1000),
      /exclusiveStartKey "does-not-exist" was not found/,
    );
    await listKvs.setValue('foo:1', Buffer.from('1'));
    await listKvs.setValue('foo:2', Buffer.from('2'));
    const prefixed = await listKvs.listKeys(null, 1000, 'foo:');
    assert.deepEqual(prefixed.items.map((item) => item.key), ['foo:1', 'foo:2']);
    await listKvs.setValue('INPUT', Buffer.from('in'), 'text/plain');
    await listKvs.setValue('other', Buffer.from('x'), 'text/plain');
    await listKvs.purge(['INPUT']);
    assert.equal(await listKvs.recordExists('INPUT'), true);
    assert.equal(await listKvs.recordExists('alpha'), false);
    assert.equal(await listKvs.recordExists('other'), false);
    assert.ok(existsSync(listKvs.pathToMetadata));
    await listKvs.purge();
    assert.equal((await listKvs.listKeys()).items.length, 0);

    const streamKvs = await api.FileSystemKeyValueStoreClient.open(
      null,
      'stream-kvs',
      null,
      join(tempRoot, 'storage'),
    );
    const streamPayload = Buffer.from('hello streaming world');
    await streamKvs.setValue('stream-key', streamPayload, 'text/plain');
    const readableInfo = await streamKvs.getValueStream('stream-key');
    assert.notEqual(readableInfo, null);
    assert.equal(readableInfo.key, 'stream-key');
    assert.equal(readableInfo.contentType, 'text/plain');
    assert.equal(readableInfo.size, streamPayload.length);
    assert.deepEqual(await readWebStream(readableInfo.stream), streamPayload);
    assert.equal(await streamKvs.getValueStream('missing-key'), null);
    const written = await streamKvs.setValueStream(
      'stream-write',
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0x00, 0x01, 0x02]));
          controller.enqueue(new Uint8Array([0x03, 0x04, 0x05]));
          controller.close();
        },
      }),
      'application/octet-stream',
    );
    assert.equal(written, undefined);
    const streamedRecord = await streamKvs.getValue('stream-write');
    assert.deepEqual(streamedRecord.value, Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]));
    await streamKvs.setValueStream(
      'STREAM_INPUT',
      new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('streamed'));
          controller.close();
        },
      }),
      'text/plain',
      'stream-input.txt',
    );
    assert.ok(existsSync(join(streamKvs.pathToKvs, 'stream-input.txt')));
    assert.equal((await streamKvs.getValue('STREAM_INPUT')).value.toString('utf8'), 'streamed');
    await assert.rejects(
      () => streamKvs.setValueStream(
        'failed-stream',
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2]));
            controller.error(new Error('stream exploded'));
          },
        }),
        'text/plain',
      ),
      /stream exploded/,
    );
    assert.equal(await streamKvs.recordExists('failed-stream'), false);

    const bareRoot = join(tempRoot, 'bare-storage');
    const bareKvs = await api.FileSystemKeyValueStoreClient.open(null, null, null, bareRoot);
    await bareKvs.setValue('tracked', Buffer.from('x'), 'text/plain');
    const barePayload = Buffer.from(JSON.stringify({ foo: 'bar' }));
    await writeFile(join(bareKvs.pathToKvs, 'INPUT.json'), barePayload);
    assert.equal(await bareKvs.getValue('INPUT.json'), undefined);
    assert.equal(await bareKvs.recordExists('INPUT.json'), false);
    const bareListing = await bareKvs.listKeys(null, 1000, null, [
      { name: 'INPUT.json', contentType: 'application/json' },
    ]);
    const bareEntry = bareListing.items.find((item) => item.key === 'INPUT.json');
    assert.notEqual(bareEntry, undefined);
    assert.equal(bareEntry.contentType, 'application/json');
    assert.equal(bareEntry.size, barePayload.length);
    const resolved = await bareKvs.resolveValue('INPUT', [
      { extension: '', contentType: '' },
      { extension: '.json', contentType: 'application/json; charset=utf-8' },
    ]);
    assert.equal(resolved.key, 'INPUT');
    assert.equal(resolved.contentType, 'application/json; charset=utf-8');
    assert.deepEqual(resolved.value, barePayload);
    assert.equal(await bareKvs.resolveExistingKey('INPUT', ['', '.json']), 'INPUT.json');
    assert.equal(await bareKvs.resolveValue('missing', [{ extension: '.json', contentType: '' }]), undefined);
    const adopted = await api.FileSystemKeyValueStoreClient.open(
      null,
      null,
      null,
      bareRoot,
      null,
      [{
        key: 'INPUT',
        files: [
          { filename: 'INPUT', contentType: 'application/octet-stream' },
          { filename: 'INPUT.json', contentType: 'application/json' },
        ],
      }],
    );
    const adoptedRecord = await adopted.getValue('INPUT');
    assert.equal(adoptedRecord.contentType, 'application/json');
    assert.ok(adoptedRecord.value.equals(barePayload));
    assert.ok((await adopted.listKeys()).items.some((item) => item.key === 'INPUT'));
    const conflictRoot = join(tempRoot, 'conflict-storage');
    const conflictBase = await api.FileSystemKeyValueStoreClient.open(null, null, null, conflictRoot);
    await writeFile(join(conflictBase.pathToKvs, 'INPUT'), Buffer.from('raw'));
    await writeFile(join(conflictBase.pathToKvs, 'INPUT.json'), Buffer.from('{}'));
    await assert.rejects(
      () => api.FileSystemKeyValueStoreClient.open(null, null, null, conflictRoot, null, [{
        key: 'INPUT',
        files: [
          { filename: 'INPUT', contentType: 'application/octet-stream' },
          { filename: 'INPUT.json', contentType: 'application/json' },
        ],
      }]),
      /INPUT, INPUT\.json/,
    );

    // Request queue client
    const rqRoot = join(tempRoot, 'rq-storage');
    const rq = await api.FileSystemRequestQueueClient.open(null, 'port-rq', null, rqRoot);
    const rqMeta = await rq.getMetadata();
    assert.equal(rqMeta.name, 'port-rq');
    assert.ok(rqMeta.createdAt instanceof Date);
    assert.equal(rqMeta.totalRequestCount, 0);
    assert.equal(await rq.isEmpty(), true);
    assert.equal(await rq.isFinished(), true);
    const added = await rq.addBatchOfRequests([
      { uniqueKey: 'req1', url: 'https://example.com/1', method: 'GET' },
      { uniqueKey: 'req2', url: 'https://example.com/2', method: 'POST' },
    ], false);
    assert.equal(added.processedRequests.length, 2);
    assert.deepEqual(added.unprocessedRequests, []);
    for (const processed of added.processedRequests) {
      assert.equal(processed.wasAlreadyPresent, false);
      assert.equal(processed.wasAlreadyHandled, false);
      assert.ok(processed.requestId.length > 0);
    }
    const duplicate = await rq.addBatchOfRequests([
      { uniqueKey: 'req1', url: 'https://example.com/1', method: 'GET' },
    ], false);
    assert.equal(duplicate.processedRequests[0].wasAlreadyPresent, true);
    const stored = await rq.getRequest('req1');
    assert.equal(stored.url, 'https://example.com/1');
    assert.ok(stored.id.length > 0);
    assert.equal(stored.orderNo, undefined);
    assert.equal(await rq.getRequest('missing'), undefined);
    assert.equal(await rq.isEmpty(), false);
    assert.equal(await rq.isFinished(), false);
    const first = await rq.fetchNextRequest();
    assert.equal(first.uniqueKey, 'req1');
    const handled = await rq.markRequestAsHandled(first);
    assert.equal(handled.uniqueKey, 'req1');
    const second = await rq.fetchNextRequest();
    assert.equal(second.uniqueKey, 'req2');
    await rq.reclaimRequest(second, false);
    const reclaimed = await rq.fetchNextRequest();
    assert.equal(reclaimed.uniqueKey, 'req2');
    await rq.markRequestAsHandled(reclaimed);
    assert.equal(await rq.isEmpty(), true);
    assert.equal(await rq.isFinished(), true);
    const reclaimedMeta = await rq.getMetadata();
    assert.equal(reclaimedMeta.handledRequestCount, 2);
    assert.equal(reclaimedMeta.totalRequestCount, 2);
    await rq.setExpectedRequestProcessingTime(30);

    const priorityRoot = join(tempRoot, 'priority-storage');
    const priorityRq = await api.FileSystemRequestQueueClient.open(null, null, null, priorityRoot);
    await priorityRq.addBatchOfRequests([
      { uniqueKey: 'regular', url: 'https://example.com/regular', method: 'GET' },
    ], false);
    await priorityRq.addBatchOfRequests([
      { uniqueKey: 'priority', url: 'https://example.com/priority', method: 'GET' },
    ], true);
    assert.equal((await priorityRq.fetchNextRequest()).uniqueKey, 'priority');

    const persistRoot = join(tempRoot, 'persist-storage');
    const persistRq = await api.FileSystemRequestQueueClient.open(null, 'persist-rq', null, persistRoot);
    await persistRq.addBatchOfRequests([
      { uniqueKey: 'p1', url: 'https://example.com/p1', method: 'GET' },
      { uniqueKey: 'p2', url: 'https://example.com/p2', method: 'GET' },
    ], false);
    const reopenedPersist = await api.FileSystemRequestQueueClient.open(
      null,
      'persist-rq',
      null,
      persistRoot,
    );
    const reopenedMeta = await reopenedPersist.getMetadata();
    assert.equal(reopenedMeta.totalRequestCount, 2);
    assert.equal(reopenedMeta.pendingRequestCount, 2);
    await persistRq.purge();
    assert.equal((await persistRq.getMetadata()).totalRequestCount, 0);
    await persistRq.addBatchOfRequests([
      { uniqueKey: 'p3', url: 'https://example.com/p3', method: 'GET' },
    ], false);
    await persistRq.dropStorage();
    assert.equal(existsSync(persistRq.pathToRq), false);

    const clockRoot = join(tempRoot, 'clock-storage');
    const clockRq = await api.FileSystemRequestQueueClient.open(
      null,
      null,
      null,
      clockRoot,
      true,
    );
    await clockRq.addBatchOfRequests([
      { uniqueKey: 'locked', url: 'https://example.com/locked', method: 'GET' },
    ], false);
    const locked = await clockRq.fetchNextRequest();
    assert.equal(locked.uniqueKey, 'locked');
    assert.equal(await clockRq.fetchNextRequest(), undefined);
    clockRq.advanceClockForTesting(4 * 60 * 1000);
    const unlocked = await clockRq.fetchNextRequest();
    assert.equal(unlocked.uniqueKey, 'locked');
    const systemRq = await api.FileSystemRequestQueueClient.open(null, null, null, priorityRoot);
    assert.throws(() => systemRq.advanceClockForTesting(1000), /useTestClock/);
    const clientA = await api.FileSystemRequestQueueClient.open(
      null,
      null,
      null,
      clockRoot,
      true,
      'shared',
    );
    await clientA.addBatchOfRequests([
      { uniqueKey: 'prolonged', url: 'https://example.com/prolonged', method: 'GET' },
    ], true);
    const prolongRequest = await clientA.fetchNextRequest();
    assert.equal(prolongRequest.uniqueKey, 'prolonged');
    assert.equal(await clientA.prolongRequestLock(prolongRequest.id, 120), true);
    const clientB = await api.FileSystemRequestQueueClient.open(
      null,
      null,
      null,
      clockRoot,
      true,
      'shared',
    );
    clientB.advanceClockForTesting(181_000);
    assert.equal(await clientB.fetchNextRequest(), undefined);
    clientB.advanceClockForTesting(120_000);
    assert.equal((await clientB.fetchNextRequest()).id, prolongRequest.id);
    assert.equal(await clientA.prolongRequestLock(prolongRequest.id, 60), false);
    assert.equal(await clientB.prolongRequestLock(prolongRequest.id, 60), true);
    await assert.rejects(
      () => api.FileSystemRequestQueueClient.open(
        null,
        null,
        null,
        clockRoot,
        true,
        'invalid-access',
      ),
      /requestQueueAccess must be 'single' or 'shared'/,
    );

    const singleRoot = join(tempRoot, 'single-storage');
    const firstOpen = await api.FileSystemRequestQueueClient.open(
      null,
      null,
      null,
      singleRoot,
      true,
    );
    await firstOpen.addBatchOfRequests([
      { uniqueKey: 'r1', url: 'https://example.com/r1', method: 'GET' },
    ], false);
    await firstOpen.fetchNextRequest();
    const reopenedSingle = await api.FileSystemRequestQueueClient.open(
      null,
      null,
      null,
      singleRoot,
      true,
      'single',
    );
    assert.equal((await reopenedSingle.fetchNextRequest()).uniqueKey, 'r1');
    const singleBlockedRoot = join(tempRoot, 'shared-storage');
    const sharedFirst = await api.FileSystemRequestQueueClient.open(
      null,
      null,
      null,
      singleBlockedRoot,
      true,
    );
    await sharedFirst.addBatchOfRequests([
      { uniqueKey: 'r2', url: 'https://example.com/r2', method: 'GET' },
    ], false);
    await sharedFirst.fetchNextRequest();
    const sharedReopened = await api.FileSystemRequestQueueClient.open(
      null,
      null,
      null,
      singleBlockedRoot,
      true,
      'shared',
    );
    assert.equal(await sharedReopened.fetchNextRequest(), undefined);

    return {
      result: {
        exports: {
          dataset: true,
          keyValueStore: true,
          requestQueue: true,
          noneContentType: api.NONE_CONTENT_TYPE,
        },
        nativeBindingLoaded: true,
        dataset: {
          items: 3,
          pagination: true,
          descending: true,
          reopenByName: true,
          reopenById: true,
          alias: true,
          purge: true,
          dropStorage: true,
        },
        keyValueStore: {
          text: true,
          binary: true,
          filenameBinding: true,
          pagination: true,
          prefix: true,
          purgeKeep: true,
          streamingRead: true,
          streamingWrite: true,
          streamFailureCleanup: true,
          bareFallback: true,
          adoption: true,
        },
        requestQueue: {
          addAndFetch: true,
          deduplicate: true,
          markHandled: true,
          reclaim: true,
          forefront: true,
          persistAcrossReopen: true,
          testClock: true,
          prolongLock: true,
          sharedAccess: true,
          singleAccess: true,
          purge: true,
          dropStorage: true,
        },
      },
      assets: [],
    };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
