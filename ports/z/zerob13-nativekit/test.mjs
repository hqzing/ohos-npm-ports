// @test-platforms: openharmony
// @test-platform-reason: This port adds an OpenHarmony arm64 native backend while leaving upstream desktop prebuilds unchanged; functional verification targets OpenHarmony and the generic install matrix covers other platforms.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = '@zerob13/nativekit';
const portPackage = '@ohos-npm-ports/zerob13-nativekit';
const addonRel = 'prebuilds/openharmony-arm64/node.napi.armv8.node';
const transparentPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
const toolbarPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAEklEQVR4nGNgGAWjYBSMAggAAAQQAAFVN1rQAAAAAElFTkSuQmCC';
const transparentJpeg = 'data:image/jpeg;base64,/9j/wAARCAABAAEDAREAAhEBAxEB/9oACAEBAAA/AP/Z';

function assertElfAarch64(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) break;
    await new Promise((done) => setTimeout(done, 10));
  }
}

export default async function test({ requirePackage, importPackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  let addonPath = null;
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'), 'OpenHarmony must be allowed to install the package');
    for (const platform of ['darwin', 'linux', 'win32']) {
      assert.ok(pkg.os.includes(platform), `os must keep ${platform}`);
    }
    assert.equal(pkg.packageManager, undefined, 'unsupported pnpm packageManager pin must be removed');
    assert.equal(pkg.peerDependencies?.electron, '>=28.0.0');
    assert.equal(pkg.peerDependenciesMeta?.electron?.optional, true, 'Electron peer dependency must stay optional for plain Node consumers');
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/') && pkg.files.includes('src/'));
    addonPath = join(packageRoot, ...addonRel.split('/'));
    assert.ok(existsSync(addonPath), `missing packaged OpenHarmony addon: ${addonPath}`);
    assertElfAarch64(addonPath);
  }

  const nativekit = requirePackage(upstream);
  assert.equal(typeof nativekit.overlay, 'object');
  assert.equal(typeof nativekit.windows, 'object');
  assert.equal(typeof nativekit.apps, 'object');
  for (const name of [
    'start', 'stop', 'attachHost', 'detachHost', 'setVisible', 'setMaxSize', 'pushImage',
    'removeImage', 'completeSession', 'invalidateSession', 'suppressSessions',
    'setActiveSession', 'hasActive', 'hasAny'
  ]) {
    assert.equal(typeof nativekit.overlay[name], 'function', `missing overlay.${name}`);
  }
  for (const name of ['frontmost', 'list', 'find', 'atPoint']) {
    assert.equal(typeof nativekit.windows[name], 'function', `missing windows.${name}`);
  }
  assert.equal(typeof nativekit.apps.icon, 'function');

  const esm = await importPackage(upstream);
  const esmApi = typeof esm.overlay?.start === 'function' ? esm : esm.default;
  assert.equal(typeof esmApi?.overlay?.start, 'function');
  assert.equal(typeof esmApi?.windows?.list, 'function');
  assert.equal(typeof esmApi?.apps?.icon, 'function');

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .map((file) => resolve(file))
      .find((file) => file === resolve(addonPath));
    assert.ok(loaded, `node-gyp-build did not load the packaged OpenHarmony addon: ${addonPath}`);
  }

  const { overlay, windows, apps } = nativekit;
  assert.equal(overlay.hasAny(), false);
  assert.throws(() => overlay.setVisible(true), /overlay\.start\(\) must be called first/);
  assert.throws(() => overlay.start({ controls: [], toolbar: {} }), /cannot be combined/);
  assert.throws(() => overlay.start({ toolbar: { style: 'neon' } }), /must be system, light, or dark/);
  assert.throws(() => overlay.start({
    toolbar: {
      buttons: [
        { id: 'dup', imageData: toolbarPng },
        { id: 'dup', imageData: toolbarPng }
      ]
    }
  }), /ids must be unique/);
  assert.throws(() => overlay.start({
    toolbar: { buttons: [{ id: 'bad', imageData: 'data:image/png;base64,AAAA' }] }
  }), /imageData/);

  assert.equal(overlay.start({
    toolbar: {
      style: 'dark',
      buttons: [
        { id: 'close', imageData: toolbarPng, tooltip: 'Close' },
        { id: 'panel', imageData: toolbarPng, tooltip: 'Panel' }
      ]
    }
  }), true);

  const sizes = [];
  const activations = [];
  const controls = [];
  const onSize = (size) => sizes.push(size);
  overlay.on('maxSizeChanged', onSize);
  overlay.on('activate', () => activations.push(true));
  overlay.on('control', (id) => controls.push(id));
  assert.equal(overlay.setMaxSize(360), true);
  await waitFor(() => sizes.length > 0);
  assert.deepEqual(sizes, [360]);
  overlay.off('maxSizeChanged', onSize);

  const handle = Buffer.alloc(8);
  handle.writeUInt32LE(1, 0);
  assert.throws(() => overlay.attachHost({
    id: 'main',
    title: 'Demo',
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    windowHandle: Buffer.from([1, 2, 3]),
    anchor: { edge: 'trailing', offset: 16 }
  }), /getNativeWindowHandle/);
  assert.throws(() => overlay.attachHost({
    id: 'main',
    title: 'Demo',
    bounds: { x: 0, y: 0, width: 0, height: 600 },
    windowHandle: handle,
    anchor: { edge: 'trailing', offset: 16 }
  }), /width must be positive/);
  assert.equal(overlay.attachHost({
    id: 'main',
    title: 'Demo',
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    windowHandle: handle,
    anchor: { edge: 'trailing', offset: 16 }
  }), true);
  assert.equal(overlay.attachHost({
    id: 'secondary',
    title: 'Second',
    bounds: { x: 100, y: 100, width: 640, height: 480 },
    windowHandle: handle,
    anchor: { edge: 'bottom', offset: 8 }
  }), true);

  assert.throws(() => overlay.pushImage({
    presentationId: 'p1',
    sessionId: 's1',
    imageData: transparentPng
  }), /hostId is required/);
  const frame = {
    hostId: 'main',
    presentationId: 'p1',
    sessionId: 's1',
    imageData: transparentPng
  };
  assert.equal(overlay.pushImage(frame), true);
  assert.equal(overlay.hasAny(), true);
  assert.equal(overlay.hasActive(), true);
  assert.throws(() => overlay.pushImage({
    ...frame,
    imageData: 'data:image/png;base64,AAAA'
  }), /imageData|PNG/);
  assert.equal(overlay.hasAny(), true, 'invalid replacement must preserve the existing presentation');
  assert.equal(overlay.hasActive(), true);
  assert.throws(() => overlay.pushImage({ ...frame, hostId: 'secondary' }), /cannot move between hosts or sessions/);
  assert.equal(overlay.pushImage({
    hostId: 'secondary',
    presentationId: 'p2',
    sessionId: 's2',
    imageData: transparentJpeg
  }), true);

  assert.equal(overlay.suppressSessions(['s1']), true);
  assert.equal(overlay.hasActive(), true);
  assert.equal(overlay.setActiveSession('s2'), true);
  assert.equal(overlay.setActiveSession('s1'), true);
  assert.equal(overlay.setVisible(false), true);
  assert.equal(overlay.hasActive(), false);
  assert.equal(overlay.hasAny(), true);
  assert.equal(overlay.setVisible(true), true);
  assert.equal(overlay.hasActive(), true);
  assert.equal(overlay.invalidateSession('s2', 'p1'), false);
  assert.equal(overlay.invalidateSession('s1', 'p1'), true);
  assert.equal(overlay.hasAny(), true);
  assert.equal(overlay.completeSession('s2'), true);
  assert.equal(overlay.hasAny(), false);
  assert.equal(overlay.completeSession('s2'), false);
  assert.equal(overlay.pushImage({
    hostId: 'main',
    presentationId: 'p3',
    sessionId: 's3',
    imageData: transparentPng
  }), true);
  assert.equal(overlay.removeImage('missing'), false);
  assert.equal(overlay.removeImage('p3'), true);
  assert.equal(overlay.hasAny(), false);
  assert.equal(overlay.detachHost('missing'), false);
  assert.equal(overlay.detachHost('secondary'), true);
  assert.equal(overlay.detachHost('main'), true);
  assert.equal(overlay.stop(), true);
  assert.equal(overlay.hasAny(), false);
  assert.equal(overlay.hasActive(), false);
  assert.equal(overlay.stop(), true);
  assert.deepEqual(activations, []);
  assert.deepEqual(controls, []);

  assert.throws(() => windows.list({ relativeTo: -5 }), /positive safe integer/);
  assert.throws(() => windows.find('42'), /finite number/);
  assert.throws(() => windows.find(1.5), /positive safe integer/);
  assert.throws(() => windows.atPoint({ x: Number.NaN, y: 0 }), /finite/);
  assert.throws(() => windows.atPoint({ x: 0, y: 0 }, { belowId: 0 }), /positive safe integer/);

  const windowList = await windows.list();
  assert.ok(Array.isArray(windowList));
  for (const window of windowList) {
    assert.equal(typeof window.id, 'number');
    assert.ok(window.name === null || typeof window.name === 'string');
    assert.equal(typeof window.bounds.x, 'number');
    assert.equal(typeof window.bounds.y, 'number');
    assert.equal(typeof window.bounds.width, 'number');
    assert.equal(typeof window.bounds.height, 'number');
    assert.equal(typeof window.level, 'number');
    assert.equal(typeof window.ownerPid, 'number');
    assert.ok(window.ownerName === null || typeof window.ownerName === 'string');
    assert.equal(typeof window.isOnscreen, 'boolean');
  }
  const frontmost = await windows.frontmost();
  if (windowList.length > 0) {
    assert.equal(typeof frontmost.bundleId, 'string');
    assert.equal(typeof frontmost.name, 'string');
    assert.ok(frontmost.icon === null || typeof frontmost.icon === 'string');
    assert.ok(frontmost.title === null || typeof frontmost.title === 'string');
    const found = await windows.find(windowList[0].id);
    assert.equal(found?.id, windowList[0].id);
    const below = await windows.list({ relativeTo: windowList[0].id });
    assert.ok(Array.isArray(below));
    assert.ok(below.every((window) => window.id !== windowList[0].id));
    const atPoint = await windows.atPoint({
      x: windowList[0].bounds.x + 0.5,
      y: windowList[0].bounds.y + 0.5
    });
    assert.ok(atPoint === null || typeof atPoint.id === 'number');
  } else {
    assert.equal(frontmost, null);
    assert.equal(await windows.find(1), null);
    assert.deepEqual(await windows.list({ relativeTo: 1 }), []);
    assert.equal(await windows.atPoint({ x: 0, y: 0 }), null);
  }

  assert.throws(() => apps.icon('relative/path'), /absolute path/);
  assert.throws(() => apps.icon('/tmp/app', { size: 'large' }), /small or medium/);
  assert.equal(await apps.icon('/nonexistent/nativekit-app', { size: 'small' }), null);
  assert.equal(await apps.icon('/nonexistent/nativekit-app', { size: 'medium' }), null);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      openHarmonyAddon: mode === 'overrides',
      overlayLifecycle: true,
      overlayValidation: true,
      windowsState: windowList.length === 0 ? 'empty' : 'available',
      appsFallback: true
    },
    assets: []
  };
}
