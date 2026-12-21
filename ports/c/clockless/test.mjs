import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'clockless';
const portPackage = '@ohos-npm-ports/clockless';
const nativeBinary = 'clockless.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not a 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding does not target AArch64');
}

function assertUsageError(api, error, code, context) {
  assert.ok(error instanceof api.CounterUsageError, `${context}: not a CounterUsageError`);
  assert.equal(error.code, code, context);
}

async function exerciseCounter(api, counter) {
  assert.equal(typeof counter.start, 'function');
  assert.equal(typeof counter.read, 'function');
  assert.equal(typeof counter.stop, 'function');
  assert.equal(typeof counter.measure, 'function');
  assert.equal(typeof counter.measureAsync, 'function');
  assert.equal(typeof counter.close, 'function');

  assert.throws(
    () => counter.read(),
    (error) => {
      assertUsageError(api, error, 'not-started', 'read before start');
      return true;
    },
  );

  counter.start();
  let sum = 0;
  for (let index = 0; index < 10_000; index += 1) sum += index;
  assert.equal(sum, 49_995_000);
  const running = counter.read();
  for (const key of ['instructions', 'timeEnabledNs', 'timeRunningNs']) {
    assert.equal(typeof running[key], 'number', `reading.${key}`);
    assert.ok(Number.isInteger(running[key]) && running[key] >= 0, `reading.${key}`);
  }
  assert.equal(typeof running.multiplexed, 'boolean');
  const stopped = counter.stop();
  assert.deepEqual(counter.read(), stopped, 'read after stop must return the frozen reading');

  const measured = counter.measure(() => 42);
  assert.equal(measured.result, 42);
  assert.equal(typeof measured.reading.instructions, 'number');
  const asyncMeasured = await counter.measureAsync(async () => 'ok');
  assert.equal(asyncMeasured.result, 'ok');
  assert.equal(typeof asyncMeasured.reading.instructions, 'number');
  assert.throws(
    () => counter.measure(() => Promise.resolve()),
    (error) => {
      assertUsageError(api, error, 'async-work', 'measure with promise');
      return true;
    },
  );
  assert.throws(
    () => counter.measure(() => counter.measure(() => 1)),
    (error) => {
      assertUsageError(api, error, 'busy', 'overlapping measurement');
      return true;
    },
  );
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
    assert.equal(range, version, `optionalDependencies["${name}"] must remain ${version}`);
  }
  assert.equal(pkg.optionalDependencies?.['clockless-linux-arm64-gnu'], version);
  assert.equal(pkg.optionalDependencies?.['clockless-linux-x64-gnu'], version);

  const packageRoot = dirname(manifestPath);
  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
  }
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published files must include the OpenHarmony binding');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'missing OpenHarmony arm64 native binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertAarch64Elf(binaryPath);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const indexPath = resolvePackage(upstream);
  const runWithProcessOverride = (key, value, body) => {
    const original = Object.getOwnPropertyDescriptor(process, key);
    Object.defineProperty(process, key, { value, configurable: true });
    delete projectRequire.cache[indexPath];
    try {
      return body(requirePackage(upstream));
    } finally {
      Object.defineProperty(process, key, original);
      delete projectRequire.cache[indexPath];
    }
  };

  runWithProcessOverride('platform', 'darwin', (api) => {
    assert.throws(
      () => api.openCounter({ scope: 'thread' }),
      (error) => {
        assert.ok(error instanceof api.CounterOpenError);
        assert.equal(error.code, 'not-linux');
        assert.equal(error.message, 'platform is darwin');
        return true;
      },
    );
  });
  runWithProcessOverride('platform', 'win32', (api) => {
    assert.throws(
      () => api.openCounter({ scope: 'thread' }),
      (error) => {
        assert.ok(error instanceof api.CounterOpenError);
        assert.equal(error.code, 'not-linux');
        assert.equal(error.message, 'platform is win32');
        return true;
      },
    );
  });
  runWithProcessOverride('platform', 'linux', () =>
    runWithProcessOverride('arch', 'ia32', (api) => {
      assert.throws(
        () => api.openCounter({ scope: 'thread' }),
        (error) => {
          assert.ok(error instanceof api.CounterOpenError);
          assert.equal(error.code, 'addon-missing');
          assert.match(error.message, /no prebuilt binary for linux-ia32/);
          return true;
        },
      );
    }));

  const api = requirePackage(upstream);
  for (const name of ['openCounter', 'InstructionCounter', 'CounterOpenError', 'MultiplexedReadError', 'CounterUsageError']) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }

  const invalidScopes = [
    undefined,
    {},
    { scope: 'everything' },
    { scope: 'pid' },
    { scope: 'pid', pid: 0 },
    { scope: 'pid', pid: 1.5 },
    { scope: 'process', children: 'yes' },
    { scope: 'pid', pid: 2 ** 31 },
    { scope: 'pid', pid: 2 ** 32 + process.pid },
  ];
  const nativePlatform = process.platform === 'linux' || process.platform === 'openharmony';
  for (const scope of invalidScopes) {
    assert.throws(
      () => api.openCounter(scope),
      (error) => {
        if (nativePlatform) {
          assertUsageError(api, error, 'invalid-scope', JSON.stringify(scope));
        } else {
          assert.ok(error instanceof api.CounterOpenError, `${JSON.stringify(scope)}: not a CounterOpenError`);
          assert.equal(error.code, 'not-linux', JSON.stringify(scope));
          assert.equal(error.message, `platform is ${process.platform}`);
        }
        return true;
      },
    );
  }
  for (const scope of ['thread', 'process']) {
    assert.throws(
      () => api.openCounter({ scope, pid: '7' }),
      (error) => {
        if (nativePlatform) {
          assertUsageError(api, error, 'invalid-scope', `${scope} with pid`);
        } else {
          assert.ok(error instanceof api.CounterOpenError, `${scope} with pid: not a CounterOpenError`);
          assert.equal(error.code, 'not-linux', `${scope} with pid`);
          assert.equal(error.message, `platform is ${process.platform}`);
        }
        return true;
      },
    );
  }

  let missingPidError = 'not-linux';
  if (nativePlatform) {
    missingPidError = 'ESRCH';
    assert.throws(
      () => api.openCounter({ scope: 'pid', pid: 2 ** 31 - 1 }),
      (error) => {
        assert.ok(error instanceof api.CounterOpenError);
        assert.equal(error.code, 'ESRCH');
        assert.match(error.message, /does not exist/);
        return true;
      },
    );
  } else {
    assert.throws(
      () => api.openCounter({ scope: 'pid', pid: 2 ** 31 - 1 }),
      (error) => {
        assert.ok(error instanceof api.CounterOpenError);
        assert.equal(error.code, 'not-linux');
        return true;
      },
    );
  }

  let outcome = 'opened';
  let counter;
  try {
    counter = api.openCounter({ scope: 'thread' }, { allowMultiplexed: true });
  } catch (error) {
    assert.ok(error instanceof api.CounterOpenError, `unexpected opening error: ${error}`);
    assert.equal(typeof error.code, 'string');
    if (nativePlatform) {
      assert.notEqual(error.code, 'not-linux');
      assert.notEqual(error.code, 'addon-missing');
      assert.match(error.code, /^(?:E[A-Z0-9]+|UnknownErrno)$/, `unexpected error code ${error.code}`);
    } else {
      assert.equal(error.code, 'not-linux');
      assert.equal(error.message, `platform is ${process.platform}`);
    }
    outcome = error.code;
  }

  if (counter) {
    try {
      await exerciseCounter(api, counter);
    } finally {
      counter.close();
    }
    assert.throws(
      () => counter.read(),
      (error) => {
        assertUsageError(api, error, 'closed', 'read after close');
        return true;
      },
    );
  } else if (nativePlatform) {
    for (const scope of [{ scope: 'process' }, { scope: 'process', children: false }, { scope: 'pid', pid: process.pid }]) {
      let opened;
      try {
        opened = api.openCounter(scope, { allowMultiplexed: true });
      } catch (error) {
        assert.ok(error instanceof api.CounterOpenError, `${JSON.stringify(scope)}: ${error}`);
        assert.notEqual(error.code, 'not-linux');
        assert.notEqual(error.code, 'addon-missing');
        assert.match(error.code, /^(?:E[A-Z0-9]+|UnknownErrno)$/);
        continue;
      }
      opened.close();
    }
  }

  let openharmonyBinding = false;
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const binaryPath = join(packageRoot, nativeBinary);
    const binding = requirePackage(binaryPath);
    assert.equal(typeof binding.openNativeCounter, 'function');
    assert.ok(binding.reading instanceof Float64Array);
    assert.equal(binding.reading.length, 4);
    for (const pid of [0, 1.5, 2 ** 31, 2 ** 32 + process.pid]) {
      assert.throws(
        () => binding.openNativeCounter({ scope: 'pid', pid }).close(),
        (error) => error.code === 'invalid-scope',
        String(pid),
      );
    }
    const loaded = process.report.getReport().sharedObjects.map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(realpathSync(binaryPath)),
      `the OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
    openharmonyBinding = true;
  }

  return {
    result: {
      exported: true,
      loaderBranches: true,
      invalidScopesRejected: true,
      invalidPidsRejected: true,
      missingPidError,
      openOutcome: outcome,
      openharmonyBinding,
    },
    assets: [],
  };
}
