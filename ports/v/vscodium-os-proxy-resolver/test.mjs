import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@vscodium/os-proxy-resolver';
const portPackage = '@ohos-npm-ports/vscodium-os-proxy-resolver';
const slotPackage = '@ohos-npm-ports/vscodium-os-proxy-resolver-openharmony-arm64';
const nativeBinary = 'os_proxy_resolver.node';
const platformPackages = [
  '@vscodium/os-proxy-resolver-darwin-arm64',
  '@vscodium/os-proxy-resolver-darwin-x64',
  '@vscodium/os-proxy-resolver-linux-arm-gnueabihf',
  '@vscodium/os-proxy-resolver-linux-arm64-gnu',
  '@vscodium/os-proxy-resolver-linux-arm64-musl',
  '@vscodium/os-proxy-resolver-linux-loong64-gnu',
  '@vscodium/os-proxy-resolver-linux-ppc64le-gnu',
  '@vscodium/os-proxy-resolver-linux-riscv64-gnu',
  '@vscodium/os-proxy-resolver-linux-x64-gnu',
  '@vscodium/os-proxy-resolver-linux-x64-musl',
  '@vscodium/os-proxy-resolver-win32-arm64-msvc',
  '@vscodium/os-proxy-resolver-win32-x64-msvc',
];
const proxyEnvNames = [
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
];
const statusStates = new Set([
  'disabled',
  'unsupported',
  'unconfigured',
  'not-found',
  'available',
  'error-discovery',
  'error-download',
  'unknown',
]);

function saveAndClearProxyEnvironment() {
  const saved = {};
  for (const name of proxyEnvNames) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  return () => {
    for (const name of proxyEnvNames) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  };
}

async function checkEnvironmentResolution(api) {
  const restore = saveAndClearProxyEnvironment();
  const noProxy = 'localhost,.internal.example,*.wild.example,10.0.0.0/8,port.example:8080';
  process.env.http_proxy = 'http://proxy.example:3128';
  process.env.https_proxy = 'https://secure.example:8443';
  process.env.all_proxy = 'socks5://socks.example:1080';
  process.env.no_proxy = noProxy;
  try {
    const resolver = new api.ProxyResolver();
    assert.equal(typeof resolver.configGeneration, 'number');
    const cases = [
      ['http://plain.example/', [{ kind: 'http', host: 'proxy.example:3128' }]],
      ['https://secure.example/path?q=1', [{ kind: 'http', host: 'https://secure.example:8443' }]],
      ['ftp://other.example/', [{ kind: 'socks', host: 'socks.example:1080' }]],
      ['http://localhost/', [{ kind: 'direct' }]],
      ['https://api.internal.example/', [{ kind: 'direct' }]],
      ['https://foo.wild.example/', [{ kind: 'direct' }]],
      ['http://10.1.2.3/', [{ kind: 'direct' }]],
      ['http://port.example:8080/', [{ kind: 'direct' }]],
      ['http://port.example:8081/', [{ kind: 'http', host: 'proxy.example:3128' }]],
    ];
    for (const [url, expected] of cases) {
      assert.deepEqual(await resolver.resolve(url), expected, url);
    }

    await assert.rejects(() => resolver.resolve('not-a-url'));
    await assert.rejects(() => resolver.resolve('mailto:user@example.com'));
    resolver.reportProxyFailed({ kind: 'direct' });
    resolver.reportProxyFailed({ kind: 'http', host: 'proxy.example:3128' });
    assert.throws(() => resolver.reportProxyFailed({ kind: 'http' }), /must have a host/);
    assert.throws(() => resolver.reportProxyFailed({ kind: 'direct', host: 'x' }), /must not have a host/);

    const subscription = resolver.onChange(() => {});
    assert.equal(typeof subscription, 'number');
    resolver.offChange(subscription);

    const config = await resolver.readProxyConfig();
    assert.equal(config.environment.httpProxy.variable, 'http_proxy');
    assert.equal(config.environment.httpProxy.value, 'http://proxy.example:3128');
    assert.equal(config.environment.httpsProxy.variable, 'https_proxy');
    assert.equal(config.environment.httpsProxy.value, 'https://secure.example:8443');
    assert.equal(config.environment.allProxy.variable, 'all_proxy');
    assert.equal(config.environment.allProxy.value, 'socks5://socks.example:1080');
    assert.equal(config.environment.noProxy.variable, 'no_proxy');
    assert.equal(config.environment.noProxy.value, noProxy);
    assert.equal(typeof config.autoDetect, 'boolean');
    for (const status of [config.wpadDhcp, config.wpadDns, config.configuredPac]) {
      assert.ok(statusStates.has(status.state), `unexpected PAC status: ${status.state}`);
    }

    assert.deepEqual(
      await api.resolveProxy('https://secure.example/'),
      [{ kind: 'http', host: 'https://secure.example:8443' }],
    );
    const globalConfig = await api.readProxyConfig();
    assert.equal(globalConfig.environment.httpProxy.value, 'http://proxy.example:3128');
    resolver.close();
  } finally {
    restore();
  }
}

async function checkUppercaseEnvironment(api) {
  const restore = saveAndClearProxyEnvironment();
  process.env.HTTP_PROXY = 'http://upper.example:8080';
  try {
    const resolver = new api.ProxyResolver();
    assert.deepEqual(await resolver.resolve('http://plain.example/'), [
      { kind: 'http', host: 'upper.example:8080' },
    ]);
    const config = await resolver.readProxyConfig();
    assert.equal(config.environment.httpProxy.variable, 'HTTP_PROXY');
    assert.equal(config.environment.httpProxy.value, 'http://upper.example:8080');
    resolver.close();
  } finally {
    restore();
  }

  const preferLowercaseRestore = saveAndClearProxyEnvironment();
  process.env.http_proxy = 'http://lower.example:8080';
  process.env.HTTP_PROXY = 'http://upper.example:8080';
  try {
    const resolver = new api.ProxyResolver();
    const value = process.platform === 'win32' ? 'http://upper.example:8080' : 'http://lower.example:8080';
    assert.deepEqual(await resolver.resolve('http://plain.example/'), [
      { kind: 'http', host: process.platform === 'win32' ? 'upper.example:8080' : 'lower.example:8080' },
    ]);
    const config = await resolver.readProxyConfig();
    assert.equal(config.environment.httpProxy.variable.toLowerCase(), 'http_proxy');
    assert.equal(config.environment.httpProxy.value, value);
    resolver.close();
  } finally {
    preferLowercaseRestore();
  }
}

async function checkOsPacResolution(api) {
  const dir = mkdtempSync(join(tmpdir(), 'os-proxy-resolver-port-'));
  const server = createServer((request, response) => {
    if (request.url === '/proxy.pac') {
      response.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig' });
      response.end(
        "function FindProxyForURL(url, host) {\n" +
          "  if (host === 'direct.example') return 'DIRECT';\n" +
          "  if (host === 'socks.example') return 'SOCKS5 s2.example:1080';\n" +
          "  return 'PROXY p1.example:8080; PROXY p2.example:8081; DIRECT';\n" +
          '}\n',
      );
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const pacUrl = `http://127.0.0.1:${port}/proxy.pac`;
  const binDir = join(dir, 'bin');
  mkdirSync(binDir);
  const gsettings = [
    '#!/bin/sh',
    'if [ "$1" = "list-recursively" ]; then',
    "  cat <<'EOF'",
    "org.gnome.system.proxy mode 'auto'",
    `org.gnome.system.proxy autoconfig-url '${pacUrl}'`,
    "org.gnome.system.proxy ignore-hosts ['localhost']",
    'EOF',
    '  exit 0',
    'fi',
    'exit 0',
    '',
  ].join('\n');
  writeFileSync(join(binDir, 'gsettings'), gsettings, { mode: 0o755 });
  writeFileSync(join(binDir, 'dconf'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const restoreEnv = saveAndClearProxyEnvironment();
  const savedPath = process.env.PATH;
  process.env.PATH = `${binDir}:${savedPath ?? ''}`;
  try {
    const resolver = new api.ProxyResolver();
    const config = await resolver.readProxyConfig();
    assert.equal(config.autoDetect, false);
    assert.equal(config.pacUrl, pacUrl);
    assert.ok(config.pac, 'configured PAC script must be loaded');
    assert.equal(config.pac.url, pacUrl);
    assert.equal(config.pac.source, 'configured');
    assert.match(config.pac.content, /FindProxyForURL/);
    assert.equal(config.configuredPac.state, 'available');
    assert.equal(config.configuredPac.url, pacUrl);
    assert.equal(config.platform?.kind, 'linux');

    assert.deepEqual(await resolver.resolve('https://example.com/a'), [
      { kind: 'http', host: 'p1.example:8080' },
      { kind: 'http', host: 'p2.example:8081' },
      { kind: 'direct' },
    ]);
    assert.deepEqual(await resolver.resolve('http://direct.example/'), [{ kind: 'direct' }]);
    assert.deepEqual(await resolver.resolve('http://socks.example/'), [
      { kind: 'socks', host: 's2.example:1080' },
    ]);

    resolver.reportProxyFailed({ kind: 'http', host: 'p1.example:8080' });
    assert.deepEqual(await resolver.resolve('https://example.com/b'), [
      { kind: 'http', host: 'p2.example:8081' },
      { kind: 'direct' },
      { kind: 'http', host: 'p1.example:8080' },
    ]);
    resolver.close();
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    restoreEnv();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export default async function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, 'index.js');
  assert.ok(pkg.files.includes('platform.js'));

  const optional = pkg.optionalDependencies ?? {};
  for (const name of platformPackages) {
    assert.equal(optional[name], version, `${name} must retain the upstream version`);
  }
  if (mode === 'overrides') {
    assert.equal(optional[slotPackage], `${version}-${revision}`);
    assert.equal(Object.keys(optional).length, platformPackages.length + 1);
    const entry = readFileSync(join(dirname(manifestPath), 'index.js'), 'utf8');
    assert.match(entry, /'openharmony-arm64': '@ohos-npm-ports\/vscodium-os-proxy-resolver-openharmony-arm64'/);
  }

  const { getPlatformPackage } = requirePackage(`${upstream}/platform.js`);
  assert.equal(getPlatformPackage('openharmony', 'arm64'), 'openharmony-arm64');
  assert.equal(getPlatformPackage('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(getPlatformPackage('win32', 'x64'), 'win32-x64');
  const glibc = { report: { getReport: () => ({ header: { glibcVersionRuntime: '2.28' } }) } };
  const musl = { report: { getReport: () => ({ header: {} }) }, readFile: () => 'musl libc' };
  assert.equal(getPlatformPackage('linux', 'x64', glibc), 'linux-x64-glibc');
  assert.equal(getPlatformPackage('linux', 'arm64', musl), 'linux-arm64-musl');
  assert.equal(getPlatformPackage('linux', 'loong64', glibc), 'linux-loong64-glibc');
  assert.equal(getPlatformPackage('linux', 'ppc64le', glibc), 'linux-ppc64le-glibc');
  assert.equal(getPlatformPackage('linux', 'riscv64', glibc), 'linux-riscv64-glibc');

  const api = requirePackage(upstream);
  for (const name of ['ProxyResolver', 'resolveProxy', 'readProxyConfig']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
    `native resolver addon was not loaded: ${sharedObjects.join(', ')}`,
  );

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
    const slotPkg = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotPkg.name, slotPackage);
    assert.equal(slotPkg.version, expectedVersion);
    assert.deepEqual(slotPkg.os, ['openharmony']);
    assert.deepEqual(slotPkg.cpu, ['arm64']);
    const slotDir = dirname(slotManifestPath);
    const binaryPath = join(slotDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'OpenHarmony slot package must ship the native addon');
    const stat = statSync(binaryPath);
    assert.ok(stat.size > 0, 'OpenHarmony native addon is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony native addon must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'binding is not ELF');
    assert.equal(header[4], 2, 'binding is not 64-bit');
    assert.equal(header[5], 1, 'binding is not little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64');
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${slotPackage}/${nativeBinary}`)),
      `OpenHarmony loader did not load the slot addon: ${sharedObjects.join(', ')}`,
    );
  }

  await checkEnvironmentResolution(api);
  await checkUppercaseEnvironment(api);

  const result = {
    name: pkg.name,
    version: pkg.version,
    platformSelection: true,
    environmentResolution: true,
    environmentDiagnostics: true,
    uppercaseFallback: true,
    invalidArguments: true,
    nativeBinding: true,
    nativeApi: true,
  };
  if (process.platform === 'linux' || process.platform === 'openharmony') {
    await checkOsPacResolution(api);
    result.pacResolution = true;
    result.pacDemotion = true;
  }
  return { result, assets: [] };
}
