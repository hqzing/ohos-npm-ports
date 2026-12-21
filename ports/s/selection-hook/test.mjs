// @test-platforms: openharmony
// @test-platform-reason: Upstream ships native selection hooks only for Windows, macOS, and Linux; this port adds a source-built OpenHarmony arm64 addon backed by the OpenHarmony Pasteboard and Multimodal Input NDK, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = 'selection-hook';
const portPackage = '@ohos-npm-ports/selection-hook';
const nativeBinary = join('prebuilds', 'openharmony-arm64', 'selection-hook.node');
const desktopPrebuilds = [
  join('prebuilds', 'darwin-arm64', 'selection-hook.node'),
  join('prebuilds', 'darwin-x64', 'selection-hook.node'),
  join('prebuilds', 'linux-arm64', 'selection-hook.node'),
  join('prebuilds', 'linux-x64', 'selection-hook.node'),
  join('prebuilds', 'win32-arm64', 'selection-hook.node'),
  join('prebuilds', 'win32-x64', 'selection-hook.node'),
];
const openHarmonySymbols = [
  'OH_Pasteboard_Create',
  'OH_Pasteboard_GetData',
  'OH_Pasteboard_SetData',
  'OH_Pasteboard_Subscribe',
  'OH_PasteboardObserver_SetData',
  'OH_UdmfData_Create',
  'OH_UdmfRecord_Create',
  'OH_UdsPlainText_SetContent',
  'OH_UdsPlainText_GetContent',
  'OH_Input_AddKeyEventMonitor',
  'OH_Input_AddMouseEventMonitor',
  'OH_Input_AddAxisEventMonitorForAll',
  'libpasteboard.z.so',
  'libohinput.so',
];

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error(message);
}

function findManifest(projectDir, specifier) {
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  for (const base of projectRequire.resolve.paths(specifier) ?? []) {
    const candidate = join(base, ...specifier.split('/'), 'package.json');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Cannot locate installed package manifest: ${specifier}`);
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function assertInvalidCoordinates(selection) {
  for (const point of [
    selection.startTop,
    selection.startBottom,
    selection.endTop,
    selection.endBottom,
    selection.mousePosStart,
    selection.mousePosEnd,
  ]) {
    assert.equal(point.x, -99999);
    assert.equal(point.y, -99999);
  }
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
  const manifestPath = findManifest(projectDir, upstream);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const workDir = mkdtempSync(join(tmpdir(), 'selection-hook-port-'));
  const clipboardFile = join(workDir, 'clipboard.txt');
  const previousClipboardFile = process.env.SELECTION_HOOK_CLIPBOARD_FILE;
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  process.env.SELECTION_HOOK_CLIPBOARD_FILE = clipboardFile;
  let packagedBinary = null;
  let hook = null;
  try {
    if (mode === 'overrides') {
      assert.equal(pkg.main, 'index.js');
      assert.equal(pkg.types, 'index.d.ts');
      assert.equal(pkg.gypfile, false);
      assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
      assert.equal(pkg.dependencies?.['node-addon-api'], undefined);
      assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
      assert.deepEqual(pkg.files, ['index.js', 'index.d.ts', 'README.md', 'LICENSE', 'prebuilds']);
      assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
      assert.equal(existsSync(join(packageRoot, 'src')), false);
      assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false);
      const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
      assert.ok(loader.includes('process.platform === "openharmony"'));
      assert.ok(loader.includes('process.platform === "win32"'));
      assert.ok(loader.includes('process.platform === "darwin"'));
      assert.ok(loader.includes('process.platform === "linux"'));
      assert.ok(loader.includes('linuxGetEnvInfo is only supported on Linux and OpenHarmony'));
      const binaryPath = join(packageRoot, nativeBinary);
      assertAarch64Elf(binaryPath);
      const binary = readFileSync(binaryPath);
      for (const symbol of openHarmonySymbols) {
        assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain ${symbol}`);
      }
      for (const desktop of desktopPrebuilds) {
        const file = join(packageRoot, desktop);
        const stat = lstatSync(file);
        assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${desktop} must remain a regular file`);
        assert.ok(stat.size > 0, `${desktop} must remain packaged`);
      }
      packagedBinary = resolve(binaryPath);
    }

    const SelectionHook = requirePackage(upstream);
    assert.equal(typeof SelectionHook, 'function');
    if (packagedBinary !== null) {
      assert.ok(
        Object.keys(projectRequire.cache).some((file) => resolve(file) === packagedBinary),
        'OpenHarmony loader did not select the packaged binding',
      );
    }
    const imported = await importPackage(upstream);
    assert.equal(typeof imported.default, 'function');
    for (const Hook of [SelectionHook, imported.default]) {
      assert.equal(Hook.INVALID_COORDINATE, -99999);
      assert.deepEqual(Hook.SelectionMethod, {
        NONE: 0,
        UIA: 1,
        FOCUSCTL: 2,
        ACCESSIBLE: 3,
        AXAPI: 11,
        ATSPI: 21,
        PRIMARY: 22,
        CLIPBOARD: 99,
      });
      assert.deepEqual(Hook.PositionLevel, {
        NONE: 0,
        MOUSE_SINGLE: 1,
        MOUSE_DUAL: 2,
        SEL_FULL: 3,
        SEL_DETAILED: 4,
      });
      assert.deepEqual(Hook.FilterMode, { DEFAULT: 0, INCLUDE_LIST: 1, EXCLUDE_LIST: 2 });
      assert.deepEqual(Hook.FineTunedListType, {
        EXCLUDE_CLIPBOARD_CURSOR_DETECT: 0,
        INCLUDE_CLIPBOARD_DELAY_READ: 1,
      });
      assert.deepEqual(Hook.DisplayProtocol, { UNKNOWN: 0, X11: 1, WAYLAND: 2 });
      assert.deepEqual(Hook.CompositorType, {
        UNKNOWN: 0,
        KWIN: 1,
        MUTTER: 2,
        HYPRLAND: 3,
        SWAY: 4,
        WLROOTS: 5,
        COSMIC_COMP: 6,
      });
    }
    for (const name of [
      'start',
      'stop',
      'isRunning',
      'getCurrentSelection',
      'enableMouseMoveEvent',
      'disableMouseMoveEvent',
      'enableClipboard',
      'disableClipboard',
      'setClipboardMode',
      'setGlobalFilterMode',
      'setFineTunedList',
      'setSelectionPassiveMode',
      'writeToClipboard',
      'readFromClipboard',
      'macIsProcessTrusted',
      'macRequestProcessTrust',
      'linuxGetEnvInfo',
      'cleanup',
    ]) {
      assert.equal(typeof SelectionHook.prototype[name], 'function', `missing method ${name}`);
    }

    hook = new SelectionHook();
    assert.equal(hook.isRunning(), false);
    assert.equal(hook.getCurrentSelection(), null);
    assert.equal(hook.readFromClipboard(), null);
    assert.equal(hook.writeToClipboard('Hello OpenHarmony'), true);
    assert.equal(hook.readFromClipboard(), 'Hello OpenHarmony');
    assert.equal(hook.writeToClipboard('你好世界 🌍 émojis'), true);
    assert.equal(hook.readFromClipboard(), '你好世界 🌍 émojis');
    assert.equal(hook.writeToClipboard(''), true);
    assert.equal(hook.readFromClipboard(), null);
    assert.equal(hook.writeToClipboard(42), false);
    assert.equal(hook.readFromClipboard(), null);

    assert.equal(hook.enableMouseMoveEvent(), true);
    assert.equal(hook.disableMouseMoveEvent(), true);
    assert.equal(hook.enableClipboard(), true);
    assert.equal(hook.disableClipboard(), true);
    assert.equal(hook.setClipboardMode(SelectionHook.FilterMode.INCLUDE_LIST, ['Code.exe']), true);
    assert.equal(hook.setClipboardMode(99, []), false);
    assert.equal(hook.setClipboardMode(SelectionHook.FilterMode.DEFAULT, 'not-an-array'), false);
    assert.equal(hook.setGlobalFilterMode(SelectionHook.FilterMode.DEFAULT, []), true);
    assert.equal(hook.setGlobalFilterMode(99, []), false);
    assert.equal(hook.setGlobalFilterMode(SelectionHook.FilterMode.DEFAULT, 'not-an-array'), false);
    assert.equal(
      hook.setFineTunedList(SelectionHook.FineTunedListType.EXCLUDE_CLIPBOARD_CURSOR_DETECT, ['Acrobat.exe']),
      true,
    );
    assert.equal(hook.setFineTunedList(99, []), false);
    assert.equal(hook.setFineTunedList(SelectionHook.FineTunedListType.EXCLUDE_CLIPBOARD_CURSOR_DETECT, 'no'), false);
    assert.equal(hook.setSelectionPassiveMode(false), true);
    assert.equal(hook.setSelectionPassiveMode('yes'), false);
    assert.equal(hook.macIsProcessTrusted(), false);
    assert.equal(hook.macRequestProcessTrust(), false);

    const envInfo = hook.linuxGetEnvInfo();
    assert.ok(envInfo && typeof envInfo === 'object');
    assert.equal(envInfo.displayProtocol, SelectionHook.DisplayProtocol.UNKNOWN);
    assert.equal(envInfo.compositorType, SelectionHook.CompositorType.UNKNOWN);
    assert.equal(typeof envInfo.hasInputDeviceAccess, 'boolean');
    assert.equal(typeof envInfo.isRoot, 'boolean');
    if (typeof process.geteuid === 'function') {
      assert.equal(envInfo.isRoot, process.geteuid() === 0);
    }

    const events = [];
    const errors = [];
    const statuses = [];
    hook.on('text-selection', (data) => events.push(data));
    hook.on('error', (error) => errors.push(error));
    hook.on('status', (status) => statuses.push(status));

    assert.equal(hook.writeToClipboard('baseline'), true);
    assert.equal(hook.start(), true);
    assert.equal(hook.isRunning(), true);
    assert.deepEqual(statuses, ['started']);
    await sleep(150);
    assert.equal(events.length, 0, 'starting the hook must not emit the existing clipboard');

    assert.equal(hook.writeToClipboard('first selection'), true);
    await waitFor(() => events.length >= 1, 2500, 'first selection event was not emitted');
    assert.equal(events[0].text, 'first selection');
    assert.equal(events[0].programName, '');
    assert.equal(events[0].method, SelectionHook.SelectionMethod.CLIPBOARD);
    assert.equal(events[0].posLevel, SelectionHook.PositionLevel.NONE);
    assertInvalidCoordinates(events[0]);

    assert.equal(hook.writeToClipboard('second selection'), true);
    await waitFor(() => events.length >= 2, 2500, 'second selection event was not emitted');
    assert.equal(events[1].text, 'second selection');
    assert.equal(hook.writeToClipboard('second selection'), true);
    await sleep(180);
    assert.equal(events.length, 2, 'unchanged clipboard text must not emit a duplicate event');

    assert.equal(hook.setSelectionPassiveMode(true), true);
    assert.equal(hook.writeToClipboard('passive selection'), true);
    await sleep(200);
    assert.equal(events.length, 2, 'passive mode must not emit selection events');
    const passiveSelection = hook.getCurrentSelection();
    assert.ok(passiveSelection, 'passive mode must still expose the current selection');
    assert.equal(passiveSelection.text, 'passive selection');
    assert.equal(passiveSelection.method, SelectionHook.SelectionMethod.CLIPBOARD);
    assert.equal(passiveSelection.posLevel, SelectionHook.PositionLevel.NONE);
    assertInvalidCoordinates(passiveSelection);
    assert.equal(hook.setSelectionPassiveMode(false), true);
    assert.equal(hook.writeToClipboard('active after passive'), true);
    await waitFor(() => events.length >= 3, 2500, 'selection after passive mode was not emitted');
    assert.equal(events[2].text, 'active after passive');

    assert.equal(hook.setGlobalFilterMode(SelectionHook.FilterMode.INCLUDE_LIST, ['OpenHarmonyApp']), true);
    assert.equal(hook.writeToClipboard('filtered selection'), true);
    await sleep(200);
    assert.equal(events.length, 3, 'include-list filtering must drop selections without a program name');
    assert.equal(hook.getCurrentSelection(), null);
    assert.equal(hook.setGlobalFilterMode(SelectionHook.FilterMode.DEFAULT, []), true);

    const childScript = [
      "const assert = require('node:assert/strict');",
      "const api = require(process.env.SELECTION_HOOK_PACKAGE_DIR);",
      'const child = new api();',
      "assert.equal(child.writeToClipboard('from child process'), true);",
      "assert.equal(child.readFromClipboard(), 'from child process');",
      'child.cleanup();',
      "process.stdout.write(JSON.stringify({ written: true }));",
    ].join('\n');
    const child = run(process.execPath, ['-e', childScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        SELECTION_HOOK_CLIPBOARD_FILE: clipboardFile,
        SELECTION_HOOK_PACKAGE_DIR: packageRoot,
      },
    });
    assert.deepEqual(JSON.parse(child.stdout.trim()), { written: true });
    await waitFor(() => events.length >= 4, 2500, 'cross-process selection event was not emitted');
    assert.equal(events[3].text, 'from child process');

    assert.equal(hook.stop(), true);
    assert.equal(hook.isRunning(), false);
    assert.deepEqual(statuses, ['started', 'stopped']);
    const stoppedCount = events.length;
    assert.equal(hook.writeToClipboard('after stop selection'), true);
    await sleep(200);
    assert.equal(events.length, stoppedCount, 'stopped hook must not emit selection events');

    assert.equal(hook.start(), true);
    assert.equal(hook.isRunning(), true);
    assert.deepEqual(statuses, ['started', 'stopped', 'started']);
    assert.equal(hook.writeToClipboard('restarted selection'), true);
    await waitFor(() => events.length >= stoppedCount + 1, 2500, 'restarted hook did not emit selection events');
    assert.equal(events[stoppedCount].text, 'restarted selection');
    assert.equal(hook.stop(), true);
    assert.equal(hook.isRunning(), false);
    assert.deepEqual(statuses, ['started', 'stopped', 'started', 'stopped']);
    assert.deepEqual(errors, []);
    hook.cleanup();
    hook = null;

    if (mode === 'overrides') {
      const native = projectRequire(resolve(packageRoot, nativeBinary));
      assert.equal(typeof native.TextSelectionHook, 'function');
      const nativeHook = new native.TextSelectionHook();
      assert.throws(() => nativeHook.start(), {
        name: 'TypeError',
        message: 'Function expected as first argument',
      });
      assert.throws(() => nativeHook.writeToClipboard(42), {
        name: 'TypeError',
        message: 'String expected as argument',
      });
      assert.throws(() => nativeHook.setGlobalFilterMode('bad', []), {
        name: 'TypeError',
        message: 'Number and Array expected as arguments',
      });
      assert.throws(() => nativeHook.setSelectionPassiveMode('yes'), {
        name: 'TypeError',
        message: 'Boolean expected as argument',
      });
      assert.equal(nativeHook.getCurrentSelection(), null);
      assert.equal(typeof nativeHook.linuxGetEnvInfo().hasInputDeviceAccess, 'boolean');
      nativeHook.stop();
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        native: true,
        openHarmonyLoader: true,
        clipboard: true,
        selectionEvents: events.length,
        passiveMode: true,
        globalFilter: true,
        crossProcess: true,
        restart: true,
        validation: true,
        esm: true,
      },
      assets: [],
    };
  } finally {
    if (hook) {
      try {
        hook.cleanup();
      } catch {
        // Cleanup must not hide the original test failure.
      }
    }
    if (previousClipboardFile === undefined) delete process.env.SELECTION_HOOK_CLIPBOARD_FILE;
    else process.env.SELECTION_HOOK_CLIPBOARD_FILE = previousClipboardFile;
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
