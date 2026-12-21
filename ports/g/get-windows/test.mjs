// @test-platforms: openharmony
// @test-platform-reason: Upstream supports only macOS, Linux X11, and Windows; this port adds an OpenHarmony arm64 native backend using the WindowManager/DisplayManager NDK, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const upstream = 'get-windows';
const portPackage = '@ohos-npm-ports/get-windows';
const addonRelative = 'prebuilds/openharmony-arm64/node-get-windows.node';
const openHarmonySymbols = [
  'OH_WindowManager_GetAllMainWindowInfo',
  'OH_WindowManager_ReleaseAllMainWindowInfo',
  'OH_WindowManager_GetWindowProperties',
  'OH_WindowManager_GetAllWindowLayoutInfoList',
  'OH_WindowManager_ReleaseAllWindowLayoutInfoList',
  'OH_NativeDisplayManager_GetDefaultDisplayId',
  'OHOS_GET_WINDOWS_FIXTURE',
];
const ownerLabel = 'get-windows-test-owner';

const fixtureOne = label => `display_id 7
window 202 7 0 ${label}
rect 202 300 200 640 480
window 101 7 1 node
rect 101 10 20 800 600
layout 7 10 20 800 600
layout 7 300 200 640 480
`;

const fixtureTwo = label => `display_id 1
window 303 1 0 ${label}
rect 303 0 0 100 100
window 404 1 1 node
rect 404 200 0 100 100
layout 1 0 0 100 100
layout 1 200 0 100 100
`;

const fixtureThree = `display_id 3
layout 3 5 6 700 500
layout 3 15 16 300 200
`;

const fixtureEmpty = `# no windows in this fixture
display_id 0
`;

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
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
  const binary = readFileSync(file);
  for (const symbol of openHarmonySymbols) {
    assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain ${symbol}`);
  }
}

function assertWindow(window, expected) {
  assert.ok(window && typeof window === 'object', 'window result must be an object');
  assert.deepEqual(
    Object.keys(window).sort(),
    ['bounds', 'id', 'memoryUsage', 'owner', 'platform', 'title'],
    'window result must expose the get-windows fields',
  );
  assert.deepEqual(
    Object.keys(window.bounds).sort(),
    ['height', 'width', 'x', 'y'],
    'bounds must expose x, y, width, and height',
  );
  assert.deepEqual(
    Object.keys(window.owner).sort(),
    ['name', 'path', 'processId'],
    'owner must expose name, path, and processId',
  );
  assert.equal(window.platform, expected.platform ?? 'openharmony');
  assert.equal(window.title, expected.title);
  assert.equal(window.id, expected.id);
  assert.deepEqual(window.bounds, expected.bounds);
  assert.equal(typeof window.owner.name, 'string');
  assert.equal(typeof window.owner.processId, 'number');
  assert.equal(typeof window.owner.path, 'string');
  assert.equal(typeof window.memoryUsage, 'number');
}

function assertRegularTree(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    const stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink(), `published package must not contain symlink ${path}`);
    if (stat.isDirectory()) assertRegularTree(path);
  }
}

function withoutMemoryUsage({ memoryUsage, ...window }) {
  return window;
}

async function waitForProcessLabel(pid, label) {
  const cmdline = `/proc/${pid}/cmdline`;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      if (readFileSync(cmdline, 'utf8').split('\0')[0] === label) return;
    } catch {}
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error(`Fixture process ${pid} did not expose label ${label}`);
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  run,
}) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageRoot, 'package.json');
  assert.ok(existsSync(manifestPath), `installed manifest must exist: ${manifestPath}`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const addonPath = join(packageRoot, ...addonRelative.split('/'));
  if (mode === 'overrides') {
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.main, './index.js');
    assert.equal(pkg.exports?.types, './index.d.ts');
    assert.equal(pkg.exports?.default, './index.js');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'upstream install and development scripts must be removed');
    assert.equal(pkg.devDependencies, undefined, 'development dependencies must be removed');
    assert.equal(pkg.optionalDependencies, undefined, 'Windows build dependencies must be removed');
    assert.equal(pkg.peerDependencies, undefined, 'optional node-gyp peer dependency must be removed');
    assert.equal(pkg.binary, undefined, 'node-pre-gyp binary metadata must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'index.d.ts', 'lib', 'prebuilds', 'readme.md', 'license']) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    for (const file of ['main', 'lib/binding', 'binding.gyp', 'Sources']) {
      assert.equal(existsSync(join(packageRoot, file)), false, `${file} must not be published`);
    }
    assert.match(readFileSync(join(packageRoot, 'readme.md'), 'utf8'), /OpenHarmony/);

    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes("'./lib/openharmony.js'"), 'loader must select the OpenHarmony backend');
    assert.ok(loader.includes("process.platform === 'darwin'"), 'desktop source branches must remain');
    const backend = readFileSync(join(packageRoot, 'lib', 'openharmony.js'), 'utf8');
    assert.ok(backend.includes('../prebuilds/openharmony-arm64/node-get-windows.node'), 'backend must probe the packaged addon');
    assert.ok(backend.includes('getActiveWindow'), 'backend must call the packaged active window binding');
    assert.ok(backend.includes('getOpenWindows'), 'backend must call the packaged open windows binding');
    assertAarch64Elf(addonPath);
    assertRegularTree(packageRoot);
  }

  const imported = await importPackage(upstream);
  for (const name of ['activeWindow', 'activeWindowSync', 'openWindows', 'openWindowsSync']) {
    assert.equal(typeof imported[name], 'function', `missing export ${name}`);
  }
  const required = requirePackage(upstream);
  for (const name of ['activeWindow', 'activeWindowSync', 'openWindows', 'openWindowsSync']) {
    assert.equal(typeof required[name], 'function', `require export ${name} is missing`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const previousFixture = process.env.OHOS_GET_WINDOWS_FIXTURE;
  const fixtureDir = mkdtempSync(join(projectDir, '.port-tests-get-windows-'));
  const writeFixture = (name, contents) => {
    const file = join(fixtureDir, name);
    writeFileSync(file, contents);
    return file;
  };
  const ownerProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    argv0: ownerLabel,
    stdio: 'ignore',
  });

  try {
    await waitForProcessLabel(ownerProcess.pid, ownerLabel);
    const fixtures = {
      one: writeFixture('one.fixture', fixtureOne(ownerLabel)),
      two: writeFixture('two.fixture', fixtureTwo(ownerLabel)),
      three: writeFixture('three.fixture', fixtureThree),
      empty: writeFixture('empty.fixture', fixtureEmpty),
    };
    process.env.OHOS_GET_WINDOWS_FIXTURE = fixtures.one;
    const active = imported.activeWindowSync();
    assertWindow(active, {
      id: 101,
      title: 'node',
      bounds: { x: 10, y: 20, width: 800, height: 600 },
    });
    assert.equal(active.owner.name, 'node');
    assert.ok(active.owner.processId > 0, 'expected a resolved process id');
    assert.ok(active.owner.path.length > 0, 'expected a resolved process path');
    assert.ok(active.memoryUsage > 0, 'expected resident process memory');

    const activeAsync = await imported.activeWindow();
    assert.deepEqual(
      withoutMemoryUsage(activeAsync),
      withoutMemoryUsage(active),
      'async activeWindow must match activeWindowSync',
    );
    assert.ok(activeAsync.memoryUsage > 0, 'async activeWindow must report resident memory');
    const windows = imported.openWindowsSync();
    assert.deepEqual(windows.map(window => window.id), [101, 202], 'layout order must be preserved');
    assertWindow(windows[0], {
      id: 101,
      title: 'node',
      bounds: { x: 10, y: 20, width: 800, height: 600 },
    });
    assertWindow(windows[1], {
      id: 202,
      title: ownerLabel,
      bounds: { x: 300, y: 200, width: 640, height: 480 },
    });
    assert.ok(windows[1].owner.processId > 0);
    assert.equal(windows[1].owner.processId, ownerProcess.pid, 'distinct labels must resolve their own process');
    assert.ok(windows[1].owner.path.length > 0);
    const windowsAsync = await imported.openWindows();
    assert.deepEqual(
      windowsAsync.map(withoutMemoryUsage),
      windows.map(withoutMemoryUsage),
      'async openWindows must match openWindowsSync',
    );
    for (const window of windowsAsync) {
      assert.ok(window.memoryUsage > 0, 'async openWindows must report resident memory');
    }
    const repeatedWindows = imported.openWindowsSync();
    assert.deepEqual(
      repeatedWindows.map(withoutMemoryUsage),
      windows.map(withoutMemoryUsage),
      'repeated reads must stay stable',
    );
    for (const window of repeatedWindows) {
      assert.ok(window.memoryUsage > 0, 'repeated reads must report resident memory');
    }
    const activeWithOptions = imported.activeWindowSync({
      accessibilityPermission: false,
      screenRecordingPermission: false,
    });
    assert.deepEqual(
      withoutMemoryUsage(activeWithOptions),
      withoutMemoryUsage(active),
      'desktop-only options must be ignored on OpenHarmony',
    );
    assert.ok(activeWithOptions.memoryUsage > 0, 'ignored options must keep resident memory reporting');

    const native = projectRequire(addonPath);
    assert.equal(typeof native.getActiveWindow, 'function');
    assert.equal(typeof native.getOpenWindows, 'function');
    assert.equal(native.getActiveWindow().id, 101);
    assert.deepEqual(native.getOpenWindows().map(window => window.id), [101, 202]);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === resolve(addonPath)),
      'OpenHarmony loader did not select the packaged native addon',
    );

    process.env.OHOS_GET_WINDOWS_FIXTURE = fixtures.two;
    const foreground = imported.activeWindowSync();
    assert.equal(foreground.id, 404, 'activeWindow must select the showing window');
    assert.equal(foreground.title, 'node');
    assert.deepEqual(imported.openWindowsSync().map(window => window.id), [303, 404]);

    process.env.OHOS_GET_WINDOWS_FIXTURE = fixtures.three;
    const layoutActive = imported.activeWindowSync();
    assertWindow(layoutActive, {
      id: 1,
      title: '',
      bounds: { x: 5, y: 6, width: 700, height: 500 },
    });
    assert.deepEqual(layoutActive.owner, { name: '', path: '', processId: 0 });
    assert.equal(layoutActive.memoryUsage, 0);
    const layoutWindows = imported.openWindowsSync();
    assert.deepEqual(layoutWindows.map(window => window.id), [1, 2]);
    assert.deepEqual(layoutWindows[1].bounds, { x: 15, y: 16, width: 300, height: 200 });

    process.env.OHOS_GET_WINDOWS_FIXTURE = fixtures.empty;
    assert.equal(imported.activeWindowSync(), undefined);
    assert.deepEqual(imported.openWindowsSync(), []);
    assert.equal(await imported.activeWindow(), undefined);
    assert.deepEqual(await imported.openWindows(), []);
    assert.equal(projectRequire(addonPath).getActiveWindow(), null);
    assert.deepEqual(projectRequire(addonPath).getOpenWindows(), []);

    const childScript = [
      "import {createRequire} from 'node:module';",
      "import {pathToFileURL} from 'node:url';",
      "import {join} from 'node:path';",
      "const req = createRequire(join(process.cwd(), 'package.json'));",
      `const api = await import(pathToFileURL(req.resolve(${JSON.stringify(upstream)})).href);`,
      'const active = api.activeWindowSync();',
      'const windows = api.openWindowsSync();',
      'const asyncActive = await api.activeWindow();',
      'const asyncWindows = await api.openWindows();',
      'console.log(JSON.stringify({',
      '  platform: active.platform,',
      '  activeId: active.id,',
      '  activeTitle: active.title,',
      '  windowIds: windows.map(window => window.id),',
      '  asyncActiveId: asyncActive.id,',
      '  asyncWindowIds: asyncWindows.map(window => window.id),',
      '}));',
    ].join('\n');
    const child = run(process.execPath, ['--input-type=module', '--eval', childScript], {
      cwd: projectDir,
      env: { OHOS_GET_WINDOWS_FIXTURE: fixtures.one },
      capture: true,
    });
    assert.deepEqual(JSON.parse(child.stdout.trim()), {
      platform: 'openharmony',
      activeId: 101,
      activeTitle: 'node',
      windowIds: [101, 202],
      asyncActiveId: 101,
      asyncWindowIds: [101, 202],
    });

    delete process.env.OHOS_GET_WINDOWS_FIXTURE;
    const liveActive = imported.activeWindowSync();
    if (liveActive !== undefined) {
      assert.equal(liveActive.platform, 'openharmony');
      assert.equal(typeof liveActive.id, 'number');
      assert.equal(typeof liveActive.title, 'string');
      assert.ok(liveActive.bounds && typeof liveActive.bounds === 'object');
    }
    const liveWindows = imported.openWindowsSync();
    assert.ok(Array.isArray(liveWindows), 'openWindowsSync must return an array without a service');
    for (const window of liveWindows) {
      assert.equal(window.platform, 'openharmony');
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddon: true,
        openHarmonyLoader: true,
        fixtureWindows: true,
        layoutFallback: true,
        processResolution: true,
        asyncApi: true,
        crossProcess: true,
      },
      assets: [],
    };
  } finally {
    if (ownerProcess.exitCode === null && ownerProcess.signalCode === null) {
      const closed = new Promise(done => ownerProcess.once('close', done));
      ownerProcess.kill();
      await Promise.race([closed, new Promise(done => setTimeout(done, 1000))]);
      if (ownerProcess.exitCode === null && ownerProcess.signalCode === null) {
        ownerProcess.kill('SIGKILL');
      }
    }
    if (previousFixture === undefined) delete process.env.OHOS_GET_WINDOWS_FIXTURE;
    else process.env.OHOS_GET_WINDOWS_FIXTURE = previousFixture;
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}
