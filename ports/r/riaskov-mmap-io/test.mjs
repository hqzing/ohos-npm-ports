// @test-platforms: openharmony
// @test-platform-reason: This port bundles only the source-built OpenHarmony arm64 native addon; upstream 1.6.0 distributes desktop bindings through node-pre-gyp release URLs keyed to the upstream version, while the override package uses a normalized version and removes install-time downloads, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';

const upstream = '@riaskov/mmap-io';
const portPackage = '@ohos-npm-ports/riaskov-mmap-io';

export default async function test({ requirePackage, resolvePackage, mode, version, revision, projectDir }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'mmap-io.js');
    assert.equal(pkg.types, 'mmap-io.d.ts');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.binary, undefined, 'node-pre-gyp metadata must be removed');
    assert.equal(pkg.packageManager, undefined, 'packageManager must not expose an unsupported pnpm release');
    assert.equal(pkg.scripts, undefined, 'installation must not run build or download scripts');
    for (const dependency of ['@mapbox/node-pre-gyp', 'nan', 'node-gyp']) {
      assert.equal(pkg.dependencies?.[dependency], undefined, `unexpected runtime dependency: ${dependency}`);
    }
    assert.ok(Array.isArray(pkg.files), 'package files must be an array');
    for (const entry of [
      'LICENSE',
      'README.md',
      'dist',
      'mmap-io.d.ts',
      'mmap-io.js',
      'prebuilds/openharmony-arm64/mmap_io.node',
    ]) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    assert.ok(!pkg.files.includes('src'), 'source files must not be published');
    for (const omitted of ['binding.gyp', 'src', 'build', 'node_modules']) {
      assert.equal(existsSync(join(packageRoot, omitted)), false, `installed package must not contain ${omitted}`);
    }
    const prebuildPath = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'mmap_io.node');
    assert.ok(existsSync(prebuildPath), `missing OpenHarmony arm64 native binding: ${prebuildPath}`);
    const prebuildStat = lstatSync(prebuildPath);
    assert.ok(prebuildStat.isFile() && !prebuildStat.isSymbolicLink(), 'native binding must be a regular file');
    assert.ok(prebuildStat.size > 0, 'native binding must not be empty');
    assert.equal(prebuildStat.mode & 0o111, 0, 'native binding must not be executable');
    const header = readFileSync(prebuildPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be an ELF file');
    assert.equal(header[4], 2, 'binding must be ELF64');
    assert.equal(header[5], 1, 'binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  }

  const mmap = requirePackage(upstream);
  const legacy = requirePackage(`${upstream}/dist/index.js`);

  assert.equal(mmap.PROT_NONE, 0);
  assert.equal(mmap.PROT_READ, 1);
  assert.equal(mmap.PROT_WRITE, 2);
  assert.equal(mmap.PROT_EXEC, 4);
  assert.equal(mmap.MAP_SHARED, 1);
  assert.equal(mmap.MAP_PRIVATE, 2);
  assert.equal(mmap.MADV_NORMAL, 0);
  assert.equal(mmap.MADV_RANDOM, 1);
  assert.equal(mmap.MADV_SEQUENTIAL, 2);
  assert.equal(mmap.MADV_WILLNEED, 3);
  assert.equal(mmap.MADV_DONTNEED, 4);
  assert.ok(Number.isInteger(mmap.MAP_NONBLOCK) && mmap.MAP_NONBLOCK >= 0);
  assert.ok(Number.isInteger(mmap.MAP_POPULATE) && mmap.MAP_POPULATE >= 0);
  assert.ok(Number.isInteger(mmap.PAGESIZE) && mmap.PAGESIZE > 0);
  assert.equal(mmap.ALLOCATIONGRANULARITY, mmap.PAGESIZE);
  for (const name of ['map', 'unmap', 'advise', 'incore']) {
    assert.equal(typeof mmap[name], 'function', `missing native export ${name}`);
    assert.match(Function.prototype.toString.call(mmap[name]), /\[native code\]/,
      `${name} must come from the native addon`);
  }
  assert.equal(typeof mmap.sync, 'function');
  assert.equal('sync_lib_private__' in mmap, false, 'private sync helper must stay hidden');
  assert.equal(typeof legacy.mapReadFile, 'function');
  assert.equal(typeof legacy.mapWriteFile, 'function');
  assert.equal(typeof legacy.unmapFile, 'function');

  if (process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/prebuilds/openharmony-arm64/mmap_io.node')),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const temporary = mkdtempSync(join(projectDir, '.mmap-io-test-'));
  try {
    const pageSize = mmap.PAGESIZE;
    const file = join(temporary, 'mapped-file.bin');
    const initial = Buffer.alloc(pageSize * 3, 0x5a);
    initial.write('OpenHarmony mmap functional test', 0);
    writeFileSync(file, initial);

    const readOnly = legacy.mapReadFile(file);
    assert.ok(readOnly instanceof SharedArrayBuffer, 'mapReadFile must return a SharedArrayBuffer');
    assert.ok(Buffer.from(readOnly).equals(initial), 'mapReadFile content mismatch');
    assert.equal(mmap.unmap(readOnly), true);
    assert.equal(mmap.unmap(readOnly), false);

    const fd = openSync(file, 'r+');
    try {
      const mapped = mmap.map(
        pageSize,
        mmap.PROT_READ | mmap.PROT_WRITE,
        mmap.MAP_SHARED | mmap.MAP_NONBLOCK,
        fd,
        pageSize,
        mmap.MADV_SEQUENTIAL,
      );
      assert.ok(mapped instanceof SharedArrayBuffer, 'map must return a SharedArrayBuffer');
      const view = Buffer.from(mapped);
      assert.equal(view[0], 0x5a);
      view.writeUInt32LE(0xdeadbeef, 0);

      mmap.advise(mapped, mmap.MADV_WILLNEED);
      mmap.advise(view, 0, pageSize, mmap.MADV_NORMAL);
      mmap.sync(mapped);
      mmap.sync(mapped, true);
      mmap.sync(view, 0, pageSize, true, false);

      const core = mmap.incore(mapped);
      assert.ok(Array.isArray(core) && core.length === 2, 'incore must return a two-element array');
      assert.ok(Number.isInteger(core[0]) && core[0] >= 0, 'unmapped page count must be a non-negative integer');
      assert.ok(Number.isInteger(core[1]) && core[1] >= 0, 'mapped page count must be a non-negative integer');
      assert.ok(core[0] + core[1] >= 1, 'incore must report at least one page');
      assert.ok(core[1] >= 1, 'touched mapping must report a resident page');

      assert.equal(mmap.unmap(view), true, 'unmap through a view must release the mapping');
      assert.equal(mmap.unmap(mapped), false, 'second unmap must report the mapping is already gone');
    } finally {
      closeSync(fd);
    }
    assert.equal(readFileSync(file).readUInt32LE(pageSize), 0xdeadbeef, 'sync must persist mapped writes');

    const writable = legacy.mapWriteFile(file);
    const updated = Buffer.from('updated through mapWriteFile');
    updated.copy(Buffer.from(writable), 0);
    mmap.sync(writable, true);
    legacy.unmapFile(writable);
    assert.ok(readFileSync(file).subarray(0, updated.length).equals(updated), 'mapWriteFile writes must reach disk');

    const reread = legacy.mapReadFile(file);
    assert.ok(Buffer.from(reread).subarray(0, updated.length).equals(updated));
    assert.equal(mmap.unmap(reread), true);

    const workerFd = openSync(file, 'r+');
    try {
      const shared = mmap.map(pageSize, mmap.PROT_READ | mmap.PROT_WRITE, mmap.MAP_SHARED, workerFd);
      assert.ok(shared instanceof SharedArrayBuffer);
      await new Promise((resolve, reject) => {
        const worker = new Worker(`
          const { parentPort, workerData } = require('node:worker_threads');
          Buffer.from(workerData).writeUInt32LE(0x1234abcd, 16);
          parentPort.postMessage('done');
        `, { eval: true, workerData: shared });
        worker.once('message', resolve);
        worker.once('error', reject);
      });
      assert.equal(Buffer.from(shared).readUInt32LE(16), 0x1234abcd, 'worker must see the shared mapping');
      mmap.sync(shared, true);
      assert.equal(mmap.unmap(shared), true);
    } finally {
      closeSync(workerFd);
    }
    assert.equal(readFileSync(file).readUInt32LE(16), 0x1234abcd, 'worker writes must sync to disk');

    assert.throws(() => mmap.map(pageSize, mmap.PROT_READ, mmap.MAP_PRIVATE), /takes 4, 5, 6 or 7 arguments/);
    assert.throws(() => mmap.map(-1, mmap.PROT_READ, mmap.MAP_PRIVATE, 0), /must not be negative/);
    assert.throws(() => mmap.map(pageSize, mmap.PROT_READ, mmap.MAP_PRIVATE, 0, -1), /offset.*must not be negative/);
    assert.throws(() => mmap.map(pageSize, 'read', mmap.MAP_PRIVATE, 0), /protection_flags/);
    assert.throws(() => mmap.map(pageSize, mmap.PROT_READ, mmap.MAP_PRIVATE, 'bad'), /fd/);
    assert.throws(() => mmap.unmap({}), /buffer/);
    assert.throws(() => mmap.unmap(), /takes 1 argument/);
    assert.throws(() => mmap.advise(42, mmap.MADV_NORMAL), /buffer/);
    assert.throws(() => mmap.incore('not-a-buffer'), /buffer/);
    assert.throws(() => mmap.sync('not-a-buffer'), /buffer/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        binding: 'prebuilds/openharmony-arm64/mmap_io.node',
        constants: true,
        mapReadFile: true,
        mapWriteFile: true,
        offsetMapping: true,
        sync: true,
        advise: true,
        incore: true,
        unmap: true,
        sharedWorker: true,
        errors: true,
      },
      assets: [],
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
