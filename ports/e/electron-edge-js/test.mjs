// @test-platforms: openharmony
// @test-platform-reason: The port ships a source-built OpenHarmony AArch64 addon and managed .NET 8 bootstrap; the runtime fetched for functional verification is linux-musl-arm64 and desktop packages keep the upstream prebuilt addons.
// @test-timeout: 900
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

const upstream = 'electron-edge-js';
const portPackage = '@ohos-npm-ports/electron-edge-js';
const runtimeVersion = '8.0.34';
const runtimeUrl =
  `https://builds.dotnet.microsoft.com/dotnet/Runtime/${runtimeVersion}/dotnet-runtime-${runtimeVersion}-linux-musl-arm64.tar.gz`;
const runtimeSha256 = 'a9f0c5955b2b0a844fa44d97c535fb93c1a77b19661964f06b60e92e4aed21e4';
const libstdcxxUrl =
  'https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/libstdc++-14.2.0-r6.apk';
const libstdcxxSha256 = '0d2f054057a4f932e985a129eccb79908b40964185139a0a609aed3032aba064';
const libgccUrl =
  'https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/libgcc-14.2.0-r6.apk';
const libgccSha256 = 'ba1835eec3ad8a120efd3d5020e561d53553a0513763a08f509e3ce6d4baa9ca';
const libssl3Url =
  'https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/libssl3-3.5.10-r0.apk';
const libssl3Sha256 = '2a45d4a4023329815c6fc1c4a18ad59584f00b9cd82a8d64b90519b1034ab399';
const libcrypto3Url =
  'https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/libcrypto3-3.5.10-r0.apk';
const libcrypto3Sha256 = 'a22ab2d4e0413ea6ac2d2050b84c7ac609b581d1ecdb3abbc86a350c5fc37c64';
const zlibUrl =
  'https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/zlib-1.4-r0.apk';
const zlibSha256 = '279972bab4f817182d9617984880bc29471f1d3016f92265be10d71e6f95ca74';

const childScript = String.raw`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const packageDir = process.argv[2];
const resultPath = process.argv[3];
const edge = require(packageDir);
assert.equal(typeof edge.func, 'function');
assert.equal(process.platform, 'openharmony');
assert.equal(process.versions.electron, undefined);
assert.equal(process.env.EDGE_USE_CORECLR, '1');
assert.equal(process.env.EDGE_BOOTSTRAP_DIR, path.join(packageDir, 'lib', 'bootstrap', 'bin', 'Release'));
const addonPath = path.resolve(
  packageDir,
  'lib',
  'native',
  'openharmony',
  'arm64',
  process.versions.node.split('.')[0],
  'edge_coreclr.node',
);
const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
assert.ok(shared.includes(addonPath.replaceAll('\\', '/')), 'OpenHarmony addon was not loaded: ' + shared.join(', '));

assert.throws(edge.func, /Specify the source code as string or provide an options object/);
assert.throws(() => edge.func(12), /Specify the source code as string or provide an options object/);
assert.throws(() => edge.func(12, 'somescript'), /The first argument must be a string identifying the language compiler to use/);
assert.throws(() => edge.func('idontexist', 'somescript'), /Unsupported language 'idontexist'/);
assert.throws(() => edge.func({}), /Provide DLL or source file name or .NET script literal as a string parameter, or specify an options object/);
assert.throws(
  () => edge.func({ assemblyFile: 'foo.dll', source: 'async (input) => { return null; }' }),
  /Provide either an asseblyFile or source property, but not both/,
);
assert.throws(() => edge.func('idontexist.dll'), /System.IO.FileNotFoundException/);

(async () => {
  const add7 = edge.func('async (input) => { return (int)input + 7; }');
  assert.equal(add7(35, true), 42);
  const asyncValue = await new Promise((resolve, reject) => {
    add7(35, (error, value) => error ? reject(error) : resolve(value));
  });
  assert.equal(asyncValue, 42);

  const functionSource = edge.func(function () {/*
    async (input) => { return ((string)input).ToUpper(); }
  */});
  const upper = await new Promise((resolve, reject) => {
    functionSource('openHarmony', (error, value) => error ? reject(error) : resolve(value));
  });
  assert.equal(upper, 'OPENHARMONY');

  const marshal = edge.func(
    'async (dynamic input) => {' +
    '  return new {' +
    '    text = (string)input.text,' +
    '    number = (int)input.number + 1,' +
    '    flag = !(bool)input.flag,' +
    '    items = ((object[])input.items).Length,' +
    '    bytes = (byte[])input.bytes' +
    '  };' +
    '}',
  );
  const payload = {
    text: 'OpenHarmony-你好',
    number: 41,
    flag: true,
    items: ['a', 'b', 'c'],
    bytes: Buffer.from([1, 2, 3, 4]),
  };
  const marshalled = await new Promise((resolve, reject) => {
    marshal(payload, (error, value) => error ? reject(error) : resolve(value));
  });
  assert.equal(marshalled.text, payload.text);
  assert.equal(marshalled.number, 42);
  assert.equal(marshalled.flag, false);
  assert.equal(marshalled.items, 3);
  assert.ok(Buffer.isBuffer(marshalled.bytes));
  assert.deepEqual([...marshalled.bytes], [1, 2, 3, 4]);

  const callbackFunc = edge.func(
    'using System;' +
    'using System.Threading.Tasks;' +
    'public class Startup {' +
    '  public async Task<object> Invoke(dynamic input) {' +
    '    Func<object, Task<object>> callback = (Func<object, Task<object>>)input.callback;' +
    '    var value = await callback("from-csharp");' +
    '    return "js-said:" + value.ToString();' +
    '  }' +
    '}',
  );
  const callbackResult = await new Promise((resolve, reject) => {
    callbackFunc({
      callback: (value, done) => done(null, 'hello ' + value),
    }, (error, value) => error ? reject(error) : resolve(value));
  });
  assert.equal(callbackResult, 'js-said:hello from-csharp');

  const failing = edge.func(
    'async (input) => { throw new System.InvalidOperationException("electron-edge-port-boom"); }',
  );
  await assert.rejects(
    new Promise((resolve, reject) => {
      failing('x', (error, value) => error ? reject(error) : resolve(value));
    }),
    /electron-edge-port-boom/,
  );

  const asyncOnly = edge.func(
    'async (input) => { return await System.Threading.Tasks.Task.Run(() => (object)42); }',
  );
  assert.throws(
    () => asyncOnly('x', true),
    /called synchronously but the underlying CLR function returned without completing the Task/i,
  );

  fs.writeFileSync(resultPath, JSON.stringify({
    nativeAddon: addonPath,
    syncResult: 42,
    asyncResult: asyncValue,
    functionSourceResult: upper,
    marshalled: {
      text: marshalled.text,
      number: marshalled.number,
      flag: marshalled.flag,
      items: marshalled.items,
      bytes: [...marshalled.bytes],
    },
    callbackResult,
    exceptionPropagated: true,
    syncAsynchronousRejected: true,
  }));
})().catch((error) => {
  console.error(error && error.stack || error);
  process.exit(1);
});
`;

function assertRegularFile(file) {
  const stat = lstatSync(file);
  assert.equal(stat.isFile(), true, `${file} must be a regular file`);
  assert.equal(stat.isSymbolicLink(), false, `${file} must not be a symbolic link`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
}

function assertAarch64Elf(file, executable = false) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
  if (!executable) {
    assert.equal(lstatSync(file).mode & 0o111, 0, `${file} must not be executable`);
  }
}

function fileSha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function ensureArchive(run, url, sha256, label) {
  const cacheBase =
    process.env.NPM_PORTS_CACHE_DIR ||
    join(process.env.XDG_CACHE_HOME || join(process.env.HOME || tmpdir(), '.cache'), 'npm-ports');
  const downloadDir = join(cacheBase, 'downloads');
  const archive = join(downloadDir, sha256);
  if (existsSync(archive) && fileSha256(archive) === sha256) return archive;
  mkdirSync(downloadDir, { recursive: true });
  const temporary = `${archive}.tmp.${process.pid}`;
  rmSync(temporary, { force: true });
  try {
    run('curl', ['-fsSL', '--retry', '8', '--retry-all-errors', '--connect-timeout', '30', url, '-o', temporary], {
      capture: true,
      timeout: 300000,
    });
    const actual = fileSha256(temporary);
    assert.equal(actual, sha256, `${label} SHA-256 mismatch`);
    renameSync(temporary, archive);
  } finally {
    rmSync(temporary, { force: true });
  }
  return archive;
}

function ensureExtracted(run, archive, sha256, label) {
  const target = join(tmpdir(), `npm-ports-electron-edge-js-${label}-${sha256.slice(0, 16)}`);
  const marker = join(target, '.complete');
  if (existsSync(marker)) return target;
  rmSync(target, { recursive: true, force: true });
  const staging = mkdtempSync(join(tmpdir(), `npm-ports-electron-edge-js-${label}-`));
  try {
    run('tar', ['-xf', archive, '-C', staging], { capture: true, timeout: 180000 });
    writeFileSync(join(staging, '.complete'), '');
    try {
      renameSync(staging, target);
    } catch (error) {
      if (!existsSync(marker)) throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  assert.ok(existsSync(marker), `${label} extraction did not complete`);
  return target;
}

export default async function test({ run, projectDir, mode, version, revision, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, './lib/edge.js');
    assert.equal(pkg.scripts?.install, 'node tools/install.js');
    assert.equal(typeof pkg.dependencies?.['edge-cs'], 'string');
    assert.equal(typeof pkg.dependencies?.nan, 'string');
    assert.equal(pkg.repository?.directory, 'ports/e/electron-edge-js');
    const loader = readFileSync(join(packageRoot, 'lib', 'edge.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes("process.versions.node.split(\".\")[0] + '/edge_coreclr.node'"));
    assert.ok(loader.includes("process.env.ELECTRON_RUN_AS_NODE || process.platform === 'openharmony'"));
    const installer = readFileSync(join(packageRoot, 'tools', 'install.js'), 'utf8');
    assert.ok(installer.includes("process.platform === 'openharmony'"));
    assert.ok(installer.includes('using the bundled OpenHarmony native addon'));
    for (const file of [
      'lib/edge.js',
      'lib/electronPath.js',
      'tools/install.js',
      'lib/bootstrap/bin/Release/bootstrap.dll',
      'lib/bootstrap/bin/Release/EdgeJs.dll',
      'lib/bootstrap/bin/Release/bootstrap.deps.json',
      'lib/bootstrap/bin/Release/bootstrap.runtimeconfig.json',
      'lib/bootstrap/bin/Release/Microsoft.CodeAnalysis.CSharp.dll',
      'lib/native/darwin/arm64/45/edge_coreclr.node',
      'lib/native/win32/x64/45/edge_coreclr.node',
    ]) {
      assertRegularFile(join(packageRoot, ...file.split('/')));
    }
    assert.equal(existsSync(join(packageRoot, 'build')), false, 'build directory must not be installed');
    assert.equal(existsSync(join(packageRoot, 'node_modules')), false, 'node_modules must not be installed');
    const runtimeconfig = JSON.parse(
      readFileSync(join(packageRoot, 'lib/bootstrap/bin/Release/bootstrap.runtimeconfig.json'), 'utf8'),
    );
    assert.equal(runtimeconfig.runtimeOptions.framework.name, 'Microsoft.NETCore.App');
    assert.match(runtimeconfig.runtimeOptions.framework.version, /^8\./);
    const nodeMajor = process.versions.node.split('.')[0];
    const addonPath = join(
      packageRoot,
      'lib',
      'native',
      'openharmony',
      'arm64',
      nodeMajor,
      'edge_coreclr.node',
    );
    assertRegularFile(addonPath);
    assertAarch64Elf(addonPath);
  }

  const runtimeArchive = await ensureArchive(run, runtimeUrl, runtimeSha256, 'dotnet runtime');
  const libstdcxxArchive = await ensureArchive(run, libstdcxxUrl, libstdcxxSha256, 'libstdc++');
  const libgccArchive = await ensureArchive(run, libgccUrl, libgccSha256, 'libgcc');
  const libssl3Archive = await ensureArchive(run, libssl3Url, libssl3Sha256, 'libssl3');
  const libcrypto3Archive = await ensureArchive(run, libcrypto3Url, libcrypto3Sha256, 'libcrypto3');
  const zlibArchive = await ensureArchive(run, zlibUrl, zlibSha256, 'zlib');
  const runtimeDir = ensureExtracted(run, runtimeArchive, runtimeSha256, 'dotnet-runtime');
  const libstdcxxDir = ensureExtracted(run, libstdcxxArchive, libstdcxxSha256, 'libstdcxx');
  const libgccDir = ensureExtracted(run, libgccArchive, libgccSha256, 'libgcc');
  const libssl3Dir = ensureExtracted(run, libssl3Archive, libssl3Sha256, 'libssl3');
  const libcrypto3Dir = ensureExtracted(run, libcrypto3Archive, libcrypto3Sha256, 'libcrypto3');
  const zlibDir = ensureExtracted(run, zlibArchive, zlibSha256, 'zlib');
  assert.ok(existsSync(join(libstdcxxDir, 'usr/lib/libstdc++.so.6')));
  assertRegularFile(join(libgccDir, 'usr/lib/libgcc_s.so.1'));
  assert.ok(existsSync(join(libssl3Dir, 'usr/lib/libssl.so.3')));
  assert.ok(existsSync(join(libcrypto3Dir, 'usr/lib/libcrypto.so.3')));
  assert.ok(existsSync(join(zlibDir, 'usr/lib/libz.so.1')));
  assertRegularFile(join(zlibDir, 'usr/lib/libz.so.1.4'));

  const workDir = mkdtempSync(join(tmpdir(), 'electron-edge-js-test-'));
  try {
    const scriptPath = join(workDir, 'run.cjs');
    const resultPath = join(workDir, 'result.json');
    writeFileSync(scriptPath, childScript);
    const childEnv = {
      ...process.env,
      DOTNET_ROOT: runtimeDir,
      PATH: `${runtimeDir}${delimiter}${process.env.PATH ?? ''}`,
      LD_LIBRARY_PATH: [
        join(libstdcxxDir, 'usr/lib'),
        join(libgccDir, 'usr/lib'),
        join(libssl3Dir, 'usr/lib'),
        join(libcrypto3Dir, 'usr/lib'),
        join(zlibDir, 'usr/lib'),
        process.env.LD_LIBRARY_PATH,
      ].filter(Boolean).join(delimiter),
      DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1',
      NUGET_PACKAGES: join(workDir, 'empty-nuget'),
      EDGE_DEBUG: undefined,
      EDGE_NATIVE: undefined,
      EDGE_APP_ROOT: undefined,
      EDGE_USE_CORECLR: undefined,
      EDGE_BOOTSTRAP_DIR: undefined,
    };
    run(process.execPath, [scriptPath, packageRoot, resultPath], {
      cwd: projectDir,
      env: childEnv,
      capture: true,
      timeout: 240000,
    });
    const nativeResult = JSON.parse(readFileSync(resultPath, 'utf8'));
    assert.equal(nativeResult.syncResult, 42);
    assert.equal(nativeResult.asyncResult, 42);
    assert.equal(nativeResult.functionSourceResult, 'OPENHARMONY');
    assert.equal(nativeResult.marshalled.text, 'OpenHarmony-你好');
    assert.equal(nativeResult.marshalled.number, 42);
    assert.equal(nativeResult.marshalled.flag, false);
    assert.equal(nativeResult.marshalled.items, 3);
    assert.deepEqual(nativeResult.marshalled.bytes, [1, 2, 3, 4]);
    assert.equal(nativeResult.callbackResult, 'js-said:hello from-csharp');
    assert.equal(nativeResult.exceptionPropagated, true);
    assert.equal(nativeResult.syncAsynchronousRejected, true);
    assert.ok(nativeResult.nativeAddon.endsWith('edge_coreclr.node'));

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        arch: process.arch,
        nativeAddon: true,
        nodeWithoutElectron: true,
        inlineCSharp: true,
        syncResult: nativeResult.syncResult,
        asyncResult: nativeResult.asyncResult,
        functionSourceResult: nativeResult.functionSourceResult,
        marshalling: nativeResult.marshalled,
        callbackResult: nativeResult.callbackResult,
        exceptionPropagated: nativeResult.exceptionPropagated,
        syncAsynchronousRejected: nativeResult.syncAsynchronousRejected,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
