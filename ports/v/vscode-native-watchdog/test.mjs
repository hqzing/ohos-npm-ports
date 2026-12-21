// @test-platforms: openharmony
// @test-platform-reason: The port publishes a source-built OpenHarmony arm64 native addon and no desktop prebuilds, so functional verification runs on the target platform while desktop consumers continue using upstream.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@vscode/native-watchdog';
const portPackage = '@ohos-npm-ports/vscode-native-watchdog';

function waitForExit(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('child process timed out'));
    }, timeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function runNode(script, args = [], timeout = 15000) {
  return spawnSync(process.execPath, ['-e', script, ...args], {
    encoding: 'utf8',
    timeout,
  });
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const addon = join(packageDir, 'build', 'Release', 'watchdog.node');
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    for (const hook of ['preinstall', 'install', 'postinstall']) {
      assert.equal(pkg.scripts?.[hook], undefined, `unexpected ${hook} script`);
    }
    assert.ok(Array.isArray(pkg.files), 'published files list is missing');
    for (const file of ['index.js', 'index.d.ts', 'build/Release/watchdog.node']) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    assert.ok(!pkg.files.includes('src'), 'build sources must not be published');
    assert.equal(existsSync(join(packageDir, 'binding.gyp')), false, 'binding.gyp must not be installed');
    assert.equal(existsSync(join(packageDir, 'src')), false, 'build sources must not be installed');
  }

  const stat = lstatSync(addon);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'watchdog addon must be a regular file');
  assert.ok(stat.size > 0, 'watchdog addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'watchdog addon must not be executable');
  const header = readFileSync(addon).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'watchdog addon must be ELF');
  assert.equal(header[4], 2, 'watchdog addon must be 64-bit');
  assert.equal(header[5], 1, 'watchdog addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'watchdog addon must target AArch64');

  const watchdog = requirePackage(upstream);
  assert.equal(typeof watchdog.start, 'function');
  assert.equal(typeof watchdog.exit, 'function');
  assert.throws(() => watchdog.start('123'), /Expected integer pid/);
  assert.throws(() => watchdog.start(1.5), /Expected integer pid/);
  assert.throws(() => watchdog.start(Number.NaN), /Expected integer pid/);

  const binding = requirePackage(addon);
  assert.equal(typeof binding.start, 'function');
  assert.equal(typeof binding.exit, 'function');
  assert.match(Function.prototype.toString.call(binding.start), /\[native code\]/);
  assert.match(Function.prototype.toString.call(binding.exit), /\[native code\]/);
  assert.throws(() => binding.start(), /Wrong number of arguments/);
  assert.throws(() => binding.start('123'), /Wrong argument, number expected/);

  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.includes(addon.replaceAll('\\', '/')),
    `loader did not select packaged watchdog addon: ${sharedObjects.join(', ')}`,
  );

  const packageLiteral = JSON.stringify(packageDir);
  const duplicate = runNode(`
    const watchdog = require(${packageLiteral});
    watchdog.start(process.pid);
    try {
      watchdog.start(process.pid);
      process.exit(9);
    } catch (error) {
      if (!/Can only monitor a single process/.test(error.message)) process.exit(10);
    }
    process.exit(0);
  `);
  assert.equal(duplicate.status, 0, `duplicate start guard failed: ${duplicate.stderr}`);

  const exitResult = runNode(`require(${packageLiteral}).exit(23);`, [], 10000);
  assert.equal(exitResult.status, 23, `exit(23) returned status ${exitResult.status}: ${exitResult.stderr}`);

  const target = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 150);'], {
    stdio: 'ignore',
  });
  const targetExit = waitForExit(target, 10000);
  const watcher = spawn(process.execPath, ['-e', `
    const watchdog = require(${packageLiteral});
    watchdog.start(Number(process.argv[1]));
    setTimeout(() => process.exit(5), 15000);
  `, String(target.pid)], {
    stdio: 'ignore',
  });
  const started = Date.now();
  let watcherExit;
  try {
    watcherExit = await waitForExit(watcher, 20000);
  } finally {
    if (watcher.exitCode === null && watcher.signalCode === null) watcher.kill('SIGKILL');
  }
  const elapsed = Date.now() - started;
  await targetExit;
  assert.equal(watcherExit.code, 87, `watchdog exited with ${watcherExit.code ?? watcherExit.signal}`);
  assert.ok(elapsed >= 4500, `watchdog exited before its grace period: ${elapsed}ms`);
  assert.ok(elapsed < 15000, `watchdog fallback timer expired instead of monitoring: ${elapsed}ms`);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      manifestConstraints: mode === 'overrides',
      argumentValidation: true,
      duplicateStartGuard: true,
      exitCode: 23,
      unresponsiveExitCode: 87,
      watchdogDelayMs: elapsed,
    },
    assets: [],
  };
}
