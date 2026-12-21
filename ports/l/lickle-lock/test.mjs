// @test-platforms: openharmony
// @test-platform-reason: Upstream 0.0.1 has no Linux arm64 optional binding and its CommonJS entry is unpublished under type module; this port ships the source-built OpenHarmony arm64 binding and tests that target while desktop installs keep upstream platform packages.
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
  rmSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const upstream = '@lickle/lock';
const portPackage = '@ohos-npm-ports/lickle-lock';
const nativeBinary = 'lickle-lock.openharmony-arm64.node';
const publicFunctions = [
  'lock',
  'tryLock',
  'unlock',
  'openLock',
  'tryOpenLock',
  'createLocker',
  'createNodeFs',
  'defaultFs',
  'defaultLocking',
];
const publicClasses = ['LockGuard', 'FileLockGuard', 'NodeLockHooks'];

function verifyPlatformLoaders(packageRoot, files) {
  const esmSource = readFileSync(join(packageRoot, 'esm.js'), 'utf8');
  assert.ok(esmSource.includes("process.platform === 'openharmony'"));
  assert.ok(esmSource.includes(`./${nativeBinary}`));
  for (const file of files) {
    const source = readFileSync(join(packageRoot, file), 'utf8');
    assert.ok(source.includes("process.platform === 'openharmony'"), `${file} lacks OpenHarmony support`);
    assert.ok(source.includes(`./${nativeBinary}`), `${file} lacks the package-local OpenHarmony binding`);
    const cases = [
      ['openharmony', 'arm64', `./${nativeBinary}`],
      ['linux', 'x64', '@lickle/lock-linux-x64-gnu'],
      ['linux', 'arm64', '@lickle/lock-linux-arm64-gnu'],
      ['darwin', 'arm64', '@lickle/lock-darwin-arm64'],
      ['win32', 'x64', '@lickle/lock-win32-x64-msvc'],
    ];
    for (const [platform, arch, expected] of cases) {
      let selected;
      const native = { platform, arch };
      const module = { exports: {} };
      runInNewContext(source, {
        module,
        exports: module.exports,
        require(id) {
          if (id === 'node:fs' || id === 'fs') return { readFileSync: () => 'glibc' };
          if (id === 'child_process') return { execSync: () => 'glibc' };
          const isOpenHarmonyLocal = id === `./${nativeBinary}`;
          const wantsOpenHarmony = platform === 'openharmony' && arch === 'arm64';
          if (wantsOpenHarmony && isOpenHarmonyLocal) {
            selected = id;
            return native;
          }
          if (!wantsOpenHarmony && id === expected) {
            selected = id;
            return native;
          }
          if (id === `${expected}/package.json`) return { version: '0.0.1' };
          throw new Error(`unexpected native request ${id}`);
        },
        process: {
          platform,
          arch,
          env: {},
          report: { getReport: () => ({ header: { glibcVersionRuntime: '2.31' } }) },
        },
      });
      assert.equal(selected, expected, `${file} selected ${selected} for ${platform}/${arch}`);
      assert.equal(module.exports, native, `${file} did not export ${platform}/${arch} binding`);
    }
  }
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  } finally {
    closeSync(fd);
  }
  assert.ok(
    readFileSync(file).includes(Buffer.from('napi_register_module_v1')),
    'N-API registration symbol is missing',
  );
}

function startLockHolder(script, entryUrl, file, type, range) {
  const args = [script, entryUrl, file, type];
  if (range) args.push(String(range.offset), String(range.length));
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('lock holder process did not start'));
    }, 15000);
    const onData = (chunk) => {
      output += chunk;
      if (!output.includes('locked\n')) return;
      clearTimeout(timer);
      child.stdout.off('data', onData);
      resolve({
        async stop() {
          if (child.exitCode !== null || child.signalCode !== null) return;
          const closed = new Promise((done) => child.once('close', done));
          child.kill();
          await closed;
        },
      });
    };
    child.stdout.on('data', onData);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      if (output.includes('locked\n')) return;
      clearTimeout(timer);
      reject(new Error(`lock holder exited early: ${code}/${signal}`));
    });
  });
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('cjs.cjs'), 'published files must include the CJS loader');
    assert.equal(pkg.imports?.['#native']?.require, './cjs.cjs');
    assert.equal(pkg.imports?.['#native']?.import, './esm.js');
    assert.equal(Object.keys(pkg.scripts ?? {}).length, 0, 'build-only scripts must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 4, 'desktop optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@lickle/lock-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const cjsManifest = JSON.parse(readFileSync(join(packageRoot, 'dist', 'cjs', 'package.json'), 'utf8'));
    assert.equal(cjsManifest.type, 'commonjs');
    const locking = readFileSync(join(packageRoot, 'dist', 'cjs', 'core', 'locking.js'), 'utf8');
    assert.ok(locking.includes('require("../../../cjs.cjs")'), 'CJS native import must use the .cjs loader');
    assertAarch64Elf(join(packageRoot, nativeBinary));
  }

  const esmEntry = join(packageRoot, 'dist', 'esm', 'index.js');
  const esm = await import(pathToFileURL(esmEntry).href);
  for (const name of publicFunctions) {
    assert.equal(typeof esm[name], 'function', `missing public export ${name}`);
  }
  for (const name of publicClasses) {
    assert.equal(typeof esm[name], 'function', `missing public export ${name}`);
  }
  assert.equal(esm.Lock.Exclusive, 0);
  assert.equal(esm.Lock.Shared, 1);
  verifyPlatformLoaders(packageRoot, mode === 'overrides' ? ['cjs.js', 'cjs.cjs'] : ['cjs.js']);

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
      file.replaceAll('\\', '/'),
    );
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded from the package: ${sharedObjects.join(', ')}`,
    );
    const cache = Object.keys(createRequire(join(projectDir, 'package.json')).cache).filter((file) =>
      file.endsWith('.node'),
    );
    assert.ok(cache.some((file) => file.replaceAll('\\', '/').endsWith(`/${nativeBinary}`)));
  }

  let cjs;
  if (mode === 'overrides') {
    cjs = requirePackage(upstream);
    for (const name of publicFunctions) {
      assert.equal(typeof cjs[name], 'function', `missing CJS export ${name}`);
    }
    for (const name of publicClasses) {
      assert.equal(typeof cjs[name], 'function', `missing CJS export ${name}`);
    }
    assert.equal(cjs.Lock.Exclusive, 0);
    assert.equal(cjs.Lock.Shared, 1);
  }

  const scratch = mkdtempSync(join(tmpdir(), 'lickle-lock-port-'));
  let holder;
  try {
    const basicFile = join(scratch, 'basic.lock');
    const guard = await esm.openLock(basicFile, esm.Lock.Exclusive, { timeout: 1000 });
    assert.equal(guard.dropped, false);
    assert.equal(typeof guard.fd, 'number');
    await guard.handle.writeFile('exclusive');
    assert.equal(readFileSync(basicFile, 'utf8'), 'exclusive');
    assert.equal(await esm.tryOpenLock(basicFile, esm.Lock.Exclusive), undefined);
    assert.equal(await esm.tryOpenLock(basicFile, esm.Lock.Shared), undefined);

    const timeoutStart = Date.now();
    await assert.rejects(
      esm.openLock(basicFile, esm.Lock.Exclusive, { timeout: 120, pollMs: 20 }),
      /Timed out acquiring lock/,
    );
    const timeoutElapsed = Date.now() - timeoutStart;
    assert.ok(timeoutElapsed >= 50, `timeout returned too early: ${timeoutElapsed}ms`);
    assert.ok(timeoutElapsed < 3000, `timeout returned too late: ${timeoutElapsed}ms`);

    let acquired = false;
    const waiting = esm.openLock(basicFile, esm.Lock.Exclusive, { pollMs: 10, timeout: 3000 }).then((value) => {
      acquired = true;
      return value;
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(acquired, false);
    await guard.drop();
    assert.equal(guard.dropped, true);
    await guard.drop();
    assert.throws(() => guard.handle, /FileGuard has been dropped/);
    const waiter = await waiting;
    assert.equal(acquired, true);
    await waiter.drop();

    const sharedFile = join(scratch, 'shared.lock');
    writeFileSync(sharedFile, '');
    const reader1 = await esm.openLock(sharedFile, esm.Lock.Shared);
    const reader2 = await esm.openLock(sharedFile, esm.Lock.Shared);
    assert.equal(reader1.dropped, false);
    assert.equal(reader2.dropped, false);
    assert.equal(await esm.tryOpenLock(sharedFile, esm.Lock.Exclusive), undefined);
    await reader1.drop();
    assert.equal(await esm.tryOpenLock(sharedFile, esm.Lock.Exclusive), undefined);
    await reader2.drop();
    const writer = await esm.tryOpenLock(sharedFile, esm.Lock.Exclusive);
    assert.ok(writer);
    await writer.drop();

    const disposeFile = join(scratch, 'dispose.lock');
    const disposeGuard = await esm.openLock(disposeFile, esm.Lock.Exclusive);
    assert.equal(typeof disposeGuard[Symbol.asyncDispose], 'function');
    await disposeGuard[Symbol.asyncDispose]();
    assert.equal(disposeGuard.dropped, true);
    const reacquired = await esm.tryOpenLock(disposeFile, esm.Lock.Exclusive);
    assert.ok(reacquired);
    await reacquired.drop();

    const handleFile = join(scratch, 'handle.lock');
    writeFileSync(handleFile, '');
    const handle = await open(handleFile, 'r+');
    try {
      const lockGuard = await esm.lock(handle, esm.Lock.Exclusive, { timeout: 1000 });
      assert.equal(lockGuard.dropped, false);
      assert.equal(typeof lockGuard.fd, 'number');
      const competing = await open(handleFile, 'r+');
      try {
        assert.equal(await esm.tryLock(competing, esm.Lock.Exclusive), undefined);
      } finally {
        await competing.close();
      }
      await lockGuard.drop();
      assert.equal(await handle.stat().then((stat) => stat.isFile()), true);
      const sharedGuard = await esm.tryLock(handle, esm.Lock.Shared);
      assert.ok(sharedGuard);
      await sharedGuard.drop();
      const rawGuard = await esm.lock(handle, esm.Lock.Exclusive);
      await esm.unlock(handle);
      void rawGuard;
    } finally {
      await handle.close();
    }

    const hookFile = join(scratch, 'hooks.lock');
    writeFileSync(hookFile, '');
    let registered = 0;
    let unregistered = 0;
    const locker = esm.createLocker({
      async register() {
        registered += 1;
      },
      async unregister() {
        unregistered += 1;
      },
    });
    const hookFd = openSync(hookFile, 'r+');
    try {
      await locker.lock(hookFd, esm.Lock.Exclusive);
      assert.equal(registered, 1);
      await locker.unlock(hookFd);
      assert.equal(unregistered, 1);
    } finally {
      closeSync(hookFd);
    }
    await assert.rejects(locker.unlock(-999));
    assert.equal(unregistered, 2);

    const rangeFile = join(scratch, 'range.lock');
    writeFileSync(rangeFile, '');
    await assert.rejects(
      esm.openLock(rangeFile, esm.Lock.Exclusive, { range: { offset: -1, length: 10 } }),
      /cannot be negative/,
    );
    await assert.rejects(
      esm.tryOpenLock(rangeFile, esm.Lock.Exclusive, { range: { offset: 0, length: 0 } }),
      /Range length must be > 0/,
    );
    await assert.rejects(
      esm.openLock(rangeFile, esm.Lock.Exclusive, { range: { offset: 0, length: -5 } }),
      /Range length must be > 0/,
    );

    const rangeGuard = await esm.openLock(rangeFile, esm.Lock.Exclusive, { range: { offset: 0, length: 10 } });
    const separateRange = await esm.tryOpenLock(rangeFile, esm.Lock.Exclusive, {
      range: { offset: 10, length: 10 },
    });
    assert.ok(separateRange);
    const sharedRange1 = await esm.openLock(rangeFile, esm.Lock.Shared, { range: { offset: 100, length: 10 } });
    const sharedRange2 = await esm.tryOpenLock(rangeFile, esm.Lock.Shared, { range: { offset: 100, length: 10 } });
    assert.ok(sharedRange2);
    await rangeGuard.drop();
    await separateRange.drop();
    await sharedRange1.drop();
    await sharedRange2.drop();

    const childScript = join(scratch, 'holder.mjs');
    writeFileSync(
      childScript,
      [
        "const [entryUrl, file, type, offset, length] = process.argv.slice(2);",
        "const api = await import(entryUrl);",
        "const mode = type === 'shared' ? api.Lock.Shared : api.Lock.Exclusive;",
        "const options = offset === undefined ? {} : { range: { offset: Number(offset), length: Number(length) } };",
        "globalThis.keep = await api.openLock(file, mode, options);",
        "process.stdout.write('locked\\n');",
        'setInterval(() => {}, 1000);',
        '',
      ].join('\n'),
    );
    const childFile = join(scratch, 'child-range.lock');
    writeFileSync(childFile, '');
    const entryUrl = pathToFileURL(esmEntry).href;
    holder = await startLockHolder(childScript, entryUrl, childFile, 'exclusive', { offset: 0, length: 50 });
    assert.equal(
      await esm.tryOpenLock(childFile, esm.Lock.Exclusive, { range: { offset: 10, length: 20 } }),
      undefined,
    );
    assert.equal(
      await esm.tryOpenLock(childFile, esm.Lock.Shared, { range: { offset: 25, length: 50 } }),
      undefined,
    );
    const disjoint = await esm.tryOpenLock(childFile, esm.Lock.Exclusive, {
      range: { offset: 100, length: 20 },
    });
    assert.ok(disjoint);
    await disjoint.drop();
    await assert.rejects(
      esm.openLock(childFile, esm.Lock.Shared, {
        range: { offset: 0, length: 10 },
        timeout: 120,
        pollMs: 20,
      }),
      /Timed out acquiring lock/,
    );
    const childWaiting = esm.openLock(childFile, esm.Lock.Exclusive, {
      range: { offset: 0, length: 10 },
      pollMs: 10,
      timeout: 5000,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await holder.stop();
    holder = null;
    const childAcquired = await childWaiting;
    assert.equal(childAcquired.dropped, false);
    await childAcquired.drop();

    if (cjs) {
      const cjsFile = join(scratch, 'cjs.lock');
      const cjsGuard = await cjs.openLock(cjsFile, cjs.Lock.Exclusive, { timeout: 1000 });
      assert.equal(cjsGuard.dropped, false);
      assert.equal(await cjs.tryOpenLock(cjsFile, cjs.Lock.Shared), undefined);
      await cjsGuard.drop();
      const cjsAgain = await cjs.tryOpenLock(cjsFile, cjs.Lock.Exclusive);
      assert.ok(cjsAgain);
      await cjsAgain.drop();
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        exports: publicFunctions.length + publicClasses.length,
        exclusiveLock: true,
        sharedLock: true,
        nonBlocking: true,
        timeout: true,
        polling: true,
        handleLock: true,
        guardDispose: true,
        hookCleanup: true,
        rangeLocks: true,
        rangeValidation: true,
        crossProcessRange: true,
        platformLoaderWiring: true,
      },
      assets: [],
    };
  } finally {
    if (holder) await holder.stop();
    rmSync(scratch, { recursive: true, force: true });
  }
}
