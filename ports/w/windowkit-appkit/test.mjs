// @test-platforms: openharmony
// @test-platform-reason: Upstream is a macOS-only AppKit/Core Animation Objective-C++ addon; this port provides a portable OpenHarmony software backend while preserving the macOS native loader path, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@windowkit/appkit';
const portPackage = '@ohos-npm-ports/windowkit-appkit';
const exportsList = [
  'GradientLayer',
  'Layer',
  'ShapeLayer',
  'TextLayer',
  'Window',
  'accessibility',
  'app',
  'calendars',
  'controls',
  'native',
  'notifications',
  'permissions',
  'screenColor',
  'text',
  'transaction',
  'withoutAnimations',
];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export default async function test({
  requirePackage,
  resolvePackage,
  projectDir,
  mode,
  version,
  revision,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.license, 'MIT');
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'), 'package must declare OpenHarmony');
    assert.ok(pkg.os.includes('darwin'), 'package must preserve macOS support');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('index.js'), 'index.js must be published');
    assert.ok(pkg.files.includes('openharmony-backend.js'), 'OpenHarmony backend must be published');
    assert.ok(typeof pkg.dependencies?.['node-addon-api'] === 'string', 'upstream dependency metadata must be kept');
    const backendPath = join(packageRoot, 'openharmony-backend.js');
    assert.ok(existsSync(backendPath), 'OpenHarmony backend must be installed');
    const stat = lstatSync(backendPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'backend must be a non-empty regular file');
    const indexSource = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(indexSource, /process\.platform === 'openharmony'/);
    assert.match(indexSource, /require\('\.\/openharmony-backend\.js'\)/);
    assert.match(indexSource, /process\.platform !== 'darwin'/, 'desktop platform guard must remain');
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const appkit = requirePackage(upstream);
  assert.deepEqual(Object.keys(appkit).sort(), exportsList);
  for (const name of exportsList) assert.ok(appkit[name] !== undefined, `missing export ${name}`);

  const loadedBackend = Object.keys(projectRequire.cache)
    .map((file) => resolve(file))
    .includes(resolve(packageRoot, 'openharmony-backend.js'));
  assert.ok(loadedBackend, 'loader did not select the OpenHarmony backend');
  assert.deepEqual(
    Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node')),
    [],
    'OpenHarmony must not load the macOS native addon',
  );

  const {
    app, Window, Layer, TextLayer, GradientLayer, ShapeLayer,
    transaction, withoutAnimations, text, controls, permissions,
    notifications, calendars, screenColor, accessibility, native,
  } = appkit;
  assert.equal(native.colorSpace(), 'sRGB');
  assert.deepEqual(native.transformForms(), ['translate', 'rotate', 'scale', 'matrix', 'matrix3d']);

  const workDir = mkdtempSync(join(tmpdir(), 'windowkit-appkit-port-'));
  try {
    // Window, retained layer tree, hit testing and z-order.
    const win = new Window({ width: 200, height: 120, title: 'OpenHarmony' });
    assert.deepEqual(win.size, { width: 200, height: 120 });
    assert.equal(win.visible, true);
    assert.equal(win.scale, 1);

    const card = new Layer();
    card.set({
      frame: [20, 20, 100, 60],
      backgroundColor: [0.2, 0.4, 0.8, 1],
      cornerRadius: 8,
      opacity: 0.9,
    });
    win.root.add(card);
    assert.equal(card.parent, win.root);
    const label = new TextLayer();
    label.set({ frame: [30, 30, 70, 20] }).text({
      string: 'OpenHarmony',
      fontName: 'Helvetica',
      fontSize: 12,
      color: [1, 1, 1, 1],
      align: 'center',
    });
    card.add(label);
    const badge = new Layer();
    badge.set({ frame: [10, 10, 20, 20], zPosition: 2 });
    card.add(badge);
    assert.equal(win.hitTest(40, 40), badge);
    assert.equal(win.hitTest(60, 55), label);
    assert.equal(win.hitTest(5, 5), null);
    badge.set({ hidden: true });
    assert.equal(win.hitTest(40, 40), card);
    badge.set({ hidden: false });
    badge.remove();
    assert.equal(badge.parent, null);
    assert.equal(card.children.includes(badge), false);
    badge.set({ hidden: false });
    card.add(badge);
    assert.equal(win.hitTest(40, 40), badge);
    card.remove();
    assert.equal(card.parent, null);
    win.root.add(card);
    assert.equal(win.hitTest(40, 40), badge);

    // Property validation is atomic, matching the native bridge contract.
    const propsLayer = new Layer();
    propsLayer.set({ frame: [0, 0, 10, 10], backgroundColor: [1, 0, 0, 1] });
    assert.equal(native.presentationValue(propsLayer._h, 'backgroundColor').join(','), '1,0,0,1');
    assert.throws(
      () => propsLayer.set({ backgroundColor: [0, 1, 0, 1], transform: { matrix: [1, 2, 3] } }),
      /transform: matrix is six finite numbers, matrix3d sixteen/,
    );
    assert.equal(native.presentationValue(propsLayer._h, 'backgroundColor').join(','), '1,0,0,1');
    assert.throws(
      () => propsLayer.set({ contentsGravity: 'nope' }),
      /contentsGravity: resize, resizeAspect/,
    );
    assert.throws(
      () => propsLayer.set({ contentsRect: [0, 0, 1] }),
      /contentsRect: \[x, y, width, height\]/,
    );
    propsLayer.set({
      transform: { matrix: [1, 0, 0, 1, 5, 6] },
      contentsGravity: 'resizeAspect',
      contentsRect: [0, 0, 0.5, 0.5],
      contentsCenter: [0.25, 0.25, 0.5, 0.5],
    });
    assert.equal(propsLayer._h.name !== null, true);

    // Transactions and animations.
    transaction(() => card.set({ opacity: 0.5 }), { duration: 0.1, timing: 'linear' });
    withoutAnimations(() => card.set({ opacity: 1 }));
    native.removeAllAnimations(card._h);
    assert.equal(native.presentationValue(card._h, 'opacity'), 1);

    const animLayer = native.createLayer();
    native.setLayerProps(animLayer, {
      opacity: 0,
      position: [0, 0],
      backgroundColor: [0, 0, 0, 1],
    });
    assert.equal(
      native.addAnimation(animLayer, 'opacity', {
        from: 0, to: 1, duration: 1, timing: 'linear', speed: 0, timeOffset: 0.25,
      }, 'fade'),
      1,
    );
    assert.equal(native.presentationValue(animLayer, 'opacity'), 0.25);
    native.removeAnimation(animLayer, 'fade');
    assert.equal(
      native.addAnimation(animLayer, 'opacity', {
        from: 0, to: 1, duration: 2, timing: [0, 0, 1, 1], speed: 0, timeOffset: 1,
      }, 'curve'),
      2,
    );
    assert.equal(native.presentationValue(animLayer, 'opacity'), 0.5);
    native.removeAnimation(animLayer, 'curve');
    native.addAnimation(animLayer, 'opacity', {
      values: [0, 1, 0], duration: 1, timing: 'linear', speed: 0, timeOffset: 0.25,
    }, 'keyframes');
    assert.equal(native.presentationValue(animLayer, 'opacity'), 0.5);
    native.removeAnimation(animLayer, 'keyframes');
    native.addAnimation(animLayer, 'backgroundColor', {
      from: [0, 0, 0, 1], to: [1, 0, 0, 1], duration: 1, timing: 'linear', speed: 0, timeOffset: 0.5,
    }, 'color');
    assert.deepEqual(
      native.presentationValue(animLayer, 'backgroundColor').map((value) => Math.round(value * 100) / 100),
      [0.5, 0, 0, 1],
    );
    native.removeAnimation(animLayer, 'color');
    native.addAnimation(animLayer, 'position', {
      from: [0, 0], to: [10, 20], duration: 1, timing: 'linear', speed: 0, timeOffset: 0.5,
    }, 'position');
    assert.deepEqual(native.presentationValue(animLayer, 'position'), [5, 10]);
    native.removeAnimation(animLayer, 'position');
    const springDuration = native.addAnimation(animLayer, 'opacity', {
      spring: true, from: 0, to: 1,
    }, 'spring');
    assert.ok(springDuration > 0, 'spring must report a positive duration');
    native.removeAllAnimations(animLayer);
    assert.throws(
      () => native.addAnimation(animLayer, 'opacity', { from: 0, to: 1, timing: 'bogus' }),
      /timing: unknown curve/,
    );
    assert.throws(
      () => native.addAnimation(animLayer, 'opacity', { from: 0, to: 1, spring: { mass: 0 } }),
      /spring: mass and stiffness are positive/,
    );
    assert.throws(
      () => native.addAnimation(animLayer, 'opacity', { values: [0, 1], keyTimes: [0], duration: 1 }),
      /keyTimes: one number per value/,
    );

    const animationEvents = [];
    native.setBackendEventCallback((event) => animationEvents.push(event));
    native.addAnimation(animLayer, 'opacity', {
      from: 0, to: 1, duration: 0.01, timing: 'linear', id: 'end-check',
    }, 'end-check');
    await sleep(30);
    native.pump();
    assert.ok(
      animationEvents.some((event) => event.type === 'animation-end' && event.id === 'end-check' && event.finished === true),
      'animation-end event was not delivered',
    );
    native.setBackendEventCallback(null);

    // Software surfaces, drawing commands, blend modes and shared buffers.
    const surface = native.createSurface(16, 16, 2);
    assert.deepEqual(native.surfaceSize(surface), { width: 16, height: 16, scale: 2 });
    native.ctxSetFillColor(surface, 1, 0, 0, 1);
    native.ctxFillRect(surface, 0, 0, 16, 16);
    assert.deepEqual([...native.ctxGetImageData(surface, 0, 0, 1, 1)], [255, 0, 0, 255]);
    native.ctxSave(surface);
    native.ctxTranslate(surface, 4, 4);
    native.ctxSetFillColor(surface, 0, 0, 1, 0.5);
    native.ctxFillRect(surface, 0, 0, 4, 4);
    native.ctxRestore(surface);
    assert.deepEqual([...native.ctxGetImageData(surface, 0, 0, 1, 1)], [255, 0, 0, 255]);
    const blended = [...native.ctxGetImageData(surface, 5, 5, 1, 1)];
    assert.ok(blended[0] > 100 && blended[0] < 160 && blended[2] > 100 && blended[2] < 160 && blended[3] === 255);
    native.ctxClearRect(surface, 4, 4, 4, 4);
    assert.deepEqual([...native.ctxGetImageData(surface, 5, 5, 1, 1)], [0, 0, 0, 0]);

    const raw = Buffer.from([255, 128, 0, 128, 1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255]);
    native.ctxPutImageData(surface, raw, 2, 2, 0, 0);
    assert.deepEqual([...native.ctxGetImageData(surface, 0, 0, 2, 2)], [...raw]);
    assert.deepEqual([...native.ctxGetImageData(surface, 0, 1, 2, 1)], [4, 5, 6, 255, 7, 8, 9, 255]);

    const listA = native.createSurface(8, 8, 1);
    const listB = native.createSurface(8, 8, 1);
    const commandList = new Float64Array([
      15, 1, 0, 0, 1,
      24, 1, 1, 4, 4,
      17, 1,
    ]);
    assert.equal(native.ctxDrawList(listA, commandList), 3);
    native.ctxSetFillColor(listB, 1, 0, 0, 1);
    native.ctxFillRect(listB, 1, 1, 4, 4);
    assert.deepEqual(native.ctxGetImageData(listA, 0, 0, 8, 8), native.ctxGetImageData(listB, 0, 0, 8, 8));
    assert.throws(() => native.ctxDrawList(listA, [1, 2]), /Float64Array/);

    const source = native.createSurface(4, 4, 1);
    native.ctxSetFillColor(source, 0, 1, 0, 1);
    native.ctxFillRect(source, 0, 0, 4, 4);
    const destination = native.createSurface(4, 4, 1);
    native.ctxSetFillColor(destination, 1, 0, 0, 1);
    native.ctxFillRect(destination, 0, 0, 4, 4);
    assert.equal(native.ctxSetBlendMode(destination, 'not-a-mode'), false);
    assert.equal(native.ctxSetBlendMode(destination, 'copy'), true);
    native.ctxDrawSurface(destination, source, 0, 0, 4, 4, 0, 0, 4, 4);
    native.ctxSetBlendMode(destination, 'source-over');
    assert.deepEqual([...native.ctxGetImageData(destination, 1, 1, 1, 1)], [0, 255, 0, 255]);
    assert.deepEqual(native.blitSurface(source, 0, 0, 4, 4, destination, 2, 2, [0, 0, 4, 4]), [2, 2, 2, 2]);
    assert.equal(native.blitSurface(source, 0, 0, 0, 0, destination, 0, 0), null);
    assert.throws(() => native.blitSurface(source, 0, 0, 1, 1, source, 0, 0), /one bitmap/);
    const copyDst = native.createSurface(4, 4, 1);
    native.copySurfaceRegion(source, copyDst, [1, 1, 2, 2]);
    assert.deepEqual([...native.ctxGetImageData(copyDst, 1, 1, 1, 1)], [0, 255, 0, 255]);
    assert.deepEqual([...native.ctxGetImageData(copyDst, 0, 0, 1, 1)], [0, 0, 0, 0]);
    assert.throws(() => native.copySurfaceRegion(source, surface), /size mismatch/);

    native.scrollSurface(destination, 0, 0, 4, 4, 1, 0);
    assert.deepEqual([...native.ctxGetImageData(destination, 0, 0, 1, 1)], [...native.ctxGetImageData(destination, 1, 1, 1, 1)]);

    const shared = native.createSurfaceIOSurface(4, 4, 1);
    assert.ok(shared.iosurfaceId > 0);
    const looked = native.surfaceFromIOSurfaceID(shared.iosurfaceId, 1);
    assert.equal(looked.width, 4);
    assert.equal(looked.height, 4);
    native.ctxSetFillColor(shared.handle, 0, 0, 1, 1);
    native.ctxFillRect(shared.handle, 0, 0, 4, 4);
    assert.deepEqual([...native.ctxGetImageData(looked.handle, 0, 0, 1, 1)], [0, 0, 255, 255]);
    native.surfaceLock(shared.handle);
    native.surfaceUnlock(shared.handle);
    assert.equal(native.surfaceIsInUse(shared.handle), false);

    const filtered = native.createSurface(4, 4, 1);
    const grayscale = [0.2126, 0.7152, 0.0722, 0, 0.2126, 0.7152, 0.0722, 0, 0.2126, 0.7152, 0.0722, 0];
    assert.equal(
      native.ctxDrawSurfaceFiltered(filtered, source, 0, 0, 4, 4, 0, 0, 4, 4, {
        matrices: [grayscale], alpha: 1, blur: 0,
      }),
      true,
    );
    const gray = [...native.ctxGetImageData(filtered, 1, 1, 1, 1)];
    assert.ok(gray[0] > 175 && gray[0] < 190 && gray[0] === gray[1] && gray[1] === gray[2]);
    assert.equal(native.ctxDrawSurfaceFiltered(filtered, source, 0, 0, 0, 0, 0, 0, 4, 4, {}), false);

    const gradientSurface = native.createSurface(8, 8, 1);
    native.ctxFillLinearGradient(gradientSurface, 0, 0, 8, 0, [0, 1, 0, 0, 1, 1, 0, 0, 1, 1], 1, 0, 0, 8, 8);
    const left = [...native.ctxGetImageData(gradientSurface, 0, 4, 1, 1)];
    const right = [...native.ctxGetImageData(gradientSurface, 7, 4, 1, 1)];
    assert.ok(left[0] > 200 && left[2] < 40 && right[2] > 200 && right[0] < 40);

    native.releaseSurface(shared.handle);
    native.releaseSurface(shared.handle);
    assert.throws(() => native.ctxGetImageData(shared.handle, 0, 0, 1, 1), /surface was released/);
    assert.throws(() => native.ctxGetImageData({}, 0, 0, 1, 1), /expected a surface handle/);

    // Text measurement/rasterization and native controls.
    const metrics = text.measure({ text: 'Hello\nOpenHarmony', fontName: 'Menlo', fontSize: 16 });
    assert.ok(metrics.width > 0 && metrics.ascent > 0 && metrics.descent > 0 && metrics.leading >= 0);
    const glyphs = text.render({
      text: 'OpenHarmony', fontName: 'Helvetica', fontSize: 16,
      color: [1, 1, 1, 1], scale: 2, maxWidth: 200,
    });
    assert.ok(glyphs.width > 0 && glyphs.height > 0 && glyphs.scale === 2);
    const glyphLayer = new Layer();
    glyphLayer.set({ frame: [0, 0, glyphs.width, glyphs.height] }).setImage(glyphs);
    assert.equal(glyphLayer.parent, null);

    for (const kind of ['push', 'flexiblePush', 'checkbox', 'radio', 'popup', 'slider', 'switch']) {
      const rendered = controls.render({
        kind, title: 'OK', state: 1, value: 0.75, isDefault: kind === 'push',
        width: kind === 'slider' ? 90 : undefined,
        height: 22, scale: 2,
      });
      assert.ok(rendered.width > 0 && rendered.height > 0 && rendered.image, `control ${kind} failed`);
    }
    assert.equal(typeof controls.isDark(), 'boolean');
    assert.throws(() => controls.render({ kind: 'bogus' }), /unknown control kind/);
    const measured = native.measureControl({ kind: 'push', title: 'Hello' });
    assert.ok(measured.width > 0 && measured.height > 0);
    const controlSurface = native.createSurface(60, 24, 1);
    let controlDone = false;
    native.drawControlIntoSurface(controlSurface, {
      kind: 'push', title: 'Go', width: 60, height: 24, scale: 1,
    }, () => { controlDone = true; });
    assert.equal(controlDone, true);
    const controlPixels = [...native.ctxGetImageData(controlSurface, 0, 0, 60, 24)];
    assert.ok(controlPixels.some((value) => value !== 0), 'control bitmap must contain pixels');

    // Window snapshot writes a real PNG from the retained layer tree.
    const snapshotPath = join(workDir, 'snapshot.png');
    const colorLayer = new Layer();
    colorLayer.set({ frame: [0, 0, 120, 80], backgroundColor: [0.1, 0.2, 0.3, 1] });
    win.root.add(colorLayer);
    const gradientLayer = new GradientLayer();
    gradientLayer.set({ frame: [0, 0, 60, 80] });
    gradientLayer.gradient({
      colors: [[1, 0, 0, 1], [0, 0, 1, 1]], locations: [0, 1],
      startPoint: [0, 0.5], endPoint: [1, 0.5], type: 'linear',
    });
    win.root.add(gradientLayer);
    const shapeLayer = new ShapeLayer();
    shapeLayer.set({ frame: [60, 0, 60, 80] });
    shapeLayer.shape({
      path: [['move', 5, 5], ['line', 55, 5], ['line', 30, 70], ['close']],
      fillColor: [0, 1, 0, 1], strokeColor: [1, 1, 1, 1], lineWidth: 2, fillRule: 'nonzero',
    });
    win.root.add(shapeLayer);
    const textLayer = new TextLayer();
    textLayer.set({ frame: [10, 40, 100, 30] }).text({
      string: 'OH', fontSize: 18, color: [1, 1, 1, 1], align: 'center',
    });
    win.root.add(textLayer);
    assert.equal(win.snapshot(snapshotPath), true);
    const png = readFileSync(snapshotPath);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 200);
    assert.equal(png.readUInt32BE(20), 120);
    assert.ok(png.length > 100, 'snapshot PNG must contain image data');

    // Event pump and callback delivery.
    const pointerEvents = [];
    app.onEvent((event) => pointerEvents.push(event));
    native.postMouseEvent(win._h, 'down', 25, 35);
    app.pump();
    assert.equal(pointerEvents.length, 1);
    assert.equal(pointerEvents[0].type, 'mousedown');
    assert.equal(pointerEvents[0].x, 25);
    assert.equal(pointerEvents[0].y, 35);
    app.onEvent(null);
    const ticks = [];
    app.run({ fps: 60, onTick: () => ticks.push(1) });
    await sleep(50);
    app.stop();
    assert.ok(ticks.length >= 1, 'app.run must tick');
    win.close();
    assert.equal(win.visible, false);

    // Permissions, notifications, calendars and accessibility state.
    assert.equal(permissions.status('camera'), 'notDetermined');
    assert.equal(await permissions.request('camera'), 'authorized');
    assert.equal(permissions.status('camera'), 'authorized');
    assert.equal(await permissions.request('calendars', { access: 'write-only' }), 'writeOnly');
    assert.equal(permissions.status('calendars'), 'writeOnly');
    assert.equal(permissions.openSettings('camera'), true);

    const notificationInfo = await notifications.settings();
    assert.equal(notificationInfo.available, true);
    assert.equal(notificationInfo.authorizationStatus, 'notDetermined');
    assert.equal(await notifications.requestAuthorization(), true);
    notifications.setCategories([{ id: 'message', actions: [{ id: 'reply', title: 'Reply' }] }]);
    const categories = await notifications.categories();
    assert.equal(categories[0].id, 'message');
    const notificationId = await notifications.post({ title: 'Hello', body: 'OpenHarmony' });
    assert.equal(typeof notificationId, 'string');
    let delivered = await notifications.delivered();
    assert.ok(delivered.some((entry) => entry.identifier === notificationId));
    await notifications.update(notificationId, { body: 'Updated' });
    delivered = await notifications.delivered();
    assert.equal(delivered.find((entry) => entry.identifier === notificationId).body, 'Updated');
    notifications.remove(notificationId);
    delivered = await notifications.delivered();
    assert.equal(delivered.some((entry) => entry.identifier === notificationId), false);

    const calendarList = await calendars.list();
    assert.equal(calendarList[0].id, 'local-default');
    const defaultCalendar = await calendars.defaultCalendar();
    assert.equal(defaultCalendar.id, 'local-default');
    const startMs = Date.UTC(2026, 0, 1, 10, 0, 0);
    const endMs = startMs + 3600000;
    const eventId = await calendars.saveEvent({
      title: 'OpenHarmony launch',
      start: new Date(startMs),
      end: new Date(endMs),
      calendar: 'local-default',
    });
    assert.equal(typeof eventId, 'string');
    let events = await calendars.eventsBetween({
      start: new Date(startMs - 1000), end: new Date(endMs + 1000),
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].title, 'OpenHarmony launch');
    assert.equal(events[0].start, startMs);
    await calendars.saveEvent({
      id: eventId, title: 'Updated', start: new Date(startMs), end: new Date(endMs), calendar: 'local-default',
    });
    events = await calendars.eventsBetween({ start: startMs, end: endMs });
    assert.equal(events[0].title, 'Updated');
    await calendars.removeEvent(eventId);
    events = await calendars.eventsBetween({ start: startMs, end: endMs });
    assert.equal(events.length, 0);
    await calendars.commit();
    await calendars.reset();
    await assert.rejects(
      calendars.eventsBetween({ start: new Date(endMs), end: new Date(startMs) }),
      /end must not precede start/,
    );

    const displayOptions = accessibility.displayOptions();
    for (const key of ['reduceMotion', 'reduceTransparency', 'increaseContrast', 'differentiateWithoutColor', 'invertColors']) {
      assert.equal(typeof displayOptions[key], 'boolean', `missing accessibility field ${key}`);
    }
    native.postAccessibilityDisplayChange({ reduceMotion: true });
    assert.equal(accessibility.displayOptions().reduceMotion, true);
    native.postAccessibilityDisplayChange({ reduceMotion: false });
    await assert.rejects(() => screenColor.sample(), /sampleScreenColor is unavailable/);

    // Application, window2, pasteboard and menu state.
    native.setAppName('OpenHarmony Test App');
    assert.equal(native.appInfo().name, 'OpenHarmony Test App');
    assert.equal(native.setActivationPolicy('accessory'), true);
    assert.equal(native.activationPolicy(), 'accessory');
    native.setActivationPolicy('regular');
    const screens = native.listScreens();
    assert.ok(Array.isArray(screens) && screens.length > 0 && screens[0].width > 0);

    const win2 = native.createWindow2({ width: 320, height: 200, title: 'W2', x: 10, y: 20 });
    assert.equal(native.getWindowFrame(win2).width, 320);
    assert.equal(native.windowIsVisible(win2), true);
    native.setWindowFrame(win2, 30, 40, 400, 300);
    assert.equal(native.getWindowFrame(win2).width, 400);
    assert.equal(native.windowState(native.windowNumber(win2)).height, 300);
    native.hideWindow(win2);
    assert.equal(native.windowIsVisible(win2), false);
    native.showWindow(win2);
    assert.equal(native.windowNumberAtPoint(100, 100), native.windowNumber(win2));
    native.setWindowTitle(win2, 'Renamed');
    native.setWindowMinMax(win2, { minWidth: 100, minHeight: 80, maxWidth: 1000, maxHeight: 800 });
    native.setWindowFullScreen(win2, true);
    assert.equal(native.getWindowFrame(win2).fullscreen, true);
    native.setWindowFullScreen(win2, false);
    native.setWindowZoomed(win2, true);
    assert.equal(native.getWindowFrame(win2).zoomed, true);
    native.setWindowMiniaturized(win2, true);
    assert.equal(native.getWindowFrame(win2).miniaturized, true);
    native.setWindowMiniaturized(win2, false);
    native.setResizeHandshake(win2, { waitMs: 20 });
    assert.throws(() => native.setResizeHandshake(win2, { waitMs: -1 }), /waitMs is a/);
    native.destroyWindow2(win2);

    native.pasteboardWriteText('OpenHarmony clipboard');
    assert.equal(native.pasteboardReadText(), 'OpenHarmony clipboard');
    assert.ok(native.pasteboardChangeCount() >= 1);
    native.pasteboardClear();
    assert.equal(native.pasteboardReadText(), '');
    assert.equal(native.pasteboardTypeForMIME('text/plain'), 'public.utf8-plain-text');
    assert.equal(native.pasteboardTypeInfo('public.png').type, 'public.png');
    assert.equal(native.contentTypeFor({ extension: 'png' }), 'public.png');
    assert.equal(native.contentTypeFor({ mime: 'application/json' }), 'public.json');
    native.setMainMenu({ items: [{ id: 'file', title: 'File' }] });
    assert.equal(native.mainMenuInfo().items.length, 1);
    const statusId = native.createStatusItem({ title: 'OH' });
    assert.equal(native.statusItemInfo(statusId).title, 'OH');
    native.setStatusItem(statusId, { title: 'OH2' });
    assert.equal(native.statusItemInfo(statusId).title, 'OH2');
    native.removeStatusItem(statusId);

    // Hardware-only Apple services fail explicitly instead of silently faking success.
    assert.deepEqual(native.captureDevices(), []);
    assert.throws(() => native.openCamera(null, {}), /unavailable on OpenHarmony/);
    assert.throws(() => native.createPlayer('file:///tmp/missing.mp4'), /unavailable on OpenHarmony/);
    assert.deepEqual(native.videoCodecSupport(), { encode: [], decode: [] });
    assert.deepEqual(native.videoFormats(), { surfaces: ['NV12', 'BGRA'], frames: ['NV12', 'I420', 'BGRA'] });
    assert.deepEqual(native.filterGraphPrimitives(), []);
    assert.equal(native.ctxDrawFilterGraph(), false);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        backend: 'openharmony',
        exports: exportsList.length,
        layerTree: true,
        hitTesting: true,
        validation: true,
        animations: true,
        surfaces: true,
        drawList: true,
        blendModes: true,
        sharedSurfaces: true,
        gradients: true,
        text: true,
        controls: true,
        snapshot: true,
        events: true,
        permissions: true,
        notifications: true,
        calendars: true,
        accessibility: true,
        accessibilitySamplerError: true,
        window2: true,
        pasteboard: true,
        menus: true,
        hardwareUnavailableErrors: true,
        nativeAddonLoaded: false,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
