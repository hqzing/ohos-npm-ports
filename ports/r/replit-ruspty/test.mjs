// @test-platforms: openharmony
// @test-platform-reason: Upstream 3.9.1 publishes native bindings only for darwin x64/arm64 and linux x64 gnu; Windows and Linux arm64 have no upstream binding, so this port's functional tests verify the source-built OpenHarmony arm64 binding and PTY runtime. Desktop behavior is unchanged and keeps upstream platform packages.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@replit/ruspty';
const portPackage = '@ohos-npm-ports/replit-ruspty';

function spawnPty(Pty, options, onStart) {
  return new Promise((resolve, reject) => {
    let output = '';
    let cleanup = () => {};
    let timer;
    const pty = new Pty({
      ...options,
      onExit: (error, code) => {
        clearTimeout(timer);
        cleanup();
        resolve({ error, code, output, pid: pty.pid });
      },
    });
    timer = setTimeout(() => {
      cleanup();
      reject(new Error(`PTY timed out: ${JSON.stringify(output)}`));
    }, 10000);
    timer.unref();
    pty.read.on('data', (chunk) => {
      output += chunk.toString();
    });
    if (onStart) cleanup = onStart(pty, () => output) ?? cleanup;
  });
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision, projectDir }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRoot = dirname(manifestPath);
  const {
    Pty,
    Operation,
    getCloseOnExec,
    setCloseOnExec,
    getSandboxBinaryPath,
  } = requirePackage(upstream);

  assert.equal(Operation.Modify, 'Modify');
  assert.equal(Operation.Delete, 'Delete');
  assert.equal(typeof Pty, 'function');
  assert.equal(typeof setCloseOnExec, 'function');
  assert.equal(typeof getCloseOnExec, 'function');
  assert.equal(typeof getSandboxBinaryPath, 'function');

  if (process.platform === 'openharmony') {
    const bindingPath = join(packageRoot, 'ruspty.openharmony-arm64.node');
    assert.ok(existsSync(bindingPath), 'missing OpenHarmony arm64 native binding');
    const bindingStat = lstatSync(bindingPath);
    assert.ok(bindingStat.isFile(), 'OpenHarmony binding must be a regular file');
    assert.ok(!bindingStat.isSymbolicLink(), 'OpenHarmony binding must not be a symlink');
    assert.ok(bindingStat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(statSync(bindingPath).mode & 0o111, 0, 'native binding must not be executable');
    assert.ok(!existsSync(join(packageRoot, 'target')), 'installed package must not contain Rust target outputs');
    assert.ok(!existsSync(join(packageRoot, 'Cargo.lock')), 'installed package must not contain generated Cargo.lock');

    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'binding must be an ELF file');
    assert.equal(header[4], 2, 'binding must be ELF64');
    assert.equal(header[5], 1, 'binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');

    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/ruspty.openharmony-arm64.node')),
      `OpenHarmony binding was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const raw = requirePackage(`${upstream}/index.js`);
  assert.equal(typeof raw.Pty, 'function');
  assert.equal(raw.MIN_U16_VALUE, 0);
  assert.equal(raw.MAX_U16_VALUE, 65535);
  assert.deepEqual(
    [...raw.getSyntheticEofSequence()],
    [0x1b, 0x5d, 0x37, 0x38, 0x37, 0x38, 0x1b, 0x5c],
  );
  assert.match(Function.prototype.toString.call(raw.ptyResize), /\[native code\]/,
    'root loader must load the native binding');

  const fd = openSync('/dev/null', 'r');
  try {
    setCloseOnExec(fd, true);
    assert.equal(getCloseOnExec(fd), true);
    setCloseOnExec(fd, false);
    assert.equal(getCloseOnExec(fd), false);
  } finally {
    closeSync(fd);
  }

  assert.throws(
    () => new Pty({
      command: process.execPath,
      args: ['-e', ''],
      sandbox: { rules: [] },
      onExit: () => {},
    }),
    /sandbox is only supported on Linux/,
  );
  assert.throws(
    () => new Pty({
      command: process.execPath,
      args: ['-e', ''],
      cgroupPath: '/sys/fs/cgroup/test',
      onExit: () => {},
    }),
    /cgroup_path is only supported on Linux/,
  );
  assert.throws(
    () => new Pty({
      command: process.execPath,
      args: ['-e', ''],
      apparmorProfile: 'unconfined',
      onExit: () => {},
    }),
    /apparmor is only supported on Linux/,
  );
  assert.throws(
    () => new Pty({
      command: process.execPath,
      args: ['-e', ''],
      newCgroupNamespace: true,
      onExit: () => {},
    }),
    /new_cgroup_namespace is only supported on Linux/,
  );
  assert.throws(
    () => new Pty({
      command: process.execPath,
      args: ['-e', ''],
      pipeOutput: true,
      interactive: true,
      onExit: () => {},
    }),
    /cannot enable pipe_output with interactive/,
  );
  assert.throws(() => getSandboxBinaryPath(), /only available on Linux x64/);

  const envs = { PATH: process.env.PATH ?? '', PORT_TEST_ENV: 'ohos-env' };

  const basic = await spawnPty(Pty, {
    command: process.execPath,
    args: ['-e', "console.log('ENV:' + process.env.PORT_TEST_ENV); console.log('CWD:' + process.cwd()); process.exit(17);"],
    envs,
    dir: projectDir,
  });
  assert.equal(basic.error, null);
  assert.equal(basic.code, 17);
  assert.ok(basic.pid > 0);
  assert.match(basic.output, /ENV:ohos-env/);
  assert.ok(basic.output.includes(`CWD:${realpathSync(projectDir)}`), `unexpected cwd output: ${basic.output}`);

  const written = await spawnPty(Pty, {
    command: process.execPath,
    args: ['-e', "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => { console.log('ECHO:' + line); process.exit(0); });"],
    envs,
  }, (pty) => {
    pty.write.write('hello-pty\n');
  });
  assert.equal(written.error, null);
  assert.equal(written.code, 0);
  assert.match(written.output, /ECHO:hello-pty/);

  let resized = false;
  const resize = await spawnPty(Pty, {
    command: process.execPath,
    args: ['-e', "console.log('SIZE:' + process.stdout.columns + 'x' + process.stdout.rows); process.on('SIGWINCH', () => { console.log('SIZE:' + process.stdout.columns + 'x' + process.stdout.rows); if (process.stdout.rows === 60) process.exit(0); }); setTimeout(() => process.exit(2), 5000);"],
    envs,
    size: { rows: 24, cols: 80 },
  }, (pty, getOutput) => {
    const interval = setInterval(() => {
      if (!resized && getOutput().includes('SIZE:80x24')) {
        resized = true;
        clearInterval(interval);
        pty.resize({ rows: 60, cols: 100 });
      }
    }, 20);
    return () => clearInterval(interval);
  });
  assert.equal(resize.error, null);
  assert.equal(resize.code, 0);
  assert.match(resize.output, /SIZE:80x24/);
  assert.match(resize.output, /SIZE:100x60/);

  const piped = await spawnPty(Pty, {
    command: process.execPath,
    args: ['-e', "console.log('PIPE-OUT'); console.error('PIPE-ERR'); process.exit(5);"],
    envs,
    pipeOutput: true,
  });
  assert.equal(piped.error, null);
  assert.equal(piped.code, 5);
  assert.match(piped.output, /PIPE-OUT/);
  assert.match(piped.output, /PIPE-ERR/);

  const nonInteractive = await spawnPty(Pty, {
    command: process.execPath,
    args: ['-e', "console.log('TTY:' + Boolean(process.stdin.isTTY) + ':' + Boolean(process.stdout.isTTY));"],
    envs,
    interactive: false,
  });
  assert.equal(nonInteractive.error, null);
  assert.equal(nonInteractive.code, 0);
  assert.match(nonInteractive.output, /TTY:false:true/);

  const synthetic = await spawnPty(Pty, {
    command: process.execPath,
    args: ['-e', "process.stdout.write('A\\u001b]7878\\u001b\\\\B');"],
    envs,
  });
  assert.equal(synthetic.error, null);
  assert.equal(synthetic.code, 0);
  assert.match(synthetic.output, /AB/);
  assert.ok(!synthetic.output.includes('\x1b]7878\x1b\\'), 'synthetic EOF sequence must be filtered');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      binding: 'ruspty.openharmony-arm64.node',
      ptySpawn: true,
      exitCode: 17,
      stdin: true,
      resize: true,
      pipeOutput: true,
      nonInteractive: true,
      syntheticEof: true,
      closeOnExec: true,
      sandboxUnsupported: true,
    },
    assets: [],
  };
}
