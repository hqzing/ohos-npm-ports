import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const upstream = '@ubjs/node';
const portPackage = '@ohos-npm-ports/ubjs-node';
const platformPackage = '@ubjs/node-openharmony-arm64';
const slotPackage = '@ohos-npm-ports/ubjs-node-openharmony-arm64';
const nativeBinary = 'uniffi-runtime-napi.openharmony-arm64.node';
const fixtureSource = fileURLToPath(new URL('./fixture.c', import.meta.url));

function buildFixture(projectDir, run) {
  const fixtureDir = join(projectDir, '.ubjs-node-fixture');
  mkdirSync(fixtureDir, { recursive: true });
  const extension = process.platform === 'win32' ? 'dll' : process.platform === 'darwin' ? 'dylib' : 'so';
  const output = join(fixtureDir, `fixture.${extension}`);

  if (process.platform === 'win32') {
    const vswhere = join(
      process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
      'Microsoft Visual Studio',
      'Installer',
      'vswhere.exe',
    );
    let vcvars = '';
    if (existsSync(vswhere)) {
      const lookup = run(
        vswhere,
        [
          '-latest',
          '-products',
          '*',
          '-requires',
          'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
          '-property',
          'installationPath',
        ],
        { capture: true },
      );
      const install = lookup.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)[0];
      if (install) {
        const candidate = join(install, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
        if (existsSync(candidate)) vcvars = candidate;
      }
    }
    const object = join(fixtureDir, 'fixture.obj');
    const lines = ['@echo off'];
    if (vcvars) lines.push(`call "${vcvars}" >nul`);
    lines.push(`cl /nologo /LD /Fe:"${output}" /Fo:"${object}" "${fixtureSource}"`);
    lines.push('if errorlevel 1 exit /b 1');
    const batch = join(fixtureDir, 'build-fixture.cmd');
    writeFileSync(batch, `${lines.join('\r\n')}\r\n`);
    run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'build-fixture.cmd'], {
      cwd: fixtureDir,
      capture: true,
    });
  } else {
    const args =
      process.platform === 'darwin'
        ? ['-dynamiclib', '-o', output, fixtureSource]
        : ['-shared', '-fPIC', '-o', output, fixtureSource];
    run('cc', args, { cwd: fixtureDir, capture: true });
  }

  assert.ok(existsSync(output), `failed to build fixture: ${output}`);
  return output;
}

function fakeProcess(platform, arch, glibc = false) {
  return {
    platform,
    arch,
    report: {
      getReport: () => ({ header: glibc ? { glibcVersionRuntime: '2.31' } : {} }),
    },
  };
}

function checkSlotInstall(projectDir, expectedVersion) {
  const slotManifestPath = createRequire(join(projectDir, 'package.json')).resolve(
    `${platformPackage}/package.json`,
  );
  const slotRoot = dirname(slotManifestPath);
  const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
  assert.equal(slotManifest.name, slotPackage);
  assert.equal(slotManifest.version, expectedVersion);
  assert.equal(slotManifest.license, 'MPL-2.0');
  assert.deepEqual(slotManifest.os, ['openharmony']);
  assert.deepEqual(slotManifest.cpu, ['arm64']);
  assert.equal(slotManifest.main, nativeBinary);
  assert.ok(Array.isArray(slotManifest.files));
  assert.ok(slotManifest.files.includes(nativeBinary));
  assert.ok(slotManifest.files.includes('LICENSE'));

  const binary = join(slotRoot, nativeBinary);
  const stat = lstatSync(binary);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(binary).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2);
  assert.equal(header[5], 1);
  assert.equal(header.readUInt16LE(18), 183);

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(
    loaded.some((file) => realpathSync(file) === realpathSync(binary)),
    `OpenHarmony loader did not load the slot binding: ${loaded.join(', ')}`,
  );
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
  run,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, 'lib.js');
  assert.equal(pkg.types, 'lib.d.ts');

  const api = requirePackage(upstream);
  assert.equal(typeof api.UniffiNativeModule, 'function');
  assert.equal(typeof api.UniffiNativeModule.open, 'function');
  assert.equal(typeof api.resolveLibPath, 'function');
  assert.equal(typeof api.ResolveLibPathError, 'function');
  assert.deepEqual(api.FfiType.Int32, { tag: 'Int32' });
  assert.deepEqual(api.FfiType.Callback('cb'), { tag: 'Callback', name: 'cb' });
  assert.deepEqual(api.FfiType.Struct('demo'), { tag: 'Struct', name: 'demo' });
  assert.deepEqual(api.FfiType.Reference(api.FfiType.Struct('demo')), {
    tag: 'Reference',
    inner: { tag: 'Struct', name: 'demo' },
  });

  const missingLibrary = join(
    projectDir,
    `missing-library.${process.platform === 'win32' ? 'dll' : process.platform === 'darwin' ? 'dylib' : 'so'}`,
  );
  assert.throws(() => api.UniffiNativeModule.open(missingLibrary), Error);

  const resolver = requirePackage(`${upstream}/typescript/dist/resolve-lib.js`);
  if (mode === 'overrides') {
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("case 'openharmony':"));
    assert.ok(loader.includes(`join(__dirname, '${nativeBinary}')`));
    assert.ok(loader.includes(`require('${platformPackage}')`));

    const optional = pkg.optionalDependencies ?? {};
    assert.equal(optional[platformPackage], `npm:${slotPackage}@${expectedVersion}`);
    for (const [name, range] of Object.entries(optional)) {
      if (name === platformPackage) continue;
      assert.ok(name.startsWith('@ubjs/node-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, name);
    }

    assert.equal(resolver.detectTripleForTesting(fakeProcess('openharmony', 'arm64'), 'node'), 'openharmony-arm64');
    assert.equal(
      resolver.detectTripleForTesting(fakeProcess('openharmony', 'arm64'), 'cargo'),
      'aarch64-unknown-linux-ohos',
    );
    assert.equal(
      resolver.detectTripleForTesting(fakeProcess('linux', 'arm64', true), 'cargo'),
      'aarch64-unknown-linux-gnu',
    );
    assert.equal(resolver.detectTripleForTesting(fakeProcess('darwin', 'arm64'), 'node'), 'darwin-arm64');
    assert.equal(
      resolver.detectTripleForTesting(fakeProcess('win32', 'x64'), 'cargo'),
      'x86_64-pc-windows-msvc',
    );
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    checkSlotInstall(projectDir, expectedVersion);
  }

  const fixturePath = buildFixture(projectDir, run);
  const resolvedFixture = api.resolveLibPath({
    crateName: 'fixture',
    callerUrl: pathToFileURL(join(projectDir, 'consumer.js')).href,
    override: fixturePath,
  });
  assert.equal(resolvedFixture, fixturePath);
  assert.throws(
    () =>
      api.resolveLibPath({
        crateName: 'fixture',
        callerUrl: pathToFileURL(join(projectDir, 'consumer.js')).href,
        override: './relative.so',
      }),
    (error) => error instanceof api.ResolveLibPathError && error.mode === 'override',
  );

  const { FfiType } = api;
  const symbols = {
    rustbuffer_alloc: 'fixture_rustbuffer_alloc',
    rustbuffer_free: 'fixture_rustbuffer_free',
    rustbuffer_from_bytes: 'fixture_rustbuffer_from_bytes',
  };
  const native = api.UniffiNativeModule.open(fixturePath);
  const nm = native.register({
    symbols,
    structs: {},
    callbacks: {
      add_callback: {
        args: [FfiType.UInt32, FfiType.UInt32],
        ret: FfiType.UInt32,
        hasRustCallStatus: true,
      },
    },
    functions: {
      fixture_add: {
        args: [FfiType.Int32, FfiType.Int32],
        ret: FfiType.Int32,
        hasRustCallStatus: true,
      },
      fixture_subtract_no_status: {
        args: [FfiType.Int32, FfiType.Int32],
        ret: FfiType.Int32,
        hasRustCallStatus: false,
      },
      fixture_mul_i64: {
        args: [FfiType.Int64, FfiType.Int64],
        ret: FfiType.Int64,
        hasRustCallStatus: true,
      },
      fixture_xor_u64: {
        args: [FfiType.UInt64, FfiType.UInt64],
        ret: FfiType.UInt64,
        hasRustCallStatus: true,
      },
      fixture_half: {
        args: [FfiType.Float64],
        ret: FfiType.Float64,
        hasRustCallStatus: true,
      },
      fixture_echo_buffer: {
        args: [FfiType.RustBuffer],
        ret: FfiType.RustBuffer,
        hasRustCallStatus: true,
      },
      fixture_buffer_len: {
        args: [FfiType.RustBuffer],
        ret: FfiType.Int32,
        hasRustCallStatus: true,
      },
      fixture_fail: {
        args: [],
        ret: FfiType.Int32,
        hasRustCallStatus: true,
      },
      fixture_call_callback: {
        args: [FfiType.Callback('add_callback'), FfiType.UInt32, FfiType.UInt32],
        ret: FfiType.UInt32,
        hasRustCallStatus: true,
      },
    },
  });

  const addStatus = { code: 0 };
  assert.equal(nm.fixture_add(20, 22, addStatus), 42);
  assert.equal(addStatus.code, 0);
  assert.equal(addStatus.errorBuf, undefined);
  assert.equal(nm.fixture_subtract_no_status(50, 8), 42);

  const i64Status = { code: 0 };
  assert.equal(nm.fixture_mul_i64(-6n, 7n, i64Status), -42n);
  assert.equal(i64Status.code, 0);
  const u64Status = { code: 0 };
  assert.equal(
    nm.fixture_xor_u64(0xdeadbeef12345678n, 0xffffffff00000000n, u64Status),
    0x2152411012345678n,
  );
  assert.equal(u64Status.code, 0);
  const doubleStatus = { code: 0 };
  assert.equal(nm.fixture_half(3.5, doubleStatus), 1.75);
  assert.equal(doubleStatus.code, 0);

  const echoStatus = { code: 0 };
  const input = new Uint8Array([1, 2, 3, 4, 5]);
  const echoed = nm.fixture_echo_buffer(input, echoStatus);
  assert.equal(echoStatus.code, 0);
  assert.ok(echoed instanceof Uint8Array);
  assert.deepEqual([...echoed], [...input]);
  assert.notEqual(echoed.buffer, input.buffer);
  nm.rustbuffer_free(echoed);

  const lenStatus = { code: 0 };
  assert.equal(nm.fixture_buffer_len(new Uint8Array([10, 20, 30, 40]), lenStatus), 4);
  assert.equal(lenStatus.code, 0);
  const allocated = nm.rustbuffer_alloc(16);
  assert.ok(allocated instanceof Uint8Array);
  assert.equal(allocated.length, 16);
  allocated[0] = 0xab;
  allocated[15] = 0xcd;
  nm.rustbuffer_free(allocated);

  const failStatus = { code: 0 };
  assert.equal(nm.fixture_fail(failStatus), -1);
  assert.equal(failStatus.code, 2);
  assert.ok(failStatus.errorBuf instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(failStatus.errorBuf), 'fixture failure');

  const callbackStatus = { code: 0 };
  const callbackCalls = [];
  const sum = nm.fixture_call_callback(
    (a, b, status) => {
      callbackCalls.push([a, b]);
      assert.equal(status.code, 0);
      status.code = 0;
      return a + b;
    },
    11,
    31,
    callbackStatus,
  );
  assert.equal(sum, 42);
  assert.equal(callbackStatus.code, 0);
  assert.deepEqual(callbackCalls, [[11, 31]]);

  assert.throws(
    () =>
      api.UniffiNativeModule.open(fixturePath).register({
        symbols: {
          rustbuffer_alloc: 'fixture_missing_symbol',
          rustbuffer_free: 'fixture_rustbuffer_free',
          rustbuffer_from_bytes: 'fixture_rustbuffer_from_bytes',
        },
        structs: {},
        callbacks: {},
        functions: {},
      }),
    Error,
  );

  native.unload();
  assert.throws(() => nm.fixture_add(1, 2, { code: 0 }), /module is unloading or unloaded/i);
  native.unload();

  return {
    result: {
      scalarAdd: true,
      scalarNoStatus: true,
      int64: true,
      uint64: true,
      float64: true,
      rustBuffer: true,
      rustBufferAlloc: true,
      errorStatus: true,
      callback: true,
      resolveOverride: true,
      missingLibraryRejected: true,
      missingSymbolRejected: true,
      unload: true,
    },
    assets: [],
  };
}
