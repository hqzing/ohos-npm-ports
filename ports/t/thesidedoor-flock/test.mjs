// @test-platforms: openharmony
// @test-platform-reason: The port publishes a source-built OpenHarmony arm64 native addon; desktop consumers continue using the upstream package.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
import { dirname, join } from 'node:path';

const upstream = 'thesidedoor-flock';
const portPackage = '@ohos-npm-ports/thesidedoor-flock';
const nativeBinary = 'build/Release/fs_ext.node';

function assertContention(error) {
  assert.ok(error instanceof Error, 'expected a lock contention error');
  assert.ok(['EAGAIN', 'EWOULDBLOCK'].includes(error.code), `unexpected contention code: ${error.code}`);
  return true;
}

export default function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.cjs');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'install and development scripts must not be published');
    assert.equal(pkg.dependencies?.nan, undefined, 'build-only nan dependency must not be published');
    assert.deepEqual(pkg.files, ['index.cjs', 'index.d.ts', 'LICENSE', 'README.md', nativeBinary]);
    for (const removed of ['binding.gyp', 'fs-ext.cc', 'node_modules']) {
      assert.equal(existsSync(join(packageDir, removed)), false, `${removed} must not be published`);
    }

    const binaryPath = join(packageDir, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    const header = Buffer.alloc(20);
    const fd = openSync(binaryPath, 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'addon must be ELF');
    assert.equal(header[4], 2, 'addon must be 64-bit ELF');
    assert.equal(header[5], 1, 'addon must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
  }

  const addon = requirePackage(upstream);
  assert.equal(typeof addon.flock, 'function');
  assert.match(Function.prototype.toString.call(addon.flock), /\[native code\]/);
  for (const name of ['LOCK_SH', 'LOCK_EX', 'LOCK_NB', 'LOCK_UN']) {
    assert.equal(typeof addon.constants[name], 'number', `missing constant: ${name}`);
  }
  assert.equal(typeof addon.constants.LOCK_SH, 'number');
  assert.equal(typeof addon.constants.LOCK_EX, 'number');
  assert.equal(typeof addon.constants.LOCK_NB, 'number');

  if (mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    const binaryPath = join(packageDir, nativeBinary).replaceAll('\\', '/');
    assert.ok(loaded.includes(binaryPath), `OpenHarmony addon was not loaded: ${loaded.join(', ')}`);
  }

  const { LOCK_EX, LOCK_NB, LOCK_SH, LOCK_UN } = addon.constants;
  assert.throws(() => addon.flock(), /Bad argument/);
  assert.throws(() => addon.flock('0', LOCK_EX), /Bad argument/);
  assert.throws(() => addon.flock(0), /Bad argument/);
  assert.throws(
    () => addon.flock(-1, LOCK_EX | LOCK_NB),
    (error) => error instanceof Error && typeof error.code === 'string',
  );

  const tempDir = mkdtempSync(join(projectDir, 'thesidedoor-flock-test-'));
  try {
    const file = join(tempDir, 'lock-target');
    writeFileSync(file, 'OpenHarmony');
    const first = openSync(file, 'r+');
    const second = openSync(file, 'r+');
    try {
      // Exclusive non-blocking locks conflict across open file descriptions,
      // and unlocking releases the conflict.
      addon.flock(first, LOCK_EX | LOCK_NB);
      assert.throws(() => addon.flock(second, LOCK_EX | LOCK_NB), assertContention);
      addon.flock(first, LOCK_UN);
      addon.flock(second, LOCK_EX | LOCK_NB);
      addon.flock(second, LOCK_UN);

      // Shared locks coexist, while an exclusive lock conflicts with them.
      addon.flock(first, LOCK_SH | LOCK_NB);
      addon.flock(second, LOCK_SH | LOCK_NB);
      assert.throws(() => addon.flock(second, LOCK_EX | LOCK_NB), assertContention);
      addon.flock(first, LOCK_UN);
      addon.flock(second, LOCK_UN);

      // A blocking exclusive lock succeeds on an uncontended descriptor.
      addon.flock(first, LOCK_EX);
      addon.flock(first, LOCK_UN);
    } finally {
      closeSync(second);
      closeSync(first);
    }

    // Closing the lock holder releases the lock for another descriptor.
    const holder = openSync(file, 'r+');
    addon.flock(holder, LOCK_EX | LOCK_NB);
    closeSync(holder);
    const waiter = openSync(file, 'r+');
    try {
      addon.flock(waiter, LOCK_EX | LOCK_NB);
      addon.flock(waiter, LOCK_UN);
    } finally {
      closeSync(waiter);
    }

    // A separate process must observe the same kernel lock and release it.
    const probe = (expectContention) => {
      const source = `
        const fs = require('node:fs');
        const addon = require(process.argv[1]);
        const fd = fs.openSync(process.argv[2], 'r+');
        try {
          try {
            addon.flock(fd, addon.constants.LOCK_EX | addon.constants.LOCK_NB);
            process.exit(process.argv[3] === '1' ? 2 : 0);
          } catch (error) {
            const contended = ['EAGAIN', 'EWOULDBLOCK'].includes(error.code);
            process.exit(process.argv[3] === '1' && contended ? 0 : 3);
          }
        } finally {
          fs.closeSync(fd);
        }
      `;
      const result = spawnSync(
        process.execPath,
        ['-e', source, resolvePackage(upstream), file, expectContention ? '1' : '0'],
        { encoding: 'utf8' },
      );
      assert.equal(result.error, undefined);
      assert.equal(result.status, 0, `child probe failed (${result.status}): ${result.stderr}`);
    };

    const parent = openSync(file, 'r+');
    try {
      addon.flock(parent, LOCK_EX | LOCK_NB);
      probe(true);
      addon.flock(parent, LOCK_UN);
      probe(false);
    } finally {
      closeSync(parent);
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        constants: true,
        exclusiveLock: true,
        sharedLock: true,
        unlock: true,
        closeRelease: true,
        crossProcess: true,
        invalidArguments: true,
      },
      assets: [],
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
