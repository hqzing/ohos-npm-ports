// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes native bindings only for macOS; this port ships the source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony while desktop installs keep upstream platform packages.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'rclonefile';
const portPackage = '@ohos-npm-ports/rclonefile';
const nativeBinary = 'rclonefile.openharmony-arm64.node';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.packageManager, undefined, 'published manifest must not require Yarn');
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), false, 'prepublishOnly must be removed');
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'missing OpenHarmony arm64 native binding');
    assert.ok(statSync(binaryPath).size > 0, 'OpenHarmony native binding is empty');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const { cloneFile, cloneFileSync } = requirePackage(upstream);
  assert.equal(typeof cloneFile, 'function');
  assert.equal(typeof cloneFileSync, 'function');
  assert.match(
    Function.prototype.toString.call(cloneFileSync),
    /\[native code\]/,
    'the native OpenHarmony binding must be loaded',
  );
  if (mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `the OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'rclonefile-port-'));
  try {
    const content = Buffer.concat([Buffer.from('OpenHarmony rclonefile test\n'), Buffer.alloc(8192, 0x33)]);
    const source = join(workDir, 'source.bin');
    writeFileSync(source, content, { mode: 0o640 });
    const oldTime = new Date(Date.now() - 5000);
    utimesSync(source, oldTime, oldTime);
    const sourceMode = statSync(source).mode & 0o777;
    const sourceStat = statSync(source);

    const syncDest = join(workDir, 'sync.bin');
    assert.equal(cloneFileSync(source, syncDest), 0);
    assert.ok(readFileSync(syncDest).equals(content), 'sync clone content mismatch');
    assert.equal(statSync(syncDest).mode & 0o777, sourceMode, 'sync clone must preserve file mode');
    assert.ok(
      Math.abs(statSync(syncDest).mtimeMs - sourceStat.mtimeMs) < 2000,
      'sync clone must preserve modification time',
    );
    writeFileSync(syncDest, 'modified sync clone');
    assert.ok(readFileSync(source).equals(content), 'modifying the sync clone changed the source');

    const asyncDest = join(workDir, 'async.bin');
    assert.equal(await cloneFile(source, asyncDest), 0);
    assert.ok(readFileSync(asyncDest).equals(content), 'async clone content mismatch');
    writeFileSync(asyncDest, 'modified async clone');
    assert.ok(readFileSync(source).equals(content), 'modifying the async clone changed the source');

    const symlinkSource = join(workDir, 'link.bin');
    symlinkSync('source.bin', symlinkSource);
    const followedDest = join(workDir, 'followed.bin');
    assert.equal(cloneFileSync(symlinkSource, followedDest), 0);
    assert.equal(lstatSync(followedDest).isFile(), true, 'default clone must follow symlinks');
    assert.equal(lstatSync(followedDest).isSymbolicLink(), false);
    assert.ok(readFileSync(followedDest).equals(content), 'followed symlink clone content mismatch');

    const clonedLink = join(workDir, 'cloned-link.bin');
    assert.equal(cloneFileSync(symlinkSource, clonedLink, { noFollow: true }), 0);
    assert.equal(lstatSync(clonedLink).isSymbolicLink(), true, 'noFollow must clone the symlink itself');
    assert.equal(readlinkSync(clonedLink), 'source.bin');

    const optionsDest = join(workDir, 'options.bin');
    assert.equal(
      cloneFileSync(source, optionsDest, { noFollow: false, noOwnerCopy: true, cloneAcl: true }),
      0,
    );
    assert.ok(readFileSync(optionsDest).equals(content), 'options clone content mismatch');
    const optionsAsyncDest = join(workDir, 'options-async.bin');
    assert.equal(await cloneFile(source, optionsAsyncDest, { noOwnerCopy: true, cloneAcl: true }), 0);
    assert.ok(readFileSync(optionsAsyncDest).equals(content), 'async options clone content mismatch');

    const missingSource = join(workDir, 'missing.bin');
    const missingDest = join(workDir, 'missing-copy.bin');
    assert.throws(() => cloneFileSync(missingSource, missingDest), /No such file or directory/);
    await assert.rejects(() => cloneFile(missingSource, missingDest), /No such file or directory/);
    assert.equal(existsSync(missingDest), false, 'failed clone must not leave a destination file');

    const existingDest = join(workDir, 'existing.bin');
    writeFileSync(existingDest, 'keep me');
    assert.throws(() => cloneFileSync(source, existingDest), /File exists/);
    await assert.rejects(() => cloneFile(source, existingDest), /File exists/);
    assert.equal(readFileSync(existingDest, 'utf8'), 'keep me', 'existing destination must remain unchanged');

    assert.throws(() => cloneFileSync(source, source), /File exists/);
    await assert.rejects(() => cloneFile(source, source), /File exists/);
    assert.ok(readFileSync(source).equals(content), 'same-path failure must not damage the source');

    const missingParentDest = join(workDir, 'missing-dir', 'copy.bin');
    assert.throws(() => cloneFileSync(source, missingParentDest), /No such file or directory/);
    await assert.rejects(() => cloneFile(source, missingParentDest), /No such file or directory/);
    assert.equal(existsSync(missingParentDest), false);

    const tree = join(workDir, 'tree');
    mkdirSync(join(tree, 'nested'), { recursive: true });
    writeFileSync(join(tree, 'root.txt'), 'root');
    writeFileSync(join(tree, 'nested', 'child.txt'), 'child');
    symlinkSync('../root.txt', join(tree, 'nested', 'link.txt'));
    const treeCopy = join(workDir, 'tree-copy');
    assert.equal(cloneFileSync(tree, treeCopy), 0);
    assert.equal(readFileSync(join(treeCopy, 'root.txt'), 'utf8'), 'root');
    assert.equal(readFileSync(join(treeCopy, 'nested', 'child.txt'), 'utf8'), 'child');
    assert.equal(lstatSync(join(treeCopy, 'nested', 'link.txt')).isSymbolicLink(), true);
    writeFileSync(join(treeCopy, 'nested', 'child.txt'), 'changed');
    assert.equal(readFileSync(join(tree, 'nested', 'child.txt'), 'utf8'), 'child');
    assert.throws(() => cloneFileSync(tree, treeCopy), /File exists/);
    const treeAsyncCopy = join(workDir, 'tree-async-copy');
    assert.equal(await cloneFile(tree, treeAsyncCopy), 0);
    assert.equal(readFileSync(join(treeAsyncCopy, 'nested', 'child.txt'), 'utf8'), 'child');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        syncClone: true,
        asyncClone: true,
        options: true,
        symlink: true,
        errorMapping: true,
        directoryClone: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
