// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes desktop prebuilds only; this port builds an OpenHarmony arm64 napi-rs binding backed by the native WindowManager NDK, so functional verification targets OpenHarmony.

import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const upstream = '@miniben90/x-win';
const portPackage = '@ohos-npm-ports/miniben90-x-win';
const nativeBinary = 'x-win.openharmony-arm64.node';
const expectedExports = [
  'WindowInfo',
  'activeWindow',
  'activeWindowAsync',
  'disableExtension',
  'enableExtension',
  'installExtension',
  'isEnabledExtension',
  'isInstalledExtension',
  'openWindows',
  'openWindowsAsync',
  'subscribeActiveWindow',
  'uninstallExtension',
  'unsubscribeActiveWindow',
  'unsubscribeAllActiveWindow',
];
const openHarmonyApis = [
  'OH_WindowManager_GetAllMainWindowInfo',
  'OH_WindowManager_GetAllWindowLayoutInfoList',
  'OH_WindowManager_GetWindowProperties',
  'OH_NativeDisplayManager_GetDefaultDisplayId',
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error(message);
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  const bytes = readFileSync(file);
  for (const symbol of openHarmonyApis) {
    assert.ok(bytes.includes(symbol), `binding must contain the ${symbol} OpenHarmony API name`);
  }
}

function assertPosition(position) {
  assert.ok(position && typeof position === 'object', 'position must be an object');
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.equal(typeof position[key], 'number', `position.${key} must be a number`);
  }
  assert.equal(typeof position.isFullScreen, 'boolean', 'position.isFullScreen must be a boolean');
}

function assertIcon(icon) {
  assert.ok(icon && typeof icon === 'object', 'icon must be an object');
  assert.equal(typeof icon.data, 'string', 'icon.data must be a string');
  assert.equal(typeof icon.width, 'number', 'icon.width must be a number');
  assert.equal(typeof icon.height, 'number', 'icon.height must be a number');
  if (icon.data.length > 0) {
    assert.match(icon.data, /^data:image\/png;base64,/);
    assert.ok(icon.width > 0 && icon.height > 0);
  }
}

function assertWindow(windowInfo) {
  assert.ok(windowInfo, 'window info must be present');
  assert.equal(typeof windowInfo.id, 'number', 'window.id must be a number');
  assert.equal(typeof windowInfo.os, 'string', 'window.os must be a string');
  assert.equal(windowInfo.os, 'openharmony', 'window.os must report openharmony');
  assert.equal(typeof windowInfo.title, 'string', 'window.title must be a string');
  assertPosition(windowInfo.position);
  assert.ok(windowInfo.info && typeof windowInfo.info === 'object', 'window.info must be an object');
  assert.equal(typeof windowInfo.info.processId, 'number', 'info.processId must be a number');
  assert.equal(typeof windowInfo.info.path, 'string', 'info.path must be a string');
  assert.equal(typeof windowInfo.info.name, 'string', 'info.name must be a string');
  assert.equal(typeof windowInfo.info.execName, 'string', 'info.execName must be a string');
  assert.ok(windowInfo.usage && typeof windowInfo.usage === 'object', 'window.usage must be an object');
  assert.equal(typeof windowInfo.usage.memory, 'number', 'usage.memory must be a number');
  assertIcon(windowInfo.getIcon());
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = join(manifestPath, '..');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'index.d.ts', nativeBinary, 'README.md', 'LICENSE']) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.ok(Object.keys(optional).length > 0, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@miniben90/x-win-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`./${nativeBinary}`), 'loader must probe the packaged OpenHarmony binding');
    assertAarch64Elf(join(packageRoot, nativeBinary));
  }

  const api = requirePackage(upstream);
  for (const name of expectedExports) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => resolve(file));
    const expected = resolve(join(packageRoot, nativeBinary));
    assert.ok(
      loadedBindings.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const active = api.activeWindow();
  assert.ok(active instanceof api.WindowInfo, 'activeWindow must return a WindowInfo instance');
  assertWindow(active);
  const windows = api.openWindows();
  assert.ok(Array.isArray(windows), 'openWindows must return an array');
  for (const windowInfo of windows) {
    assertWindow(windowInfo);
  }
  if (active.id !== 0) {
    assert.ok(
      windows.some((windowInfo) => windowInfo.id === active.id),
      'openWindows must include the active window',
    );
  }

  const activeAsync = await api.activeWindowAsync();
  assertWindow(activeAsync);
  assert.equal(activeAsync.id, active.id, 'activeWindowAsync must match activeWindow');
  const windowsAsync = await api.openWindowsAsync();
  assert.ok(Array.isArray(windowsAsync), 'openWindowsAsync must resolve to an array');
  assert.deepEqual(
    windowsAsync.map((windowInfo) => windowInfo.id),
    windows.map((windowInfo) => windowInfo.id),
    'openWindowsAsync must match openWindows',
  );

  const object = active.toObject();
  assert.deepEqual(
    Object.keys(object).sort(),
    ['icon', 'id', 'info', 'os', 'position', 'title', 'url', 'usage'],
    'toObject must expose the documented WindowInfoObject fields',
  );
  assert.equal(object.os, 'openharmony');
  assert.equal(object.id, active.id);
  assertPosition(object.position);
  assertIcon(object.icon);
  assert.equal(typeof object.url, 'string');

  const icon = active.getIcon();
  assertIcon(icon);
  assertIcon(await active.getIconAsync());
  const url = active.url;
  assert.equal(typeof url, 'string');
  assert.equal(url, 'URL recovery not supported on OpenHarmony distribution!');
  assert.equal(active.getIcon().data, object.icon.data);

  for (const name of [
    'installExtension',
    'uninstallExtension',
    'enableExtension',
    'disableExtension',
    'isEnabledExtension',
    'isInstalledExtension',
  ]) {
    assert.equal(api[name](), false, `${name} must be false on OpenHarmony`);
  }

  const events = [];
  const subscription = api.subscribeActiveWindow((error, info) => {
    events.push({ error, info });
  }, 25);
  assert.equal(typeof subscription, 'number', 'subscribeActiveWindow must return a numeric id');
  await waitFor(() => events.length > 0, 4000, 'subscribeActiveWindow did not report an initial window');
  assert.equal(events[0].error, null, 'subscription callback must not report an error');
  assertWindow(events[0].info);
  api.unsubscribeActiveWindow(subscription);
  await sleep(120);
  const afterUnsubscribe = events.length;
  await sleep(160);
  assert.equal(events.length, afterUnsubscribe, 'unsubscribed callback fired after unsubscribeActiveWindow');

  let callbacks = 0;
  const first = api.subscribeActiveWindow(() => {
    callbacks += 1;
  }, 20);
  const second = api.subscribeActiveWindow(() => {
    callbacks += 1;
  }, 20);
  assert.notEqual(first, second, 'each subscription must receive its own id');
  await waitFor(() => callbacks >= 2, 4000, 'multiple subscriptions did not report active windows');
  api.unsubscribeAllActiveWindow();
  await sleep(120);
  const afterUnsubscribeAll = callbacks;
  await sleep(160);
  assert.equal(callbacks, afterUnsubscribeAll, 'callback fired after unsubscribeAllActiveWindow');

  const childScript = [
    `const api = require(${JSON.stringify(upstream)});`,
    '(async () => {',
    '  const active = api.activeWindow();',
    '  const windows = api.openWindows();',
    '  const asyncActive = await api.activeWindowAsync();',
    '  console.log(JSON.stringify({',
    '    os: active.os,',
    '    windows: Array.isArray(windows),',
    '    asyncOs: asyncActive.os,',
    '    extensionInstalled: api.isInstalledExtension(),',
    '  }));',
    '})().catch((error) => { console.error(error); process.exit(1); });',
  ].join('\n');
  const child = run(process.execPath, ['-e', childScript], {
    cwd: projectDir,
    capture: true,
    timeout: 30000,
  });
  const childResult = JSON.parse(child.stdout.trim().split('\n').at(-1));
  assert.deepEqual(childResult, {
    os: 'openharmony',
    windows: true,
    asyncOs: 'openharmony',
    extensionInstalled: false,
  });

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      openharmony: true,
      activeWindow: true,
      openWindows: windows.length,
      asyncApi: true,
      windowShape: true,
      icon: true,
      url: true,
      subscriptions: true,
      crossProcess: true,
    },
    assets: [],
  };
}
