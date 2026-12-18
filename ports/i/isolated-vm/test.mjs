import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'isolated-vm';
const portPackage = '@ohos-npm-ports/isolated-vm';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkgPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'isolated-vm.js');
  assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');

  const packageDir = dirname(pkgPath);
  assert.equal(existsSync(join(packageDir, 'build')), false, 'local build tree must not be published');
  const platformDir = join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`);
  assert.ok(existsSync(platformDir), `missing prebuild directory for ${process.platform}-${process.arch}`);
  const platformPrebuilds = readdirSync(platformDir).filter((name) => /^isolated-vm\.abi\d+\.(?:node|glibc\.node|musl\.node)$/.test(name));
  assert.ok(platformPrebuilds.length > 0, `no prebuilt addon found in ${platformDir}`);
  let openharmonyPrebuild = null;
  if (process.platform === 'openharmony') {
    openharmonyPrebuild = join(platformDir, `isolated-vm.abi${process.versions.modules}.node`);
    assert.ok(existsSync(openharmonyPrebuild), `missing OpenHarmony prebuild for ABI ${process.versions.modules}`);
  }

  const ivm = requirePackage(upstream);
  for (const name of ['Isolate', 'Context', 'Script', 'Reference', 'Callback', 'ExternalCopy']) {
    assert.equal(typeof ivm[name], 'function', `missing ivm.${name}`);
  }

  // Sandboxed script execution and state sharing inside one isolate.
  const isolate = new ivm.Isolate({ memoryLimit: 32 });
  const context = isolate.createContextSync();
  try {
    assert.equal(context.evalSync('typeof process'), 'undefined');
    assert.equal(context.evalSync('typeof require'), 'undefined');
    assert.equal(context.evalSync('1 + 2 * 3'), 7);

    const script = isolate.compileScriptSync(`
      const values = [];
      for (let i = 0; i < 5; i++) values.push(i * i);
      globalThis.sum = values.reduce((a, b) => a + b, 0);
      ({ count: values.length, sum: globalThis.sum });
    `);
    assert.deepEqual(script.runSync(context, { copy: true }), { count: 5, sum: 30 });
    assert.equal(context.evalSync('sum'), 30);

    // A second isolate has an independent global environment.
    const other = new ivm.Isolate({ memoryLimit: 32 });
    const otherContext = other.createContextSync();
    try {
      assert.equal(otherContext.evalSync('typeof sum'), 'undefined');
    } finally {
      other.dispose();
    }

    // Host references and callbacks cross the isolate boundary.
    context.global.setSync('hostAdd', new ivm.Reference((left, right) => left + right));
    assert.equal(context.evalSync('hostAdd.applySync(undefined, [20, 22])'), 42);
    const calls = [];
    context.global.setSync('record', new ivm.Callback((value) => calls.push(value)));
    context.evalSync('record("from-isolate")');
    assert.deepEqual(calls, ['from-isolate']);
    context.global.setSync('hostEcho', new ivm.Callback((value) => `echo:${value}`, { async: true }));
    await context.eval('hostEcho("async").then((value) => { globalThis.echoed = value; })', { promise: true });
    assert.equal(context.evalSync('echoed'), 'echo:async');

    // ExternalCopy transfers structured values and SharedArrayBuffer memory.
    const copied = new ivm.ExternalCopy({ label: 'ohos', bytes: new Uint8Array([1, 2, 3, 4, 5]) });
    context.global.setSync('payload', copied.copyInto());
    assert.deepEqual(
      context.evalSync('({ label: payload.label, total: payload.bytes.reduce((a, b) => a + b, 0) })', { copy: true }),
      { label: 'ohos', total: 15 },
    );
    const shared = new SharedArrayBuffer(4);
    const view = new Uint32Array(shared);
    view[0] = 123;
    context.global.setSync('shared', new ivm.ExternalCopy(shared).copyInto());
    assert.equal(context.evalSync('new Uint32Array(shared)[0]'), 123);
    context.evalSync('new Uint32Array(shared)[0] = 456');
    assert.equal(view[0], 456);

    // ES module instantiation, evaluation, and exported function calls.
    const module = isolate.compileModuleSync('export function multiply(a, b) { return a * b; }');
    assert.deepEqual(module.dependencySpecifiers, []);
    module.instantiateSync(context, () => {
      throw new Error('unexpected module dependency');
    });
    module.evaluateSync();
    const multiply = module.namespace.getSync('multiply', { reference: true });
    assert.equal(multiply.applySync(undefined, [6, 7]), 42);
  } finally {
    isolate.dispose();
  }

  // Timeout termination and promise rejection propagation.
  const timeoutIsolate = new ivm.Isolate({ memoryLimit: 16 });
  try {
    const timeoutContext = timeoutIsolate.createContextSync();
    assert.throws(() => timeoutContext.evalSync('for (;;) {}', { timeout: 50 }), /timed out/);
  } finally {
    timeoutIsolate.dispose();
  }
  const rejectionIsolate = new ivm.Isolate({ memoryLimit: 16 });
  try {
    const rejectionContext = rejectionIsolate.createContextSync();
    await assert.rejects(
      rejectionContext.eval('Promise.reject(new Error("isolated rejection"))', { promise: true }),
      /isolated rejection/,
    );
  } finally {
    rejectionIsolate.dispose();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      platformPrebuild: process.platform === 'openharmony'
        ? `prebuilds/openharmony-arm64/isolated-vm.abi${process.versions.modules}.node`
        : `prebuilds/${process.platform}-${process.arch}`,
      sandboxIsolation: true,
      syncScript: { count: 5, sum: 30 },
      referenceCallback: 42,
      asyncCallback: 'echo:async',
      externalCopy: { label: 'ohos', total: 15 },
      sharedMemory: 456,
      moduleExport: 42,
      timeoutEnforced: true,
      rejectionObserved: true,
    },
    assets: [],
  };
}
