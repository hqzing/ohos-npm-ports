import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = 'xprofiler';
const portPackage = '@ohos-npm-ports/xprofiler';

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(predicate, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ''}`);
}

function waitForMessage(child, predicate, timeoutMs, diagnostics) {
  return new Promise((resolvePromise, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
    };
    const onMessage = (message) => {
      if (!predicate(message)) return;
      cleanup();
      resolvePromise(message);
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`Child exited before ready (${code}/${signal})\n${diagnostics()}`));
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for child message\n${diagnostics()}`));
    }, timeoutMs);
    child.on('message', onMessage);
    child.on('exit', onExit);
    child.on('error', onError);
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return null;
  const exited = new Promise((resolvePromise) => {
    child.once('exit', (code, signal) => resolvePromise({ code, signal }));
  });
  try {
    child.send({ exit: true });
  } catch {
    child.kill('SIGKILL');
  }
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  const info = await exited;
  clearTimeout(timer);
  return info;
}

function assertAarch64Elf(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony addon must be ELF64');
  assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseOutputPath(output, label) {
  const line = output.split(/\r?\n/).find((entry) => entry.includes(label));
  assert.ok(line, `missing "${label}" in output:\n${output}`);
  const filepath = line.slice(line.indexOf(label) + label.length).trim();
  assert.ok(filepath.length > 0, `empty path in output:\n${output}`);
  return filepath;
}

async function waitForJson(file, timeoutMs = 20000) {
  return waitFor(() => {
    if (!existsSync(file) || statSync(file).size === 0) return false;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return false;
    }
  }, timeoutMs, `valid JSON file ${file}`);
}

const appSource = `'use strict';
const http = require('node:http');
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const xprofiler = require(process.env.XPROFILER_TEST_MODULE);

xprofiler.start({
  log_dir: process.env.XPROFILER_TEST_LOG_DIR,
  log_interval: 1,
  log_level: 2,
  log_type: 0,
  patch_http: true,
  patch_http_timeout: 1,
  enable_http_profiling: true,
  enable_auto_incr_heap_limit: false,
});
xprofiler.info('port-test', 'marker-info');
xprofiler.error('port-test', 'marker-error');
xprofiler.debug('port-test', 'marker-debug');

function busySpin() {
  const until = Date.now() + 8;
  let value = 0;
  while (Date.now() < until) value += Math.sqrt(value + 1);
  return value;
}
const busyTimer = setInterval(() => {
  busySpin();
}, 12);
busyTimer.unref();

const retained = [];
const allocTimer = setInterval(() => {
  retained.push({ marker: \`ohos-\${retained.length}\`, data: Buffer.alloc(4096) });
  if (retained.length > 200) retained.splice(0, 100);
}, 20);
allocTimer.unref();
let gcTimer = null;
if (typeof global.gc === 'function') {
  gcTimer = setInterval(() => global.gc(), 150);
  gcTimer.unref();
}

const server = http.createServer((request, response) => {
  response.statusCode = 200;
  response.end('ok');
});
const worker = new Worker(path.join(__dirname, 'worker.cjs'), { env: process.env });

let workerReady = false;
let httpReady = false;
let announced = false;
function announceReady() {
  if (!workerReady || !httpReady || announced) return;
  announced = true;
  process.send({ ready: true, httpPort: server.address().port });
}

worker.on('message', (message) => {
  if (message === 'ready') {
    workerReady = true;
    announceReady();
  }
});

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  for (let index = 0; index < 3; index++) {
    await new Promise((resolvePromise, reject) => {
      const request = http.get({ host: '127.0.0.1', port, path: \`/ping-\${index}\` }, (response) => {
        response.resume();
        response.on('end', resolvePromise);
      });
      request.on('error', reject);
    });
  }
  httpReady = true;
  announceReady();
});

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(busyTimer);
  clearInterval(allocTimer);
  if (gcTimer) clearInterval(gcTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('message', (message) => {
  if (!message || !message.exit) return;
  worker.once('exit', shutdown);
  worker.postMessage('exit');
  setTimeout(() => worker.terminate(), 1500).unref();
});
`;

const workerSource = `'use strict';
const { parentPort } = require('node:worker_threads');
const xprofiler = require(process.env.XPROFILER_TEST_MODULE);

xprofiler.start({
  log_dir: process.env.XPROFILER_TEST_LOG_DIR,
  log_interval: 60,
  log_level: 0,
  log_type: 0,
  patch_http: false,
});
parentPort.postMessage('ready');
parentPort.on('message', (message) => {
  if (message === 'exit') process.exit(0);
});
setInterval(() => {}, 1000);
`;

const alinodeSource = `'use strict';
const xprofiler = require(process.env.XPROFILER_TEST_MODULE);

xprofiler({
  log_dir: process.env.XPROFILER_TEST_LOG_DIR,
  log_level: 0,
  log_type: 0,
  log_format_alinode: true,
});
xprofiler.info('port-test', 'marker-alinode');
`;

export default async function test({
  requirePackage,
  resolvePackage,
  projectDir,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'xprofiler.js');
    assert.equal(pkg.bin?.xprofctl, 'bin/xprofctl');
    assert.equal(pkg.scripts?.install, 'node scripts/install.js');
    assert.equal(pkg.scripts?.prepare, undefined, 'prepare must not run on install');
    assert.ok(Array.isArray(pkg.files), 'published package must declare files');
    for (const file of [
      'prebuilds/openharmony-arm64/xprofiler.node',
      'scripts/install.js',
      'xprofiler.js',
      'lib',
      'bin',
      'src',
      'binding.gyp',
    ]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    for (const dependency of ['@mapbox/node-pre-gyp', 'moment', 'nan', 'uuid', 'yargs']) {
      assert.ok(pkg.dependencies?.[dependency], `missing runtime dependency: ${dependency}`);
    }
    if (process.platform === 'openharmony') {
      const prebuilt = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'xprofiler.node');
      assert.ok(existsSync(prebuilt), 'missing OpenHarmony arm64 prebuilt addon');
      assert.ok(!existsSync(join(packageRoot, 'build')), 'OpenHarmony install must not leave a build tree');
      const stat = lstatSync(prebuilt);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
      assert.equal(stat.mode & 0o111, 0, 'native addon must not be executable');
      assertAarch64Elf(prebuilt);
    }
  }

  const xprofiler = requirePackage(upstream);
  assert.equal(typeof xprofiler, 'function');
  for (const name of [
    'start',
    'setConfig',
    'getXprofilerConfig',
    'info',
    'error',
    'debug',
    'runLogBypass',
    'runCommandsListener',
    'setHooks',
    'initMallopt',
  ]) {
    assert.equal(typeof xprofiler[name], 'function', `missing xprofiler.${name}`);
  }

  if (process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const prebuilt = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'xprofiler.node');
    const loaded = Object.keys(projectRequire.cache).map((file) => resolve(file));
    assert.ok(
      loaded.includes(resolve(prebuilt)),
      `OpenHarmony loader did not select the packaged xprofiler addon: ${loaded.join(', ')}`,
    );
  }

  const testRoot = mkdtempSync(join(tmpdir(), 'xpf-'));
  const logDir = join(testRoot, 'logs');
  const homeDir = join(testRoot, 'home');
  const alinodeLogDir = join(testRoot, 'alinode-logs');
  const alinodeHomeDir = join(testRoot, 'alinode-home');
  for (const directory of [logDir, homeDir, alinodeLogDir, alinodeHomeDir]) {
    mkdirSync(directory, { recursive: true });
  }

  const appPath = join(testRoot, 'app.cjs');
  const workerPath = join(testRoot, 'worker.cjs');
  const alinodePath = join(testRoot, 'alinode.cjs');
  writeFileSync(appPath, appSource);
  writeFileSync(workerPath, workerSource);
  writeFileSync(alinodePath, alinodeSource);

  const baseEnv = { ...process.env };
  for (const key of Object.keys(baseEnv)) {
    if (key.startsWith('XPROFILER_') || key.startsWith('UNIT_TEST_')) delete baseEnv[key];
  }
  const modulePath = join(packageRoot, typeof pkg.main === 'string' ? pkg.main : 'xprofiler.js');
  const childEnv = {
    ...baseEnv,
    XPROFILER_TEST_MODULE: modulePath,
    XPROFILER_TEST_LOG_DIR: logDir,
    XPROFILER_PREFIX: homeDir,
  };
  const xctlEnv = {
    ...baseEnv,
    XPROFILER_PREFIX: homeDir,
  };

  const child = fork(appPath, [], {
    cwd: projectDir,
    env: childEnv,
    execArgv: ['--expose-gc'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const diagnostics = () => `stdout:\n${stdout}\nstderr:\n${stderr}`;

  let exitInfo = null;
  try {
    const ready = await waitForMessage(child, (message) => message && message.ready, 20000, diagnostics);
    assert.equal(typeof ready.httpPort, 'number');

    const registryFile = join(homeDir, '.xprofiler');
    await waitFor(() => {
      if (!existsSync(registryFile)) return false;
      return readFileSync(registryFile, 'utf8').includes(`${child.pid}\u0000${logDir}`);
    }, 5000, '~/.xprofiler registry entry');

    const xctlPath = join(packageRoot, pkg.bin.xprofctl);
    const xctl = (args) => {
      const result = run(process.execPath, [xctlPath, ...args], {
        cwd: projectDir,
        env: xctlEnv,
        capture: true,
        timeout: 20000,
      });
      assert.ok(!result.stdout.includes('执行命令失败'), result.stdout);
      assert.ok(!result.stdout.includes('操作出错'), result.stdout);
      assert.ok(!result.stderr.includes('操作出错'), result.stderr);
      return result.stdout;
    };
    const pid = String(child.pid);

    const versionOutput = xctl(['check_version', '-p', pid]);
    assert.ok(versionOutput.includes(`v${version}`), versionOutput);
    const configOutput = xctl(['get_config', '-p', pid]);
    assert.ok(configOutput.includes(`log_dir: ${logDir}`), configOutput);
    assert.ok(configOutput.includes('log_level: 2'), configOutput);
    const setConfigOutput = xctl(['set_config', '-p', pid, '--log_level', '0']);
    assert.ok(setConfigOutput.includes('log_level: 0'), setConfigOutput);
    assert.ok(xctl(['get_config', '-p', pid]).includes('log_level: 0'));
    const environmentsOutput = xctl(['list_environments', '-p', pid]);
    assert.match(environmentsOutput, /线程\(tid \d+\): 主线程/);
    assert.match(environmentsOutput, /线程\(tid \d+\): Worker 线程/);

    assert.match(xctl(['start_cpu_profiling', '-p', pid]), /开始进行 CPU 采样/);
    await delay(500);
    const cpuFile = parseOutputPath(
      xctl(['stop_cpu_profiling', '-p', pid]),
      'CPU profiling 文件路径:',
    );
    const cpuProfile = await waitForJson(cpuFile);
    assert.equal(cpuProfile.typeId, 'xprofiler-cpu-profile');
    assert.equal(cpuProfile.title, 'xprofiler');
    assert.ok(Array.isArray(cpuProfile.nodes) && cpuProfile.nodes.length > 1);
    assert.ok(Array.isArray(cpuProfile.samples) && cpuProfile.samples.length > 0);
    assert.ok(cpuProfile.startTime > 0 && cpuProfile.endTime >= cpuProfile.startTime);

    assert.match(xctl(['start_heap_profiling', '-p', pid]), /开始进行 Heap 采样/);
    await delay(400);
    const heapFile = parseOutputPath(
      xctl(['stop_heap_profiling', '-p', pid]),
      'Heap profiling 文件路径:',
    );
    const heapProfile = await waitForJson(heapFile);
    assert.equal(heapProfile.head?.callFrame?.functionName, '(root)');
    assert.equal(typeof heapProfile.head?.selfSize, 'number');

    assert.match(xctl(['start_gc_profiling', '-p', pid]), /开始进行 gc 采样/);
    await delay(600);
    const gcFile = parseOutputPath(
      xctl(['stop_gc_profiling', '-p', pid]),
      'GC profiling 文件路径:',
    );
    const gcProfile = await waitForJson(gcFile);
    assert.ok(gcProfile.startTime > 0 && gcProfile.stopTime > 0);
    assert.ok(Array.isArray(gcProfile.gc) && gcProfile.gc.length > 0, 'GC profile must contain GC events');
    for (const event of gcProfile.gc.slice(0, 5)) {
      assert.match(event.type, /^(scavenge|marksweep|marking|weakcallbacks)$/);
    }

    const heapdumpFile = parseOutputPath(
      xctl(['heapdump', '-p', pid]),
      'Heapdump 文件路径:',
    );
    const heapdump = await waitForJson(heapdumpFile, 30000);
    assert.ok(heapdump.snapshot?.meta?.node_fields?.length > 0);
    assert.ok(Array.isArray(heapdump.nodes) && heapdump.nodes.length > 0);
    assert.ok(Array.isArray(heapdump.strings) && heapdump.strings.length > 0);

    const reportFile = parseOutputPath(
      xctl(['diag_report', '-p', pid]),
      '诊断报告文件路径:',
    );
    const report = await waitForJson(reportFile);
    assert.equal(Number(report.pid), Number(child.pid));
    assert.equal(Number(report.thread_id), 0);
    assert.equal(report.nodeVersion, process.version);
    assert.ok(report.heapStatistics && typeof report.heapStatistics === 'object');
    assert.ok(Array.isArray(report.jsStacks));

    const logText = await waitFor(() => {
      const files = readdirSync(logDir);
      const infoFile = files.find((file) => /^xprofiler-\d{8}\.log$/.test(file));
      if (!infoFile) return false;
      const content = readFileSync(join(logDir, infoFile), 'utf8');
      return content.includes('] [memory] [') ? content : false;
    }, 15000, 'periodic xprofiler performance log');
    assert.ok(logText.includes('marker-info'));
    assert.ok(logText.includes('] [cpu] ['));
    assert.ok(logText.includes('] [memory] ['));
    assert.ok(logText.includes('] [gc] ['));
    assert.ok(logText.includes('] [uv] ['));
    assert.ok(logText.includes('] [http] ['));
    assert.match(logText, /http_response_sent: [1-9]\d*/);
    assert.match(logText, /res__200: 3\b/);
    const expectedVersions = [...new Set([version, pkg.version])].map(escapeRegExp);
    assert.match(
      logText,
      new RegExp(`\\[info\\] \\[port-test\\] \\[\\d+\\] \\[0\\] \\[(?:${expectedVersions.join('|')})\\] marker-info`),
    );
    const logFiles = readdirSync(logDir);
    const errorFile = logFiles.find((file) => /^xprofiler-error-\d{8}\.log$/.test(file));
    const debugFile = logFiles.find((file) => /^xprofiler-debug-\d{8}\.log$/.test(file));
    assert.ok(errorFile, 'missing error log file');
    assert.ok(debugFile, 'missing debug log file');
    assert.ok(readFileSync(join(logDir, errorFile), 'utf8').includes('marker-error'));
    assert.ok(readFileSync(join(logDir, debugFile), 'utf8').includes('marker-debug'));
  } catch (error) {
    error.message += `\n${diagnostics()}`;
    throw error;
  } finally {
    exitInfo = await stopChild(child);
  }
  if (exitInfo) {
    assert.equal(exitInfo.code, 0, `child process did not exit cleanly (${diagnostics()})`);
    assert.equal(exitInfo.signal, null);
  }

  const alinodeEnv = {
    ...baseEnv,
    XPROFILER_TEST_MODULE: modulePath,
    XPROFILER_TEST_LOG_DIR: alinodeLogDir,
    XPROFILER_PREFIX: alinodeHomeDir,
    XPROFILER_UNIT_TEST_SINGLE_MODULE: 'YES',
  };
  const alinodeResult = run(process.execPath, [alinodePath], {
    cwd: projectDir,
    env: alinodeEnv,
    capture: true,
    timeout: 20000,
  });
  assert.equal(alinodeResult.code, 0, alinodeResult.stderr);
  const alinodeFile = readdirSync(alinodeLogDir).find((file) => /^node-\d{8}\.log$/.test(file));
  assert.ok(alinodeFile, 'missing alinode format log file');
  const alinodeLog = readFileSync(join(alinodeLogDir, alinodeFile), 'utf8');
  assert.match(
    alinodeLog,
    new RegExp(`\\[info\\] \\[port-test\\] \\[\\d+\\] marker-alinode`),
  );
  assert.match(
    alinodeLog,
    /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}\] \[info\] \[port-test\] \[\d+\] marker-alinode/m,
  );

  rmSync(testRoot, { recursive: true, force: true });

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      configApi: true,
      logging: true,
      alinodeLogging: true,
      httpPatch: true,
      workerThreads: true,
      cpuProfiling: true,
      heapProfiling: true,
      gcProfiling: true,
      heapdump: true,
      diagnosticReport: true,
      xprofctl: true,
    },
    assets: [],
  };
}
