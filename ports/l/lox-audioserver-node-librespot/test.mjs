import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = '@lox-audioserver/node-librespot';
const portPackage = '@ohos-npm-ports/lox-audioserver-node-librespot';
const nativeBinary = 'librespot_addon.node';

const topLevelExports = [
  'createSession',
  'createSessionWithCredentials',
  'downloadTrack',
  'loginWithAccessToken',
  'native',
  'setLogLevel',
  'startConnectDevice',
  'startConnectDeviceWithCredentials',
  'startConnectDeviceWithToken',
  'startZeroconfLogin',
];

const nativeFunctions = [
  'createSession',
  'createSessionWithCredentials',
  'loginWithAccessToken',
  'setLogLevel',
  'startConnectDevice',
  'startConnectDeviceWithCredentials',
  'startConnectDeviceWithToken',
  'startZeroconfLogin',
];

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const overridden = mode === 'overrides';
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, overridden ? portPackage : upstream);
  assert.equal(pkg.version, overridden ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);

  if (overridden) {
    const relativeBinary = `prebuilds/openharmony-arm64/${nativeBinary}`;
    assert.ok(pkg.files.includes(relativeBinary), 'OpenHarmony prebuild must be published');
    const addonPath = join(packageDir, 'prebuilds', 'openharmony-arm64', nativeBinary);
    assert.ok(existsSync(addonPath), 'OpenHarmony prebuild is missing');
    const stat = lstatSync(addonPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const binary = readFileSync(addonPath);
    const header = binary.subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
    assert.ok(binary.includes(Buffer.from('.note.ohos.ident')), 'OpenHarmony addon must be linked for OpenHarmony');
    const loader = readFileSync(join(packageDir, 'dist', 'index.js'), 'utf8');
    assert.ok(loader.includes("platform === 'openharmony'"));
    assert.ok(loader.includes('return `openharmony-${arch}`;'));
  }

  const api = requirePackage(upstream);
  for (const name of topLevelExports) {
    assert.ok(Object.hasOwn(api, name), `missing export ${name}`);
    assert.ok(api[name] !== undefined, `undefined export ${name}`);
  }
  assert.equal(typeof api.downloadTrack, 'function');
  for (const name of nativeFunctions) {
    assert.equal(typeof api.native[name], 'function', `missing native export ${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedAddons = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedAddons.length > 0, 'no native addon was loaded');
  if (process.platform === 'openharmony') {
    const expectedAddon = join(packageDir, 'prebuilds', 'openharmony-arm64', nativeBinary);
    assert.ok(loadedAddons.includes(expectedAddon), `loader selected ${loadedAddons.join(', ')}`);
  } else {
    assert.ok(
      loadedAddons.some((file) => file.startsWith(packageDir) && basename(file) === nativeBinary),
      'loader did not load the packaged addon',
    );
  }

  const logLevels = ['off', 'error', 'warn', 'info', 'debug', 'trace'];
  for (const level of logLevels) api.setLogLevel(level);
  api.setLogLevel('  DEBUG  ');
  api.setLogLevel('info');
  assert.throws(() => api.setLogLevel('verbose'), /invalid log level: verbose/);

  await assert.rejects(() => api.createSession({}), /access token is required/);
  await assert.rejects(() => api.createSession({ accessToken: '   ' }), /access token is required/);
  await assert.rejects(() => api.createSessionWithCredentials(''), /credentials payload is required/);
  await assert.rejects(() => api.createSessionWithCredentials('{not-json'), /invalid credentials json/);
  await assert.rejects(() => api.loginWithAccessToken('  '), /access token is required/);
  await assert.rejects(() => api.startZeroconfLogin('  '), /device_id is required/);
  await assert.rejects(() => api.startConnectDevice('{}', 'name', 'id', () => {}), /deprecated/);

  assert.throws(
    () => api.startConnectDeviceWithCredentials('', 'name', 'id', () => {}),
    /credentials payload is required/,
  );
  assert.throws(
    () => api.startConnectDeviceWithToken('', undefined, 'name', 'id', () => {}),
    /access token is required/,
  );
  assert.throws(() => api.native.startConnectDevice('{}', 'name', 'id', () => {}), /deprecated/);
  assert.throws(
    () => api.native.startConnectDeviceWithCredentials('', 'name', 'id', () => {}),
    /credentials payload is required/,
  );

  const imported = await importPackage(upstream);
  const esmApi = imported.default ?? imported;
  assert.equal(typeof esmApi.createSession, 'function');
  assert.equal(typeof esmApi.native.setLogLevel, 'function');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: topLevelExports.filter((name) => Object.hasOwn(api, name)),
      nativeExports: nativeFunctions.filter((name) => typeof api.native[name] === 'function'),
      loadedAddon: true,
      logLevels: logLevels.length,
      invalidLogLevelRejected: true,
      inputValidation: {
        emptyAccessToken: true,
        emptyCredentials: true,
        invalidCredentialsJson: true,
        emptyZeroconfDeviceId: true,
        deprecatedConnect: true,
        emptyConnectCredentials: true,
        emptyConnectToken: true,
      },
      esm: true,
    },
    assets: [],
  };
}
