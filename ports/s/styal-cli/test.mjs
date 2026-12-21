// @test-platforms: openharmony
// @test-platform-reason: Upstream 0.1.0 desktop platform packages bundle ffi-rs, @napi-rs/keyring, and fff-node with optionalDependencies that npm omits from the lock file, so the unmodified upstream baseline cannot complete npm ci on desktop; this port restricts the package to OpenHarmony arm64.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@styal/cli';
const portPackage = '@ohos-npm-ports/styal-cli';
const slotPackage = '@ohos-npm-ports/styal-cli-openharmony-arm64';

function assertAarch64Elf(file, executable) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  if (executable) assert.notEqual(stat.mode & 0o111, 0, `${file} must be executable`);
  else assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} is not 64-bit ELF`);
  assert.equal(header[5], 1, `${file} is not little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} is not AArch64 ELF`);
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose, rejectClose) => server.close((error) => (error ? rejectClose(error) : resolveClose())));
  return port;
}

async function waitForPairingUrl(server, timeoutMs = 60_000) {
  let output = '';
  const exited = once(server, 'exit');
  const pairing = await new Promise((resolvePairing, rejectPairing) => {
    const timer = setTimeout(() => rejectPairing(new Error(`server did not print a pairing URL:\n${output}`)), timeoutMs);
    const inspect = (chunk) => {
      output += chunk;
      const match = /Pairing URL: (https?:\/\/\S+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolvePairing(new URL(match[1]));
      }
    };
    server.stdout.on('data', inspect);
    server.stderr.on('data', inspect);
    server.once('error', (error) => {
      clearTimeout(timer);
      rejectPairing(error);
    });
    server.once('exit', (code, signal) => {
      clearTimeout(timer);
      rejectPairing(new Error(`server exited before pairing (${code ?? signal}):\n${output}`));
    });
  });
  return { pairing, output: () => output, exited };
}

async function stopServer(server, exited) {
  if (server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM');
    const timeout = setTimeout(() => server.kill('SIGKILL'), 10_000);
    try {
      await exited;
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function exerciseServer({ binPath, port, projectRoot, stateDir, env, title, version }) {
  const origin = `http://127.0.0.1:${port}`;
  const server = spawn(
    process.execPath,
    [binPath, 'serve', '--host', '127.0.0.1', '--port', String(port), '--no-browser', '--base-dir', stateDir],
    { cwd: projectRoot, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const { pairing, exited } = await waitForPairingUrl(server);
  try {
    const index = await fetch(origin);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /<html/i);
    const descriptor = await fetch(`${origin}/.well-known/t3/environment`).then((response) => response.json());
    assert.equal(descriptor.serverVersion, version);
    assert.equal(descriptor.serverPackageName, '@styal/cli');
    const token = new URLSearchParams(pairing.hash.slice(1)).get('token');
    assert.ok(token);
    const session = await fetch(`${origin}/api/auth/browser-session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ credential: token }),
    });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).authenticated, true);
    const cookie = session.headers.getSetCookie().map((entry) => entry.split(';')[0]).join('; ');
    assert.ok(cookie);
    const snapshot = await fetch(`${origin}/api/orchestration/snapshot`, { headers: { cookie } });
    assert.equal(snapshot.status, 200);
    const data = await snapshot.json();
    assert.ok(data.projects.some((entry) => entry.title === title));
  } finally {
    await stopServer(server, exited);
  }
}

async function checkNativeSlot(slotManifestPath, projectRoot) {
  const slotRoot = dirname(slotManifestPath);
  const slotRequire = createRequire(slotManifestPath);
  assert.equal(typeof slotRequire('ffi-rs').open, 'function');
  const keyring = slotRequire('@napi-rs/keyring');
  assert.equal(typeof keyring.Entry, 'function');
  assert.equal(typeof keyring.AsyncEntry, 'function');

  const pty = slotRequire('node-pty');
  await new Promise((resolvePty, rejectPty) => {
    let output = '';
    const timer = setTimeout(() => rejectPty(new Error(`node-pty timed out with output: ${output}`)), 10_000);
    const terminal = pty.spawn('/bin/sh', ['-c', 'printf styal-terminal-ok'], {
      cwd: projectRoot,
      cols: 80,
      rows: 24,
    });
    terminal.onData((chunk) => {
      output += chunk;
    });
    terminal.onExit(({ exitCode }) => {
      clearTimeout(timer);
      try {
        assert.equal(exitCode, 0);
        assert.match(output, /styal-terminal-ok/);
        resolvePty();
      } catch (error) {
        rejectPty(error);
      }
    });
  });

  const fffUrl = pathToFileURL(join(slotRoot, 'node_modules/@ff-labs/fff-node/dist/src/index.js')).href;
  const { FileFinder, findBinary } = await import(fffUrl);
  assert.ok(findBinary().includes('fff-bin-openharmony-arm64'));
  const created = FileFinder.create({
    basePath: projectRoot,
    disableMmapCache: true,
    disableContentIndexing: false,
    aiMode: false,
  });
  assert.equal(created.ok, true, created.error);
  const finder = created.value;
  try {
    const ready = await finder.waitForIndexReady(15_000);
    assert.equal(ready.ok, true, ready.error);
    assert.equal(ready.value, true);
    const search = finder.fileSearch('example', { pageSize: 10 });
    assert.equal(search.ok, true, search.error);
    assert.ok(search.value.items.some((item) => item.relativePath === 'src/example.ts'));
    const grep = finder.grep('needle', { mode: 'plain', pageSize: 10 });
    assert.equal(grep.ok, true, grep.error);
    assert.ok(grep.value.items.some((item) => item.relativePath === 'src/example.ts'));
  } finally {
    finder.destroy();
  }
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  run,
  resolvePackage,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const optional = pkg.optionalDependencies ?? {};
  if (mode === 'overrides') {
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(optional[slotPackage], `${version}-${revision}`);
    for (const [name, range] of Object.entries(optional)) {
      if (name === slotPackage) continue;
      assert.ok(name.startsWith('@styal/cli-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `${name} drifted from upstream`);
    }
    const launcher = readFileSync(join(packageRoot, 'bin/styal.js'), 'utf8');
    const legacyLauncher = readFileSync(join(packageRoot, 'dist/bin.mjs'), 'utf8');
    for (const source of [launcher, legacyLauncher]) {
      assert.ok(source.includes('openharmony-arm64'));
      assert.ok(source.includes(slotPackage));
    }
  }

  const scratch = mkdtempSync(join(tmpdir(), 'styal-port-test-'));
  const projectRoot = join(scratch, 'project');
  const stateDir = join(scratch, 'state');
  const homeDir = join(scratch, 'home');
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(join(projectRoot, 'README.md'), 'styal OpenHarmony port verification\n');
  writeFileSync(join(projectRoot, 'src/example.ts'), 'export const answer = "needle";\n');
  const env = { ...process.env, HOME: homeDir, USERPROFILE: homeDir, STYAL_HOME: stateDir, NO_COLOR: '1' };
  if (process.platform === 'openharmony') env.PATH = '';
  const binPath = join(packageRoot, 'bin/styal.js');
  const title = 'OpenHarmony port verification';

  try {
    const versionResult = run(process.execPath, [binPath, '--version'], {
      cwd: projectRoot,
      env,
      capture: true,
    });
    assert.match(versionResult.stdout, new RegExp(`^styal v${version.replaceAll('.', '\\.')}\\s*$`));

    const helpResult = run(process.execPath, [binPath, '--help'], {
      cwd: projectRoot,
      env,
      capture: true,
    });
    assert.match(helpResult.stdout, /USAGE/);
    assert.match(helpResult.stdout, /styal <subcommand>/);

    const databasePath = join(stateDir, 'userdata/state.sqlite');
    const blocked = run(
      process.execPath,
      [binPath, '__service-preflight', '--database-path', databasePath, '--launcher-protocol', '3'],
      { cwd: projectRoot, env, capture: true },
    );
    assert.equal(JSON.parse(blocked.stdout).status, 'blocked');
    const ready = run(
      process.execPath,
      [binPath, '__service-preflight', '--database-path', databasePath, '--launcher-protocol', '4'],
      { cwd: projectRoot, env, capture: true },
    );
    const readyJson = JSON.parse(ready.stdout);
    assert.equal(readyJson.status, 'ready');
    assert.equal(readyJson.launcherProtocol, 4);

    run(
      process.execPath,
      [binPath, 'project', 'add', projectRoot, '--title', title, '--base-dir', stateDir],
      { cwd: projectRoot, env, capture: true },
    );

    const port = await unusedPort();
    await exerciseServer({ binPath, port, projectRoot, stateDir, env, title, version });
    await exerciseServer({ binPath, port, projectRoot, stateDir, env, title, version });
    assert.ok(statSync(join(stateDir, 'userdata/state.sqlite')).size > 0);

    let nativeSlot = false;
    if (process.platform === 'openharmony' && mode === 'overrides') {
      let slotManifestPath;
      try {
        slotManifestPath = createRequire(manifestPath).resolve(`${slotPackage}/package.json`);
      } catch {
        slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
      }
      assert.ok(existsSync(slotManifestPath), 'OpenHarmony slot package is not installed');
      const slotRoot = dirname(slotManifestPath);
      const slotPkg = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotPkg.name, slotPackage);
      assert.equal(slotPkg.version, `${version}-${revision}`);
      assert.deepEqual(slotPkg.os, ['openharmony']);
      assert.deepEqual(slotPkg.cpu, ['arm64']);
      for (const file of ['styal', 'client', 'resource-monitor', 'node_modules']) {
        assert.ok(slotPkg.files.includes(file), `slot files must include ${file}`);
      }
      assertAarch64Elf(join(slotRoot, 'styal'), true);
      assert.ok(readFileSync(join(slotRoot, 'styal')).includes(Buffer.from('NODE_SEA_BLOB')));
      assertAarch64Elf(join(slotRoot, 'resource-monitor/openharmony-arm64/styal-resource-monitor'), true);
      assertAarch64Elf(join(slotRoot, 'node_modules/ffi-rs/ffi-rs.openharmony-arm64.node'), false);
      assertAarch64Elf(join(slotRoot, 'node_modules/@napi-rs/keyring/keyring.openharmony-arm64.node'), false);
      assertAarch64Elf(join(slotRoot, 'node_modules/@ff-labs/fff-bin-openharmony-arm64/libfff_c.so'), false);
      assertAarch64Elf(join(slotRoot, 'node_modules/node-pty/prebuilds/openharmony-arm64/pty.node'), false);
      assert.equal(existsSync(join(slotRoot, 'resource-monitor/linux-arm64')), false);
      await checkNativeSlot(slotManifestPath, projectRoot);
      nativeSlot = true;
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        cliVersion: true,
        help: true,
        preflight: true,
        projectAdd: true,
        server: true,
        auth: true,
        snapshot: true,
        persistence: true,
        nativeSlot,
      },
      assets: [],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
