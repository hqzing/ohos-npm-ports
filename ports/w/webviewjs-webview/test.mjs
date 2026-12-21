// @test-platforms: openharmony
// @test-platform-reason: Upstream 0.6.0 publishes desktop prebuilt bindings only and ships no OpenHarmony backend; this port adds a stateful OpenHarmony arm64 N-API implementation, so functional verification targets OpenHarmony.

import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@webviewjs/webview';
const portPackage = '@ohos-npm-ports/webviewjs-webview';
const nativeBinary = 'webview.openharmony-arm64.node';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  throw new Error(message);
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const bytes = readFileSync(file);
  const header = bytes.subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  for (const symbol of [
    'OH_NativeDisplayManager_GetDefaultDisplayWidth',
    'OH_NativeArkWeb_GetActiveWebEngineVersion',
  ]) {
    assert.ok(bytes.includes(Buffer.from(symbol)), `binding must reference ${symbol}`);
  }
}

function fakePng(width, height) {
  const bytes = Buffer.alloc(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = 8;
  bytes[25] = 6;
  return bytes;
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
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  if (mode === 'overrides') {
    assert.equal(pkg.main, './index.js');
    assert.equal(pkg.types, './index.d.ts');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of [
      'cli',
      'index.d.ts',
      'index.js',
      'js-bindings.js',
      'js-bindings.d.ts',
      'docs',
      nativeBinary,
    ]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.ok(Object.keys(optional).length > 0, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@webviewjs/webview-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    const loader = readFileSync(join(packageRoot, 'js-bindings.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
    assertAarch64Elf(join(packageRoot, nativeBinary));
  }

  const api = requirePackage(upstream);
  for (const name of [
    'Application',
    'BrowserWindow',
    'NativeNotification',
    'TrayIcon',
    'WebContext',
    'Webview',
    'getWebviewVersion',
    'applyUriWorkAround',
    'revertUriWorkAround',
    'isWorkAroundUri',
    'originalUriPrefix',
    'workAroundUriPrefix',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  for (const [name, entries] of Object.entries({
    Theme: ['Light', 'Dark', 'System'],
    FullscreenType: ['Exclusive', 'Borderless'],
    CursorType: ['Default', 'Hand', 'ResizeNorthSouth', 'AllScroll'],
    ProgressBarState: ['None', 'Normal', 'Indeterminate', 'Paused', 'Error'],
    ControlFlow: ['Poll', 'Wait', 'WaitUntil', 'Exit', 'ExitWithCode'],
    IosValidOrientations: ['LandscapeAndPortrait', 'Landscape', 'Portrait'],
    WebviewApplicationEvent: ['WindowCloseRequested', 'ApplicationCloseRequested', 'CustomMenuClick', 'Ready'],
    WebviewEventType: ['PageLoadStarted', 'PageLoadFinished', 'TitleChanged', 'NavigationStarted'],
    WindowCommand: ['Close', 'Show', 'Hide'],
    WindowEventType: ['CloseRequested', 'Moved', 'Resized', 'ThemeChanged'],
  })) {
    assert.ok(api[name] && typeof api[name] === 'object', `missing enum ${name}`);
    for (const entry of entries) {
      assert.equal(typeof api[name][entry], 'number', `missing ${name}.${entry}`);
    }
  }
  assert.equal(api.VERSION, version);
  const webviewVersion = api.getWebviewVersion();
  assert.equal(typeof webviewVersion, 'string');
  assert.match(webviewVersion, /OpenHarmony/);
  assert.equal(api.originalUriPrefix('app'), 'app://');
  assert.equal(api.workAroundUriPrefix('http', 'app'), 'http://app.');
  assert.equal(api.applyUriWorkAround('app://localhost/index.html', 'http', 'app'), 'http://app.localhost/index.html');
  assert.equal(api.isWorkAroundUri('http://app.localhost/index.html', 'http', 'app'), true);
  assert.equal(api.isWorkAroundUri('app://localhost/index.html', 'http', 'app'), false);
  assert.equal(
    api.revertUriWorkAround('http://app.localhost/index.html', 'http', 'app'),
    'app://localhost/index.html',
  );

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(realpathSync(join(packageRoot, nativeBinary))),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  assert.equal(typeof esmApi.Application, 'function');
  assert.equal(esmApi.VERSION, version);

  const cliPath = join(packageRoot, 'cli', 'index.mjs');
  const cliVersion = run(process.execPath, [cliPath, '--version'], { cwd: projectDir, capture: true });
  assert.match(cliVersion.stdout, /WebviewJS v/);
  assert.ok(cliVersion.stdout.includes(expectedVersion), `CLI version must report ${expectedVersion}`);
  assert.match(cliVersion.stdout, /Operating System:/);
  const cliDryRun = run(
    process.execPath,
    [
      cliPath,
      '--build',
      '--dry-run',
      '--runtime',
      'node',
      '--input',
      join(packageRoot, 'index.js'),
      '--output',
      join(projectDir, 'cli-dry-run-output'),
    ],
    { cwd: projectDir, capture: true },
  );
  assert.match(cliDryRun.stdout, /Dry run: building .* using node runtime/);

  const tempRoot = join(projectDir, '.webviewjs-ohos-test');
  mkdirSync(tempRoot, { recursive: true });
  try {
    const legacyApp = new api.Application();
    const legacyEvents = [];
    legacyApp.bind((event) => legacyEvents.push(event.event));
    assert.equal(legacyApp.pumpEvents(), true);
    assert.deepEqual(legacyEvents, ['ready']);
    legacyApp.exit();
    assert.equal(legacyApp.pumpEvents(), false);

    const autoApp = new api.Application();
    const autoReady = autoApp.whenReady({ interval: 5, ref: true });
    await autoReady;
    assert.equal(autoApp.isReady(), true);
    autoApp.stop();
    autoApp.exit();
    assert.equal(autoApp.pumpEvents(), false);

    const app = new api.Application();
    const appEvents = [];
    app.on('ready', () => appEvents.push('ready'));
    const readyPromise = app.whenReady({ autoRun: false });
    assert.equal(app.isReady(), false);
    assert.equal(app.pumpEvents(), true);
    assert.equal(app.isReady(), true);
    assert.deepEqual(appEvents, ['ready']);
    await readyPromise;
    app.pumpEvents();
    assert.deepEqual(appEvents, ['ready']);
    app.setMenu({ items: [{ id: 'reload', label: 'Reload' }] });
    app.setMenu(null);

    assert.throws(() => new api.WebContext(), /createWebContext/);
    const contextData = join(tempRoot, 'context');
    const context = app.createWebContext({ dataDirectory: contextData, allowsAutomation: true });
    assert.equal(context.dataDirectory, contextData);
    assert.equal(context.isCustomProtocolRegistered('app'), false);
    context.setAllowsAutomation(false);
    context.dispose();
    assert.equal(context.isDisposed(), true);
    assert.throws(() => context.dataDirectory, /disposed/);
    assert.throws(() => context.setAllowsAutomation(true), /disposed/);

    const win = app.createBrowserWindow({
      title: 'OpenHarmony',
      width: 640,
      height: 480,
      x: 12,
      y: 34,
      resizable: true,
      visible: false,
      decorations: true,
      maximizable: true,
      minimizable: true,
      focused: true,
      menu: { items: [{ id: 'reload', label: 'Reload' }] },
    });
    assert.equal(win.isChild, false);
    assert.ok(Number.isInteger(win.id()) && win.id() > 0);
    assert.equal(win.title, 'OpenHarmony');
    assert.equal(win.width, 640);
    assert.equal(win.height, 480);
    assert.equal(win.x, 12);
    assert.equal(win.y, 34);
    assert.equal(win.isVisible(), false);
    assert.equal(win.isFocused(), true);
    assert.equal(win.isDecorated(), true);
    assert.equal(win.isClosable(), true);
    assert.equal(win.isResizable(), true);
    assert.equal(win.isMaximizable(), true);
    assert.equal(win.isMinimizable(), true);
    assert.equal(win.isMaximized(), false);
    assert.equal(win.isMinimized(), false);
    assert.equal(win.hasMenu(), true);
    assert.equal(win.theme, api.Theme.System);
    assert.ok(win.scaleFactor() > 0);
    assert.equal(win._preventClose(), false);

    win.show();
    assert.equal(win.isVisible(), true);
    win.hide();
    assert.equal(win.isVisible(), false);
    win.setVisible(true);
    win.setTitle('Renamed');
    assert.equal(win.title, 'Renamed');
    win.setClosable(false);
    win.setMaximizable(false);
    win.setMinimizable(false);
    win.setResizable(false);
    assert.equal(win.isClosable(), false);
    assert.equal(win.isMaximizable(), false);
    assert.equal(win.isMinimizable(), false);
    assert.equal(win.isResizable(), false);
    win.setClosable(true);
    win.setMaximizable(true);
    win.setMinimizable(true);
    win.setResizable(true);
    assert.equal(win.setSize(800, 600), null);
    assert.deepEqual(win.getInnerSize(), { width: 800, height: 600 });
    assert.deepEqual(win.getInnerSize(true), {
      width: Math.round(800 / win.scaleFactor()),
      height: Math.round(600 / win.scaleFactor()),
    });
    assert.deepEqual(win.getOuterSize(), { width: 800, height: 600 });
    assert.equal(win.width, 800);
    assert.equal(win.height, 600);
    win.setMinSize(320, 240);
    assert.deepEqual(win.getInnerSize(), { width: 800, height: 600 });
    win.setMinSize(0, 0);
    win.setMaxSize(1600, 1200);
    assert.deepEqual(win.getInnerSize(), { width: 800, height: 600 });
    win.setMaxSize(0, 0);
    win.setPosition(40, 50);
    assert.deepEqual(win.getPosition(), { x: 40, y: 50 });
    assert.equal(win.x, 40);
    assert.equal(win.y, 50);
    win.center();
    assert.ok(win.x >= 0 && win.y >= 0);
    win.setTheme(api.Theme.Dark);
    assert.equal(win.theme, api.Theme.Dark);
    win.setTheme(api.Theme.Light);
    assert.equal(win.theme, api.Theme.Light);
    win.setFullscreen(api.FullscreenType.Borderless);
    assert.equal(win.fullscreen, api.FullscreenType.Borderless);
    win.setFullscreen(api.FullscreenType.Exclusive);
    assert.equal(win.fullscreen, api.FullscreenType.Exclusive);
    win.setFullscreen(null);
    assert.equal(win.fullscreen, null);
    win.setAlwaysOnTop(true);
    win.setAlwaysOnBottom(true);
    win.setContentProtection(true);
    win.setDecorations(false);
    win.setDecorations(true);
    assert.equal(win.isDecorated(), true);
    win.setProgressBar({ state: api.ProgressBarState.Normal, progress: 50 });
    win.setProgressBar({ state: api.ProgressBarState.None });
    win.setMaximized(true);
    assert.equal(win.isMaximized(), true);
    win.setMinimized(true);
    assert.equal(win.isMinimized(), true);
    assert.equal(win.isMaximized(), false);
    win.setMinimized(false);
    win.setMaximized(false);
    win.setCursor(api.CursorType.Hand);
    win.setCursorVisible(false);
    win.setCursorVisible(true);
    win.setCursorPosition(15, 25);
    assert.deepEqual(win.getCursorPosition(), { x: 15, y: 25 });
    assert.deepEqual(win.getCursorPosition(true), {
      x: Math.round(15 / win.scaleFactor()),
      y: Math.round(25 / win.scaleFactor()),
    });
    win.setIgnoreCursorEvents(true);
    win.setIgnoreCursorEvents(false);
    win.setSkipTaskbar(true);
    win.setSkipTaskbar(false);
    win.setEnable(true);
    win.setUndecoratedShadow(true);
    win.setWindowIcon(Buffer.alloc(16, 255), 4, 4);
    win.setWindowIcon(fakePng(2, 3));
    assert.throws(() => win.setWindowIcon(Buffer.alloc(4), undefined, 2), /width|icon/i);
    assert.throws(() => win.setWindowIcon(Buffer.alloc(0), 2, 2), /empty/i);
    win.removeWindowIcon();
    win.setTaskbarIcon(Buffer.alloc(16, 255), 4, 4);
    win.removeTaskbarIcon();
    assert.throws(() => win.startDragging(), /not supported on OpenHarmony/);
    assert.equal(win.simpleFullscreen(), false);
    assert.equal(win.setSimpleFullscreen(true), false);
    assert.equal(win.hasShadow(), false);
    win.setHasShadow(true);
    win.setTabbingIdentifier('tab');
    assert.equal(win.tabbingIdentifier(), '');
    assert.equal(win.isDocumentEdited(), false);
    win.setDocumentEdited(true);
    assert.equal(win.getWaylandSurface(), 0n);
    win.setIosScaleFactor(2);
    win.setValidOrientations(api.IosValidOrientations.Portrait);
    win.setPrefersHomeIndicatorHidden(true);
    win.setPreferredScreenEdgesDeferringSystemGestures(1);
    win.setPrefersStatusBarHidden(true);
    assert.deepEqual(win.androidContentRect(), { left: 0, top: 0, right: 0, bottom: 0 });
    assert.equal(win.androidConfig(), '');
    assert.equal(typeof win.getNativeHandle(), 'bigint');
    assert.equal(typeof win.getNativeHandleAnyThread(), 'bigint');
    assert.equal(win.getNativeHandle(), 0n);

    const monitors = win.getAvailableMonitors();
    assert.ok(Array.isArray(monitors) && monitors.length >= 1);
    const monitor = monitors[0];
    assert.equal(typeof monitor.name, 'string');
    assert.ok(monitor.scaleFactor > 0);
    assert.ok(monitor.size.width > 0 && monitor.size.height > 0);
    assert.equal(typeof monitor.position.x, 'number');
    assert.ok(Array.isArray(monitor.videoModes) && monitor.videoModes.length >= 1);
    assert.ok(monitor.videoModes[0].size.width > 0);
    assert.ok(monitor.videoModes[0].refreshRate > 0);
    assert.deepEqual(win.getCurrentMonitor(), monitor);
    assert.deepEqual(win.getPrimaryMonitor(), monitor);
    assert.ok(win.getMonitorFromPoint(10, 10));
    assert.equal(win.getMonitorFromPoint(-10, -10), null);
    assert.deepEqual(win.openFileDialog(), []);

    const child = app.createChildBrowserWindow({ title: 'Child', width: 320, height: 200 });
    assert.equal(child.isChild, true);
    assert.notEqual(child.id(), win.id());
    child.dispose();
    assert.equal(child.isDisposed(), true);
    assert.throws(() => child.setTitle('x'), /disposed/);

    const webviewEvents = [];
    const navigationCalls = [];
    const webview = win.createWebview({
      url: 'https://example.test/start',
      width: 500,
      height: 400,
      x: 5,
      y: 6,
      enableDevtools: true,
      navigationHandler: (url) => {
        navigationCalls.push(url);
        return !url.includes('/blocked');
      },
    });
    webview.on('navigation', (event) => webviewEvents.push(['navigation', event.url, event.target]));
    webview.on('page-load-started', (event) => webviewEvents.push(['started', event.url]));
    webview.on('page-load-finished', (event) => webviewEvents.push(['finished', event.url]));
    assert.equal(webview.url(), 'https://example.test/start');
    assert.deepEqual(webview.getBounds(), { x: 5, y: 6, width: 500, height: 400 });
    assert.equal(webview.x, 5);
    assert.equal(webview.y, 6);
    assert.equal(webview.width, 500);
    assert.equal(webview.height, 400);
    assert.equal(webview.isDevtoolsOpen(), false);
    webview.openDevtools();
    assert.equal(webview.isDevtoolsOpen(), true);
    webview.closeDevtools();
    assert.equal(webview.isDevtoolsOpen(), false);
    webview.print();
    webview.zoom(1.5);
    webview.setTheme(api.Theme.Dark);
    webview.setWebviewVisibility(false);
    webview.setWebviewVisibility(true);
    webview.setBackgroundColor(10, 20, 30, 255);
    webview.focus();
    webview.focusParent();

    webview.loadUrl('https://example.test/page');
    assert.equal(webview.url(), 'https://example.test/page');
    await waitFor(
      () =>
        webviewEvents.some((event) => event[0] === 'finished' && event[1] === 'https://example.test/page') &&
        webviewEvents.some((event) => event[0] === 'navigation' && event[1] === 'https://example.test/page'),
      2000,
      'loadUrl did not emit navigation and page-load events',
    );
    const blockedBefore = webviewEvents.length;
    webview.loadUrl('https://example.test/blocked');
    assert.equal(webview.url(), 'https://example.test/page');
    await waitFor(
      () => webviewEvents.slice(blockedBefore).some((event) => event[0] === 'navigation' && event[1].endsWith('/blocked')),
      2000,
      'cancelled navigation did not emit navigation event',
    );
    await sleep(30);
    assert.ok(
      !webviewEvents.some((event) => event[0] === 'started' && event[1].endsWith('/blocked')),
      'cancelled navigation must not emit page-load events',
    );
    assert.ok(navigationCalls.includes('https://example.test/blocked'));
    webview.loadHtml('<h1 id="title">Hello OpenHarmony</h1>');
    assert.equal(webview.url(), 'about:blank');
    await waitFor(
      () => webviewEvents.some((event) => event[0] === 'finished' && event[1] === 'about:blank'),
      2000,
      'loadHtml did not emit page-load events',
    );
    webview.loadUrlWithHeaders('https://example.test/headers', [{ key: 'X-Test', value: '1' }]);
    assert.equal(webview.url(), 'https://example.test/headers');
    webview.reload();
    webview.evaluateScript('window.answer = 42;');
    let scriptCallbackArgs = null;
    webview.evaluateScriptWithCallback('1 + 1', (...args) => {
      scriptCallbackArgs = args;
    });
    await waitFor(() => scriptCallbackArgs !== null, 2000, 'evaluateScriptWithCallback did not invoke callback');
    assert.equal(scriptCallbackArgs[0], null);
    assert.equal(scriptCallbackArgs[1], 'undefined');

    webview.expose('nativeBridge', {
      version: '1.0',
      add(a, b) {
        return a + b;
      },
      async echo(value) {
        return value;
      },
    });
    assert.throws(
      () => webview.expose('nativeBridge', { duplicate: true }),
      /already registered/,
    );
    assert.throws(() => webview.expose('bad-name', {}), /valid JavaScript identifier/);
    const cyclic = {};
    cyclic.self = cyclic;
    assert.throws(() => webview.expose('cyclic', cyclic), /not JSON-serialisable/);
    assert.throws(() => webview._exposeInternal('invalid', 'not json', []), /valid JSON/);
    assert.throws(() => webview._exposeInternal('notObject', '[]', []), /JSON object/);
    webview.onIpcMessage(() => {});
    webview.onIpcMessage(null);

    webview.setCookie({
      name: 'session',
      value: 'abc',
      domain: 'example.test',
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });
    webview.setCookie({ name: 'other', value: 'xyz', domain: 'other.test', path: '/' });
    webview.setCookie({
      name: 'session',
      value: 'updated',
      domain: 'example.test',
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });
    assert.equal(webview.getCookies().length, 2);
    const filteredCookies = webview.getCookies('https://example.test/path');
    assert.equal(filteredCookies.length, 1);
    assert.equal(filteredCookies[0].name, 'session');
    assert.equal(filteredCookies[0].value, 'updated');
    assert.equal(filteredCookies[0].httpOnly, true);
    assert.equal(filteredCookies[0].secure, true);
    assert.equal(filteredCookies[0].sameSite, 'lax');
    webview.deleteCookie('session', 'example.test', '/');
    assert.equal(webview.getCookies().length, 1);
    assert.equal(webview.getCookies()[0].name, 'other');
    webview.clearAllBrowsingData();
    assert.equal(webview.getCookies().length, 0);

    webview.setBounds({ x: 10, y: 20, width: 300, height: 200 });
    assert.deepEqual(webview.getBounds(), { x: 10, y: 20, width: 300, height: 200 });
    assert.equal(webview.width, 300);
    assert.equal(webview.height, 200);
    assert.throws(() => webview.setBounds({ x: 0, y: 0, width: -1, height: 10 }), /negative/);

    let protocolRequest = null;
    win.registerProtocol('app', async (request) => {
      protocolRequest = {
        url: request.url,
        method: request.method,
        header: request.headers.get('x-game'),
      };
      return new Response('<h1>protocol response</h1>', {
        status: 200,
        headers: { 'content-type': 'text/html', 'x-source': 'openharmony-port' },
      });
    });
    const protocolWebview = win.createWebview({ url: 'about:blank' });
    const protocolEvents = [];
    protocolWebview.on('page-load-finished', (event) => protocolEvents.push(event.url));
    protocolWebview.loadUrl('app://localhost/index.html');
    await waitFor(() => protocolRequest !== null, 2000, 'custom protocol handler was not invoked');
    assert.deepEqual(protocolRequest, {
      url: 'app://localhost/index.html',
      method: 'GET',
      header: null,
    });
    await waitFor(
      () => protocolEvents.includes('app://localhost/index.html'),
      2000,
      'custom protocol response did not complete page load',
    );
    assert.equal(protocolWebview.url(), 'app://localhost/index.html');

    webview.dispose();
    assert.equal(webview.isDisposed(), true);
    assert.throws(() => webview.loadUrl('https://example.test/after-dispose'), /disposed/);
    win.dispose();
    assert.equal(win.isDisposed(), true);
    assert.equal(protocolWebview.isDisposed(), true);
    assert.throws(() => win.setTitle('disposed'), /disposed/);

    const notificationEvents = [];
    const notification = new api.Notification('Build complete', { body: 'OpenHarmony package ready' });
    assert.equal(api.Notification.permission, 'granted');
    assert.equal(await api.Notification.requestPermission(), 'granted');
    assert.equal(notification.title, 'Build complete');
    assert.equal(notification.body, 'OpenHarmony package ready');
    assert.equal(notification.onclick, null);
    notification.onclick = () => {};
    assert.equal(typeof notification.onclick, 'function');
    notification.onclick = null;
    notification.on('show', (event) => notificationEvents.push(event.type));
    notification.on('close', (event) => notificationEvents.push(event.type));
    await waitFor(() => notificationEvents.includes('show'), 2000, 'notification did not emit show');
    notification.close();
    await waitFor(() => notificationEvents.includes('close'), 2000, 'notification did not emit close');
    const closeCount = notificationEvents.filter((event) => event === 'close').length;
    notification.close();
    await sleep(30);
    assert.equal(notificationEvents.filter((event) => event === 'close').length, closeCount);

    const notificationErrors = [];
    const invalidNotification = new api.Notification('Invalid image', {
      image: Buffer.from('not an image'),
    });
    invalidNotification.on('error', (event) => notificationErrors.push(event.error));
    await waitFor(() => notificationErrors.length > 0, 2000, 'invalid notification image did not emit error');
    assert.match(notificationErrors[0].message, /Failed to decode notification image/);

    assert.throws(() => app.createTrayIcon({ id: 'tray' }), /not supported on OpenHarmony/);
    assert.throws(() => new api.TrayIcon(), /not supported on OpenHarmony/);

    const context2 = app.createWebContext({ dataDirectory: join(tempRoot, 'context2') });
    const visibleWindow = app.createBrowserWindow({ title: 'Owned' });
    const ownedWebview = visibleWindow.createWebview({ html: '<p>owned</p>' });
    app.exit();
    assert.equal(app.pumpEvents(), false);
    assert.equal(visibleWindow.isDisposed(), true);
    assert.equal(ownedWebview.isDisposed(), true);
    assert.equal(context2.isDisposed(), true);
    assert.throws(() => context2.dataDirectory, /disposed/);
    assert.throws(() => app.createBrowserWindow(), /disposed/);
    assert.throws(() => app.createWebContext(), /disposed/);
    assert.throws(() => app.createTrayIcon({}), /disposed/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        loader: 'packaged',
        webviewVersion,
        cli: true,
        application: true,
        window: true,
        monitors: monitors.length,
        webview: true,
        events: webviewEvents.length,
        customProtocol: true,
        cookies: true,
        expose: true,
        notifications: true,
        trayUnsupported: true,
        disposal: true,
      },
      assets: [],
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
