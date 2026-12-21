// @test-platforms: openharmony
// @test-platform-reason: This port bundles a source-built OpenHarmony AArch64 addon and its libpython runtime; desktop artifacts are upstream source builds against host Python and are not part of this port.
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'node-calls-python';
const portPackage = '@ohos-npm-ports/node-calls-python';

const fixtureSource = `import _posixsubprocess
import struct

VALUE = 10

def add(a, b):
    return a + b

def concat(a, b):
    return a + b

def is_none(value):
    return value is None

def tuple_values():
    return ("text", 7, 2.5, True)

def set_values():
    return {1, 2, 3}

def nested(value):
    return {"result": value, "length": len(value)}

def raise_error():
    raise RuntimeError("fixture failure")

def kwargs_sum(value, **kwargs):
    return value + sum(kwargs.values())

def double_bytes(data):
    count = len(data) // 8
    values = struct.unpack("<%dd" % count, data[:count * 8])
    return [value * 2 for value in values]

def byte_array(data):
    return bytearray(value * 2 for value in data)

def extension_ready():
    return hasattr(_posixsubprocess, "fork_exec")

def callback_value(callback):
    return callback(21, 21)

def callback_twice(callback):
    first = callback(1, 2)
    second = callback(first, 3)
    return [first, second]

class Calculator:
    def __init__(self, base, **kwargs):
        self.base = base
        self.offset = kwargs.get("offset", 0)

    def add(self, value):
        return self.base + self.offset + value
`;

export default async function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const packageDir = dirname(resolvePackage(upstream));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts?.install, undefined);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('build/Release'));
    assert.ok(!pkg.files.includes('binding.gyp'));
    assert.equal(existsSync(join(packageDir, 'binding.gyp')), false);
    const indexSource = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.match(indexSource, /process\.platform === "openharmony"/);
    assert.match(indexSource, /process\.env\.PYTHONHOME/);
    const releaseDir = join(packageDir, 'build', 'Release');
    const names = readdirSync(releaseDir);
    assert.ok(names.includes('nodecallspython.node'));
    assert.ok(names.some((name) => /^libpython3.*\.so/.test(name)), 'missing bundled libpython');
    assert.ok(names.some((name) => /^libintl\.so/.test(name)), 'missing bundled libintl');
    for (const name of names) {
      const file = join(releaseDir, name);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `must be a regular file: ${name}`);
      const header = Buffer.alloc(20);
      const descriptor = openSync(file, 'r');
      try {
        readSync(descriptor, header, 0, header.length, 0);
      } finally {
        closeSync(descriptor);
      }
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', `${name} is not ELF`);
      assert.equal(header[4], 2, `${name} must be 64-bit`);
      assert.equal(header[5], 1, `${name} must be little-endian`);
      assert.equal(header.readUInt16LE(18), 183, `${name} must target AArch64`);
    }
  }

  const fixtureDir = join(projectDir, '.port-tests', 'node-calls-python');
  mkdirSync(fixtureDir, { recursive: true });
  const fixturePath = join(fixtureDir, 'node_calls_python_fixture.py');
  writeFileSync(fixturePath, fixtureSource);

  const { interpreter: py } = requirePackage(upstream);
  assert.equal(typeof py, 'object');
  for (const method of [
    'import',
    'importSync',
    'call',
    'callSync',
    'create',
    'createSync',
    'exec',
    'execSync',
    'eval',
    'evalSync',
    'fixlink',
    'reimport',
    'addImportPath',
    'setSyncJsAndPyInCallback',
    'setPythonExecutable',
    'developmentMode',
  ]) {
    assert.equal(typeof py[method], 'function', `missing interpreter method ${method}`);
  }

  if (mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(loaded.some((file) => file.endsWith('/build/Release/nodecallspython.node')), 'packaged addon was not loaded');
    const releasePrefix = `${packageDir.replaceAll('\\', '/')}/build/Release/`;
    assert.ok(loaded.some((file) => file.startsWith(releasePrefix) && /\/libpython3.*\.so/.test(file)), 'bundled libpython was not loaded');
    assert.ok(loaded.some((file) => file.startsWith(releasePrefix) && /\/libintl\.so/.test(file)), 'bundled libintl was not loaded');
  }

  assert.equal(py.evalSync({}, '6 * 7'), 42);
  assert.equal(py.evalSync({}, '"Open" + "Harmony"'), 'OpenHarmony');
  assert.equal(py.evalSync({}, 'None'), undefined);
  assert.equal(py.execSync({}, 'ignored = 1'), undefined);

  const module = py.importSync(fixturePath);
  assert.match(module.handler, /^@nodecallspython-/);
  assert.equal(py.callSync(module, 'add', 20, 22), 42);
  assert.equal(py.callSync(module, 'concat', 'port', '-ok'), 'port-ok');
  assert.equal(py.callSync(module, 'is_none', null), true);
  assert.equal(py.callSync(module, 'is_none', undefined), true);
  assert.deepEqual(py.callSync(module, 'tuple_values'), ['text', 7, 2.5, true]);
  assert.deepEqual(py.callSync(module, 'set_values').slice().sort((a, b) => a - b), [1, 2, 3]);
  assert.deepEqual(
    py.callSync(module, 'nested', { a: [1, 'two'], b: true }),
    { result: { a: [1, 'two'], b: true }, length: 2 },
  );

  const source = new Float64Array([1.5, -2.25, 4]);
  assert.deepEqual(py.callSync(module, 'double_bytes', source), [3, -4.5, 8]);
  assert.deepEqual(py.callSync(module, 'double_bytes', Buffer.from(source.buffer)), [3, -4.5, 8]);
  assert.deepEqual(py.callSync(module, 'double_bytes', new DataView(source.buffer, 0, 16)), [3, -4.5]);
  const bytes = py.callSync(module, 'byte_array', Buffer.from([1, 2, 3]));
  assert.ok(bytes instanceof ArrayBuffer);
  assert.deepEqual([...new Uint8Array(bytes)], [2, 4, 6]);

  assert.equal(py.callSync(module, 'callback_value', (a, b) => a + b), 42);
  assert.deepEqual(py.callSync(module, 'callback_twice', (a, b) => a * b), [2, 6]);
  py.setSyncJsAndPyInCallback(true);
  assert.deepEqual(await py.call(module, 'callback_twice', (a, b) => a + b), [3, 6]);

  const instance = py.createSync(module, 'Calculator', 40);
  assert.equal(py.callSync(instance, 'add', 2), 42);
  const offsetInstance = py.createSync(module, 'Calculator', 30, { offset: 10, __kwargs: true });
  assert.equal(py.callSync(offsetInstance, 'add', 2), 42);
  const asyncInstance = await py.create(module, 'Calculator', 39);
  assert.equal(await py.call(asyncInstance, 'add', 3), 42);
  assert.equal(py.callSync(module, 'kwargs_sum', 10, { a: 20, b: 12, __kwargs: true }), 42);
  assert.equal(await py.call(module, 'kwargs_sum', 10, { a: 20, b: 12, __kwargs: true }), 42);

  assert.equal(py.evalSync(module, 'add(40, 2)'), 42);
  assert.equal(await py.eval(module, 'add(20, 22)'), 42);
  assert.equal(await py.exec(module, 'temporary = add(1, 2)'), undefined);
  assert.equal(py.evalSync(module, 'temporary'), 3);

  const asyncModule = await py.import(fixturePath);
  assert.equal(await py.call(asyncModule, 'add', 19, 23), 42);
  const importedAgain = py.importSync(fixturePath, true);
  assert.notEqual(importedAgain.handler, module.handler);
  assert.equal(py.callSync(importedAgain, 'add', 1, 1), 2);

  assert.equal(py.callSync(module, 'extension_ready'), true);
  assert.throws(() => py.callSync(module, 'missing'), /has no attribute 'missing'/);
  await assert.rejects(() => py.call(module, 'missing'), /has no attribute 'missing'/);
  assert.throws(() => py.callSync(module, 'raise_error'), /RuntimeError: fixture failure/);
  await assert.rejects(() => py.call(module, 'raise_error'), /RuntimeError: fixture failure/);
  assert.throws(() => py.callSync(module, 'add'), /missing 2 required positional arguments/);
  assert.throws(() => py.callSync(module, function () {}), /Wrong type of arguments/);
  assert.throws(() => py.importSync(join(fixtureDir, 'missing_module.py')), /No module named 'missing_module'/);
  assert.equal(py.callSync(module, 'add', 40, 2), 42);

  const esm = await import(pathToFileURL(join(packageDir, 'index.mjs')).href);
  assert.equal(esm.default, esm.interpreter);
  assert.equal(esm.interpreter, py);
  assert.equal(esm.interpreter.evalSync({}, '21 * 2'), 42);

  return {
    result: {
      syncCalls: true,
      asyncCalls: true,
      conversion: true,
      buffers: true,
      callbacks: true,
      classes: true,
      kwargs: true,
      errors: true,
      extensionModules: true,
      esm: true,
      bundledRuntime: true,
    },
    assets: [],
  };
}
