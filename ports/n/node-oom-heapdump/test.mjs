// @test-platforms: openharmony
// @test-platform-reason: This port ships only the source-built OpenHarmony arm64 native addon and removes node-pre-gyp install-time downloads; upstream publishes desktop bindings through version-keyed GitHub release assets, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';

const upstream = 'node-oom-heapdump';
const portPackage = '@ohos-npm-ports/node-oom-heapdump';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function verifyElfAddon(addonPath) {
  const stat = lstatSync(addonPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'native addon must be a regular file');
  assert.ok(stat.size > 0, 'native addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'native addon must not be executable');
  const bytes = readFileSync(addonPath);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'native addon must be ELF');
  assert.equal(bytes[4], 2, 'native addon must be ELF64');
  assert.equal(bytes[5], 1, 'native addon must be little-endian');
  assert.equal(bytes.readUInt16LE(18), 183, 'native addon must target AArch64');
  assert.ok(bytes.includes(Buffer.from('.note.ohos.ident')), 'native addon must be linked for OpenHarmony');
}

export default async function test({
  requirePackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const addonPath = join(packageRoot, 'build', 'Release', 'node_oom_heapdump_native.node');
  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.binary, undefined, 'node-pre-gyp binary metadata must be removed');
    for (const script of ['install', 'rebuild']) {
      assert.equal(pkg.scripts?.[script], undefined, `unexpected lifecycle script: ${script}`);
    }
    for (const name of ['@mapbox/node-pre-gyp', 'nan']) {
      assert.equal(pkg.dependencies?.[name], undefined, `unexpected build dependency: ${name}`);
    }
    for (const name of ['bindings', 'chrome-remote-interface', 'require-main-filename', 'ws']) {
      assert.equal(typeof pkg.dependencies?.[name], 'string', `missing runtime dependency: ${name}`);
    }
    assert.deepEqual(pkg.files, [
      'index.js',
      'lib',
      'tests',
      'build/Release/node_oom_heapdump_native.node',
      'LICENSE',
      'README.md',
      'CHANGELOG.md',
    ]);
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not be published');
    assert.equal(existsSync(join(packageRoot, 'node_modules')), false, 'node_modules must not be published');
    assert.ok(existsSync(addonPath), `missing packaged OpenHarmony native addon: ${addonPath}`);
    verifyElfAddon(addonPath);
    const native = requirePackage(addonPath);
    assert.equal(typeof native.call, 'function');
    assert.match(Function.prototype.toString.call(native.call), /\[native code\]/);
  }

  const tempRoot = mkdtempSync(join(projectDir, '.node-oom-heapdump-test-'));
  try {
    const api = requirePackage(upstream);
    assert.equal(typeof api, 'function');

    let instance;
    if (mode === 'overrides') {
      const warn = console.warn;
      const log = console.log;
      console.warn = () => {};
      console.log = () => {};
      instance = api({
        heapdumpOnOOM: true,
        path: join(tempRoot, 'hook-snapshot'),
        port: 9229,
      });
      console.warn = warn;
      console.log = log;
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        loaded.some((file) => file.endsWith('/build/Release/node_oom_heapdump_native.node')),
        `bindings loader did not select the packaged addon: ${loaded.join(', ')}`,
      );
      assert.equal(
        api({ heapdumpOnOOM: false }),
        instance,
        'package API must remain a singleton instance',
      );
    } else {
      instance = api({ heapdumpOnOOM: false, port: 9229 });
    }

    assert.throws(() => instance.deleteHeapSnapshot(''), /Invalid file path/);
    assert.throws(
      () => instance.deleteHeapSnapshot(join(tempRoot, 'snapshot.txt')),
      /expected a \.heapsnapshot file/,
    );
    assert.throws(
      () => instance.deleteHeapSnapshot('../escape.heapsnapshot'),
      /path traversal is not allowed/,
    );
    assert.throws(
      () => instance.deleteCpuProfile(join(tempRoot, 'profile.txt')),
      /expected a \.cpuprofile file/,
    );
    assert.throws(
      () => instance.deleteCpuProfile('../escape.cpuprofile'),
      /path traversal is not allowed/,
    );
    await assert.rejects(
      instance.deleteHeapSnapshot(join(tempRoot, 'missing.heapsnapshot')),
      /File not found/,
    );

    const outDir = join(tempRoot, 'artifacts');
    mkdirSync(outDir);
    const onDemandScript = join(tempRoot, 'on-demand.cjs');
    writeFileSync(onDemandScript, `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const api = require(process.argv[2]);
const outDir = process.argv[3];
const port = Number(process.argv[4]);
const instance = api({ heapdumpOnOOM: false, port });
(async () => {
  const snapshotBase = path.join(outDir, 'requested-snapshot');
  const first = instance.createHeapSnapshot(snapshotBase);
  let busyMessage = '';
  try {
    await instance.createHeapSnapshot(path.join(outDir, 'concurrent-snapshot'));
  } catch (error) {
    busyMessage = error.message;
  }
  const snapshotPath = await first;
  assert.equal(snapshotPath, snapshotBase + '.heapsnapshot');
  assert.match(busyMessage, /already being created/);
  const snapshotBytes = fs.readFileSync(snapshotPath);
  assert.ok(snapshotBytes.length > 1024);
  assert.ok(snapshotBytes.subarray(0, 64).toString().startsWith('{"snapshot"'));
  const snapshotHeader = snapshotBytes.subarray(0, 11).toString();
  const deletedSnapshot = await instance.deleteHeapSnapshot(snapshotPath);
  assert.equal(deletedSnapshot, snapshotPath);
  assert.equal(fs.existsSync(snapshotPath), false);
  const cpuBase = path.join(outDir, 'requested-profile');
  const cpuPath = await instance.createCpuProfile(cpuBase, 200);
  assert.equal(cpuPath, cpuBase + '.cpuprofile');
  const profile = JSON.parse(fs.readFileSync(cpuPath, 'utf8'));
  assert.ok(Array.isArray(profile.nodes) && profile.nodes.length > 0);
  assert.ok(Array.isArray(profile.samples));
  assert.ok(typeof profile.startTime === 'number' && typeof profile.endTime === 'number');
  assert.ok(profile.endTime >= profile.startTime);
  const deletedProfile = await instance.deleteCpuProfile(cpuPath);
  assert.equal(deletedProfile, cpuPath);
  assert.equal(fs.existsSync(cpuPath), false);
  console.log('__RESULT__' + JSON.stringify({
    snapshotHeader,
    snapshotDeleted: true,
    cpuProfileNodes: profile.nodes.length > 0,
    cpuProfileDeleted: true,
    busyRejected: true,
  }));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`);
    const port = await freePort();
    const onDemand = run(
      process.execPath,
      [`--inspect=${port}`, onDemandScript, packageRoot, outDir, String(port)],
      { cwd: projectDir, capture: true, timeout: 60000 },
    );
    const resultLine = onDemand.stdout
      .split('\n')
      .find((line) => line.startsWith('__RESULT__'));
    assert.ok(
      resultLine,
      `missing on-demand API result: ${onDemand.stdout}\n${onDemand.stderr}`,
    );
    const summary = JSON.parse(resultLine.slice('__RESULT__'.length));
    assert.deepEqual(summary, {
      snapshotHeader: '{"snapshot"',
      snapshotDeleted: true,
      cpuProfileNodes: true,
      cpuProfileDeleted: true,
      busyRejected: true,
    });

    const oomScript = join(tempRoot, 'oom.cjs');
    writeFileSync(oomScript, `
const path = require('node:path');
const api = require(process.argv[2]);
const outDir = process.argv[3];
const addTimestamp = process.argv[4] === 'timestamp';
api({
  heapdumpOnOOM: true,
  path: path.join(outDir, addTimestamp ? 'oom-timestamp' : 'oom'),
  addTimestamp,
});
function LeakingClass() {}
const leaks = [];
setInterval(() => {
  for (let i = 0; i < 10000; i += 1) leaks.push(new LeakingClass());
}, 10);
`);
    const runOom = (name) => run(
      process.execPath,
      ['--max_old_space_size=16', oomScript, packageRoot, outDir, name],
      { cwd: projectDir, capture: true, timeout: 120000, allowExitCodes: [1] },
    );

    const plainOom = runOom('plain');
    assert.match(plainOom.stderr, /Generating Heapdump/);
    assert.match(plainOom.stderr, /Done! Exiting process now\./);
    const plainPath = join(outDir, 'oom.heapsnapshot');
    assert.ok(existsSync(plainPath), `missing OOM heap snapshot: ${plainPath}`);
    const plainStat = lstatSync(plainPath);
    assert.ok(plainStat.isFile() && !plainStat.isSymbolicLink(), 'OOM snapshot must be a regular file');
    assert.ok(plainStat.size > 1024, 'OOM snapshot is too small');
    {
      const snapshot = JSON.parse(readFileSync(plainPath, 'utf8'));
      assert.ok(Array.isArray(snapshot.snapshot?.meta?.node_fields));
      assert.ok(snapshot.snapshot.meta.node_fields.includes('type'));
      assert.ok(Array.isArray(snapshot.nodes) && snapshot.nodes.length > 0);
      assert.ok(Array.isArray(snapshot.edges) && snapshot.edges.length > 0);
      assert.ok(Array.isArray(snapshot.strings) && snapshot.strings.length > 0);
    }
    rmSync(plainPath, { force: true });

    const stampedOom = runOom('timestamp');
    assert.match(stampedOom.stderr, /Generating Heapdump/);
    assert.match(stampedOom.stderr, /Done! Exiting process now\./);
    const stampedFiles = readdirSync(outDir)
      .filter((name) => name.startsWith('oom-timestamp') && name.endsWith('.heapsnapshot'));
    assert.equal(stampedFiles.length, 1, `expected one timestamped snapshot: ${stampedFiles.join(', ')}`);
    assert.match(stampedFiles[0], /^oom-timestamp-\d{8}T\d{6}\.heapsnapshot$/);
    assert.ok(
      !existsSync(join(outDir, 'oom-timestamp.heapsnapshot')),
      'timestamped OOM snapshot must include the timestamp',
    );
    const stampedPath = join(outDir, stampedFiles[0]);
    const stampedStat = lstatSync(stampedPath);
    assert.ok(stampedStat.isFile() && !stampedStat.isSymbolicLink(), 'timestamped snapshot must be regular');
    assert.ok(stampedStat.size > 1024, 'timestamped snapshot is too small');
    assert.ok(
      readFileSync(stampedPath).subarray(0, 64).toString().startsWith('{"snapshot"'),
      'timestamped snapshot must contain a V8 heap snapshot',
    );

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddon: true,
        nativeHook: true,
        oomSnapshot: true,
        timestampSnapshot: true,
        onDemandSnapshot: true,
        cpuProfile: true,
        deletion: true,
        busyGuard: true,
        inputValidation: true,
      },
      assets: [],
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
