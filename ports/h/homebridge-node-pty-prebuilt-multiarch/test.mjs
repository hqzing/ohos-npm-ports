// @test-platforms: openharmony
// @test-platform-reason: Real PTY spawn, stdio, resize, exit, and open checks require platform-native bindings and a working controlling terminal; desktop CI lacks reliable headless PTY/darwin spawn-helper or win32 console support, and upstream desktop prebuilds are shipped unchanged. OpenHarmony verifies the newly built signed prebuild through real terminal sessions.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@homebridge/node-pty-prebuilt-multiarch';
const portPackage = '@ohos-npm-ports/homebridge-node-pty-prebuilt-multiarch';

export default async function test({ projectDir, requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './lib/index.js');

  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const prebuild = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'pty.node');
  assert.ok(existsSync(prebuild), `installed package is missing its prebuild: ${prebuild}`);

  const pty = requirePackage(upstream);
  for (const name of ['spawn', 'fork', 'createTerminal', 'open']) {
    assert.equal(typeof pty[name], 'function', `missing export: ${name}`);
  }
  assert.ok(pty.native, 'native API must be available');
  for (const name of ['fork', 'open', 'resize', 'process']) {
    assert.equal(typeof pty.native[name], 'function', `missing native export: ${name}`);
  }

  const collect = (term) => {
    let buffer = '';
    term.onData((data) => { buffer += data; });
    return () => buffer;
  };
  const waitFor = (predicate, ms = 15000) => new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > ms) {
        clearInterval(timer);
        reject(new Error('timed out waiting for PTY output'));
      }
    }, 20);
  });
  const spawnOptions = (extra = {}) => ({
    name: 'xterm',
    cols: 80,
    rows: 24,
    cwd: projectDir,
    env: process.env,
    ...extra,
  });

  // 1. Spawn a child and verify output flows through the PTY.
  {
    const term = pty.spawn(process.execPath, ['-e', 'console.log("hello-pty-out")'], spawnOptions());
    const getOutput = collect(term);
    const exited = new Promise((resolve) => term.onExit(resolve));
    await waitFor(() => getOutput().includes('hello-pty-out'));
    term.kill();
    const { exitCode } = await exited;
    assert.equal(exitCode, 0, 'spawned child should exit cleanly');
  }

  // 2. Verify cwd, environment, and TTY attachment inside the child.
  {
    const script = [
      'console.log("cwd=" + process.cwd());',
      'console.log("env=" + process.env.PORT_PTY_MARKER);',
      'console.log("tty=" + (process.stdout.isTTY === true && process.stdin.isTTY === true));',
    ].join('');
    const term = pty.spawn(process.execPath, ['-e', script], spawnOptions({
      cwd: projectDir,
      env: { ...process.env, PORT_PTY_MARKER: 'ohos-pty' },
    }));
    const getOutput = collect(term);
    const exited = new Promise((resolve) => term.onExit(resolve));
    await waitFor(() => {
      const output = getOutput();
      return output.includes(`cwd=${projectDir}`) && output.includes('env=ohos-pty') && output.includes('tty=true');
    });
    term.kill();
    const { exitCode } = await exited;
    assert.equal(exitCode, 0, 'child should inherit cwd, env, and TTY');
  }

  // 3. Verify child exit status is reported back through onExit.
  {
    const term = pty.spawn(process.execPath, ['-e', 'process.exit(42)'], spawnOptions());
    const { exitCode } = await new Promise((resolve) => term.onExit(resolve));
    assert.equal(exitCode, 42, 'exit code should pass through the PTY');
  }

  // 4. Verify stdin writes, terminal resize, and foreground process lookup.
  {
    const script = [
      "require('readline').createInterface({input:process.stdin}).on('line',()=>{",
      'console.log("rows="+process.stdout.rows);});',
    ].join('');
    const term = pty.spawn(process.execPath, ['-e', script], spawnOptions());
    const getOutput = collect(term);
    const waitRows = (rows) => waitFor(() => {
      const hits = getOutput().match(/rows=(\d+)/g) || [];
      return hits.includes(`rows=${rows}`);
    });
    term.write('\n');
    await waitRows(24);
    assert.ok(typeof term.process === 'string' && term.process.length > 0, 'process lookup should return a name');
    term.resize(123, 30);
    term.write('\n');
    await waitRows(30);
    assert.equal(term.cols, 123);
    assert.equal(term.rows, 30);
    term.kill();
    await new Promise((resolve) => term.onExit(resolve));
  }

  // 5. Verify openpty master/slave pair and data exchange.
  {
    const term = pty.open({ cols: 80, rows: 24 });
    let slaveOutput = '';
    let masterOutput = '';
    term.slave.on('data', (data) => { slaveOutput += data; });
    term.master.on('data', (data) => { masterOutput += data; });
    try {
      assert.equal(typeof term.fd, 'number');
      assert.match(term.ptsName, /^\/dev\/pts\/\d+$/);
      term.slave.write('slave\n');
      term.master.write('master\n');
      await waitFor(() => slaveOutput.includes('master') && masterOutput.includes('slave'));
    } finally {
      term.slave.destroy();
      term.master.destroy();
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      prebuild: 'openharmony-arm64/pty.node',
      spawn: true,
      cwdAndEnv: true,
      stdio: true,
      resize: true,
      exitCode: true,
      openPty: true,
    },
    assets: [],
  };
}
