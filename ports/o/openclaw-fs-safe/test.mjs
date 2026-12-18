import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

const upstream = '@openclaw/fs-safe';
const portPackage = '@ohos-npm-ports/openclaw-fs-safe';
const slotPackage = '@ohos-npm-ports/openclaw-fs-safe-openharmony-arm64';

function tarHeader(name, size) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function createTarGz(entries) {
  const blocks = [];
  for (const { name, content } of entries) {
    const data = Buffer.from(content);
    blocks.push(tarHeader(name, data.length), data);
    const remainder = data.length % 512;
    if (remainder !== 0) blocks.push(Buffer.alloc(512 - remainder));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function entryPublicationBase(projectDir) {
  const allowed = new Set([0xef53n, 0x58465342n, 0x9123683en, 0x01021994n]);
  for (const candidate of [...new Set(['/dev/shm', projectDir, tmpdir(), '/workspace'])]) {
    try {
      if (allowed.has(statfsSync(candidate, { bigint: true }).type)) return candidate;
    } catch {
      // Try the next local filesystem candidate.
    }
  }
  throw new Error('no local filesystem supports OpenHarmony entry publication');
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

export default async function test({ projectDir, mode, version, revision, importPackage, requirePackage, resolvePackage }) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  const { FsSafeError, root, configureFsSafeNative, getFsSafeNativeStatus } = await importPackage(upstream);
  const isOpenHarmony = process.platform === 'openharmony';
  if (isOpenHarmony) configureFsSafeNative({ mode: 'require' });

  const workDir = await mkdtemp(join(tmpdir(), 'fs-safe-port-'));
  const result = {};
  try {
    const rootDir = join(workDir, 'root');
    await mkdir(rootDir);
    const fsRoot = await root(rootDir, { mkdir: true });
    await fsRoot.write('notes/a.txt', 'hello');
    assert.equal(await fsRoot.readText('notes/a.txt'), 'hello');
    await fsRoot.create('notes/exclusive.txt', 'one');
    await assert.rejects(
      () => fsRoot.create('notes/exclusive.txt', 'two'),
      (error) => error instanceof FsSafeError && error.code === 'already-exists',
    );
    await assert.rejects(
      () => fsRoot.write('../escape.txt', 'x'),
      (error) => error instanceof FsSafeError && error.code === 'outside-workspace',
    );
    assert.deepEqual(await fsRoot.list('notes'), ['a.txt', 'exclusive.txt']);
    assert.equal((await fsRoot.stat('notes/a.txt')).size, 5);

    await fsRoot.move('notes/a.txt', 'notes/moved.txt', { overwrite: true });
    assert.equal(await fsRoot.readText('notes/moved.txt'), 'hello');
    if (isOpenHarmony) {
      await fsRoot.move('notes/moved.txt', 'notes/final.txt');
      await fsRoot.write('notes/collision.txt', 'occupied');
      await assert.rejects(
        () => fsRoot.move('notes/final.txt', 'notes/collision.txt'),
        (error) => error instanceof FsSafeError && error.code === 'already-exists',
      );
    }
    await fsRoot.write('trash/deep/item.txt', 'remove-me');
    await fsRoot.remove('trash', { recursive: true });
    assert.equal(await fsRoot.exists('trash'), false);
    result.root = true;
    if (isOpenHarmony) result.moveNoClobber = true;

    const { writeJson, readJson } = await importPackage(`${upstream}/json`);
    const jsonFile = join(workDir, 'state.json');
    await writeJson(jsonFile, { value: 7 });
    assert.deepEqual(await readJson(jsonFile), { value: 7 });
    result.json = true;

    const { replaceFileAtomic } = await importPackage(`${upstream}/atomic`);
    const atomicFile = join(workDir, 'atomic.txt');
    await replaceFileAtomic({ filePath: atomicFile, content: 'atomic' });
    assert.equal(readFileSync(atomicFile, 'utf8'), 'atomic');
    result.atomic = true;

    const { extractArchive } = await importPackage(`${upstream}/archive`);
    const archivePath = join(workDir, 'fixture.tar.gz');
    writeFileSync(archivePath, createTarGz([
      { name: 'a.txt', content: 'alpha' },
      { name: 'sub/b.txt', content: 'beta' },
    ]));
    const extracted = join(workDir, 'extracted');
    await mkdir(extracted);
    await extractArchive({ archivePath, destDir: extracted });
    assert.equal(readFileSync(join(extracted, 'a.txt'), 'utf8'), 'alpha');
    assert.equal(readFileSync(join(extracted, 'sub', 'b.txt'), 'utf8'), 'beta');
    result.archive = true;

    const { watch } = await importPackage(`${upstream}/watch`);
    const watchDir = join(rootDir, 'watch');
    await mkdir(watchDir);
    const pollEvents = [];
    const pollSubscription = watch(fsRoot, {
      scopes: [{ path: 'watch', kind: 'tree' }],
      mode: 'poll',
      persistent: false,
      pollIntervalMs: 20,
      intervalMs: 20,
      fullReconcileIntervalMs: 60000,
      onInvalidate: (invalidation) => pollEvents.push(invalidation),
    });
    try {
      await pollSubscription.ready;
      writeFileSync(join(watchDir, 'a.txt'), 'a');
      await pollSubscription.reconcile();
      const sawPoll = await waitFor(() => pollEvents.some((event) => event.changes?.some((change) => change.path.endsWith('a.txt'))));
      assert.ok(sawPoll, 'polling watch did not report the new file');
      assert.equal(pollSubscription.health().mode, 'poll');
    } finally {
      await pollSubscription.close();
    }
    result.watchPoll = true;

    const { withTempWorkspace } = await importPackage(`${upstream}/temp`);
    const tempRoot = join(workDir, 'temp-root');
    await mkdir(tempRoot, { mode: 0o700 });
    const tempValue = await withTempWorkspace({ rootDir: tempRoot, prefix: 'job-' }, async (workspace) => {
      await workspace.writeText('a.txt', 'temp');
      return (await workspace.read('a.txt')).toString('utf8');
    });
    assert.equal(tempValue, 'temp');
    assert.deepEqual(await readdirNames(tempRoot), []);
    result.tempWorkspace = true;

    const { withFileLock } = await importPackage(`${upstream}/file-lock`);
    const locked = await withFileLock(join(workDir, 'resource.lock'), {
      payload: () => ({ owner: 'port-test' }),
    }, async () => 'locked');
    assert.equal(locked, 'locked');
    result.fileLock = true;

    if (isOpenHarmony) {
      const status = await getFsSafeNativeStatus({ probe: true });
      assert.equal(status.mode, 'require');
      assert.equal(status.loaded, true);
      assert.equal(status.reason, 'loaded');
      assert.equal(status.target, 'openharmony-arm64');
      assert.equal(status.packageName, slotPackage);
      assert.equal(status.packageVersion, expectedVersion);
      result.nativeLoaded = true;

      const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
      const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotManifest.name, slotPackage);
      assert.equal(slotManifest.version, expectedVersion);
      assert.ok(statSync(join(dirname(slotManifestPath), 'fs-safe-native.openharmony-arm64.node')).size > 0);
      result.nativeSlot = true;

      const { createPipe } = await importPackage(`${upstream}/pipe`);
      const pipe = createPipe();
      try {
        writeSync(pipe.writer.fd, Buffer.from('pipe-data'));
        pipe.writer.close();
        const buffer = Buffer.alloc(9);
        const count = readSync(pipe.reader.fd, buffer);
        assert.equal(buffer.toString('utf8', 0, count), 'pipe-data');
        assert.equal(pipe.atomicCloseOnExec, true);
      } finally {
        pipe.reader.close();
      }
      result.pipe = true;

      const { tryAcquireWriteLease } = await importPackage(`${upstream}/file-lock`);
      const leasePath = join(workDir, 'lease.txt');
      const leaseFd = openSync(leasePath, 'w+');
      try {
        const lease = tryAcquireWriteLease(leaseFd);
        assert.ok(lease, 'write lease was unexpectedly denied');
        assert.equal(lease.isHeld(), true);
        lease.release();
        assert.equal(lease.isHeld(), false);
      } finally {
        closeSync(leaseFd);
      }
      result.writeLease = true;

      const { stageFileInDirectory, retainSymlinkInDirectory, retainEntryForPublication } =
        await importPackage(`${upstream}/advanced`);
      const stageDir = join(workDir, 'stage-dir');
      await mkdir(stageDir);
      const stageParentStat = await stat(stageDir, { bigint: true });
      const stagedFile = await stageFileInDirectory({ directory: stageDir, content: 'staged-content' });
      const published = await stagedFile.publish('published.txt', { overwrite: false });
      assert.equal(published.status, 'published');
      assert.equal(await readFile(join(stageDir, 'published.txt'), 'utf8'), 'staged-content');
      await stagedFile.cleanup();
      result.stagedFile = true;

      const symlinkPath = join(stageDir, 'staged-link');
      symlinkSync('published.txt', symlinkPath);
      const symlinkStat = await lstat(symlinkPath, { bigint: true });
      const retainedSymlink = await retainSymlinkInDirectory({
        directory: {
          path: stageDir,
          realPath: await realpath(stageDir),
          identity: { dev: stageParentStat.dev, ino: stageParentStat.ino },
        },
        basename: 'staged-link',
        expected: {
          dev: symlinkStat.dev,
          ino: symlinkStat.ino,
          ctimeNs: symlinkStat.ctimeNs,
          uid: Number(symlinkStat.uid),
          gid: Number(symlinkStat.gid),
          target: 'published.txt',
        },
        assertBeforeMutation() {},
      });
      await retainedSymlink.cleanup();
      assert.equal(existsSync(symlinkPath), false);
      assert.equal(existsSync(join(stageDir, 'published.txt')), true);
      result.stagedSymlink = true;

      const publicationBase = entryPublicationBase(projectDir);
      const publicationDir = mkdtempSync(join(publicationBase, 'fs-safe-publication-'));
      try {
        const sourceDir = join(publicationDir, 'source');
        const destinationDir = join(publicationDir, 'destination');
        mkdirSync(sourceDir);
        mkdirSync(destinationDir);
        writeFileSync(join(sourceDir, 'entry.txt'), 'published-entry');
        const sourceParentStat = await stat(sourceDir, { bigint: true });
        const sourceStat = await stat(join(sourceDir, 'entry.txt'), { bigint: true });
        const destinationParentStat = await stat(destinationDir, { bigint: true });
        const entryPublication = retainEntryForPublication({
          source: {
            parent: { path: sourceDir, identity: { dev: sourceParentStat.dev, ino: sourceParentStat.ino } },
            basename: 'entry.txt',
            expected: { dev: sourceStat.dev, ino: sourceStat.ino, kind: 'file' },
          },
          destination: {
            parent: { path: destinationDir, identity: { dev: destinationParentStat.dev, ino: destinationParentStat.ino } },
            basename: 'moved.txt',
          },
          assertBeforeMutation() {},
        });
        const publicationResult = entryPublication.publish();
        assert.equal(publicationResult.transition, 'committed');
        assert.equal(publicationResult.verification, 'verified');
        assert.equal(publicationResult.resources, 'closed');
        assert.equal(readFileSync(join(destinationDir, 'moved.txt'), 'utf8'), 'published-entry');
        assert.equal(existsSync(join(sourceDir, 'entry.txt')), false);
        entryPublication.dispose();
      } finally {
        rmSync(publicationDir, { recursive: true, force: true });
      }
      result.entryPublication = true;

      const boundedRoot = join(workDir, 'bounded-root');
      await mkdir(boundedRoot, { mode: 0o700 });
      const boundedValue = await withTempWorkspace({
        rootDir: boundedRoot,
        prefix: 'bounded-',
        cleanupSafety: 'require-bounded',
      }, async (workspace) => {
        await workspace.writeText('bounded.txt', 'bounded');
        return (await workspace.read('bounded.txt')).toString('utf8');
      });
      assert.equal(boundedValue, 'bounded');
      assert.deepEqual(await readdirNames(boundedRoot), []);
      result.boundedCleanup = true;

      const eventsDir = join(rootDir, 'watch-events');
      await mkdir(eventsDir);
      const eventInvalidations = [];
      const eventSubscription = watch(fsRoot, {
        scopes: [{ path: 'watch-events', kind: 'tree' }],
        mode: 'events',
        persistent: false,
        pollIntervalMs: 20,
        intervalMs: 20,
        fullReconcileIntervalMs: 60000,
        onInvalidate: (invalidation) => eventInvalidations.push(invalidation),
      });
      try {
        await eventSubscription.ready;
        assert.equal(eventSubscription.health().mode, 'events');
        writeFileSync(join(eventsDir, 'event.txt'), 'event');
        const sawEvent = await waitFor(() => eventInvalidations.length > 0, 5000);
        assert.ok(sawEvent, 'native event watch did not report the new file');
      } finally {
        await eventSubscription.close();
      }
      result.watchEvents = true;
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }

  return { result, assets: [] };
}

async function readdirNames(directory) {
  const { readdir } = await import('node:fs/promises');
  return await readdir(directory);
}
