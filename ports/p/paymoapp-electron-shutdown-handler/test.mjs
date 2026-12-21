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
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@paymoapp/electron-shutdown-handler';
const portPackage = '@ohos-npm-ports/paymoapp-electron-shutdown-handler';
const prebuildRelative = join('prebuilds', 'openharmony-arm64', '@paymoapp+electron-shutdown-handler.node');
const windowsPrebuilds = [
  join('prebuilds', 'win32-x64', '@paymoapp+electron-shutdown-handler.node'),
  join('prebuilds', 'win32-arm64', '@paymoapp+electron-shutdown-handler.node'),
];
const openHarmonySymbols = [
  'libohcommonevent.so',
  'usual.event.SHUTDOWN',
  'OH_CommonEvent_CreateSubscribeInfo',
  'OH_CommonEvent_CreateSubscriber',
  'OH_CommonEvent_Subscribe',
  'OH_CommonEvent_UnSubscribe',
  'OH_CommonEvent_AbortCommonEvent',
  'OH_CommonEvent_FinishCommonEvent',
];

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

function childScript(body) {
  return `'use strict';\n${body}\n`;
}

function findPackageManifest(projectRequire, specifier) {
  for (const base of projectRequire.resolve.paths(specifier) ?? []) {
    const candidate = join(base, ...specifier.split('/'), 'package.json');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Cannot locate installed package manifest: ${specifier}`);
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
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const manifestPath = findPackageManifest(projectRequire, upstream);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, './dist/index.cjs');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    assert.ok(pkg.files.includes('dist/'), 'published files must include dist/');
    assert.ok(pkg.files.includes('prebuilds/'), 'published files must include prebuilds/');
    assert.equal(pkg.scripts?.install, undefined, 'install script must not trigger a rebuild');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    for (const windows of windowsPrebuilds) {
      const file = join(packageRoot, windows);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${windows} must stay a regular file`);
      assert.ok(stat.size > 0, `${windows} must stay packaged`);
    }
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const prebuildPath = join(packageRoot, prebuildRelative);
    assertAarch64Elf(prebuildPath);
    const binary = readFileSync(prebuildPath);
    for (const symbol of openHarmonySymbols) {
      assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain the ${symbol} OpenHarmony symbol`);
    }

    const api = requirePackage(upstream);
    assert.equal(typeof api.on, 'function');
    assert.equal(typeof api.setWindowHandle, 'function');
    assert.equal(typeof api.blockShutdown, 'function');
    assert.equal(typeof api.releaseShutdown, 'function');
    const imported = await importPackage(upstream);
    const importedApi = imported.default;
    assert.equal(typeof importedApi.on, 'function');
    assert.equal(typeof importedApi.setWindowHandle, 'function');
    assert.equal(typeof importedApi.blockShutdown, 'function');
    assert.equal(typeof importedApi.releaseShutdown, 'function');

    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === resolve(prebuildPath)),
      `loader must select ${prebuildRelative}: ${Object.keys(projectRequire.cache).join(', ')}`,
    );

    const workDir = mkdtempSync(join(tmpdir(), 'paymoapp-shutdown-port-'));
    const marker = join(workDir, 'marker.txt');
    try {
      const hookScript = join(workDir, 'hook-behavior.cjs');
      writeFileSync(hookScript, childScript(`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const [projectDir, upstream] = process.argv.slice(2);
const requireProject = createRequire(path.join(projectDir, 'package.json'));
const api = requireProject(upstream);
assert.ok(api instanceof EventEmitter);
for (const name of ['setWindowHandle', 'blockShutdown', 'releaseShutdown']) {
  assert.equal(typeof api[name], 'function');
}
assert.throws(() => api.setWindowHandle(), {
  name: 'TypeError',
  message: 'Expected first argument to be a buffer',
});
assert.throws(() => api.setWindowHandle('invalid'), {
  name: 'TypeError',
  message: 'Expected first argument to be a buffer',
});
assert.throws(() => api.blockShutdown('reason'), {
  name: 'Error',
  message: 'Should call setMainWindowHandle first',
});
assert.throws(() => api.releaseShutdown(), {
  name: 'Error',
  message: 'Should call setMainWindowHandle first',
});
assert.throws(() => api.on('shutdown', () => {}), {
  name: 'Error',
  message: 'Should call setMainWindowHandle first',
});
api.setWindowHandle(Buffer.from('window-handle'));
assert.throws(() => api.blockShutdown(), {
  name: 'TypeError',
  message: 'Expected first argument to be a string',
});
assert.throws(() => api.blockShutdown(42), {
  name: 'TypeError',
  message: 'Expected first argument to be a string',
});
assert.equal(api.releaseShutdown(), true);
assert.equal(api.blockShutdown('Saving data'), true);
let first = 0;
let second = 0;
function addListeners() {
  api.on('shutdown', () => {
    first += 1;
    fs.writeFileSync(process.env.PORT_MARKER, 'fired');
  });
  api.on('shutdown', () => {
    second += 1;
  });
}
addListeners();
api.removeAllListeners('shutdown');
addListeners();
process.kill(process.pid, 'SIGTERM');
setTimeout(() => {
  try {
    assert.equal(first, 1, 'shutdown listener must run for the blocked signal');
    assert.equal(second, 1, 'all shutdown listeners must run once');
    assert.equal(fs.readFileSync(process.env.PORT_MARKER, 'utf8'), 'fired');
    assert.equal(api.releaseShutdown(), true);
    api.removeAllListeners('shutdown');
    addListeners();
    api.removeAllListeners('shutdown');
    process.stdout.write(JSON.stringify({ events: first, listeners: second, blocked: true, released: true }));
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}, 100);
`));
      const hookResult = run(
        process.execPath,
        [hookScript, projectDir, upstream],
        { cwd: projectDir, capture: true, timeout: 30000, env: { PORT_MARKER: marker } },
      );
      assert.deepEqual(JSON.parse(hookResult.stdout), {
        events: 1,
        listeners: 1,
        blocked: true,
        released: true,
      });

      const nativeScript = join(workDir, 'native-behavior.cjs');
      writeFileSync(nativeScript, childScript(`
const assert = require('node:assert/strict');
const [prebuild] = process.argv.slice(2);
const native = require(prebuild);
for (const name of [
  'setMainWindowHandle',
  'insertWndProcHook',
  'removeWndProcHook',
  'acquireShutdownBlock',
  'releaseShutdownBlock',
]) {
  assert.equal(typeof native[name], 'function');
}
assert.throws(() => native.setMainWindowHandle(), { message: 'Expected 1 argument' });
assert.throws(() => native.setMainWindowHandle('invalid'), {
  message: 'Expected first argument to be a buffer',
});
assert.throws(() => native.insertWndProcHook(), { message: 'Expected 1 argument' });
assert.throws(() => native.insertWndProcHook(() => {}), {
  message: 'Should call setMainWindowHandle first',
});
assert.throws(() => native.removeWndProcHook(), {
  message: 'Should call setMainWindowHandle first',
});
assert.throws(() => native.acquireShutdownBlock('reason'), {
  message: 'Should call setMainWindowHandle first',
});
assert.throws(() => native.releaseShutdownBlock(), {
  message: 'Should call setMainWindowHandle first',
});
native.setMainWindowHandle(Buffer.from('window-handle'));
assert.throws(() => native.insertWndProcHook(42), {
  message: 'Expected first argument to be a function',
});
assert.throws(() => native.acquireShutdownBlock(42), {
  message: 'Expected first argument to be a string',
});
assert.equal(native.acquireShutdownBlock('Saving data'), true);
assert.equal(native.releaseShutdownBlock(), true);
assert.equal(native.insertWndProcHook(() => {}), true);
assert.equal(native.insertWndProcHook(() => {}), false);
assert.equal(native.removeWndProcHook(), true);
assert.equal(native.removeWndProcHook(), false);
process.stdout.write(JSON.stringify({ hooks: true, validation: true }));
`));
      const nativeResult = run(
        process.execPath,
        [nativeScript, prebuildPath],
        { cwd: projectDir, capture: true, timeout: 30000 },
      );
      assert.deepEqual(JSON.parse(nativeResult.stdout), { hooks: true, validation: true });

      const unblockedScript = join(workDir, 'unblocked-signal.cjs');
      writeFileSync(unblockedScript, childScript(`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const [projectDir, upstream] = process.argv.slice(2);
const requireProject = createRequire(path.join(projectDir, 'package.json'));
const api = requireProject(upstream);
api.setWindowHandle(Buffer.alloc(8));
api.on('shutdown', () => {
  fs.writeFileSync(process.env.PORT_MARKER, 'unblocked');
});
process.kill(process.pid, 'SIGTERM');
setTimeout(() => {
  fs.writeFileSync(process.env.PORT_MARKER, 'survived');
  process.exit(2);
}, 500);
`));
      const unblockedResult = run(
        process.execPath,
        [unblockedScript, projectDir, upstream],
        {
          cwd: projectDir,
          capture: true,
          timeout: 30000,
          allowExitCodes: [null],
          env: { PORT_MARKER: marker },
        },
      );
      assert.equal(unblockedResult.signal, 'SIGTERM');
      assert.equal(readFileSync(marker, 'utf8'), 'unblocked');

      return {
        result: {
          name: pkg.name,
          version: pkg.version,
          platform: process.platform,
          prebuild: prebuildRelative,
          emulator: false,
          commonEventSymbols: openHarmonySymbols.length,
          shutdownEvent: true,
          blockShutdown: true,
          releaseShutdown: true,
          unblockedSignal: true,
          nativeValidation: true,
          esm: true,
        },
        assets: [],
      };
    } finally {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.on, 'function');
  assert.equal(typeof api.setWindowHandle, 'function');
  assert.equal(typeof api.blockShutdown, 'function');
  assert.equal(typeof api.releaseShutdown, 'function');
  const imported = await importPackage(upstream);
  const importedApi = imported.default;
  assert.equal(typeof importedApi.on, 'function');
  assert.equal(typeof importedApi.setWindowHandle, 'function');
  assert.equal(typeof importedApi.blockShutdown, 'function');
  assert.equal(typeof importedApi.releaseShutdown, 'function');

  if (process.platform === 'win32') {
    assert.throws(() => api.blockShutdown('reason'), /Should call setMainWindowHandle first/);
    assert.throws(() => api.releaseShutdown(), /Should call setMainWindowHandle first/);
  } else {
    assert.equal(api.blockShutdown('reason'), false);
    assert.equal(api.releaseShutdown(), false);
    assert.doesNotThrow(() => api.setWindowHandle(Buffer.alloc(8)));
    assert.doesNotThrow(() => api.on('shutdown', () => {}));
    api.removeAllListeners('shutdown');
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      platform: process.platform,
      eventEmitter: true,
      esm: true,
    },
    assets: [],
  };
}
