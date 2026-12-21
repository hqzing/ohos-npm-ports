import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'mountutils';
const portPackage = '@ohos-npm-ports/mountutils';

function invoke(operation, device) {
  return new Promise((resolve, reject) => {
    let calls = 0;
    const timer = setTimeout(() => reject(new Error(`${operation.name} callback timed out`)), 15000);
    const callback = (error) => {
      calls += 1;
      if (calls > 1) {
        clearTimeout(timer);
        reject(new Error(`${operation.name} callback was invoked more than once`));
        return;
      }
      clearTimeout(timer);
      resolve(error);
    };
    try {
      const returned = operation.call(null, device, callback);
      if (returned !== undefined) {
        clearTimeout(timer);
        reject(new Error(`${operation.name} must return undefined`));
      }
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'),
    'prebuilds must be included in the published files');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    if (process.platform === 'openharmony') {
      const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'mountutils.node');
      const stat = lstatSync(prebuild);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
      assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
      const header = readFileSync(prebuild).subarray(0, 20);
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
      assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
      assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
      assert.ok(!existsSync(join(packageDir, 'build')),
        'OpenHarmony package must not carry local build outputs');
    }
  }

  const mountutils = requirePackage(upstream);
  assert.equal(typeof mountutils.unmountDisk, 'function');
  assert.equal(typeof mountutils.eject, 'function');
  assert.match(Function.prototype.toString.call(mountutils.unmountDisk), /\[native code\]/,
    'native unmountDisk binding must be loaded');
  assert.match(Function.prototype.toString.call(mountutils.eject), /\[native code\]/,
    'native eject binding must be loaded');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(shared.some((file) => file.endsWith('/prebuilds/openharmony-arm64/mountutils.node')),
      `OpenHarmony prebuild was not loaded by the process: ${shared.join(', ')}`);
  }

  assert.throws(() => mountutils.unmountDisk(null, () => {}), /must be a string/i);
  assert.throws(() => mountutils.unmountDisk(42, () => {}), /must be a string/i);
  assert.throws(() => mountutils.unmountDisk(''), /must be a function/i);
  assert.throws(() => mountutils.eject(null, () => {}), /must be a string/i);
  assert.throws(() => mountutils.eject(''), /must be a function/i);

  const workDir = mkdtempSync(join(tmpdir(), 'mountutils-port-'));
  try {
    const unmountDirectoryError = await invoke(mountutils.unmountDisk, workDir);
    assert.ok(unmountDirectoryError instanceof Error, 'directory unmount must fail asynchronously');
    assert.match(unmountDirectoryError.message, /Unmount failed/);

    const ejectDirectoryError = await invoke(mountutils.eject, workDir);
    assert.ok(ejectDirectoryError instanceof Error, 'directory eject must fail asynchronously');
    assert.match(ejectDirectoryError.message, /Eject failed/);

    const unmountEmptyError = await invoke(mountutils.unmountDisk, '');
    assert.ok(unmountEmptyError instanceof Error, 'empty device unmount must fail asynchronously');
    assert.match(unmountEmptyError.message, /Unmount failed/);

    const ejectEmptyError = await invoke(mountutils.eject, '');
    assert.ok(ejectEmptyError instanceof Error, 'empty device eject must fail asynchronously');
    assert.match(ejectEmptyError.message, /Eject failed/);

    let existingFileSuccess = false;
    if (process.platform === 'linux' || process.platform === 'openharmony') {
      const sample = join(workDir, 'not-a-mount.bin');
      writeFileSync(sample, 'OpenHarmony mountutils');
      let synchronous = true;
      const unmountFileResult = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('file unmount callback timed out')), 15000);
        mountutils.unmountDisk(sample, (error) => {
          clearTimeout(timer);
          if (synchronous) {
            reject(new Error('unmountDisk callback ran synchronously'));
          } else {
            resolve(error);
          }
        });
        synchronous = false;
      });
      assert.equal(await unmountFileResult, null,
        'unmounting an existing non-mounted file must succeed on Linux-like systems');

      const ejectFileError = await invoke(mountutils.eject, sample);
      assert.equal(ejectFileError, null,
        'ejecting an existing non-mounted file must succeed on Linux-like systems');
      existingFileSuccess = true;
    }

    const debugScript = `
      const mountutils = require(process.env.MOUNTUTILS_PACKAGE_DIR);
      mountutils.unmountDisk('', (error) => {
        if (!(error instanceof Error) || !/Unmount failed/.test(error.message)) {
          console.error('unexpected callback', error);
          process.exitCode = 2;
        }
      });
    `;
    const debugRun = run(process.execPath, ['-e', debugScript], {
      cwd: projectDir,
      capture: true,
      timeout: 120000,
      env: {
        MOUNTUTILS_DEBUG: '1',
        MOUNTUTILS_PACKAGE_DIR: packageDir,
      },
    });
    assert.match(debugRun.stdout, /\[mountutils\]/, 'MOUNTUTILS_DEBUG output is missing');
    assert.match(debugRun.stdout, /Unmount complete/, 'native worker did not complete the unmount');

    return {
      result: {
        native: true,
        exports: ['eject', 'unmountDisk'],
        argumentValidation: true,
        directoryErrors: true,
        emptyDeviceErrors: true,
        existingFileSuccess,
        debugLogging: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
