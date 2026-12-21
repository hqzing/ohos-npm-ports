import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'os-dns-native';
const portPackage = '@ohos-npm-ports/os-dns-native';

const queries = [
  { type: 'A', method: 'resolve4', hostname: 'example.org' },
  { type: 'AAAA', method: 'resolve6', hostname: 'example.org' },
  { type: 'TXT', method: 'resolveTxt', hostname: 'example.org' },
  { type: 'CNAME', method: 'resolveCname', hostname: 'en.wikipedia.org' },
  { type: 'SRV', method: 'resolveSrv', hostname: '_mongodb._tcp.cluster0.ucdwm.mongodb.net' },
];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function comparable(value) {
  return value
    .map((entry) => canonical(entry))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function assertMatchesNode(osResults, nodeResults) {
  assert.ok(Array.isArray(osResults) && osResults.length > 0, 'native lookup returned no records');
  assert.deepEqual(comparable(osResults), comparable(nodeResults));
}

export default async function test({ projectDir, requirePackage, importPackage, mode, version, revision }) {
  const pkgPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(pkgPath);
  const addonPath = join(packageDir, 'build', 'Release', 'os_dns_native.node');
  assert.ok(existsSync(addonPath), `missing packaged native addon: ${addonPath}`);
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts?.install, 'node ohos-install.js');
    assert.equal(pkg.scripts?.prepack, undefined);
    assert.equal(pkg.scripts?.prepublishOnly, undefined);
  }

  const native = requirePackage(addonPath);
  assert.equal(typeof native.lookup, 'function');
  assert.deepEqual(native.constants, {
    INTERNET: process.platform === 'win32' ? 0 : 1,
    A: 1,
    AAAA: 28,
    SRV: 33,
    TXT: 16,
    CNAME: 5,
  });

  if (process.platform === 'openharmony') {
    const header = readFileSync(addonPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/build/Release/os_dns_native.node')),
      `native addon was not loaded from the installed package: ${loaded.join(', ')}`,
    );
  }

  const nodeDns = requirePackage('node:dns');
  const osDns = requirePackage(upstream);
  assert.equal(typeof osDns.resolve, 'function');
  assert.equal(typeof osDns.promises.resolve, 'function');
  assert.equal(typeof osDns.withNodeFallback.promises.resolve4, 'function');

  assert.throws(() => osDns.resolve('example.org', 'MX', () => {}), /Unknown rrtype: MX/);
  assert.equal(osDns.wasNativelyLookedUp(null), false);
  assert.equal(osDns.wasNativelyLookedUp({}), false);

  // Cover every supported record type through the native generic resolver and
  // compare the installed package with Node's own DNS client.
  for (const { type, method, hostname } of queries) {
    const [osResults, nodeResults] = await Promise.all([
      osDns.promises.resolve(hostname, type),
      nodeDns.promises.resolve(hostname, type),
    ]);
    assertMatchesNode(osResults, nodeResults);
    const [methodResults, nodeMethodResults] = await Promise.all([
      osDns.promises[method](hostname),
      nodeDns.promises[method](hostname),
    ]);
    assertMatchesNode(methodResults, nodeMethodResults);
    assert.equal(osDns.wasNativelyLookedUp(methodResults), false);
  }

  const callbackResult = await new Promise((resolve, reject) => {
    osDns.resolve4('example.org', (error, results) => (error ? reject(error) : resolve(results)));
  });
  const nodeCallbackResult = await nodeDns.promises.resolve4('example.org');
  assertMatchesNode(callbackResult, nodeCallbackResult);

  const fallbackResult = await osDns.withNodeFallback.promises.resolveTxt('example.org');
  assertMatchesNode(fallbackResult, await nodeDns.promises.resolveTxt('example.org'));
  assert.equal(osDns.wasNativelyLookedUp(fallbackResult), true);

  // NXDOMAIN errors must propagate through both callback and promise APIs.
  const lookupError = process.platform === 'win32' ? /system error/ : /Failed to look up/;
  await assert.rejects(() => osDns.promises.resolve4('nonexistent.nx'), lookupError);
  for (const { method } of queries) {
    await assert.rejects(() => osDns.promises[method]('nonexistent.nx'), lookupError);
  }
  await new Promise((resolve, reject) => {
    osDns.resolve('nonexistent.nx', 'A', (error) => {
      if (!error) reject(new Error('callback lookup unexpectedly succeeded'));
      else resolve();
    });
  });

  // Concurrent worker-thread lookups exercise the serialized legacy resolver
  // adapter used on OpenHarmony.
  const concurrent = await Promise.all(
    Array.from({ length: 9 }, (_, index) => {
      const type = ['A', 'AAAA', 'TXT'][index % 3];
      return osDns.promises.resolve('example.org', type);
    }),
  );
  for (const result of concurrent) {
    assert.ok(Array.isArray(result) && result.length > 0);
  }

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.resolve4, 'function');
  assert.equal(typeof esm.promises.resolve4, 'function');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeAddon: true,
      constants: true,
      recordTypes: queries.map(({ type }) => type),
      callbackApi: true,
      promiseApi: true,
      fallback: true,
      lookupErrorsRejected: true,
      concurrentLookups: concurrent.length,
      esm: true,
    },
    assets: [],
  };
}
