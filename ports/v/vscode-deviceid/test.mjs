import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@vscode/deviceid';
const portPackage = '@ohos-npm-ports/vscode-deviceid';
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function setEnvironmentValue(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function deviceIdPath({ home, xdgCache }) {
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Microsoft', 'DeveloperTools', 'deviceid');
  }
  const cache = process.platform === 'win32'
    ? xdgCache
    : (xdgCache ?? join(home, '.cache'));
  return join(cache, 'Microsoft', 'DeveloperTools', 'deviceid');
}

async function checkStorage(api, storage, projectDir) {
  const root = mkdtempSync(join(projectDir, '.port-tests-deviceid-'));
  const savedHome = process.env.HOME;
  const savedXdg = process.env.XDG_CACHE_HOME;
  try {
    const fromXdg = join(root, 'home-with-xdg');
    const xdgCache = join(root, 'xdg-cache');
    mkdirSync(fromXdg, { recursive: true });
    mkdirSync(xdgCache, { recursive: true });
    process.env.HOME = fromXdg;
    process.env.XDG_CACHE_HOME = xdgCache;

    const expectedXdgPath = deviceIdPath({ home: fromXdg, xdgCache });
    const generated = await api.getDeviceId();
    assert.match(generated, uuidV4, 'generated device ID must be a lowercase UUID v4');
    assert.equal(readFileSync(expectedXdgPath, 'utf8'), generated);
    assert.equal(await api.getDeviceId(), generated, 'existing device ID must be reused');

    await storage.setDeviceId('custom-device-id');
    assert.equal(await storage.getDeviceId(), 'custom-device-id');
    assert.equal(await api.getDeviceId(), 'custom-device-id');
    assert.equal(readFileSync(expectedXdgPath, 'utf8'), 'custom-device-id');

    writeFileSync(expectedXdgPath, '\uFEFFbom-device-id', 'utf8');
    assert.equal(await api.getDeviceId(), 'bom-device-id');
    assert.equal(readFileSync(expectedXdgPath, 'utf8'), 'bom-device-id');

    const fallbackHome = join(root, 'fallback-home');
    mkdirSync(fallbackHome, { recursive: true });
    process.env.HOME = fallbackHome;
    delete process.env.XDG_CACHE_HOME;
    const expectedFallbackPath = deviceIdPath({ home: fallbackHome });
    await storage.setDeviceId('fallback-device-id');
    assert.equal(readFileSync(expectedFallbackPath, 'utf8'), 'fallback-device-id');
    assert.equal(await storage.getDeviceId(), 'fallback-device-id');

    delete process.env.HOME;
    delete process.env.XDG_CACHE_HOME;
    await assert.rejects(api.getDeviceId(), /Home directory not found/);
    await assert.rejects(storage.getDeviceId(), /Home directory not found/);
    await assert.rejects(storage.setDeviceId('missing-home'), /Home directory not found/);
  } finally {
    setEnvironmentValue('HOME', savedHome);
    setEnvironmentValue('XDG_CACHE_HOME', savedXdg);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export default async function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);

  if (mode === 'overrides') {
    const indexSource = readFileSync(join(packageDir, 'dist', 'index.js'), 'utf8');
    const storageSource = readFileSync(join(packageDir, 'dist', 'storage.js'), 'utf8');
    assert.match(indexSource, /process\.platform !== "openharmony"/);
    assert.match(storageSource, /process\.platform === "openharmony"/);
    assert.match(storageSource, /XDG_CACHE_HOME/);
    for (const file of [
      'scripts/install.mjs',
      'prebuilds/win32-x64/@vscode+deviceid.node',
      'prebuilds/win32-arm64/@vscode+deviceid.node',
    ]) {
      const stat = lstatSync(join(packageDir, file));
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `missing upstream file: ${file}`);
    }
  }

  const api = requirePackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), ['getDeviceId']);
  assert.equal(typeof api.getDeviceId, 'function');

  if (process.platform !== 'win32') {
    const loadedAddons = Object.keys(requirePackage.cache ?? {}).filter((file) => file.endsWith('.node'));
    assert.deepEqual(loadedAddons, [], `non-Windows platforms must not load native addons: ${loadedAddons.join(', ')}`);
    const storage = requirePackage(`${upstream}/dist/storage.js`);
    assert.equal(typeof storage.getDeviceId, 'function');
    assert.equal(typeof storage.setDeviceId, 'function');
    await checkStorage(api, storage, projectDir);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: ['getDeviceId'],
      storageVerified: process.platform !== 'win32',
      generatedUuidV4: process.platform !== 'win32',
      persistedRoundTrip: process.platform !== 'win32',
      bomRewrite: process.platform !== 'win32',
      cacheFallback: process.platform !== 'win32',
      missingHomeError: process.platform !== 'win32',
      openHarmonySupport: process.platform === 'openharmony',
    },
    assets: [],
  };
}
