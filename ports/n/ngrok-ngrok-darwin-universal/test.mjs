// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a macOS universal N-API binary and marks the package darwin-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@ngrok/ngrok-darwin-universal';
const portPackage = '@ohos-npm-ports/ngrok-ngrok-darwin-universal';
const nativeBinary = 'ngrok.openharmony-arm64.node';
const legacyBinary = 'ngrok.darwin-universal.node';

const expectedExports = [
  'HttpListener',
  'HttpListenerBuilder',
  'LabeledListener',
  'LabeledListenerBuilder',
  'Listener',
  'Session',
  'SessionBuilder',
  'TcpListener',
  'TcpListenerBuilder',
  'TlsListener',
  'TlsListenerBuilder',
  'UpdateRequest',
  'authtoken',
  'connect',
  'disconnect',
  'forward',
  'getListener',
  'getListenerByUrl',
  'kill',
  'listeners',
  'loggingCallback',
];

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS universal binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'macOS universal binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), expectedExports);
  for (const name of expectedExports) {
    assert.equal(typeof addon[name], 'function', `${name} must be exported as a function`);
  }
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  // SessionBuilder chaining and callback registration exercise the native
  // builder, including N-API threadsafe callback setup.
  const builder = new addon.SessionBuilder();
  assert.equal(builder.authtoken('port-test-token'), builder);
  assert.equal(builder.authtokenFromEnv(), builder);
  assert.equal(builder.clientInfo('ngrok-port-test', '1.0.0', undefined), builder);
  assert.equal(builder.metadata('{"port":"test"}'), builder);
  assert.equal(builder.reconnectJitter(false), builder);
  assert.equal(builder.reconnectMaxAttempts(3), builder);
  assert.equal(builder.reconnectBackoff(50, 5000), builder);
  assert.equal(builder.heartbeatInterval(10), builder);
  assert.equal(builder.heartbeatTolerance(5), builder);
  assert.equal(builder.serverAddr('http://127.0.0.1:4040'), builder);
  assert.equal(builder.rootCas('trusted'), builder);
  assert.equal(builder.rootCas('host'), builder);
  assert.equal(builder.caCert(new Uint8Array([1, 2, 3])), builder);
  assert.equal(builder.handleDisconnection(() => true), builder);
  assert.equal(builder.handleHeartbeat(() => {}), builder);
  assert.equal(builder.handleStopCommand(() => {}), builder);
  assert.equal(builder.handleRestartCommand(() => {}), builder);
  assert.equal(builder.handleUpdateCommand(() => {}), builder);

  // Rust-side argument validation reports real errors rather than panicking.
  assert.throws(() => builder.reconnectBackoff(0, 1000), /the start must be at least 1 ms/);
  assert.throws(() => builder.reconnectBackoff(50.5, 1000), /whole number of milliseconds/);
  assert.throws(() => builder.reconnectBackoff(-1, 1000), /at least 0/);
  assert.throws(() => builder.reconnectBackoff(50, 86400001), /at most one day/);
  assert.throws(() => builder.reconnectBackoff(2000, 1000), /start must not be above the cap/);
  assert.throws(() => builder.reconnectMaxAttempts(0), /from 1 to 4294967295/);
  assert.throws(() => builder.reconnectMaxAttempts(1.5), /from 1 to 4294967295, got 1\.5/);
  assert.throws(() => builder.reconnectMaxAttempts(4294967296), /from 1 to 4294967295, got 4294967296/);
  assert.throws(() => builder.serverAddr('not a url'), /invalid server address/);
  assert.throws(() => builder.serverAddr(''), /invalid server address/);
  assert.throws(() => addon.loggingCallback(() => {}, 'BOGUS'), /Unknown log level/);

  // Async global APIs operate on the shared in-process listener registry.
  await addon.authtoken('port-test-token');
  assert.deepEqual(await addon.listeners(), []);
  assert.equal(await addon.getListener('missing-listener'), null);
  assert.equal(await addon.getListenerByUrl('https://missing.invalid'), null);
  addon.loggingCallback(() => {}, 'INFO');
  addon.loggingCallback();
  await addon.disconnect();
  await addon.kill();

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: nativeBinary,
      exports: expectedExports.length,
      sessionBuilder: true,
      validation: true,
      asyncApi: true,
    },
    assets: [],
  };
}
