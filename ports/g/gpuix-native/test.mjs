// @test-platforms: openharmony
// @test-platform-reason: This port ships only the source-built OpenHarmony arm64 binding; desktop prebuilds in optionalDependencies are left unchanged, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@gpuix/native';
const portPackage = '@ohos-npm-ports/gpuix-native';
const nativeBinary = 'gpuix-native.openharmony-arm64.node';

export default async function test({ importPackage, requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const root = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.equal(pkg.type, 'module');

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the port manifest');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed from the port manifest');
    const optional = pkg.optionalDependencies ?? {};
    assert.ok(Object.keys(optional).length > 0, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@gpuix/native-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    const binaryPath = join(root, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    const header = Buffer.alloc(20);
    const fd = openSync(binaryPath, 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'OpenHarmony binding must be an ELF file');
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(root, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'ESM loader must handle OpenHarmony');
    assert.ok(loader.includes(`./${nativeBinary}`), 'ESM loader must probe the bundled OpenHarmony binding');
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  for (const name of ['GpuixRenderer', 'TestGpuixRenderer', 'hasTestGpuixRenderer', 'isTerminal', 'checkUpdate', 'AvailableUpdate']) {
    assert.ok(name in cjs, `missing CommonJS export ${name}`);
    assert.ok(name in esm, `missing ESM export ${name}`);
  }
  assert.equal(esm.__napiBindingTarget, 'native');
  assert.equal(esm.hasTestGpuixRenderer(), false);
  assert.equal(esm.isTerminal(), false);

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    const expected = realpathSync(join(root, nativeBinary));
    assert.ok(loadedBindings.includes(expected), `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`);
  }

  const host = await importPackage(`${upstream}/host`);
  assert.deepEqual(host.findRanges({ text: 'Hello openHARMONY openharmony', query: 'openharmony' }), [[6, 17], [18, 29]]);
  assert.deepEqual(host.findRanges({ text: 'foo foobar foo', query: 'foo', wholeWord: true }), [[0, 3], [11, 14]]);
  assert.deepEqual(host.findRanges({ text: 'Foo foo', query: 'foo', caseSensitive: true }), [[4, 7]]);

  const controller = host.createTextSearchController();
  const options = { query: 'fox', matches: { total: 3, indexOffset: 0 } };
  const snapshot = () => controller.getSnapshot(options);
  const seen = [];
  const unsubscribe = controller.subscribe(() => seen.push(snapshot().active));
  assert.equal(snapshot().total, 3);
  assert.equal(snapshot().active, 0);
  controller.next();
  assert.equal(snapshot().active, 1);
  controller.previous();
  assert.equal(snapshot().active, 0);
  controller.goTo(2);
  assert.equal(snapshot().active, 2);
  controller.goTo(9);
  assert.equal(snapshot().active, 2);
  assert.deepEqual(seen, [1, 0, 2]);
  unsubscribe();
  controller.next();
  assert.deepEqual(seen, [1, 0, 2]);

  const sizeChanges = [];
  const stopObserving = host.observeWindowSize(
    { getWindowSize: () => ({ width: 320, height: 200 }) },
    (size) => sizeChanges.push(size),
    { intervalMs: false },
  );
  assert.deepEqual(sizeChanges, [{ width: 320, height: 200 }]);
  stopObserving();
  assert.deepEqual(host.readWindowInsets({
    getWindowSize: () => ({ width: 400, height: 300 }),
    getWindowInsets: () => ({
      safeArea: { top: 1, right: 2, bottom: 3, left: 4 },
      ime: { top: 0, right: 0, bottom: 100, left: 0 },
      effective: { top: 1, right: 0, bottom: 3, left: 0 },
    }),
  }), {
    safeArea: { top: 1, right: 2, bottom: 3, left: 4 },
    ime: { top: 0, right: 0, bottom: 100, left: 0 },
    effective: { top: 1, right: 0, bottom: 3, left: 0 },
    keyboardTop: 200,
    keyboardVisible: true,
    visibleHeight: 296,
  });

  const batches = [];
  const destroyedIds = [];
  const batchesBefore = host.appliedBatchCount();
  const queue = host.createMutationQueue(
    { applyBatch(json) { batches.push(JSON.parse(json)); return [7]; } },
    (ids) => destroyedIds.push(...ids),
  );
  queue.createElement(10, 'div');
  queue.appendChild(10, 11);
  queue.setRoot(10);
  assert.equal(queue.pending, 3);
  queue.flushMutations();
  assert.deepEqual(batches, [[
    ['createElement', 10, 'div'],
    ['appendChild', 10, 11],
    ['setRoot', 10],
  ]]);
  assert.deepEqual(destroyedIds, [7]);
  assert.equal(host.appliedBatchCount(), batchesBefore + 1);
  assert.equal(queue.pending, 0);

  const runtime = await importPackage(`${upstream}/runtime`);
  const terminated = [];
  const loop = runtime.startFrameLoop(
    { requiresTick: () => true, tick: () => false, setFrameWakeCallback: () => false },
    { onTerminated: () => terminated.push(true) },
  );
  assert.deepEqual(terminated, [true]);
  loop.stop();
  const idleLoop = runtime.startFrameLoop({ requiresTick: () => false });
  idleLoop.stop();

  const automation = await importPackage(`${upstream}/automation`);
  assert.equal(automation.PROTOCOL_VERSION, 1);
  assert.deepEqual(automation.browserKeystrokeInit('cmd-shift-a'), {
    key: 'a',
    altKey: false,
    bubbles: true,
    ctrlKey: false,
    metaKey: true,
    repeat: false,
    shiftKey: true,
  });
  const decoded = [];
  const decoder = automation.createSseDecoder((message) => decoded.push(message));
  decoder.feed(automation.encodeSse({ id: 1, result: { ok: true } }));
  assert.deepEqual(decoded, [{ id: 1, result: { ok: true } }]);

  const testing = await importPackage(`${upstream}/testing`);
  assert.equal(testing.hasNativeTestRenderer, false);
  assert.throws(() => new testing.TestRenderer(), /macOS and Windows only/);

  const renderer = new esm.GpuixRenderer();
  assert.equal(renderer.isInitialized(), false);
  renderer.init({ title: 'OpenHarmony Port', width: 320, height: 200 });
  assert.equal(renderer.isInitialized(), true);
  assert.deepEqual(renderer.getWindowSize(), { width: 320, height: 200 });
  assert.deepEqual(renderer.getWindowInsets(), {
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    ime: { top: 0, right: 0, bottom: 0, left: 0 },
    effective: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  assert.equal(renderer.requiresTick(), true);
  assert.equal(renderer.setFrameWakeCallback(() => {}), false);
  assert.equal(renderer.tick(), true);
  const destroyed = renderer.applyBatch(JSON.stringify([
    ['createElement', 1, 'div'],
    ['setStyle', 1, { width: 320, height: 200, backgroundColor: '#1a1a1a' }],
    ['createElement', 2, 'text'],
    ['setStyle', 2, { color: '#ffffff', fontSize: 16 }],
    ['setText', 2, 'Hello OpenHarmony'],
    ['setCustomProp', 2, 'testId', 'greeting'],
    ['setEventListener', 2, 'click', true],
    ['appendChild', 1, 2],
    ['setRoot', 1],
  ]));
  assert.deepEqual(destroyed, []);
  assert.deepEqual(renderer.getAllText(), ['Hello OpenHarmony']);
  assert.equal(renderer.getFocusedElementId(), null);
  assert.equal(renderer.getSelectedText(), null);
  assert.deepEqual(renderer.getPaintedText(), []);
  assert.deepEqual(renderer.getPaintedHighlights(), []);
  renderer.setWindowTitle('Renamed');
  assert.equal(renderer.getDebugFrameOverlay(), 'hidden');
  assert.equal(renderer.setDebugFrameOverlay('minimal'), 'minimal');
  assert.equal(renderer.cycleDebugFrameOverlay(), 'full');
  assert.equal(renderer.setDebugFrameOverlay('hidden'), 'hidden');
  assert.equal(typeof renderer.clockPause(), 'number');
  renderer.clockSet(1000);
  renderer.clockFastForward(250);
  assert.equal(typeof renderer.clockResume(), 'number');
  const destroyedNext = renderer.applyBatch(JSON.stringify([
    ['setText', 2, 'Updated'],
    ['createElement', 3, 'text'],
    ['setText', 3, 'Second line'],
    ['appendChild', 1, 3],
    ['destroyElement', 2],
  ]));
  assert.deepEqual(destroyedNext, [2]);
  assert.deepEqual(renderer.getAllText(), ['Second line']);
  assert.equal(renderer.tick(), true);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      bindingTarget: esm.__napiBindingTarget,
      nativeBinding: nativeBinary,
      renderer: {
        window: renderer.getWindowSize(),
        initialText: 'Hello OpenHarmony',
        updatedText: renderer.getAllText(),
        destroyed: destroyedNext,
        debugOverlay: ['minimal', 'full', 'hidden'],
      },
      host: {
        ranges: host.findRanges({ text: 'alpha beta gamma', query: 'beta' }),
        searchSeen: seen,
        mutationQueue: batches.length === 1,
      },
      runtime: { terminated: terminated.length },
      automation: { protocolVersion: automation.PROTOCOL_VERSION, decoded: decoded.length },
      testRenderer: { available: testing.hasNativeTestRenderer, constructorRejected: true },
    },
    assets: [],
  };
}
