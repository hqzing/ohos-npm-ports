// @test-platforms: openharmony
// @test-platform-reason: Upstream ships a Windows-only AllowSetForegroundWindow addon and returns false elsewhere; this port adds an OpenHarmony arm64 N-API addon that forwards foreground activation requests to a local ArkTS host bridge, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

const upstream = 'windows-foreground-love';
const portPackage = '@ohos-npm-ports/windows-foreground-love';
const nativeBinary = 'foreground_love.openharmony-arm64.node';
const bridgeVariable = 'OHOS_FOREGROUND_LOVE_BRIDGE';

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
    if (request && request.pid === 424242) {
      socket.end(JSON.stringify({ ok: true, allowed: false }) + '\n');
      return;
    }
    if (request && request.pid === 9001) {
      socket.end(JSON.stringify({
        ok: false,
        error: 'Foreground activation denied: "quoted" \\ path \u2713',
      }) + '\n');
      return;
    }
    if (request && request.pid === 9002) {
      socket.end('not-json\n');
      return;
    }
    if (request && request.pid === 9003) {
      socket.end();
      return;
    }
    socket.end(JSON.stringify({ ok: true, allowed: true }) + '\n');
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
      reject(new Error(`foreground love bridge worker exited early with code ${code}`));
    });
    worker.once('message', (message) => {
      if (message?.type === 'listening' && Number.isInteger(message.port)) {
        resolvePort(message.port);
      } else {
        reject(new Error('foreground love bridge worker did not report a port'));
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

function collectLoggedErrors(action) {
  const original = console.error;
  const messages = [];
  console.error = (...args) => messages.push(args.map(String).join(' '));
  try {
    return { value: action(), messages };
  } finally {
    console.error = original;
  }
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.typings, 'index.d.ts');
  assert.equal(pkg.scripts?.install, undefined, 'install script must not trigger a rebuild');

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'index.d.ts', 'README.md', 'LICENSE', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    assert.equal(existsSync(join(packageRoot, 'src')), false, 'Windows source must not be published');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not trigger install builds');
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(
      loader.includes("process.platform !== 'win32' && process.platform !== 'openharmony'"),
      'loader must handle OpenHarmony while keeping the desktop guard',
    );
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must select the packaged OpenHarmony addon');
    assert.ok(
      loader.includes("require('./build/Release/foreground_love')"),
      'upstream Windows addon path must remain',
    );
    assertAarch64Elf(join(packageRoot, nativeBinary));
    const binary = readFileSync(join(packageRoot, nativeBinary));
    for (const symbol of [
      bridgeVariable,
      'allowSetForegroundWindow',
      'OpenHarmony foreground love bridge rejected request',
    ]) {
      assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain ${symbol}`);
    }
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.allowSetForegroundWindow, 'function');
  const imported = await importPackage(upstream);
  const importedApi = imported.allowSetForegroundWindow ? imported : imported.default;
  assert.equal(typeof importedApi.allowSetForegroundWindow, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const packageRequire = createRequire(manifestPath);
  const native = mode === 'overrides' ? packageRequire(resolve(packageRoot, nativeBinary)) : null;
  if (native) {
    assert.equal(typeof native.allowSetForegroundWindow, 'function');
  }

  const previousEndpoint = process.env[bridgeVariable];
  const bridge = await startBridge();
  const missingDirectory = mkdtempSync(join(tmpdir(), 'windows-foreground-love-port-'));
  const missingSocket = join(missingDirectory, 'missing.sock');
  const expectedRequests = [];
  try {
    process.env[bridgeVariable] = `127.0.0.1:${bridge.port}`;

    assert.equal(api.allowSetForegroundWindow(1234), true);
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 1234 });
    assert.equal(api.allowSetForegroundWindow(), true);
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 0 });
    assert.equal(api.allowSetForegroundWindow(undefined), true);
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 0 });
    assert.equal(api.allowSetForegroundWindow(0), true);
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 0 });
    assert.equal(api.allowSetForegroundWindow(process.pid), true);
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: process.pid });
    assert.equal(importedApi.allowSetForegroundWindow(-7), true);
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: -7 });
    assert.equal(api.allowSetForegroundWindow(424242), false);
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 424242 });

    const rejected = collectLoggedErrors(() => api.allowSetForegroundWindow(9001));
    assert.equal(rejected.value, false);
    assert.ok(
      rejected.messages.some((message) => message.includes(
        'rejected request: Foreground activation denied: "quoted" \\ path \u2713',
      )),
      `unexpected rejection log: ${rejected.messages.join(' | ')}`,
    );
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 9001 });

    const invalidResponse = collectLoggedErrors(() => api.allowSetForegroundWindow(9002));
    assert.equal(invalidResponse.value, false);
    assert.ok(
      invalidResponse.messages.some((message) => message.includes(
        'invalid response from OpenHarmony foreground love bridge: expected object',
      )),
      `unexpected invalid-response log: ${invalidResponse.messages.join(' | ')}`,
    );
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 9002 });

    const closed = collectLoggedErrors(() => api.allowSetForegroundWindow(9003));
    assert.equal(closed.value, false);
    assert.ok(
      closed.messages.some((message) => message.includes(
        'OpenHarmony foreground love bridge closed connection without a complete response',
      )),
      `unexpected closed-connection log: ${closed.messages.join(' | ')}`,
    );
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 9003 });

    if (mode === 'overrides') {
      assert.ok(
        Object.keys(projectRequire.cache).some((file) => resolve(file) === resolve(packageRoot, nativeBinary)),
        'loader must select the packaged OpenHarmony addon',
      );
      assert.equal(native.allowSetForegroundWindow(555), true);
      expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 555 });
      assert.equal(native.allowSetForegroundWindow(), true);
      expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 0 });
      for (const invalid of ['not-a-number', null, true, {}, []]) {
        assert.throws(
          () => native.allowSetForegroundWindow(invalid),
          (error) => error instanceof TypeError && error.message === 'Invalid number was passed as argument.',
        );
      }
      assert.throws(
        () => native.allowSetForegroundWindow(9001),
        (error) => error.code === 'ERR_OHOS_FOREGROUND_LOVE_BRIDGE' &&
          error.message === 'OpenHarmony foreground love bridge rejected request: Foreground activation denied: "quoted" \\ path \u2713',
      );
      expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 9001 });
      assert.throws(
        () => native.allowSetForegroundWindow(9002),
        (error) => error.code === 'ERR_OHOS_FOREGROUND_LOVE_BRIDGE' &&
          error.message === 'invalid response from OpenHarmony foreground love bridge: expected object',
      );
      expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 9002 });
      assert.throws(
        () => native.allowSetForegroundWindow(9003),
        (error) => error.code === 'ERR_OHOS_FOREGROUND_LOVE_BRIDGE' &&
          error.message === 'OpenHarmony foreground love bridge closed connection without a complete response',
      );
      expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 9003 });
    }

    for (const [endpoint, pattern] of [
      ['https://example.invalid:1234', /OHOS_FOREGROUND_LOVE_BRIDGE must use/],
      ['192.0.2.1:31777', /loopback/],
      ['127.0.0.1:0', /port is out of range/],
      ['unix://', /unix socket path is empty/],
    ]) {
      process.env[bridgeVariable] = endpoint;
      if (native) {
        assert.throws(
          () => native.allowSetForegroundWindow(1),
          (error) => error.code === 'ERR_OHOS_FOREGROUND_LOVE_BRIDGE' && pattern.test(error.message),
        );
      }
      const logged = collectLoggedErrors(() => api.allowSetForegroundWindow(1));
      assert.equal(logged.value, false);
      assert.ok(
        logged.messages.some((message) => pattern.test(message)),
        `${endpoint}: expected ${pattern} in ${logged.messages.join(' | ')}`,
      );
    }

    process.env[bridgeVariable] = `unix://${missingSocket}`;
    if (native) {
      assert.throws(
        () => native.allowSetForegroundWindow(1),
        (error) => error.code === 'ERR_OHOS_FOREGROUND_LOVE_BRIDGE' &&
          /connect to OpenHarmony foreground love bridge failed/.test(error.message),
      );
    }
    const connectFailure = collectLoggedErrors(() => api.allowSetForegroundWindow(1));
    assert.equal(connectFailure.value, false);
    assert.ok(
      connectFailure.messages.some((message) => /connect to OpenHarmony foreground love bridge failed/.test(message)),
      `unexpected connection error log: ${connectFailure.messages.join(' | ')}`,
    );

    process.env[bridgeVariable] = `127.0.0.1:${bridge.port}`;
    const childScript = [
      "'use strict';",
      "const path = require('node:path');",
      "const { createRequire } = require('node:module');",
      `const projectDir = ${JSON.stringify(projectDir)};`,
      `const api = createRequire(path.join(projectDir, 'package.json'))(${JSON.stringify(upstream)});`,
      'const allowed = api.allowSetForegroundWindow(777);',
      'process.stdout.write(JSON.stringify({ allowed }));',
    ].join('\n');
    const child = run(process.execPath, ['-e', childScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: { [bridgeVariable]: `127.0.0.1:${bridge.port}` },
    });
    assert.deepEqual(JSON.parse(child.stdout.trim()), { allowed: true });
    expectedRequests.push({ version: 1, operation: 'allowSetForegroundWindow', pid: 777 });

    const requests = await bridge.getRequests();
    assert.deepEqual(requests, expectedRequests);
  } finally {
    if (previousEndpoint === undefined) delete process.env[bridgeVariable];
    else process.env[bridgeVariable] = previousEndpoint;
    await bridge.close();
    rmSync(missingDirectory, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeAddon: mode === 'overrides',
      bridgeRequests: expectedRequests.length,
      allowed: true,
      declined: true,
      rejected: true,
      invalidResponse: true,
      endpointValidation: true,
      argumentValidation: true,
      esmInterop: true,
      crossProcess: true,
    },
    assets: [],
  };
}
