// @test-platforms: openharmony
// @test-platform-reason: Upstream ships Windows job object bindings only; this port adds a source-built OpenHarmony arm64 backend that tracks process trees and enforces killOnClose, so functional verification targets OpenHarmony.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const upstream = '@seydx/win-job';
const portPackage = '@ohos-npm-ports/seydx-win-job';
const nativeBinary = 'win-job.openharmony-arm64.node';

const TREE = {
  children: [
    { via: 'node', spec: { children: [{ via: 'node' }, { via: 'shell' }] } },
    { via: 'shell', spec: { children: [{ via: 'node' }] } },
    { via: 'detached', spec: { children: [{ via: 'node' }] } },
  ],
};

const TREE_SCRIPT = String.raw`import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const [encodedSpec, wait] = process.argv.slice(2);
const spec = encodedSpec ? JSON.parse(Buffer.from(encodedSpec, 'base64').toString()) : {};
const encode = (value) => Buffer.from(JSON.stringify(value ?? {})).toString('base64');
const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
const firstLine = (stream) => once(createInterface({ input: stream }), 'line').then(([line]) => line);

async function start(child) {
  const stdio = ['ignore', 'pipe', 'inherit'];
  const proc = child.via === 'shell'
    ? spawn(quote(process.execPath) + ' ' + quote(self) + ' ' + quote(encode(child.spec)), { shell: true, stdio })
    : spawn(process.execPath, [self, encode(child.spec)], { detached: child.via === 'detached', stdio });
  return { via: child.via, pid: proc.pid, report: JSON.parse(await firstLine(proc.stdout)) };
}

if (wait === '--wait') await firstLine(process.stdin);
const children = await Promise.all((spec.children ?? []).map(start));
process.stdout.write(JSON.stringify({ pid: process.pid, children }) + '\n');
setInterval(() => {}, 1 << 30);
`;

const HOLDER_SCRIPT = String.raw`import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Job } from '@seydx/win-job';

const [mode, encodedSpec] = process.argv.slice(2);
const job = mode === 'none' ? undefined : new Job({ killOnClose: true });
if (mode === 'self') job.assign(process.pid);

const tree = fileURLToPath(new URL('./tree.mjs', import.meta.url));
const child = spawn(process.execPath, [tree, encodedSpec, ...(mode === 'child' ? ['--wait'] : [])], {
  stdio: ['pipe', 'pipe', 'inherit'],
});
if (mode === 'child') {
  job.assign(child.pid);
  child.stdin.write('go\n');
}
const [line] = await once(createInterface({ input: child.stdout }), 'line');
const root = { via: 'node', pid: child.pid, report: JSON.parse(line) };
process.stdout.write(JSON.stringify({ holder: process.pid, root, jobPids: job?.pids() ?? [] }) + '\n');
setInterval(() => {}, 1 << 30);
`;

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

function flatten(entry, out = []) {
  if (entry.via === 'shell') out.push(entry.pid);
  out.push(entry.report.pid);
  for (const child of entry.report.children ?? []) flatten(child, out);
  return out;
}

function unique(values) {
  return [...new Set(values)];
}

function alive(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error.code === 'EPERM';
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.charAt(stat.lastIndexOf(')') + 2);
    return state !== 'Z' && state !== 'X' && state !== 'x';
  } catch {
    // The process exited between kill(0) and reading procfs.
    return false;
  }
}

async function firstLine(stream) {
  const [line] = await once(createInterface({ input: stream }), 'line');
  return line;
}

async function survivors(pids, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let left = pids;
  while ((left = left.filter(alive)).length > 0 && Date.now() < deadline) {
    await delay(25);
  }
  return left;
}

function cleanup(pids) {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited.
    }
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  assert.ok(
    readFileSync(file).includes(Buffer.from('winjob-keeper')),
    'binding must contain the OpenHarmony keeper implementation',
  );
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'index.d.ts', 'binding.js', 'binding.d.ts', 'README.md', 'LICENSE.md', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.ok(Object.keys(optional).length > 0, 'upstream Windows optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@seydx/win-job-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    const loader = readFileSync(join(packageDir, 'binding.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must keep the OpenHarmony branch');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
    const entry = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.ok(
      entry.includes("process.platform === 'win32' || process.platform === 'openharmony'"),
      'entry point must enable the native Job on OpenHarmony',
    );
    assertAarch64Elf(join(packageDir, nativeBinary));
  }

  const api = requirePackage(upstream);
  assert.equal(api.supported, true);
  assert.equal(typeof api.Job, 'function');
  for (const name of ['assign', 'terminate', 'pids', 'close']) {
    assert.equal(typeof api.Job.prototype[name], 'function', `missing Job.${name}`);
  }
  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).map((file) => resolve(file));
    assert.ok(
      loaded.includes(resolve(join(packageDir, nativeBinary))),
      'OpenHarmony entry point did not select the packaged native binding',
    );
  }

  const fixtureDir = mkdtempSync(join(projectDir, '.win-job-test-'));
  const treePath = join(fixtureDir, 'tree.mjs');
  const holderPath = join(fixtureDir, 'holder.mjs');
  writeFileSync(treePath, TREE_SCRIPT);
  writeFileSync(holderPath, HOLDER_SCRIPT);

  const startedChildren = [];
  try {
    async function startTree(job, spec = TREE) {
      const child = spawn(process.execPath, [treePath, encode(spec), '--wait'], {
        cwd: fixtureDir,
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      startedChildren.push(child);
      try {
        job.assign(child.pid);
        child.stdin.write('go\n');
      } catch (error) {
        await stopChild(child);
        throw error;
      }
      const report = JSON.parse(await firstLine(child.stdout));
      const pids = unique(flatten({ via: 'node', pid: child.pid, report }));
      return { child, pids };
    }

    // assign() plus pids() must discover every descendant, including shell and
    // detached children, and terminate() must kill the entire tree.
    {
      const job = new api.Job();
      const tree = await startTree(job);
      try {
        const pids = job.pids();
        const missing = tree.pids.filter((pid) => !pids.includes(pid));
        assert.deepEqual(missing, [], 'pids() must include every process in the tree');
        job.terminate(7);
        assert.deepEqual(job.pids(), [], 'terminated job must report no running processes');
        const left = await survivors(tree.pids);
        cleanup(left);
        assert.deepEqual(left, [], 'terminate() must kill the entire tree');
      } finally {
        job.close();
        cleanup(tree.pids);
        await stopChild(tree.child);
      }
    }

    // close() kills the tree only when killOnClose is enabled.
    {
      const killing = new api.Job();
      const killed = await startTree(killing);
      killing.close();
      const left = await survivors(killed.pids);
      cleanup(left);
      await stopChild(killed.child);
      assert.deepEqual(left, [], 'close() with killOnClose must kill the tree');
    }
    {
      const keeping = new api.Job({ killOnClose: false });
      const kept = await startTree(keeping);
      try {
        keeping.close();
        await delay(200);
        const stillAlive = kept.pids.filter(alive);
        assert.deepEqual(stillAlive, kept.pids, 'close() without killOnClose must leave the tree alive');
      } finally {
        cleanup(kept.pids);
        await stopChild(kept.child);
      }
    }

    // Hard-killing the holder must kill assigned descendants with killOnClose,
    // whether a child tree or the holder process itself was assigned.
    for (const holderMode of ['child', 'self']) {
      const holder = spawn(process.execPath, [holderPath, holderMode, encode(TREE)], {
        cwd: fixtureDir,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      startedChildren.push(holder);
      const report = JSON.parse(await firstLine(holder.stdout));
      const treePids = unique(flatten(report.root));
      assert.ok(report.jobPids.length > 0, 'holder must report tracked job pids');
      const missing = treePids.filter((pid) => !report.jobPids.includes(pid));
      assert.deepEqual(missing, [], `job pids missing tree processes (${holderMode})`);
      if (holderMode === 'self') {
        assert.ok(report.jobPids.includes(report.holder), 'self-assigned holder must be tracked');
      }
      const exited = once(holder, 'exit');
      holder.kill('SIGKILL');
      await exited;
      const left = await survivors(treePids);
      cleanup(left);
      assert.deepEqual(left, [], `hard kill of holder must kill the tree (${holderMode})`);
    }

    // Without a Job, the same hard kill leaves the tree behind, proving the
    // keeper process is what enforces killOnClose on OpenHarmony.
    {
      const holder = spawn(process.execPath, [holderPath, 'none', encode(TREE)], {
        cwd: fixtureDir,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      startedChildren.push(holder);
      const report = JSON.parse(await firstLine(holder.stdout));
      const treePids = unique(flatten(report.root));
      assert.deepEqual(report.jobPids, []);
      const exited = once(holder, 'exit');
      holder.kill('SIGKILL');
      await exited;
      await delay(150);
      const left = treePids.filter(alive);
      cleanup(left);
      await survivors(treePids);
      assert.ok(left.length > 0, 'control tree must survive without a Job');
    }

    // Invalid pids, gone processes, repeated close(), and use after close().
    {
      const job = new api.Job({ allowBreakaway: true, killOnClose: false });
      assert.throws(() => job.assign(0), /assign pid/);
      assert.throws(() => job.assign(0xfffffff0), /assign pid/);
      job.assign(process.pid);
      assert.ok(job.pids().includes(process.pid), 'assigned live process must be listed');
      job.close();
      job.close();
      assert.throws(() => job.assign(process.pid), /job is closed/);
      assert.throws(() => job.terminate(), /job is closed/);
      assert.throws(() => job.pids(), /job is closed/);
    }
  } finally {
    for (const child of startedChildren) {
      await stopChild(child);
    }
    rmSync(fixtureDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      supported: true,
      nativeBinding: true,
      terminateTree: true,
      closeKillOnClose: true,
      closeKeepAlive: true,
      keeperChild: true,
      keeperSelf: true,
      keeperControl: true,
      invalidInput: true,
      closedError: true,
    },
    assets: [],
  };
}
