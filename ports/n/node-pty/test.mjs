// @test-platforms: openharmony
// @test-platform-reason: PTY functional tests require real TTY sessions and platform-native bindings. On darwin, upstream spawn-helper fails in posix_spawnp in CI consumers; win32 fails in headless AttachConsole; linux-x64 upstream node-gyp install artifacts produce no output. Desktop behavior is unrelated to this port (upstream prebuilds are shipped unchanged). On real OpenHarmony, signed prebuilt bindings are verified through real spawn, stdio, resize, and exit.
import assert from 'node:assert/strict';

// Real PTY functional verification: require, spawn, stdout interaction,
// stdin writes, resize, and exit status. Use process.execPath (node) for all
// child processes so tests work in containers, on devices, and in the Windows consumer matrix.
export default function test({ requirePackage }) {
  const pty = requirePackage('node-pty');

  const collect = (term) => { let buf = ''; term.onData((d) => { buf += d; }); return () => buf; };
  const waitFor = (pred, ms = 15000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (pred()) { clearInterval(timer); resolve(); }
      else if (Date.now() - t0 > ms) { clearInterval(timer); reject(new Error('waitFor timeout')); }
    }, 20);
  });

  async function run() {
    // 1. require + spawn: child stdout flows back through the PTY main end
    {
      const term = pty.spawn(process.execPath, ['-e', 'console.log("hello-pty-out")'], {
        name: 'xterm', cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
      });
      const getBuf = collect(term);
      const exit = new Promise((r) => term.onExit(r));
      await waitFor(() => getBuf().includes('hello-pty-out'));
      term.kill();
      const { exitCode } = await exit;
      assert.equal(exitCode, 0, 'child exit code');
    }

    // 2. Exit code passthrough
    {
      const term = pty.spawn(process.execPath, ['-e', 'process.exit(42)'], {
        name: 'xterm', cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
      });
      const { exitCode } = await new Promise((r) => term.onExit(r));
      assert.equal(exitCode, 42, 'exit code passthrough');
    }

    // 3. stdin interaction + resize: the child echoes the current tty row count line by line
    {
      const script = [
        "require('readline').createInterface({input:process.stdin}).on('line',()=>{",
        'console.log("rows="+process.stdout.rows);});',
      ].join('');
      const term = pty.spawn(process.execPath, ['-e', script], {
        name: 'xterm', cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
      });
      const getBuf = collect(term);
      const waitRows = (n) => waitFor(() => {
        const hits = getBuf().match(/rows=(\d+)/g) || [];
        return hits.includes('rows=' + n);
      });
      term.write('\n');
      await waitRows(24);
      term.resize(123, 30);
      term.write('\n');
      await waitRows(30);
      term.kill();
      await new Promise((r) => term.onExit(r));
    }

    return { result: { spawn: true, stdio: true, resize: true, exitCode: true }, assets: [] };
  }

  return run();
}
