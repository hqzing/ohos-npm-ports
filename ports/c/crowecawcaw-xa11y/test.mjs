import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@crowecawcaw/xa11y';
const portPackage = '@ohos-npm-ports/crowecawcaw-xa11y';
const nativeBinary = 'xa11y.openharmony-arm64.node';
const runtimeLibrary = 'libxkbcommon.so.0';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function lastAction(probe) {
  const log = probe.actions();
  assert.ok(log.length > 0, 'expected a recorded mock action');
  return log.at(-1);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const optionalDependencies = Object.entries(pkg.optionalDependencies ?? {});
  assert.equal(optionalDependencies.length, 6, 'upstream desktop platform dependencies must remain');
  for (const [name, range] of optionalDependencies) {
    assert.ok(name.startsWith('@crowecawcaw/xa11y-'), `unexpected optional dependency ${name}`);
    assert.equal(range, version, `${name} must track upstream ${version}`);
  }

  if (mode === 'overrides') {
    for (const file of [nativeBinary, runtimeLibrary]) {
      assert.ok(pkg.files.includes(file), `published manifest must include ${file}`);
      const filePath = join(packageRoot, file);
      assert.ok(existsSync(filePath), `installed package is missing ${file}`);
      assertAarch64Elf(filePath);
    }
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), false,
      'prepublishOnly must be removed from the published package');
    assert.equal(pkg.publishConfig?.registry, undefined, 'upstream publish registry must be removed');
    assert.notEqual(pkg.publishConfig?.provenance, true, 'npm provenance must be disabled');
    assert.equal(pkg.publishConfig?.access, 'public');
  }

  const api = requirePackage(upstream);
  const expectedExports = [
    'App', 'CancelToken', 'Capabilities', 'Element', 'Event', 'InputSim', 'Locator', 'Screenshot',
    'ShellSurface', 'Subscription', 'Text', 'capabilities', 'getDefaultTimeout', 'inputSim',
    'locator', 'screenshot', 'setDefaultTimeout', 'XA11yError', 'PermissionDeniedError',
    'AccessibilityNotEnabledError', 'SelectorNotMatchedError', 'ElementStaleError',
    'ActionNotSupportedError', 'TimeoutError', 'InvalidSelectorError', 'InvalidActionDataError',
    'InvalidTextRangeError', 'PlatformError', '_Subscription', '_makeTestInput', '_makeTestLocator',
    '_makeTestTableLocator', '_makeTestApp', '_makeTestActionProbe', '_makeDisconnectedSubscription',
    '_makeTestTextEventSubscription', '_makeTestFloodSubscription', '_makeTestCaptureFailureApp',
    '_makeTestStaleElements', '_makeTestDocumentLocator', '_makeTestShellSurfaces',
    '_makeTestShellSurfaceByKind', '_makeTestAmbiguousShellSurfaceByKind',
  ];
  for (const name of expectedExports) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.ok(new api.SelectorNotMatchedError('x') instanceof api.XA11yError);
  assert.ok(new api.InvalidTextRangeError('x') instanceof api.InvalidActionDataError);
  assert.ok(new api.PlatformError('x') instanceof api.XA11yError);

  const esm = await importPackage(upstream);
  assert.equal(esm.App, api.App);
  assert.equal(esm.capabilities, api.capabilities);
  assert.equal(esm.XA11yError, api.XA11yError);
  assert.equal(esm._makeTestLocator, api._makeTestLocator);

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
      file.replaceAll('\\', '/'),
    );
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select ${nativeBinary}: ${loaded.join(', ')}`,
    );
    assert.ok(
      loaded.some((file) => file.endsWith(`/${runtimeLibrary}`)),
      `bundled ${runtimeLibrary} was not loaded: ${loaded.join(', ')}`,
    );
  }

  const root = api._makeTestLocator();
  assert.equal(root.selector, 'application');
  assert.equal(await root.count(), 1);
  assert.equal(await root.child('window').count(), 1);
  const buttons = root.descendant('button');
  assert.equal(await buttons.count(), 2);
  assert.equal(await buttons.first().exists(), true);
  assert.equal(await root.descendant('button[name="NoSuch"]').exists(), false);
  const back = await root.descendant('button[name="Back"]').element();
  assert.ok(back instanceof api.Element);
  assert.equal(back.role, 'button');
  assert.equal(back.name, 'Back');
  assert.equal(back.enabled, true);
  assert.deepEqual(back.actions.sort(), ['focus', 'press']);
  assert.ok(back.bounds && back.bounds.width > 0);
  const firstButton = await buttons.first().element();
  const secondButton = await buttons.nth(2).element();
  assert.notEqual(firstButton.name, secondButton.name);
  await assert.rejects(
    root.descendant('button[name="Nope"]').element(),
    (err) => {
      assert.ok(err instanceof api.SelectorNotMatchedError);
      assert.ok(err instanceof api.XA11yError);
      assert.equal(err.delivery, 'not_delivered');
      assert.equal(err.selector, 'application button[name="Nope"]');
      assert.ok(err.candidates.includes('button "Back"'));
      return true;
    },
  );
  await assert.rejects(
    root.descendant('[[[bad').elements(),
    (err) => err instanceof api.InvalidSelectorError,
  );

  const shallowTree = await root.tree(1);
  assert.equal(shallowTree.role, 'application');
  assert.equal(shallowTree.name, 'TestApp');
  assert.equal(shallowTree.children.length, 1);
  for (const child of shallowTree.children) assert.deepEqual(child.children, []);
  const fullTree = await back.tree();
  assert.equal(fullTree.role, 'button');
  assert.deepEqual(fullTree.children, []);
  const dump = await root.dump();
  assert.match(dump, /application "TestApp"/);
  assert.match(dump, /\n  window "Main Window"/);

  const probe = api._makeTestActionProbe();
  await probe.locator().descendant('button[name="Back"]').press();
  assert.equal(lastAction(probe)[1], 'press');
  await probe.locator().descendant('button[name="Back"]').focus();
  assert.equal(lastAction(probe)[1], 'focus');
  await probe.locator().descendant('text_field[name="Search"]').setValue('world');
  assert.deepEqual(lastAction(probe).slice(1), ['set_value', 'world']);
  await probe.locator().descendant('text_field[name="Search"]').typeText('abc');
  assert.deepEqual(lastAction(probe).slice(1), ['type_text', 'abc']);
  await probe.locator().descendant('check_box[name="Agree"]').toggle();
  assert.equal(lastAction(probe)[1], 'toggle');
  const window = await probe.locator().descendant('window').element();
  await window.moveTo(10, 20);
  assert.deepEqual(lastAction(probe).slice(1), ['move_to', '10,20']);
  await window.resizeTo(640, 480);
  assert.deepEqual(lastAction(probe).slice(1), ['resize_to', '640x480']);
  assert.throws(() => window.resizeTo(0, 100), api.InvalidActionDataError);
  assert.throws(() => window.moveTo(NaN, 0), api.InvalidActionDataError);

  const app = api._makeTestApp();
  assert.equal(app.name, 'TestApp');
  assert.equal(app.pid, 1234);
  assert.equal(app.isForeground, true);
  assert.deepEqual((await app.windows()).map((entry) => entry.name), ['Main Window']);
  const cap = await app.capture({ maxNodes: 3 });
  assert.equal(cap.nodes.length, 3);
  assert.equal(cap.truncated.byNodes, true);
  assert.equal(cap.backend, 'mock');
  assert.equal(cap.stats.identityReads, 3);
  const docCap = await api._makeTestDocumentLocator('window').capture({ detail: ['relations'] });
  const email = docCap.nodes.find((node) => node.element.name === 'Email');
  const labelledBy = email.relations.find((relation) => relation.kind === 'labelled_by');
  assert.equal(docCap.nodes[labelledBy.targets[0]].element.name, 'Email address');

  const tableLocator = api._makeTestTableLocator();
  const table = await tableLocator.descendant('table').element();
  assert.deepEqual({ ...table.table }, { rowCount: 3, columnCount: 3 });
  assert.equal((await table.cellAt(1, 2)).name, '2.00');
  assert.equal((await table.cellAt(0, 2)).name, 'Price');
  assert.equal(await table.cellAt(9, 9), null);
  assert.deepEqual((await table.columnHeaders()).map((entry) => entry.name), ['Product', 'Price']);
  assert.deepEqual((await table.rowHeaders()).map((entry) => entry.name), ['Widget', 'Gadget']);
  assert.deepEqual((await table.selectedItems()).map((entry) => entry.name), ['2.00']);
  const notes = await tableLocator.descendant('text_area[name="Notes"]').element();
  const text = notes.text();
  assert.ok(text instanceof api.Text);
  assert.equal(await text.length(), 26);
  assert.equal(await text.readAll(), 'Hello 😀 world\nsecond line');
  assert.equal(await text.read({ start: 6, end: 8 }), '😀');
  assert.deepEqual(await text.find('o', { occurrence: 1 }), { start: 10, end: 11 });
  assert.deepEqual(await text.rangeAt(9, 'word'), { start: 9, end: 15 });
  assert.deepEqual(await text.lines({ start: 0, end: 26 }), {
    lines: [{ start: 0, end: 15 }, { start: 15, end: 26 }],
    truncated: false,
    nextStart: null,
  });
  await assert.rejects(
    text.read({ start: 0, end: 99 }),
    (err) => err instanceof api.InvalidTextRangeError && err.start === 0 && err.end === 99 && err.length === 26,
  );

  const surfaces = await api._makeTestShellSurfaces();
  assert.deepEqual(surfaces.map((surface) => [surface.kind, surface.name]), [
    ['taskbar', 'Taskbar'],
    ['desktop', 'Desktop'],
  ]);
  const taskbar = api._makeTestShellSurfaceByKind('taskbar');
  assert.deepEqual((await taskbar.children()).map((entry) => entry.name), ['Show Hidden Icons', 'Volume']);
  assert.equal(
    (await taskbar.locator('button[name="Show Hidden Icons"]').element()).name,
    'Show Hidden Icons',
  );
  assert.throws(
    () => api._makeTestShellSurfaceByKind('dock'),
    (err) => err instanceof api.SelectorNotMatchedError,
  );

  const eventsApp = Object.setPrototypeOf(api._makeTestApp(false, true), api.App.prototype);
  const sub = await eventsApp.subscribe({ buffer: 2 });
  assert.ok(sub instanceof api.Subscription);
  const events = [];
  sub.on('event', (event) => events.push(event.sequence));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const dropped = sub.dropped;
  sub.close();
  assert.deepEqual(events, [2, 3]);
  assert.equal(dropped, 2);
  assert.equal(sub.closed, true);
  const disconnected = new api._Subscription(api._makeDisconnectedSubscription());
  await assert.rejects(
    disconnected.waitFor(() => true, { timeout: 50 }),
    (err) => err instanceof api.TimeoutError,
  );
  disconnected.close();
  disconnected.close();
  assert.equal(disconnected.closed, true);

  const caps = api.capabilities({ platform: 'linux' });
  assert.ok(caps instanceof api.Capabilities);
  assert.equal(caps.platform, 'linux');
  assert.equal(caps.support('event:focus_changed'), 'supported');
  assert.equal(caps.support('event:menu_opened'), 'unsupported');
  assert.equal(caps.contains('action:blur'), true);
  assert.equal(caps.contains('action:nope'), false);
  assert.ok(caps.entries().length > 50);
  assert.equal(api.capabilities({ platform: 'macos' }).support('event:menu_opened'), 'supported');
  assert.throws(() => api.capabilities({ platform: 'darwin' }), api.InvalidActionDataError);

  const savedTimeout = api.getDefaultTimeout();
  try {
    api.setDefaultTimeout({ timeout: 12500 });
    assert.deepEqual(api.getDefaultTimeout(), { timeout: 12500 });
    assert.throws(() => api.setDefaultTimeout(5), api.InvalidActionDataError);
    api.setDefaultTimeout({ timeout: 0 });
    const start = Date.now();
    await assert.rejects(
      api._makeTestLocator().descendant('button[name="Missing"]').waitVisible(),
      (err) => err instanceof api.TimeoutError && err.condition === 'visible',
    );
    assert.ok(Date.now() - start < 3000, 'zero default timeout must not poll');
    await api._makeTestLocator().descendant('button[name="Back"]').press();
  } finally {
    api.setDefaultTimeout(savedTimeout);
  }

  const cli = join(packageRoot, pkg.bin.xa11y);
  const help = run(process.execPath, [cli, '--help'], { cwd: projectDir, capture: true });
  const helpText = `${help.stdout}${help.stderr}`;
  assert.match(helpText, /xa11y/);
  assert.match(helpText, /capabilities/);
  const cliCapsOutput = run(
    process.execPath,
    [cli, 'capabilities', '--platform', 'linux', '--json'],
    { cwd: projectDir, capture: true },
  );
  const cliCaps = JSON.parse(cliCapsOutput.stdout);
  assert.equal(cliCaps.platform, 'linux');
  assert.equal(cliCaps.backend, 'atspi');
  assert.equal(
    cliCaps.capabilities.find((entry) => entry.name === 'event:focus_changed').support,
    'supported',
  );
  const badCli = run(
    process.execPath,
    [cli, 'capabilities', '--platform', 'darwin'],
    { cwd: projectDir, capture: true, allowExitCodes: [2] },
  );
  assert.equal(badCli.code, 2);
  assert.match(badCli.stderr, /unknown platform "darwin"/);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: expectedExports.length,
      mockTreeButtons: await buttons.count(),
      captureNodes: cap.nodes.length,
      table: [3, 3],
      textLength: 26,
      surfaces: surfaces.map((surface) => surface.kind),
      events,
      capabilities: caps.entries().length,
      cliCapabilities: cliCaps.capabilities.length,
      cliInvalidPlatformExit: badCli.code,
    },
    assets: [],
  };
}
