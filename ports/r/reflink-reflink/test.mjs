import assert from 'node:assert/strict';
import { constants } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@reflink/reflink';
const portPackage = '@ohos-npm-ports/reflink-reflink';

const unsupportedPattern = /not support|unsupported|EOPNOTSUPP/i;

const assertExistingError = (error) => {
  if (process.platform === 'win32') {
    assert.equal(error.code, null);
    assert.equal(error.errno, null);
  } else {
    assert.equal(error.code, 'EEXIST');
    assert.equal(error.errno, constants.errno.EEXIST);
  }
};

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const { reflinkFile, reflinkFileSync } = requirePackage(upstream);
  assert.equal(typeof reflinkFile, 'function');
  assert.equal(typeof reflinkFileSync, 'function');
  const binding = requirePackage(`${upstream}/binding.js`);
  assert.match(Function.prototype.toString.call(binding.reflinkFileSync), /\[native code\]/,
    'the native OpenHarmony binding must be loaded');

  if (process.platform === 'openharmony') {
    const prebuild = join(dirname(manifestPath), 'reflink.openharmony-arm64.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 native binding');
    assert.ok(statSync(prebuild).size > 0, 'OpenHarmony native binding is empty');
    assert.equal(statSync(prebuild).mode & 0o111, 0, 'the native binding must not be executable');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/reflink.openharmony-arm64.node')),
      `the OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const dir = mkdtempSync(join(tmpdir(), 'reflink-port-'));
  try {
    const source = join(dir, 'source.txt');
    const content = Buffer.concat([Buffer.from('OpenHarmony reflink test\n'), Buffer.alloc(8192, 0x2a)]);
    writeFileSync(source, content);

    const missingSource = join(dir, 'does-not-exist.txt');
    const missingDest = join(dir, 'missing-copy.txt');
    assert.throws(() => reflinkFileSync(missingSource, missingDest), (error) => {
      assert.equal(error.code, 'ENOENT');
      assert.equal(error.errno, constants.errno.ENOENT);
      assert.equal(error.path, missingSource);
      assert.equal(error.dest, missingDest);
      assert.match(error.message, /reflink/);
      return true;
    });
    await assert.rejects(reflinkFile(missingSource, missingDest), (error) => {
      assert.equal(error.code, 'ENOENT');
      assert.equal(error.errno, constants.errno.ENOENT);
      assert.equal(error.path, missingSource);
      assert.equal(error.dest, missingDest);
      return true;
    });
    assert.equal(existsSync(missingDest), false);

    const existingDest = join(dir, 'existing.txt');
    writeFileSync(existingDest, 'keep me');
    assert.throws(() => reflinkFileSync(source, existingDest), (error) => {
      assertExistingError(error);
      return true;
    });
    await assert.rejects(reflinkFile(source, existingDest), (error) => {
      assertExistingError(error);
      return true;
    });
    assert.equal(readFileSync(existingDest, 'utf8'), 'keep me');

    const missingParentDest = join(dir, 'missing-dir', 'copy.txt');
    assert.throws(() => reflinkFileSync(source, missingParentDest), (error) => {
      assert.equal(error.code, process.platform === 'win32' ? null : 'ENOENT');
      return true;
    });
    assert.equal(existsSync(missingParentDest), false);

    const sourceDirDest = join(dir, 'dir-copy');
    assert.throws(() => reflinkFileSync(dir, sourceDirDest), /reflink|regular file/i);
    await assert.rejects(reflinkFile(dir, sourceDirDest), /reflink|regular file/i);
    assert.equal(existsSync(sourceDirDest), false);

    assert.throws(() => reflinkFileSync(source, source), (error) => {
      assertExistingError(error);
      return true;
    });
    assert.ok(readFileSync(source).equals(content));

    const destSync = join(dir, 'clone-sync.txt');
    let cloned = false;
    try {
      assert.equal(reflinkFileSync(source, destSync), 0);
      cloned = true;
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.match(error.message, unsupportedPattern);
      assert.equal(existsSync(destSync), false, 'failed clone must remove the destination file');
    }

    const destAsync = join(dir, 'clone-async.txt');
    if (cloned) {
      assert.ok(readFileSync(destSync).equals(content), 'sync clone content mismatch');
      writeFileSync(destSync, 'modified clone');
      assert.ok(readFileSync(source).equals(content), 'modifying the clone changed the source');

      assert.equal(await reflinkFile(source, destAsync), 0);
      assert.ok(readFileSync(destAsync).equals(content), 'async clone content mismatch');
      writeFileSync(destAsync, 'modified async clone');
      assert.ok(readFileSync(source).equals(content), 'modifying the async clone changed the source');
    } else {
      await assert.rejects(reflinkFile(source, destAsync), unsupportedPattern);
      assert.equal(existsSync(destAsync), false, 'failed async clone must remove the destination file');
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        errorMapping: true,
        asyncErrors: true,
        cloned,
      },
      assets: [],
    };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
