import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@openclaw/proc-safe';
const portPackage = '@ohos-npm-ports/openclaw-proc-safe';
const slotPackage = '@ohos-npm-ports/openclaw-proc-safe-openharmony-arm64';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
}

export default async function test({ projectDir, mode, version, revision, importPackage, requirePackage, resolvePackage }) {
  process.env.PROC_SAFE_NATIVE = 'require';
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  const { ProcSafeError, getProcSafeNativeStatus } = await importPackage(upstream);
  const status = await getProcSafeNativeStatus({ probe: true });
  assert.equal(status.mode, 'require');
  assert.equal(status.loaded, true);
  assert.equal(status.reason, 'loaded');

  const isOpenHarmony = process.platform === 'openharmony';
  const isLinuxLike = process.platform === 'linux' || isOpenHarmony;
  const result = { nativeStatus: true };
  if (isOpenHarmony) {
    assert.equal(status.target, 'openharmony-arm64');
    assert.equal(status.packageName, slotPackage);
    assert.equal(status.packageVersion, expectedVersion);
    const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    const slotDir = dirname(slotManifestPath);
    assert.ok(statSync(join(slotDir, 'proc-safe-native.node')).size > 0);
    const launcher = join(slotDir, 'proc-safe-filesystem-launch');
    assert.ok(statSync(launcher).size > 0);
    assert.notEqual(statSync(launcher).mode & 0o111, 0);
    const slotBinding = requirePackage(slotPackage);
    assert.equal(typeof slotBinding.readProcessIdentity, 'function');
    assert.equal(typeof slotBinding.readProcessCommand, 'function');
    assert.equal(typeof slotBinding.samplePageCacheResidency, 'function');
    result.openHarmonySlot = true;
  }

  const workDir = mkdtempSync(join(tmpdir(), 'proc-safe-port-'));
  try {
    const identity = await importPackage(`${upstream}/identity`);
    assert.equal(identity.isSupported(), true);
    const self = identity.readProcessIdentity(process.pid);
    assert.ok(self, 'current process identity must exist');
    assert.equal(self.pid, process.pid);
    assert.equal(self.exited, false);
    assert.ok(Number.isInteger(self.parentPid) && self.parentPid >= 0);
    assert.ok(self.startTimeMicros > 0);
    assert.ok(self.startTimeResolutionMicros > 0);
    const again = identity.readProcessIdentity(process.pid);
    assert.ok(again);
    assert.equal(again.startTimeSinceBootMicros, self.startTimeSinceBootMicros);
    const ancestry = identity.readProcessAncestry(process.pid, { maxDepth: 8 });
    assert.ok(ancestry, 'current process ancestry must exist');
    assert.equal(ancestry.chain[0].pid, process.pid);
    assert.equal(typeof ancestry.complete, 'boolean');
    assert.equal(typeof ancestry.stoppedBy, 'string');
    assert.throws(
      () => identity.readProcessIdentity(0),
      (error) => error instanceof ProcSafeError && error.code === 'invalid-argument',
    );
    assert.throws(
      () => identity.readProcessAncestry(1),
      (error) => error instanceof ProcSafeError && error.code === 'invalid-argument' && error.details?.reason === 'init-process',
    );
    result.identity = true;

    const inspect = await importPackage(`${upstream}/inspect`);
    assert.equal(inspect.isSupported(), true);
    const selfCommand = inspect.readProcessCommand(process.pid, { environmentKeys: [] });
    assert.ok(selfCommand, 'current process command must exist');
    assert.ok(selfCommand.executable.length > 0);
    assert.ok(selfCommand.argv.length > 0);
    assert.deepEqual(selfCommand.environment, {});
    assert.throws(
      () => inspect.readProcessCommand(process.pid, { environmentKeys: ['BAD=KEY'] }),
      (error) => error instanceof ProcSafeError && error.code === 'invalid-argument',
    );

    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
      env: { ...process.env, PROC_SAFE_PORT_SENTINEL: 'port-safe-env' },
      stdio: 'ignore',
    });
    try {
      let observed;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        try {
          const candidate = inspect.readProcessCommand(child.pid, { environmentKeys: ['PROC_SAFE_PORT_SENTINEL'] });
          if (candidate && candidate.argv.some((arg) => arg.includes('setTimeout'))) {
            observed = candidate;
            break;
          }
        } catch {
          // The child may still be transitioning through exec.
        }
        await delay(25);
      }
      assert.ok(observed, 'child command was not observed');
      assert.ok(observed.executable.length > 0);
      assert.equal(observed.environment.PROC_SAFE_PORT_SENTINEL, 'port-safe-env');
      result.command = true;
    } finally {
      await stopChild(child);
    }

    if (process.platform === 'darwin' || process.platform === 'win32') {
      const rows = inspect.listProcesses({ timeoutMs: 5000, includeCommand: false, pids: [process.pid] });
      assert.ok(Array.isArray(rows));
      assert.ok(rows.some((row) => row.pid === process.pid), 'own process must be present in census');
      result.census = true;
    } else {
      assert.throws(
        () => inspect.listProcesses({ timeoutMs: 1000 }),
        (error) => error instanceof ProcSafeError && error.code === 'unsupported-platform',
      );
      result.census = false;
    }

    const reaper = await importPackage(`${upstream}/reaper`);
    if (isLinuxLike) {
      assert.equal(reaper.isSupported(), true);
      reaper.becomeChildSubreaper();
      assert.equal(reaper.isChildSubreaper(), true);
      assert.equal(typeof reaper.childObservationSupported(), 'boolean');
      assert.equal(reaper.inspectChildWaitState(process.pid).kind, 'none');
      assert.equal(reaper.collectOwnedChildExit(process.pid).kind, 'none');
      assert.throws(
        () => reaper.reapChild(process.pid),
        (error) => error instanceof ProcSafeError && error.code === 'operation-failed' && error.details?.reason === 'not-a-child',
      );
      result.reaper = true;
    } else {
      assert.equal(reaper.isSupported(), false);
      assert.throws(
        () => reaper.becomeChildSubreaper(),
        (error) => error instanceof ProcSafeError && error.code === 'unsupported-platform',
      );
      result.reaper = false;
    }

    const diagnostics = await importPackage(`${upstream}/diagnostics`);
    if (isLinuxLike) {
      assert.equal(diagnostics.isSupported(), true);
      const sampleFile = join(workDir, 'page-cache.bin');
      writeFileSync(sampleFile, Buffer.alloc(8192, 7));
      const fd = openSync(sampleFile, 'r');
      try {
        const residency = diagnostics.samplePageCacheResidency(fd, { maxPages: 4 });
        assert.ok(Number.isInteger(residency.pageSize) && residency.pageSize > 0);
        assert.ok(residency.sampledPages >= 1 && residency.sampledPages <= 4);
        assert.ok(residency.residentPages >= 0 && residency.residentPages <= residency.sampledPages);
      } finally {
        closeSync(fd);
      }
      assert.throws(
        () => diagnostics.samplePageCacheResidency(-1, { maxPages: 1 }),
        (error) => error instanceof ProcSafeError && error.code === 'invalid-argument',
      );
      result.diagnostics = true;
    } else {
      assert.equal(diagnostics.isSupported(), false);
      assert.throws(
        () => diagnostics.samplePageCacheResidency(0, { maxPages: 1 }),
        (error) => error instanceof ProcSafeError && error.code === 'unsupported-platform',
      );
      result.diagnostics = false;
    }

    const filesystemLaunch = await importPackage(`${upstream}/filesystem-launch`);
    if (isLinuxLike) {
      const launch = filesystemLaunch.prepareFilesystemRestrictedLaunch({
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: workDir,
        readOnlyPaths: [workDir],
        readWritePaths: [workDir],
      });
      assert.equal(typeof launch.command, 'string');
      assert.ok(Array.isArray(launch.args));
      assert.ok(existsSync(launch.command), 'filesystem launcher helper must exist');
      assert.ok(statSync(launch.command).size > 0);
      assert.notEqual(statSync(launch.command).mode & 0o111, 0);
      if (isOpenHarmony) {
        const slotDir = dirname(resolvePackage(`${slotPackage}/package.json`));
        assert.equal(launch.command, join(slotDir, 'proc-safe-filesystem-launch'));
      }
      const blocked = filesystemLaunch.prepareFilesystemRestrictedLaunch({
        executable: process.execPath,
        readOnlyPaths: [join(workDir, 'missing-landlock-path')],
        readWritePaths: [],
      });
      const failed = spawnSync(blocked.command, blocked.args, { encoding: 'utf8' });
      assert.equal(failed.status, 126);
      assert.match(failed.stderr, /proc-safe filesystem launch:/);
      assert.throws(
        () => filesystemLaunch.prepareFilesystemRestrictedLaunch({ executable: 'relative', readOnlyPaths: [], readWritePaths: [] }),
        (error) => error instanceof ProcSafeError && error.code === 'invalid-argument',
      );
      result.filesystemLaunch = true;
    } else {
      assert.throws(
        () => filesystemLaunch.prepareFilesystemRestrictedLaunch({ executable: '/x', readOnlyPaths: [], readWritePaths: [] }),
        (error) => error instanceof ProcSafeError && error.code === 'unsupported-platform',
      );
      result.filesystemLaunch = false;
    }

    const systemd = await importPackage(`${upstream}/systemd`);
    if (isLinuxLike) {
      assert.equal(typeof systemd.isSupported(), 'boolean');
      await assert.rejects(
        () => systemd.SystemdBus.connectPrivatePeer('', { timeoutMs: 100 }),
        (error) => error instanceof ProcSafeError && error.code === 'invalid-argument',
      );
      result.systemd = true;
    } else {
      assert.equal(systemd.isSupported(), false);
      await assert.rejects(
        () => systemd.SystemdBus.connectPrivatePeer('/nonexistent', { timeoutMs: 100 }),
        (error) => error instanceof ProcSafeError && error.code === 'unsupported-platform',
      );
      result.systemd = false;
    }

    const testSupport = await importPackage(`${upstream}/test-support`);
    assert.equal(typeof testSupport.isSupported(), 'boolean');
    if (isLinuxLike) {
      assert.equal(testSupport.isSupported(), true);
      result.testSupport = true;
    } else {
      result.testSupport = false;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  return { result, assets: [] };
}
