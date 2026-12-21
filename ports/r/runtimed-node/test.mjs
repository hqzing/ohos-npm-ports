import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, toNamespacedPath } from 'node:path';

const upstream = '@runtimed/node';
const portPackage = '@ohos-npm-ports/runtimed-node';
const nativeBinaryName = 'runtimed-node.openharmony-arm64.node';
const require = createRequire(import.meta.url);

const arrowFixtureBase64 =
  '/////zgBAAAQAAAAAAAKAAwACgAJAAQACgAAABAAAAAAAQQACAAIAAAABAAIAAAABAAAAAQAAADIAAAAiAAAAEAAAAAEAAAAWP///xQAAAAMAAAAAAAABgwAAAAAAAAAhP///wQAAABmbGFnAAAAABAAFgAQAAAADwAEAAAACAAQAAAAGAAAABwAAAAAAAADGAAAAAAABgAIAAYABgAAAAAAAgAAAAAABQAAAHNjb3JlAAAAEAAUABAADgAPAAQAAAAIABAAAAAYAAAADAAAAAAAARgQAAAAAAAAAAQABAAEAAAABQAAAGxhYmVsAAAAEAAUABAAAAAPAAQAAAAIABAAAAAYAAAAIAAAAAAAAAIcAAAACAAMAAQACwAIAAAAIAAAAAAAAAEAAAAAAgAAAGlkAAAAAAAAAAAAAAAAAAD/////OAEAABAAAAAMABoAGAAXAAQACAAMAAAAJAAAAAACAAAAAAAAAAAAAAAAAAMEAA4AHAAQAAwACAAAAAQADgAAABgAAABsAAAAIAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAEAAAAAwAAAAAAAAAAAAAAAAAAAAMAAAAAAAAAAQAAAAAAAAADAAAAAAAAAAAAAAAAAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAABAAAAAAAAAEAAAAAAAAAADAAAAAAAAACAAAAAAAAAAAEAAAAAAAAAwAAAAAAAAAAwAAAAAAAAAAABAAAAAAAAAQAAAAAAAABAAQAAAAAAABgAAAAAAAAAgAEAAAAAAAABAAAAAAAAAMABAAAAAAAAAQAAAAAAAAAAAAAAAAAAAP8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAAFAAAAB4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAABvcGVuAAAAAAAAAAAHAAAAaGFybW9ueQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4D8AAAAAAAD4PwAAAAAAAARAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/////wAAAAA=';

const parquetFixtureBase64 =
  'UEFSMRUEFRgVGEwVBhUAEgAAAQAAAAIAAAADAAAAFQAVCBUILBUGFRAVBhUGHDYAKAQDAAAAGAQBAAAAEREAAAACAyQAFQQVJBUkTBUEFQASAAAFAAAAYWxwaGEFAAAAZ2FtbWEVABUSFRIsFQYVEBUGFQYcNgIoBWdhbW1hGAVhbHBoYRERAAAAAgAAAAMFAQMCFQQVMBUwTBUGFQASAAAAAAAAAAD0PwAAAAAAAARAAAAAAAAADkAVABUIFQgsFQYVEBUGFQYcNgAoCAAAAAAAAA5AGAgAAAAAAAD0PxERAAAAAgMkABUAFQIVAiwVBhUAFQYVBhw2ACgBARgBABERAAAABRkRAhkYBAEAAAAZGAQDAAAAFQIZFgAAGRECGRgFYWxwaGEZGAVnYW1tYRUCGRYCKSYCBAAZEQIZGAgAAAAAAAD0PxkYCAAAAAAAAA5AFQIZFgAAGRECGRgBABkYAQEVAhkWAAAZHBY8FU4WAAAAGRwWygEVXBYAABkWFAAZHBbyAhVeFgAAABkcFtADFTwWAAAAFQIZXEgMYXJyb3Jfc2NoZW1hFQgAFQIlABgCaWQAFQwlAhgFbGFiZWwlAEwcAAAAFQolABgFc2NvcmUAFQAlABgEZmxhZwAWBhkcGUwmABwVAhk1AAYQGRgCaWQVABYGFoIBFoIBJjwmCBwYBAMAAAAYBAEAAAAWACgEAwAAABgEAQAAABERAAAW1AUVFBaMBBUuACYAHBUMGTUABhAZGAVsYWJlbBUAFgYWnAEWnAEmygEmigEcNgIoBWdhbW1hGAVhbHBoYRERAEwWFCkmAgQAABboBRUcFroEFToAJgAcFQoZNQAGEBkYBXNjb3JlFQAWBhaqARaqASbyAiamAhwYCAAAAAAAAA5AGAgAAAAAAAD0PxYAKAgAAAAAAAAOQBgIAAAAAAAA9D8REQAAFoQGFRYW9AQVPgAmABwVABklAAYZGARmbGFnFQAWBhY8Fjwm0AM8NgAoAQEYAQAREQAAFpoGFRYWsgUVIgAWhAQWBiYIFoQEFAAAGRwYDEFSUk9XOnNjaGVtYRicAy8vLy8veXdCQUFBUUFBQUFBQUFLQUF3QUNnQUpBQVFBQ2dBQUFCQUFBQUFBQVFRQUNBQUlBQUFBQkFBSUFBQUFCQUFBQUFRQUFBRElBQUFBaUFBQUFFQUFBQUFFQUFBQVdQLy8veFFBQUFBTUFBQUFBQUFBQmd3QUFBQUFBQUFBaFAvLy93UUFBQUJtYkdGbkFBQUFBQkFBRmdBUUFBQUFEd0FFQUFBQUNBQVFBQUFBR0FBQUFCd0FBQUFBQUFBREdBQUFBQUFBQmdBSUFBWUFCZ0FBQUFBQUFnQUFBQUFBQlFBQUFITmpiM0psQUFBQUVBQVVBQkFBRGdBUEFBUUFBQUFJQUJBQUFBQVlBQUFBREFBQUFBQUFBUVVRQUFBQUFBQUFBQVFBQkFBRUFBQUFCUUFBQUd4aFltVnNBQUFBRUFBVUFCQUFBQUFQQUFRQUFBQUlBQkFBQUFBWUFBQUFJQUFBQUFBQUFBSWNBQUFBQ0FBTUFBUUFDd0FJQUFBQUlBQUFBQUFBQUFFQUFBQUFBZ0FBQUdsa0FBQT0AGBlwYXJxdWV0LXJzIHZlcnNpb24gNTQuMy4xGUwcAAAcAAAcAAAcAAAAVAMAAFBBUjE=';

export default async function test({ requirePackage, resolvePackage, mode, version, revision, projectDir }) {
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './src/index.cjs');
  assert.equal(pkg.type, 'module');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('src/binding.cjs'));
  assert.ok(pkg.files.includes('src/session.cjs'));
  assert.ok(pkg.files.includes('src/execution-store.cjs'));

  const api = requirePackage(upstream);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(`src/${nativeBinaryName}`), 'OpenHarmony binding must be published');
    assert.equal(pkg.scripts, undefined, 'development scripts must not be published');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.equal(range, version, `optionalDependencies["${name}"] must track ${version}`);
    }
    const nativePath = join(packageRoot, 'src', nativeBinaryName);
    const stat = lstatSync(nativePath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'native binding must be a regular file');
    assert.ok(stat.size > 0, 'native binding must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'native binding must not be executable');
    const header = readFileSync(nativePath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'native binding must be 64-bit ELF');
    assert.equal(header[5], 1, 'native binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'native binding must target AArch64');
    if (process.platform === 'openharmony') {
      assert.equal(process.arch, 'arm64');
      const loaded = Object.keys(require.cache).filter((file) => file.endsWith('.node'));
      assert.ok(
        loaded.some((file) => resolve(file) === resolve(nativePath)),
        `OpenHarmony loader did not select ${nativeBinaryName}: ${loaded.join(', ')}`,
      );
    }
  }

  for (const name of [
    'defaultSocketPath',
    'socketPathForChannel',
    'initializeEnvironmentYml',
    'createNotebook',
    'openNotebook',
    'openNotebookPath',
    'listActiveNotebooks',
    'showNotebook',
    'shutdownNotebook',
    'getExecutionResult',
    'createRelay',
    'openRelayPath',
    'connectRelay',
    'queryDaemonInfo',
    'openTelemetryRegistration',
    'blobStorePath',
    'resolveBlobPath',
    'readParquetFile',
    'summarizeParquetFile',
    'readArrowFile',
    'readArrowChunks',
    'summarizeArrowFile',
    'summarizeArrowChunks',
  ]) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  assert.equal(typeof api.NativeSession, 'function');
  assert.equal(typeof api.Session, 'function');
  assert.notEqual(api.Session, api.NativeSession);
  assert.equal(typeof api.NativeRelaySession, 'function');
  assert.equal(typeof api.RelaySession, 'function');
  assert.match(Function.prototype.toString.call(api.defaultSocketPath), /\[native code\]/);
  assert.match(Function.prototype.toString.call(api.readParquetFile), /\[native code\]/);

  const scratch = mkdtempSync(join(tmpdir(), 'runtimed-node-test-'));
  try {
    const previousSocketPath = process.env.RUNTIMED_SOCKET_PATH;
    const customSocketPath = join(scratch, 'custom.sock');
    process.env.RUNTIMED_SOCKET_PATH = customSocketPath;
    try {
      assert.equal(api.defaultSocketPath(), customSocketPath);
    } finally {
      if (previousSocketPath === undefined) delete process.env.RUNTIMED_SOCKET_PATH;
      else process.env.RUNTIMED_SOCKET_PATH = previousSocketPath;
    }
    const stableSocket = api.socketPathForChannel('stable');
    const nightlySocket = api.socketPathForChannel('nightly');
    assert.notEqual(stableSocket, nightlySocket);
    if (process.platform === 'win32') {
      assert.match(stableSocket, /^\\\\\.\\pipe\\/);
      assert.match(nightlySocket, /^\\\\\.\\pipe\\/);
    } else {
      assert.match(stableSocket, /\/runt\/runtimed\.sock$/);
      assert.match(nightlySocket, /\/runt-nightly\/runtimed\.sock$/);
    }
    assert.throws(() => api.socketPathForChannel('invalid'), /stable.*nightly/);
    assert.equal(await api.queryDaemonInfo({ socketPath: join(scratch, 'missing.sock') }), null);
    await assert.rejects(
      () => api.openTelemetryRegistration({ socketPath: join(scratch, 'missing.sock'), hostId: 'host', source: 'invalid' }),
      (error) => error instanceof Error && /app.*mcp/.test(error.message),
    );

    const envDir = join(scratch, 'env');
    mkdirSync(envDir);
    const manifestPath = await api.initializeEnvironmentYml({
      directory: envDir,
      name: 'test-env',
      dependencies: ['numpy>=2', 'pandas'],
      python: '>=3.11,<3.13',
      channels: ['conda-forge', 'defaults'],
    });
    assert.equal(basename(manifestPath), 'environment.yml');
    assert.equal(
      manifestPath,
      join(toNamespacedPath(realpathSync.native(envDir)), 'environment.yml'),
    );
    const manifestText = readFileSync(manifestPath, 'utf8');
    assert.match(manifestText, /name: "test-env"/);
    assert.match(manifestText, /  - "conda-forge"/);
    assert.match(manifestText, /  - "defaults"/);
    assert.match(manifestText, /  - "python>=3\.11,<3\.13"/);
    assert.match(manifestText, /  - "numpy>=2"/);
    assert.match(manifestText, /  - "pandas"/);
    await assert.rejects(
      () => api.initializeEnvironmentYml({ directory: envDir, dependencies: ['six'], channels: ['conda-forge'] }),
      /already exists/,
    );
    const invalidDir = join(scratch, 'invalid-env');
    mkdirSync(invalidDir);
    await assert.rejects(
      () => api.initializeEnvironmentYml({
        directory: invalidDir,
        dependencies: ['bad!spec'],
        channels: ['conda-forge'],
      }),
      /Invalid environment\.yml spec/,
    );
    assert.deepEqual(readdirSync(invalidDir), [], 'invalid input must not create files');
    await assert.rejects(
      () => api.initializeEnvironmentYml({
        directory: join(scratch, 'missing-dir'),
        dependencies: ['six'],
        channels: ['conda-forge'],
      }),
      /Could not resolve environment\.yml directory/,
    );

    const blobRoot = join(scratch, 'blobs');
    const blobSocket = join(scratch, 'daemon.sock');
    const blobFile = join(blobRoot, 'ab', 'cdef0123456789');
    mkdirSync(dirname(blobFile), { recursive: true });
    writeFileSync(blobFile, 'blob-data');
    assert.equal(resolve(api.blobStorePath(blobSocket)), resolve(blobRoot));
    assert.equal(resolve(api.resolveBlobPath('abcdef0123456789', blobSocket)), resolve(blobFile));
    assert.equal(api.resolveBlobPath('not-a-hash', blobSocket), null);
    assert.equal(api.resolveBlobPath('ffff0123456789', blobSocket), null);
    assert.equal(api.blobStorePath(join(scratch, 'empty-daemon', 'daemon.sock')), null);

    const arrowPath = join(scratch, 'sample.arrow');
    const parquetPath = join(scratch, 'sample.parquet');
    writeFileSync(arrowPath, Buffer.from(arrowFixtureBase64, 'base64'));
    writeFileSync(parquetPath, Buffer.from(parquetFixtureBase64, 'base64'));

    const arrowSummary = api.summarizeArrowFile(arrowPath);
    assert.equal(arrowSummary.numRows, 3);
    assert.deepEqual(arrowSummary.columns.map((column) => column.name), ['id', 'label', 'score', 'flag']);
    assert.deepEqual(arrowSummary.columns.map((column) => column.dataType), ['int32', 'string', 'float64', 'bool']);
    assert.equal(arrowSummary.columns[1].nullCount, 1);
    const arrowPage = api.readArrowFile(arrowPath, 0, 3);
    assert.equal(arrowPage.totalRows, 3);
    assert.equal(arrowPage.offset, 0);
    assert.deepEqual(arrowPage.rows, [
      ['10', 'open', '0.5000', 'true'],
      ['20', 'harmony', '1.5000', 'false'],
      ['30', 'null', '2.5000', 'true'],
    ]);
    const arrowChunks = api.readArrowChunks([arrowPath, arrowPath], 2, 3);
    assert.equal(arrowChunks.totalRows, 6);
    assert.equal(arrowChunks.offset, 2);
    assert.deepEqual(arrowChunks.rows.map((row) => row[0]), ['30', '10', '20']);
    const arrowChunkSummary = api.summarizeArrowChunks([arrowPath, arrowPath]);
    assert.equal(arrowChunkSummary.numRows, 6);
    assert.equal(arrowChunkSummary.columns[1].nullCount, 2);

    const parquetSummary = api.summarizeParquetFile(parquetPath);
    assert.equal(parquetSummary.numRows, 3);
    assert.deepEqual(parquetSummary.columns.map((column) => column.name), ['id', 'label', 'score', 'flag']);
    assert.deepEqual(parquetSummary.columns.map((column) => column.dataType), ['int32', 'string', 'float64', 'bool']);
    assert.equal(parquetSummary.columns[1].nullCount, 1);
    const parquetPage = api.readParquetFile(parquetPath, 1, 2);
    assert.equal(parquetPage.totalRows, 3);
    assert.equal(parquetPage.offset, 1);
    assert.deepEqual(parquetPage.rows, [
      ['2', 'null', '2.5000', 'false'],
      ['3', 'gamma', '3.7500', 'true'],
    ]);

    const disposed = [];
    const progressDisposed = [];
    let closed = false;
    let progressCallback;
    let viewCallback;
    let transitionCallback;
    let runtimeCallback;
    let cellCallback;
    let broadcastCallback;
    let statusCallback;
    const subscription = (name) => ({ dispose: () => disposed.push(name) });
    const fakeNative = {
      notebookId: 'notebook-1',
      localEnvironment: { status: 'bound', prefix: '/tmp/env' },
      onRuntimeState(callback) { runtimeCallback = callback; return subscription('runtime'); },
      onExecutionTransition(callback) { transitionCallback = callback; return subscription('transition'); },
      onExecutionViewChange(callback) { viewCallback = callback; return subscription('view'); },
      onCellChange(callback) { cellCallback = callback; return subscription('cell'); },
      onBroadcast(callback) { broadcastCallback = callback; return subscription('broadcast'); },
      onSessionStatus(callback) { statusCallback = callback; return subscription('status'); },
      onExecutionProgress(executionId, cellId, callback) {
        progressCallback = callback;
        this.progressArgs = [executionId, cellId];
        return { dispose: () => progressDisposed.push([executionId, cellId]) };
      },
      async queueCell(source, options) {
        this.queueArgs = [source, options];
        return { cellId: 'cell-1', executionId: 'exec-1' };
      },
      async waitForExecution(executionId, options) {
        this.waitArgs = [executionId, options];
        progressCallback(JSON.stringify({ execution_id: executionId, status: 'done' }));
        return { cellId: 'cell-1', executionId, status: 'done', success: true, outputs: [] };
      },
      async addDependencies(packages, options) {
        this.dependenciesArgs = [packages, options];
      },
      moveCell(cellId, options) {
        this.moveArgs = [cellId, options];
        return 'position-1';
      },
      async close() { closed = true; },
    };
    const session = new api.Session(fakeNative);
    assert.equal(session.notebookId, 'notebook-1');
    assert.deepEqual(session.localEnvironment, { status: 'bound', prefix: '/tmp/env' });
    const transitions = [];
    const viewChanges = [];
    const broadcasts = [];
    const statuses = [];
    const runtimes = [];
    const cells = [];
    let completed = 0;
    const observer = (array) => ({ next: (value) => array.push(value), complete: () => { completed += 1; } });
    session.runtimeState$.subscribe(observer(runtimes));
    session.executionTransitions$.subscribe(observer(transitions));
    session.executionViewChanges$.subscribe(observer(viewChanges));
    session.cellChanges$.subscribe(observer(cells));
    session.broadcasts$.subscribe(observer(broadcasts));
    session.sessionStatus$.subscribe(observer(statuses));

    runtimeCallback(JSON.stringify({ status: 'ready' }));
    transitionCallback(JSON.stringify({ execution_id: 'exec-1', kind: 'started' }));
    cellCallback(JSON.stringify(null));
    broadcastCallback(JSON.stringify({ comm_id: 'comm-1' }));
    statusCallback(JSON.stringify({ connection: 'Connected' }));
    const changeset = {
      cell_pointer_changes: [['cell-1', 'exec-1']],
      execution_upserts: [['exec-1', { execution_count: 1, status: 'running', success: null, output_ids: ['out-1'] }]],
      queue: {
        executing_execution_id: 'exec-1',
        queued_execution_ids: [],
        notebook: { executing_cell_id: 'cell-1', queued_cell_ids: [] },
      },
    };
    viewCallback(JSON.stringify(changeset));
    assert.deepEqual(runtimes, [{ status: 'ready' }]);
    assert.deepEqual(transitions, [{ execution_id: 'exec-1', kind: 'started' }]);
    assert.deepEqual(cells, [null]);
    assert.deepEqual(broadcasts, [{ comm_id: 'comm-1' }]);
    assert.deepEqual(statuses, [{ connection: 'Connected' }]);
    assert.deepEqual(viewChanges, [changeset]);
    const view = session.getExecutionView();
    assert.deepEqual(view, {
      cell_execution_ids: { 'cell-1': 'exec-1' },
      executions: {
        'exec-1': { execution_count: 1, status: 'running', success: null, output_ids: ['out-1'] },
      },
      queue: changeset.queue,
    });
    assert.throws(() => view.executions['exec-1'].output_ids.push('mutated'));

    const progress = [];
    const result = await session.runCell('print(1)', { onUpdate: (value) => progress.push(value), timeoutMs: 10 });
    assert.equal(result.success, true);
    assert.deepEqual(progress, [{ execution_id: 'exec-1', status: 'done' }]);
    assert.deepEqual(fakeNative.progressArgs, ['exec-1', 'cell-1']);
    assert.equal(fakeNative.waitArgs[0], 'exec-1');
    assert.equal(fakeNative.waitArgs[1].cellId, 'cell-1');
    assert.equal(fakeNative.waitArgs[1].timeoutMs, 10);
    assert.equal('onUpdate' in fakeNative.waitArgs[1], false);
    assert.deepEqual(progressDisposed, [['exec-1', 'cell-1']]);

    await session.addDependencies([' numpy ', 'pandas', 'numpy', ''], { packageManager: 'uv', extra: true });
    assert.deepEqual(fakeNative.dependenciesArgs, [['numpy', 'pandas'], { packageManager: 'uv' }]);
    assert.equal(session.moveCell('cell-1', null), 'position-1');
    assert.deepEqual(fakeNative.moveArgs, ['cell-1', undefined]);
    assert.equal(session.moveCell('cell-1', 'cell-0'), 'position-1');
    assert.deepEqual(fakeNative.moveArgs, ['cell-1', { afterCellId: 'cell-0' }]);

    await session.close();
    assert.equal(closed, true);
    assert.equal(completed, 6);
    assert.deepEqual(disposed.sort(), ['broadcast', 'cell', 'runtime', 'status', 'transition', 'view']);

    const relayApi = requirePackage(`${upstream}/relay`);
    assert.equal(typeof relayApi.createRelay, 'function');
    assert.equal(typeof relayApi.openRelayPath, 'function');
    assert.equal(typeof relayApi.connectRelay, 'function');
    assert.equal(typeof relayApi.queryDaemonInfo, 'function');
    let relayFrameCallback;
    let relayCloseCallback;
    let relaySubscriptionDisposed = false;
    const sentFrames = [];
    const fakeRelayNative = {
      notebookId: 'notebook-relay',
      info: {
        notebookId: 'notebook-relay',
        commentsNotebookRefJson: '{"kind":"local_room","room_id":"notebook-relay"}',
        protocol: 'v4',
      },
      closed: false,
      async send(frame) { sentFrames.push(Buffer.from(frame)); },
      close() { this.closed = true; },
      subscribeFrames(onFrame, onClose) {
        relayFrameCallback = onFrame;
        relayCloseCallback = onClose;
        return { dispose: () => { relaySubscriptionDisposed = true; } };
      },
    };
    const relay = new relayApi.RelaySession(fakeRelayNative);
    assert.equal(relay.notebookId, 'notebook-relay');
    assert.deepEqual(relay.info.commentsNotebookRef, { kind: 'local_room', room_id: 'notebook-relay' });
    relayFrameCallback(Buffer.from([0x00, 0x01]));
    relayFrameCallback(Buffer.from([0x05, 0x02]));
    const receivedFrames = [];
    const unsubscribe = relay.onFrame((frame) => receivedFrames.push(frame));
    assert.deepEqual(receivedFrames, [Buffer.from([0x00, 0x01]), Buffer.from([0x05, 0x02])]);
    relayFrameCallback(Buffer.from([0x04, 0x03]));
    assert.equal(receivedFrames.length, 3);
    unsubscribe();
    relayFrameCallback(Buffer.from([0x04, 0x04]));
    assert.equal(receivedFrames.length, 3);
    await relay.send(Uint8Array.from([99, 0x01, 0x02, 88]).subarray(1, 3));
    assert.deepEqual(sentFrames, [Buffer.from([0x01, 0x02])]);
    assert.throws(() => relay.send('not-a-frame'), /Buffer, ArrayBuffer view, or ArrayBuffer/);
    let relayCloseCount = 0;
    relay.onClose(() => { relayCloseCount += 1; });
    relayCloseCallback();
    relayCloseCallback();
    assert.equal(relayCloseCount, 1);
    assert.equal(relaySubscriptionDisposed, true);
    assert.equal(relay.closed, true);
    assert.throws(() => relay.onFrame(() => {}), /Relay is closed/);

    const electronApi = requirePackage(`${upstream}/electron`);
    assert.equal(electronApi.ELECTRON_HOST_PROTOCOL_VERSION, 1);
    assert.ok(electronApi.ELECTRON_HOST_METHODS.includes('daemon.isConnected'));
    assert.equal(electronApi.ELECTRON_HOST_METHODS.includes('evil.method'), false);
    const portListeners = new Map([
      ['message', new Set()],
      ['close', new Set()],
    ]);
    const postedMessages = [];
    let portStarted = false;
    let portClosed = false;
    const fakePort = {
      postMessage(message) { postedMessages.push(message); },
      on(event, listener) { portListeners.get(event).add(listener); return this; },
      off(event, listener) { portListeners.get(event).delete(listener); return this; },
      start() { portStarted = true; },
      close() { portClosed = true; },
      emit(event, argument) {
        for (const listener of [...portListeners.get(event)]) listener(argument);
      },
    };
    let electronRelayFrameListener;
    let electronRelayCloseListener;
    const electronSentFrames = [];
    let electronRelayCloseCalls = 0;
    const fakeElectronRelay = {
      async send(frame) { electronSentFrames.push(Buffer.from(frame)); },
      onFrame(listener) { electronRelayFrameListener = listener; return () => { electronRelayFrameListener = null; }; },
      onClose(listener) { electronRelayCloseListener = listener; return () => { electronRelayCloseListener = null; }; },
      async close() { electronRelayCloseCalls += 1; },
    };
    const requests = [];
    const notifications = [];
    const flushed = () => new Promise((done) => setImmediate(done));
    const server = electronApi.serveElectronNotebookHost({
      port: fakePort,
      relay: fakeElectronRelay,
      handler: {
        invoke(method, params) {
          requests.push([method, params]);
          if (method === 'dialog.openFile') return Promise.reject(new Error('denied'));
          return { connected: true };
        },
        notify(notification) { notifications.push(notification); },
      },
    });
    assert.equal(portStarted, true);
    assert.deepEqual(postedMessages.at(-1), {
      type: 'nteract:host-event',
      event: 'transport.status',
      payload: 'online',
    });
    fakePort.emit('message', { data: { type: 'nteract:frame', frame: [0x07, 0x08] } });
    await flushed();
    assert.deepEqual(electronSentFrames, [Buffer.from([0x07, 0x08])]);
    electronRelayFrameListener(Buffer.from([0x09, 0x0a]));
    await flushed();
    assert.equal(postedMessages.at(-1).type, 'nteract:frame');
    assert.deepEqual([...postedMessages.at(-1).frame], [0x09, 0x0a]);

    fakePort.emit('message', {
      data: { type: 'nteract:host-request', id: 'request-1', method: 'daemon.isConnected', params: undefined },
    });
    await flushed();
    assert.deepEqual(postedMessages.at(-1), {
      type: 'nteract:host-response',
      id: 'request-1',
      ok: true,
      value: { connected: true },
    });
    fakePort.emit('message', {
      data: { type: 'nteract:host-request', id: 'request-2', method: 'dialog.openFile', params: {} },
    });
    await flushed();
    assert.deepEqual(postedMessages.at(-1), {
      type: 'nteract:host-response',
      id: 'request-2',
      ok: false,
      error: 'denied',
    });
    const countBeforeRejectedRequest = postedMessages.length;
    fakePort.emit('message', {
      data: { type: 'nteract:host-request', id: 'request-3', method: 'evil.method', params: {} },
    });
    await flushed();
    assert.equal(postedMessages.length, countBeforeRejectedRequest);
    assert.deepEqual(requests.map((entry) => entry[0]), ['daemon.isConnected', 'dialog.openFile']);

    const notification = { method: 'log.info', params: { message: 'hello' } };
    fakePort.emit('message', { data: { type: 'nteract:host-notification', notification } });
    fakePort.emit('message', {
      data: { type: 'nteract:host-notification', notification: { method: 'log.info', params: { message: 5 } } },
    });
    assert.deepEqual(notifications, [notification]);

    electronRelayCloseListener();
    assert.deepEqual(postedMessages.at(-1), {
      type: 'nteract:host-event',
      event: 'transport.status',
      payload: 'offline',
    });
    await server.close();
    assert.equal(portClosed, true);
    assert.equal(electronRelayCloseCalls, 1);
    assert.equal(portListeners.get('message').size, 0);
    assert.equal(portListeners.get('close').size, 0);
    assert.equal(electronRelayFrameListener, null);
    const countAfterClose = postedMessages.length;
    server.emit('command', { id: 'ignored', payload: {} });
    assert.equal(postedMessages.length, countAfterClose);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      socketResolution: true,
      telemetryValidation: true,
      environmentManifest: true,
      blobPaths: true,
      arrowIpc: true,
      parquet: true,
      sessionWrapper: true,
      relayWrapper: true,
      electronHost: true,
    },
    assets: [],
  };
}
