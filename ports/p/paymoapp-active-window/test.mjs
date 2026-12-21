// @test-platforms: openharmony
// @test-platform-reason: Upstream ships X11, Win32 and macOS prebuilds while this port adds an OpenHarmony arm64 WindowManager NDK backend, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@paymoapp/active-window';
const portPackage = '@ohos-npm-ports/paymoapp-active-window';
const addonRel = 'prebuilds/openharmony-arm64/@paymoapp+active-window.node';
const desktopPrebuilds = [
  'prebuilds/darwin-arm64/@paymoapp+active-window.node',
  'prebuilds/darwin-x64/@paymoapp+active-window.node',
  'prebuilds/linux-arm64/@paymoapp+active-window.node',
  'prebuilds/linux-x64/@paymoapp+active-window.node',
  'prebuilds/win32-arm64/@paymoapp+active-window.node',
  'prebuilds/win32-x64/@paymoapp+active-window.node',
];
const openHarmonySymbols = [
  'libnative_window_manager.so',
  'OH_WindowManager_GetAllMainWindowInfo',
  'OH_WindowManager_ReleaseAllMainWindowInfo',
  'OH_WindowManager_GetAllWindowLayoutInfoList',
  'OH_WindowManager_ReleaseAllWindowLayoutInfoList',
  'OH_NativeDisplayManager_GetDefaultDisplayId',
];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'prebuild must be ELF');
  assert.equal(header[4], 2, 'prebuild must be 64-bit ELF');
  assert.equal(header[5], 1, 'prebuild must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'prebuild must target AArch64');
}

function assertWindowInfo(info) {
  assert.ok(info && typeof info === 'object', 'window info must be an object');
  for (const field of ['title', 'application', 'path', 'icon']) {
    assert.equal(typeof info[field], 'string', `window.${field} must be a string`);
  }
  assert.equal(typeof info.pid, 'number', 'window.pid must be a number');
  assert.equal(info.windows, undefined, 'OpenHarmony must not expose Windows-only metadata');
}

function assertNoSymlinks(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(directory, entry.name);
    const stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink(), `installed package contains symlink: ${path}`);
    if (entry.isDirectory()) assertNoSymlinks(path);
  }
}

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error(message);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  let addonPath = null;
  if (mode === 'overrides') {
    assert.equal(pkg.main, './dist/index.cjs');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const entry of ['dist/', 'prebuilds/']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    assertNoSymlinks(packageRoot);

    const loaderCjs = readFileSync(join(packageRoot, 'dist', 'index.cjs'), 'utf8');
    const loaderMjs = readFileSync(join(packageRoot, 'dist', 'index.mjs'), 'utf8');
    for (const source of [loaderCjs, loaderMjs]) {
      for (const platform of ['win32', 'linux', 'darwin', 'openharmony']) {
        assert.ok(source.includes(`"${platform}"`), `loader must retain the ${platform} platform entry`);
      }
    }
    assert.equal(pkg.exports?.['.']?.require?.default, './dist/index.cjs');
    assert.equal(pkg.exports?.['.']?.import?.default, './dist/index.mjs');

    addonPath = join(packageRoot, ...addonRel.split('/'));
    assertAarch64Elf(addonPath);
    const binary = readFileSync(addonPath);
    for (const symbol of openHarmonySymbols) {
      assert.ok(binary.includes(Buffer.from(symbol)), `OpenHarmony prebuild must contain ${symbol}`);
    }
    for (const prebuild of desktopPrebuilds) {
      const path = join(packageRoot, ...prebuild.split('/'));
      assert.ok(lstatSync(path).isFile(), `missing preserved desktop prebuild ${prebuild}`);
    }
  }

  const api = requirePackage(upstream);
  const ActiveWindow = api.default;
  assert.equal(api.ActiveWindow, ActiveWindow);
  for (const name of ['initialize', 'requestPermissions', 'getActiveWindow', 'subscribe', 'unsubscribe']) {
    assert.equal(typeof ActiveWindow[name], 'function', `missing ActiveWindow.${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  if (mode === 'overrides') {
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === resolve(addonPath)),
      'node-gyp-build did not select the packaged OpenHarmony prebuild',
    );
    const addon = projectRequire(resolve(addonPath));
    for (const name of ['getActiveWindow', 'subscribe', 'unsubscribe', 'initialize']) {
      assert.equal(typeof addon[name], 'function', `missing native export ${name}`);
    }
    assert.throws(() => addon.subscribe(), { message: 'Expected 1 argument' });
    assert.throws(() => addon.subscribe(1), { message: 'Expected first argument to be function' });
    assert.throws(() => addon.unsubscribe(), { message: 'Expected 1 argument' });
    assert.throws(() => addon.unsubscribe('1'), { message: 'Expected first argument to be number' });
  }

  const esm = await importPackage(upstream);
  const esmActive = esm.default?.default ?? esm.default ?? esm.ActiveWindow;
  assert.equal(typeof esmActive?.initialize, 'function');

  if (mode === 'overrides') {
    const directEsm = await import(pathToFileURL(join(packageRoot, 'dist', 'index.mjs')).href);
    assert.equal(directEsm.default, directEsm.ActiveWindow);
    for (const name of ['initialize', 'requestPermissions', 'getActiveWindow', 'subscribe', 'unsubscribe']) {
      assert.equal(typeof directEsm.default[name], 'function', `missing ESM ActiveWindow.${name}`);
    }
    directEsm.default.initialize({});
    assert.equal(directEsm.default.requestPermissions(), true);
  }

  ActiveWindow.initialize({});
  ActiveWindow.initialize({ osxRunLoop: false });
  assert.equal(ActiveWindow.requestPermissions(), true);
  assert.equal(ActiveWindow.requestPermissions(), true);

  let activeWindow = null;
  let activeError = null;
  try {
    activeWindow = ActiveWindow.getActiveWindow();
  } catch (error) {
    activeError = error;
  }
  if (activeError) {
    assert.equal(activeError.message, 'Failed to get active window');
  } else {
    assertWindowInfo(activeWindow);
  }
  assert.throws(() => ActiveWindow.unsubscribe(-1), { message: 'Watch ID must be a positive number' });

  const events = [];
  const watchId = ActiveWindow.subscribe((info) => {
    events.push(info);
  });
  assert.equal(typeof watchId, 'number');
  assert.ok(Number.isInteger(watchId) && watchId > 0, 'watch id must be a positive integer');
  await waitFor(() => events.length > 0, 4000, 'subscribe did not report the initial window state');
  if (events[0] !== null) assertWindowInfo(events[0]);
  for (const event of events) {
    if (event !== null) assertWindowInfo(event);
  }
  ActiveWindow.unsubscribe(watchId);
  const afterUnsubscribe = events.length;
  await sleep(300);
  assert.equal(events.length, afterUnsubscribe, 'callback fired after unsubscribe');

  const firstId = ActiveWindow.subscribe(() => {});
  const secondId = ActiveWindow.subscribe(() => {});
  assert.notEqual(firstId, secondId, 'each subscription must receive its own watch id');
  ActiveWindow.unsubscribe(firstId);
  ActiveWindow.unsubscribe(secondId);

  const childScript = [
    `const pkg = require(${JSON.stringify(upstream)});`,
    'const api = pkg.default;',
    'api.initialize();',
    'let active = null;',
    'try { active = api.getActiveWindow(); } catch (error) {',
    "  if (error.message !== 'Failed to get active window') throw error;",
    '}',
    'if (active !== null) {',
    "  for (const field of ['title', 'application', 'path', 'icon']) {",
    '    if (typeof active[field] !== "string") throw new Error(`bad ${field}`);',
    '  }',
    '  if (typeof active.pid !== "number") throw new Error("bad pid");',
    '}',
    'console.log(JSON.stringify({',
    '  exports: Object.keys(pkg).sort(),',
    '  initialized: true,',
    '  permissions: api.requestPermissions(),',
    '  active: active === null ? null : Object.keys(active).sort(),',
    '}));',
  ].join('\n');
  const child = run(process.execPath, ['-e', childScript], {
    cwd: projectDir,
    capture: true,
    timeout: 30000,
  });
  const childResult = JSON.parse(child.stdout.trim().split('\n').at(-1));
  assert.deepEqual(childResult.exports, ['ActiveWindow', 'default']);
  assert.equal(childResult.initialized, true);
  assert.equal(childResult.permissions, true);
  if (childResult.active !== null) {
    assert.deepEqual(childResult.active, ['application', 'icon', 'path', 'pid', 'title']);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      openharmony: true,
      prebuild: true,
      cjs: true,
      esm: true,
      initialize: true,
      permissions: true,
      activeWindow: activeError ? 'unavailable' : 'available',
      subscription: true,
      crossProcess: true,
    },
    assets: [],
  };
}
