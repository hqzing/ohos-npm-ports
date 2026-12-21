// @test-platforms: openharmony
// @test-platform-reason: Upstream ships native WinRT notifications only for Windows; this port adds an OpenHarmony arm64 addon that bridges synchronous calls to a local Notification Kit host, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

const upstream = '@indutny/simple-windows-notifications';
const portPackage = '@ohos-npm-ports/indutny-simple-windows-notifications';
const nativePrebuild = 'prebuilds/openharmony-arm64/@indutny+simple-windows-notifications.node';
const windowsPrebuilds = [
  'prebuilds/win32-x64/@indutny+simple-windows-notifications.node',
  'prebuilds/win32-arm64/@indutny+simple-windows-notifications.node',
];

const serverSource = String.raw`
const net = require('node:net');
const { parentPort } = require('node:worker_threads');
const requests = [];
const server = net.createServer((socket) => {
  let data = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    data += chunk;
    const newline = data.indexOf('\n');
    if (newline === -1) return;
    const line = data.slice(0, newline);
    data = data.slice(newline + 1);
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      request = null;
    }
    requests.push(request);
    if (request && request.appId === 'org.indutny.rejected') {
      socket.end(JSON.stringify({
        ok: false,
        error: 'Notification permission denied: "quoted" \\ path \u2713',
      }) + '\n');
      return;
    }
    if (request && request.appId === 'org.indutny.invalid-response') {
      socket.end('not-json\n');
      return;
    }
    if (request && request.appId === 'org.indutny.closed') {
      socket.end();
      return;
    }
    socket.end(JSON.stringify({ ok: true, operation: request && request.operation }) + '\n');
  });
  socket.on('error', () => {});
});
server.listen(0, '127.0.0.1', () => {
  parentPort.postMessage({ type: 'listening', port: server.address().port });
});
parentPort.on('message', (message) => {
  if (message && message.type === 'requests') {
    parentPort.postMessage({ type: 'requests', requests });
  } else if (message && message.type === 'close') {
    server.close(() => parentPort.postMessage({ type: 'closed' }));
  }
});
`;

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

async function startBridge() {
  const worker = new Worker(serverSource, { eval: true });
  const port = await new Promise((resolvePort, reject) => {
    worker.once('error', reject);
    worker.once('exit', (code) => {
      reject(new Error(`notification bridge worker exited early with code ${code}`));
    });
    worker.once('message', (message) => {
      if (message?.type === 'listening' && Number.isInteger(message.port)) {
        resolvePort(message.port);
      } else {
        reject(new Error('notification bridge worker did not report a port'));
      }
    });
  });
  const getRequests = () => new Promise((resolveRequests, reject) => {
    const cleanup = () => {
      worker.off('message', onMessage);
      worker.off('error', onError);
    };
    const onMessage = (message) => {
      if (message?.type !== 'requests') return;
      cleanup();
      resolveRequests(message.requests);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.postMessage({ type: 'requests' });
  });
  const close = async () => {
    await new Promise((resolveClosed) => {
      const timer = setTimeout(resolveClosed, 1000);
      const onMessage = (message) => {
        if (message?.type !== 'closed') return;
        clearTimeout(timer);
        worker.off('message', onMessage);
        resolveClosed();
      };
      worker.on('message', onMessage);
      worker.postMessage({ type: 'close' });
    });
    await worker.terminate();
  };
  return { port, getRequests, close };
}

export default async function test({
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');
  assert.equal(pkg.module, 'dist/esm/index.js');
  assert.equal(pkg.scripts?.install, undefined, 'install script must not trigger a rebuild');

  const packageRequire = createRequire(manifestPath);
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'));
    assert.ok(pkg.files.includes('dist'));
    assert.ok(pkg.dependencies?.bindings, 'bindings runtime dependency is missing');
    const prebuild = join(packageRoot, nativePrebuild);
    assertAarch64Elf(prebuild);
    for (const windows of windowsPrebuilds) {
      const file = join(packageRoot, windows);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${windows} must stay a regular file`);
      assert.ok(stat.size > 0, `${windows} must stay packaged`);
    }
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.Notifier, 'function');
  assert.equal(typeof api.sendDummyKeystroke, 'function');
  if (mode === 'overrides') {
    const loaded = Object.keys(packageRequire.cache)
      .map((file) => resolve(file));
    assert.ok(
      loaded.includes(resolve(packageRoot, nativePrebuild)),
      `loader must select ${nativePrebuild}: ${loaded.join(', ')}`,
    );
  }

  const imported = await importPackage(upstream);
  const importedApi = imported.Notifier ? imported : imported.default;
  assert.equal(typeof importedApi.Notifier, 'function');
  assert.equal(typeof importedApi.sendDummyKeystroke, 'function');

  const bridge = await startBridge();
  const previousEndpoint = process.env.OHOS_NOTIFICATION_BRIDGE;
  try {
    process.env.OHOS_NOTIFICATION_BRIDGE = `127.0.0.1:${bridge.port}`;
    const notifier = new api.Notifier('org.indutny.test');
    const toastXml = [
      '<toast><visual><binding template="ToastText02">',
      '<text id="1">H\u00e9llo "quoted" \\ slash</text>',
      '<text id="2">line one\nline two\t\u2713</text>',
      '</binding></visual></toast>',
    ].join('');
    const tag = 'tag-"x"\\y';
    const group = 'group\n\u2713';

    notifier.show(toastXml, { tag, group });
    notifier.show(toastXml, { tag: 'reboot', group: 'persist', expiresOnReboot: true });
    notifier.remove({ tag, group });
    notifier.clearAll();
    api.sendDummyKeystroke();
    importedApi.sendDummyKeystroke();

    const rejected = new api.Notifier('org.indutny.rejected');
    assert.throws(
      () => rejected.show('<toast/>', { tag: 't', group: 'g' }),
      (error) => error.code === 'ERR_OHOS_NOTIFICATION_BRIDGE' &&
        error.message === 'OpenHarmony notification bridge rejected request: Notification permission denied: "quoted" \\ path \u2713',
    );
    assert.throws(
      () => new api.Notifier('org.indutny.invalid-response').clearAll(),
      (error) => error.code === 'ERR_OHOS_NOTIFICATION_BRIDGE' &&
        error.message.includes('invalid response from OpenHarmony notification bridge: expected object'),
    );
    assert.throws(
      () => new api.Notifier('org.indutny.closed').remove({ tag: 't', group: 'g' }),
      (error) => error.code === 'ERR_OHOS_NOTIFICATION_BRIDGE' &&
        error.message.includes('closed connection without a complete response'),
    );

    const requests = await bridge.getRequests();
    assert.deepEqual(requests, [
      {
        version: 1,
        operation: 'show',
        appId: 'org.indutny.test',
        toastXml,
        tag,
        group,
        expiresOnReboot: false,
      },
      {
        version: 1,
        operation: 'show',
        appId: 'org.indutny.test',
        toastXml,
        tag: 'reboot',
        group: 'persist',
        expiresOnReboot: true,
      },
      { version: 1, operation: 'remove', appId: 'org.indutny.test', tag, group },
      { version: 1, operation: 'clearAll', appId: 'org.indutny.test' },
      { version: 1, operation: 'sendDummyKeystroke' },
      { version: 1, operation: 'sendDummyKeystroke' },
      {
        version: 1,
        operation: 'show',
        appId: 'org.indutny.rejected',
        toastXml: '<toast/>',
        tag: 't',
        group: 'g',
        expiresOnReboot: false,
      },
      { version: 1, operation: 'clearAll', appId: 'org.indutny.invalid-response' },
      { version: 1, operation: 'remove', appId: 'org.indutny.closed', tag: 't', group: 'g' },
    ]);

    const constructed = new api.Notifier('org.indutny.constructor');
    assert.equal(constructed.appId, 'org.indutny.constructor');

    for (const [endpoint, pattern] of [
      ['https://example.invalid:1234', /OHOS_NOTIFICATION_BRIDGE must use/],
      ['192.0.2.1:31777', /loopback/],
      ['127.0.0.1:0', /port is out of range/],
      ['unix://', /unix socket path is empty/],
    ]) {
      process.env.OHOS_NOTIFICATION_BRIDGE = endpoint;
      assert.throws(
        () => notifier.clearAll(),
        (error) => error.code === 'ERR_OHOS_NOTIFICATION_BRIDGE' && pattern.test(error.message),
      );
    }
    process.env.OHOS_NOTIFICATION_BRIDGE = `127.0.0.1:${bridge.port}`;
    assert.equal((await bridge.getRequests()).length, requests.length);

    const native = packageRequire(join(packageRoot, nativePrebuild));
    assert.throws(
      () => native.showNotification('app', 'xml', 'tag', 'group'),
      { message: 'Invalid argument count' },
    );
    assert.throws(
      () => native.showNotification('app', 'xml', 'tag', 'group', 'yes'),
      { message: 'Invalid argument type' },
    );
  } finally {
    if (previousEndpoint === undefined) delete process.env.OHOS_NOTIFICATION_BRIDGE;
    else process.env.OHOS_NOTIFICATION_BRIDGE = previousEndpoint;
    await bridge.close();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      prebuild: nativePrebuild,
      operations: 9,
      bridgeRejection: true,
      invalidResponse: true,
      endpointValidation: true,
      esm: true,
    },
    assets: [],
  };
}
