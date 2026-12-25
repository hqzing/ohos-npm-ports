// @test-platforms: openharmony
// @test-platform-reason: Upstream is a Windows-only native addon; this port adds a source-built OpenHarmony arm64 N-API backend backed by kernel file locks, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@vscode/windows-mutex';
const portPackage = '@ohos-npm-ports/vscode-windows-mutex';
const nativeBinary = 'build/Release/CreateMutex.node';
const mutexDirEnv = 'OHOS_WINDOWS_MUTEX_DIR';
const trackedEnv = [mutexDirEnv, 'XDG_RUNTIME_DIR', 'TMPDIR'];

const childSource = `'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const [projectDir, upstream, name, mode] = process.argv.slice(2);
const api = createRequire(path.join(projectDir, 'package.json'))(upstream);
const waitForCommand = () => new Promise((resolveCommand) => {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    data += chunk;
    const newline = data.indexOf('\\n');
    if (newline === -1) return;
    resolveCommand(data.slice(0, newline).trim());
  });
});
const finish = (line, code, action) => {
  process.stdout.write(line + '\\n', () => {
    if (action) action();
    process.exit(code);
  });
};
(async () => {
  if (mode === 'hold') {
    const mutex = new api.Mutex(name);
    assert.equal(mutex.isActive(), true);
    assert.equal(api.isActive(name), true);
    process.stdout.write('READY\\n');
    assert.equal(await waitForCommand(), 'release');
    mutex.release();
    assert.equal(mutex.isActive(), false);
    finish('RELEASED', 0);
  } else if (mode === 'crash') {
    const mutex = new api.Mutex(name);
    assert.equal(mutex.isActive(), true);
    process.stdout.write('READY\\n');
    assert.equal(await waitForCommand(), 'terminate');
    process.stdout.write('TERMINATING\\n', () => {
      process.kill(process.pid, 'SIGKILL');
    });
    setInterval(() => {}, 1000);
  } else if (mode === 'race') {
    process.stdout.write('WAITING\\n');
    assert.equal(await waitForCommand(), 'start');
    try {
      const mutex = new api.Mutex(name);
      assert.equal(mutex.isActive(), true);
      process.stdout.write('ACQUIRED\\n');
      assert.equal(await waitForCommand(), 'release');
      mutex.release();
      finish('RELEASED', 0);
    } catch (error) {
      if (!/Error mutex already exists/.test(error.message)) throw error;
      finish('EXISTS', 0);
    }
  } else {
    throw new Error('Unknown child mode: ' + mode);
  }
})().catch((error) => {
  process.stderr.write((error.stack || error.message) + '\\n');
  process.exit(1);
});
`;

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

function hashName(name) {
  return createHash('sha256').update(name).digest('hex');
}

function lockFile(directory, name) {
  return join(directory, `mutex-${hashName(name)}.lock`);
}

function setEnvironmentValue(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function spawnMutexChild(scriptPath, projectDir, name, mode, environment) {
  const child = spawn(process.execPath, [scriptPath, projectDir, upstream, name, mode], {
    cwd: projectDir,
    env: { ...process.env, ...environment },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  const queued = [];
  const waiters = [];
  let closed = false;
  const exit = new Promise((resolveExit) => {
    child.on('close', (code, signal) => {
      closed = true;
      const error = new Error(
        `child exited before expected output: code=${code} signal=${signal} stdout=${JSON.stringify(stdout)} stderr=${stderr}`,
      );
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      resolveExit({ code, signal });
    });
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    let newline = stdout.indexOf('\n');
    while (newline !== -1) {
      const line = stdout.slice(0, newline);
      stdout = stdout.slice(newline + 1);
      const waiter = waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(line);
      } else {
        queued.push(line);
      }
      newline = stdout.indexOf('\n');
    }
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const nextLine = (timeout = 15000) => {
    if (queued.length > 0) return Promise.resolve(queued.shift());
    if (closed) return Promise.reject(new Error(`child is closed; stderr=${stderr}`));
    return new Promise((resolveLine, rejectLine) => {
      const waiter = { resolve: resolveLine, reject: rejectLine, timer: null };
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index !== -1) waiters.splice(index, 1);
        rejectLine(new Error(`timed out waiting for child output; stderr=${stderr}`));
      }, timeout);
      waiters.push(waiter);
    });
  };
  const send = (line) => child.stdin.write(`${line}\n`);
  const forceKill = () => {
    try {
      child.kill('SIGKILL');
    } catch {
      // The child may already have exited.
    }
  };
  return { child, nextLine, send, exit, forceKill };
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
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const nativePath = join(packageRoot, nativeBinary);
  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.dependencies, undefined, 'build-only dependencies must be removed');
    assert.equal(pkg.devDependencies, undefined, 'development dependencies must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of [
      'index.js',
      'index.d.ts',
      nativeBinary,
      'LICENSE',
      'README.md',
      'SECURITY.md',
    ]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    for (const absent of ['src', 'binding.gyp', '.vscode']) {
      assert.equal(existsSync(join(packageRoot, absent)), false, `${absent} must not be published`);
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes('./build/Release/CreateMutex.node'), 'loader must load the packaged addon');
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    assertAarch64Elf(nativePath);
    const binary = readFileSync(nativePath);
    for (const symbol of [
      'OHOS_WINDOWS_MUTEX_DIR',
      'Provide a mutex name',
      'Error mutex already exists',
      'Error creating mutex',
    ]) {
      assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain ${symbol}`);
    }
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.Mutex, 'function');
  assert.equal(typeof api.isActive, 'function');
  const imported = await importPackage(upstream);
  const importedApi = imported.default?.isActive ? imported.default : imported;
  assert.equal(typeof importedApi.Mutex, 'function');
  assert.equal(typeof importedApi.isActive, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  if (mode === 'overrides') {
    const expectedBinding = resolve(packageRoot, nativeBinary);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === expectedBinding),
      `loader must select ${nativeBinary}`,
    );
    const native = projectRequire(expectedBinding);
    assert.equal(typeof native.Mutex, 'function');
    assert.equal(typeof native.isActive, 'function');
    assert.throws(
      () => native.isActive(),
      (error) => error.message === 'Provide a mutex name',
    );
  }

  const savedEnv = new Map(trackedEnv.map((name) => [name, process.env[name]]));
  const workRoot = mkdtempSync(join(tmpdir(), 'vscode-windows-mutex-port-'));
  const childScript = join(workRoot, 'mutex-child.cjs');
  const children = new Set();
  try {
    writeFileSync(childScript, childSource);

    for (const invalid of [
      () => api.isActive(),
      () => api.isActive(null),
      () => api.isActive(123),
      () => api.isActive({}),
      () => new api.Mutex(),
      () => new api.Mutex(42),
      () => new api.Mutex(Symbol('mutex')),
    ]) {
      assert.throws(invalid, (error) => error.message === 'Provide a mutex name');
    }

    const explicitDir = join(workRoot, 'explicit-store', 'nested');
    process.env[mutexDirEnv] = explicitDir;
    const basicName = 'org.ohos.port.basic';
    assert.equal(api.isActive(basicName), false);
    assert.equal(existsSync(explicitDir), false, 'isActive must not create the store directory');
    const mutex = new api.Mutex(basicName);
    assert.equal(mutex.isActive(), true);
    assert.equal(api.isActive(basicName), true);
    const basicLock = lockFile(explicitDir, basicName);
    const lockStat = lstatSync(basicLock);
    assert.ok(lockStat.isFile() && !lockStat.isSymbolicLink(), 'lock file must be a regular file');
    assert.equal(lockStat.mode & 0o077, 0, 'lock file must be owner-only');
    assert.deepEqual(readdirSync(explicitDir), [`mutex-${hashName(basicName)}.lock`]);
    assert.throws(
      () => new api.Mutex(basicName),
      (error) => error.message === 'Error mutex already exists',
    );
    assert.equal(mutex.isActive(), true);
    mutex.release();
    assert.equal(mutex.isActive(), false);
    assert.equal(api.isActive(basicName), false);
    assert.equal(lstatSync(basicLock).ino, lockStat.ino, 'release must preserve the lock file inode');
    mutex.release();
    assert.equal(mutex.isActive(), false, 'release must be idempotent');
    const recreated = new api.Mutex(basicName);
    assert.equal(recreated.isActive(), true);
    recreated.release();
    assert.equal(api.isActive(basicName), false);

    const first = new api.Mutex('org.ohos.port.first');
    const second = new api.Mutex('org.ohos.port.second');
    assert.equal(api.isActive('org.ohos.port.first'), true);
    assert.equal(api.isActive('org.ohos.port.second'), true);
    first.release();
    assert.equal(api.isActive('org.ohos.port.first'), false);
    assert.equal(second.isActive(), true);
    assert.equal(api.isActive('org.ohos.port.second'), true);
    second.release();
    assert.equal(api.isActive('org.ohos.port.second'), false);

    const specialName = `Local\\VSCode/Mutex with spaces \u00e9\u2713\u65e5\u672c\u8a9e ${'x'.repeat(512)}`;
    const special = new api.Mutex(specialName);
    assert.equal(special.isActive(), true);
    assert.equal(api.isActive(specialName), true);
    assert.ok(lstatSync(lockFile(explicitDir, specialName)).isFile());
    assert.throws(
      () => new api.Mutex(specialName),
      (error) => error.message === 'Error mutex already exists',
    );
    special.release();
    assert.equal(api.isActive(specialName), false);

    const unnamedFirst = new api.Mutex('');
    const unnamedSecond = new api.Mutex('');
    assert.equal(unnamedFirst.isActive(), true);
    assert.equal(unnamedSecond.isActive(), true);
    assert.equal(api.isActive(''), false);
    unnamedFirst.release();
    assert.equal(unnamedFirst.isActive(), false);
    assert.equal(unnamedSecond.isActive(), true);
    unnamedSecond.release();
    assert.equal(unnamedSecond.isActive(), false);

    const importedMutex = new importedApi.Mutex('org.ohos.port.imported');
    assert.equal(importedApi.isActive('org.ohos.port.imported'), true);
    importedMutex.release();
    assert.equal(api.isActive('org.ohos.port.imported'), false);

    const xdgRoot = join(workRoot, 'runtime');
    delete process.env[mutexDirEnv];
    process.env.XDG_RUNTIME_DIR = xdgRoot;
    const xdgName = 'org.ohos.port.xdg';
    const xdgMutex = new api.Mutex(xdgName);
    assert.ok(lstatSync(lockFile(join(xdgRoot, 'ohos-windows-mutex'), xdgName)).isFile());
    assert.equal(api.isActive(xdgName), true);
    xdgMutex.release();
    assert.equal(api.isActive(xdgName), false);

    delete process.env.XDG_RUNTIME_DIR;
    const tmpRoot = join(workRoot, 'temp');
    process.env.TMPDIR = tmpRoot;
    const tmpName = 'org.ohos.port.tmp';
    const tmpMutex = new api.Mutex(tmpName);
    const tmpMutexDir = join(tmpRoot, `ohos-windows-mutex-${process.getuid()}`);
    assert.ok(lstatSync(lockFile(tmpMutexDir, tmpName)).isFile());
    assert.equal(api.isActive(tmpName), true);
    tmpMutex.release();
    assert.equal(api.isActive(tmpName), false);

    const storeDir = join(workRoot, 'cross-process-store');
    process.env[mutexDirEnv] = storeDir;

    const crossName = 'org.ohos.port.cross-process';
    const holder = spawnMutexChild(childScript, projectDir, crossName, 'hold', {
      [mutexDirEnv]: storeDir,
    });
    children.add(holder);
    assert.equal(await holder.nextLine(), 'READY');
    assert.equal(api.isActive(crossName), true);
    assert.ok(lstatSync(lockFile(storeDir, crossName)).isFile());
    assert.throws(
      () => new api.Mutex(crossName),
      (error) => error.message === 'Error mutex already exists',
    );
    holder.send('release');
    assert.equal(await holder.nextLine(), 'RELEASED');
    const holderExit = await holder.exit;
    assert.deepEqual(holderExit, { code: 0, signal: null });
    children.delete(holder);
    assert.equal(api.isActive(crossName), false);
    assert.ok(lstatSync(lockFile(storeDir, crossName)).isFile(), 'release must preserve the lock file');
    const crossReacquired = new api.Mutex(crossName);
    assert.equal(crossReacquired.isActive(), true);
    crossReacquired.release();

    const crashName = 'org.ohos.port.crash';
    const crashed = spawnMutexChild(childScript, projectDir, crashName, 'crash', {
      [mutexDirEnv]: storeDir,
    });
    children.add(crashed);
    assert.equal(await crashed.nextLine(), 'READY');
    assert.equal(api.isActive(crashName), true);
    crashed.send('terminate');
    assert.equal(await crashed.nextLine(), 'TERMINATING');
    const crashedExit = await crashed.exit;
    assert.equal(crashedExit.code, null);
    assert.equal(crashedExit.signal, 'SIGKILL');
    children.delete(crashed);
    assert.equal(api.isActive(crashName), false, 'crashed process must release its lock');
    assert.ok(existsSync(lockFile(storeDir, crashName)), 'crashed process leaves an inactive lock file');
    const afterCrash = new api.Mutex(crashName);
    assert.equal(afterCrash.isActive(), true);
    afterCrash.release();
    assert.equal(api.isActive(crashName), false);
    assert.ok(lstatSync(lockFile(storeDir, crashName)).isFile(), 'reacquisition must keep the same lock file');

    for (let round = 0; round < 12; round += 1) {
      const raceName = `org.ohos.port.race-${round}`;
      const incumbent = spawnMutexChild(childScript, projectDir, raceName, 'hold', {
        [mutexDirEnv]: storeDir,
      });
      children.add(incumbent);
      assert.equal(await incumbent.nextLine(), 'READY');
      const racers = [];
      for (let index = 0; index < 5; index += 1) {
        const racer = spawnMutexChild(childScript, projectDir, raceName, 'race', {
          [mutexDirEnv]: storeDir,
        });
        racers.push(racer);
        children.add(racer);
      }
      for (const racer of racers) assert.equal(await racer.nextLine(), 'WAITING');
      incumbent.send('release');
      for (const racer of racers) racer.send('start');
      assert.equal(await incumbent.nextLine(), 'RELEASED');
      assert.deepEqual(await incumbent.exit, { code: 0, signal: null });
      children.delete(incumbent);
      const raceLines = await Promise.all(racers.map((racer) => racer.nextLine()));
      assert.equal(raceLines.filter((line) => line === 'ACQUIRED').length, 1, raceLines.join(','));
      assert.equal(raceLines.filter((line) => line === 'EXISTS').length, 4, raceLines.join(','));
      const winner = racers[raceLines.indexOf('ACQUIRED')];
      assert.equal(api.isActive(raceName), true);
      assert.throws(
        () => new api.Mutex(raceName),
        (error) => error.message === 'Error mutex already exists',
      );
      winner.send('release');
      assert.equal(await winner.nextLine(), 'RELEASED');
      for (const racer of racers) {
        const raceExit = await racer.exit;
        assert.deepEqual(raceExit, { code: 0, signal: null });
        children.delete(racer);
      }
      assert.equal(api.isActive(raceName), false);
      assert.ok(lstatSync(lockFile(storeDir, raceName)).isFile(), 'release and reacquisition must preserve the lock file');
    }

    const childCheck = run(
      process.execPath,
      [
        '-e',
        [
          "const assert = require('node:assert/strict');",
          "const path = require('node:path');",
          "const { createRequire } = require('node:module');",
          "const [projectDir, upstream, name] = process.argv.slice(1);",
          "const api = createRequire(path.join(projectDir, 'package.json'))(upstream);",
          "assert.equal(api.isActive(name), false);",
          "const mutex = new api.Mutex(name);",
          "assert.equal(api.isActive(name), true);",
          'process.stdout.write("ACQUIRED\\n");',
          'setTimeout(() => { mutex.release(); assert.equal(api.isActive(name), false); process.stdout.write("RELEASED\\n"); }, 100);',
        ].join(' '),
        projectDir,
        upstream,
        'org.ohos.port.child-check',
      ],
      {
        cwd: projectDir,
        capture: true,
        timeout: 30000,
        env: { [mutexDirEnv]: storeDir },
      },
    );
    assert.equal(childCheck.stdout, 'ACQUIRED\nRELEASED\n');
    assert.equal(api.isActive('org.ohos.port.child-check'), false);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        nativeAddon: nativeBinary,
        exports: ['Mutex', 'isActive'],
        lifecycle: true,
        invalidArguments: true,
        nameEncoding: true,
        unnamedMutexes: true,
        crossProcessExclusion: true,
        crashRecovery: true,
        releaseReacquireRaces: 12,
        contendersPerRace: 5,
        storageSelection: true,
        esm: true,
      },
      assets: [],
    };
  } finally {
    for (const child of children) child.forceKill();
    for (const [name, value] of savedEnv) setEnvironmentValue(name, value);
    rmSync(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
