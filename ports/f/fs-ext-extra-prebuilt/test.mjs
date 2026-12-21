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
import { join } from 'node:path';

const upstream = 'fs-ext-extra-prebuilt';
const portPackage = '@ohos-npm-ports/fs-ext-extra-prebuilt';

const seekAsync = (seek, fd, position, whence) => new Promise((resolve, reject) => {
  seek(fd, position, whence, (error, newPosition) => (error ? reject(error) : resolve(newPosition)));
});

const flockAsync = (flock, fd, flags) => new Promise((resolve, reject) => {
  flock(fd, flags, (error) => (error ? reject(error) : resolve()));
});

const fcntlAsync = (fcntl, fd, command, arg, start, len) => new Promise((resolve, reject) => {
  fcntl(fd, command, arg, start, len, (error, result) => (error ? reject(error) : resolve(result)));
});

const statVFSAsync = (statVFS, path) => new Promise((resolve, reject) => {
  statVFS(path, (error, stats) => (error ? reject(error) : resolve(stats)));
});

const lockFileExAsync = (lockFileEx, fd, flags, lengthLow) => new Promise((resolve, reject) => {
  lockFileEx(fd, flags, 0, 0, lengthLow, 0, (error) => (error ? reject(error) : resolve()));
});

const unlockFileExAsync = (unlockFileEx, fd, lengthLow) => new Promise((resolve, reject) => {
  unlockFileEx(fd, 0, 0, lengthLow, 0, (error) => (error ? reject(error) : resolve()));
});

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const fsExt = requirePackage(upstream);
  const loader = requirePackage(`${upstream}/load-prebuilt`);
  assert.equal(typeof fsExt.flock, 'function');
  assert.equal(typeof fsExt.flockSync, 'function');
  assert.equal(typeof fsExt.fcntl, 'function');
  assert.equal(typeof fsExt.fcntlSync, 'function');
  assert.equal(typeof fsExt.seek, 'function');
  assert.equal(typeof fsExt.seekSync, 'function');
  assert.equal(typeof fsExt.statVFS, 'function');
  assert.equal(typeof fsExt.useNativeModule, 'function');
  assert.equal(fsExt.getNativeModuleSource(), 'prebuilt',
    'the prebuilt native addon must be loaded instead of a fallback');

  const prebuilt = loader.getPrebuiltPath();
  assert.ok(prebuilt, 'no prebuilt binary resolved');
  assert.ok(existsSync(prebuilt.path), `prebuilt binary is missing: ${prebuilt.path}`);
  assert.ok(prebuilt.path.startsWith(loader.BINARIES_DIR), 'prebuilt binary is outside binaries/');
  const binding = loader.loadPrebuilt();
  assert.ok(binding && typeof binding.flock === 'function');
  assert.match(Function.prototype.toString.call(binding.flock), /\[native code\]/);
  const sharedObjects = process.report
    ? process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'))
    : [];
  assert.ok(
    sharedObjects.some((file) => file.endsWith(`/binaries/${prebuilt.name}`)),
    `prebuilt native addon was not loaded: ${sharedObjects.join(', ')}`,
  );

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const expectedName = `fs-ext-openharmony-arm64-node-abi${process.versions.modules}.node`;
    assert.equal(prebuilt.name, expectedName);
    assert.equal(prebuilt.path, join(loader.BINARIES_DIR, expectedName));
    const stat = lstatSync(prebuilt.path);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuilt.path).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
  }

  const { constants } = fsExt;
  assert.equal(constants.SEEK_SET, 0);
  assert.equal(constants.SEEK_CUR, 1);
  assert.equal(constants.SEEK_END, 2);
  for (const name of ['LOCK_SH', 'LOCK_EX', 'LOCK_NB', 'LOCK_UN']) {
    assert.equal(typeof constants[name], 'number', `missing constant: ${name}`);
  }
  if (process.platform !== 'win32') {
    for (const name of ['F_GETFD', 'F_SETFD', 'F_GETLK', 'F_SETLK', 'F_SETLKW', 'F_RDLCK', 'F_WRLCK', 'F_UNLCK', 'FD_CLOEXEC']) {
      assert.equal(typeof constants[name], 'number', `missing constant: ${name}`);
    }
  }
  assert.throws(() => fsExt.flockSync(0, 'unknown-flag'), /Unknown flock flag/);
  assert.throws(() => fsExt.fcntl(0, 'unknown-command'), /Unknown fcntl flag/);

  const tempDir = mkdtempSync(join(projectDir, 'fs-ext-test-'));
  const filePath = join(tempDir, 'data.bin');
  writeFileSync(filePath, '0123456789abcdef');
  const fd = openSync(filePath, 'r+');
  const secondFd = openSync(filePath, 'r+');
  try {
    // seek() and seekSync() reposition the descriptor used by regular reads.
    assert.equal(fsExt.seekSync(fd, 0, constants.SEEK_SET), 0);
    assert.equal(fsExt.seekSync(fd, 4, constants.SEEK_SET), 4);
    let chunk = Buffer.alloc(6);
    assert.equal(readSync(fd, chunk, 0, chunk.length, null), 6);
    assert.equal(chunk.toString(), '456789');
    assert.equal(fsExt.seekSync(fd, -4, constants.SEEK_END), 12);
    chunk = Buffer.alloc(2);
    assert.equal(readSync(fd, chunk, 0, chunk.length, null), 2);
    assert.equal(chunk.toString(), 'cd');
    assert.equal(await seekAsync(fsExt.seek, fd, 2, constants.SEEK_SET), 2);
    chunk = Buffer.alloc(2);
    assert.equal(readSync(fd, chunk, 0, chunk.length, null), 2);
    assert.equal(chunk.toString(), '23');
    assert.equal(await seekAsync(fsExt.seek, fd, -2, constants.SEEK_CUR), 2);
    assert.equal(fsExt.seekSync(fd, -1, constants.SEEK_CUR), 1);
    assert.throws(() => fsExt.seekSync(-1, 0, constants.SEEK_SET),
      (error) => error instanceof Error && typeof error.code === 'string');

    // Exclusive non-blocking flock on one descriptor conflicts with another
    // open file description until the first lock is released.
    assert.doesNotThrow(() => fsExt.flockSync(fd, 'exnb'));
    assert.throws(() => fsExt.flockSync(secondFd, 'exnb'),
      (error) => error instanceof Error && typeof error.code === 'string');
    fsExt.flockSync(fd, 'un');
    assert.doesNotThrow(() => fsExt.flockSync(secondFd, 'shnb'));
    fsExt.flockSync(secondFd, 'un');
    await flockAsync(fsExt.flock, fd, 'exnb');
    await new Promise((resolve, reject) => {
      fsExt.flock(secondFd, 'exnb', (error) => {
        if (!error) {
          reject(new Error('expected flock contention error'));
        } else if (typeof error.code !== 'string') {
          reject(new Error('flock contention error is missing a code'));
        } else {
          resolve();
        }
      });
    });
    await flockAsync(fsExt.flock, fd, 'un');
    await flockAsync(fsExt.flock, secondFd, 'un');

    if (process.platform !== 'win32') {
      // fcntl descriptor flags and byte-range locks.
      const originalFlags = fsExt.fcntlSync(fd, 'getfd');
      assert.equal(typeof originalFlags, 'number');
      assert.equal(fsExt.fcntlSync(fd, 'setfd', originalFlags | constants.FD_CLOEXEC), 0);
      assert.equal(fsExt.fcntlSync(fd, 'getfd') & constants.FD_CLOEXEC, constants.FD_CLOEXEC);
      assert.equal(fsExt.fcntlSync(fd, 'setfd', originalFlags), 0);
      assert.equal(fsExt.fcntlSync(fd, 'getfd'), originalFlags);
      assert.equal(fsExt.fcntlSync(fd, 'setlk', constants.F_WRLCK, 0, 4), 0);
      assert.equal(fsExt.fcntlSync(fd, 'getlk', constants.F_WRLCK, 0, 4), 0);
      assert.equal(fsExt.fcntlSync(fd, 'setlk', constants.F_UNLCK, 0, 4), 0);
      assert.equal(await fcntlAsync(fsExt.fcntl, fd, 'setlk', constants.F_RDLCK, 0, 4), 0);
      assert.equal(await fcntlAsync(fsExt.fcntl, fd, 'setlk', constants.F_UNLCK, 0, 4), 0);
    }

    // statVFS reports filesystem statistics on POSIX platforms.
    const stats = await statVFSAsync(fsExt.statVFS, filePath);
    if (process.platform === 'win32') {
      assert.equal(stats, undefined);
    } else {
      assert.equal(typeof stats, 'object');
      for (const name of ['f_namemax', 'f_bsize', 'f_frsize', 'f_blocks', 'f_bavail', 'f_bfree', 'f_files', 'f_favail', 'f_ffree']) {
        assert.equal(typeof stats[name], 'number', `statVFS field is not numeric: ${name}`);
      }
      assert.ok(stats.f_bsize > 0);
      assert.ok(stats.f_namemax > 0);
    }
    if (process.platform !== 'win32') {
      assert.throws(
        () => fsExt.statVFS(join(tempDir, 'missing-file')),
        (error) => error instanceof Error && error.code === 'ENOENT',
      );
    }

    // Windows-specific LockFileEx APIs are available only on win32.
    if (process.platform === 'win32') {
      const exclusive = constants.LOCKFILE_EXCLUSIVE_LOCK | constants.LOCKFILE_FAIL_IMMEDIATELY;
      assert.equal(typeof constants.LOCKFILE_EXCLUSIVE_LOCK, 'number');
      assert.equal(typeof constants.LOCKFILE_FAIL_IMMEDIATELY, 'number');
      assert.doesNotThrow(() => fsExt.lockFileExSync(fd, exclusive, 0, 0, 8, 0));
      assert.doesNotThrow(() => fsExt.unlockFileExSync(fd, 0, 0, 8, 0));
      await lockFileExAsync(fsExt.lockFileEx, fd, exclusive, 8);
      await unlockFileExAsync(fsExt.unlockFileEx, fd, 8);
    } else {
      assert.throws(() => fsExt.lockFileExSync(fd, 0, 0, 0, 8, 0), /only available on Windows/);
      assert.throws(() => fsExt.unlockFileExSync(fd, 0, 0, 8, 0), /only available on Windows/);
      assert.throws(() => fsExt.lockFileEx(fd, 0, 0, 0, 8, 0, () => {}), /only available on Windows/);
      assert.throws(() => fsExt.unlockFileEx(fd, 0, 0, 8, 0, () => {}), /only available on Windows/);
    }
  } finally {
    closeSync(secondFd);
    closeSync(fd);
    rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    result: {
      native: true,
      prebuilt: prebuilt.name,
      seek: true,
      flock: true,
      fcntl: process.platform !== 'win32',
      statVFS: true,
      windowsLockFileEx: process.platform === 'win32',
    },
    assets: [],
  };
}
