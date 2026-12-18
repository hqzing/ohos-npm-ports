import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = '@newrelic/fn-inspect';
const portPackage = '@ohos-npm-ports/newrelic-fn-inspect';

const fixtureSource = [
  'function plain(value) {',
  '  return value + 1;',
  '}',
  '',
  'const arrow = (value) => value * 2;',
  '',
  'async function asyncFn(value) {',
  '  return Promise.resolve(value);',
  '}',
  '',
  'class Example {',
  '  method(value) {',
  '    return value;',
  '  }',
  '}',
  '',
  'module.exports = { plain, arrow, asyncFn, Example };',
  '',
].join('\n');

const fixtureLines = fixtureSource.split('\n');
const locate = (needle) => {
  const lineNumber = fixtureLines.findIndex((line) => line.includes(needle));
  assert.notEqual(lineNumber, -1, `fixture line not found: ${needle}`);
  return { lineNumber, column: fixtureLines[lineNumber].indexOf('(') };
};

export default function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/'),
      'published manifest must include prebuilds');
    assert.equal(pkg.scripts?.install, 'node-gyp-build');
  }

  const fnInspect = requirePackage(upstream);
  assert.equal(typeof fnInspect, 'object');
  assert.equal(typeof fnInspect.funcInfo, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => basename(file));
  assert.ok(
    loadedBindings.some((file) => file.startsWith('@newrelic+fn-inspect.')),
    `expected the packaged native binding, loaded: ${loadedBindings.join(', ')}`,
  );

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const packageRequire = createRequire(manifestPath);
    const loader = packageRequire('node-gyp-build');
    const resolved = loader.resolve(root);
    const prebuildRoot = join(root, 'prebuilds', 'openharmony-arm64');
    assert.ok(resolved.startsWith(`${prebuildRoot}${process.platform === 'win32' ? '\\' : '/'}`),
      `loader did not select the OpenHarmony prebuild: ${resolved}`);
    assert.ok(existsSync(resolved), 'OpenHarmony prebuild is missing');
    const binary = readFileSync(resolved);
    assert.ok(binary.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony prebuild is not an ELF binary');
    assert.equal(binary[4], 2, 'OpenHarmony prebuild must be ELF64');
    assert.equal(binary[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(binary.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    assert.equal(statSync(resolved).mode & 0o111, 0, 'native addon must not be executable');
    assert.ok(loadedBindings.includes(basename(resolved)),
      `expected loader to load ${resolved}, loaded: ${loadedBindings.join(', ')}`);
    assert.ok(!existsSync(join(root, 'build')), 'installed port package must not contain a local build directory');
  }

  const fixtureDir = join(projectDir, '.port-tests');
  const fixtureName = 'newrelic-fn-inspect-fixture.cjs';
  const fixturePath = join(fixtureDir, fixtureName);
  mkdirSync(fixtureDir, { recursive: true });
  writeFileSync(fixturePath, fixtureSource);
  const fixture = requirePackage(fixturePath);
  assert.equal(fixture.plain(2), 3);
  assert.equal(fixture.arrow(3), 6);
  assert.equal(fixture.Example.prototype.method(4), 4);

  const expected = {
    plain: { ...locate('function plain'), method: 'plain', type: 'Function' },
    arrow: { ...locate('const arrow'), method: 'arrow', type: 'Function' },
    asyncFn: { ...locate('async function asyncFn'), method: 'asyncFn', type: 'AsyncFunction' },
    method: { ...locate('method(value)'), method: 'method', type: 'Function' },
  };
  const functions = {
    plain: fixture.plain,
    arrow: fixture.arrow,
    asyncFn: fixture.asyncFn,
    method: fixture.Example.prototype.method,
  };
  for (const [label, fn] of Object.entries(functions)) {
    const info = fnInspect.funcInfo(fn);
    assert.ok(info, `${label} info must not be null`);
    assert.deepEqual(Object.keys(info).sort(), ['column', 'file', 'lineNumber', 'method', 'type']);
    assert.equal(basename(info.file), fixtureName, `${label} file`);
    assert.equal(info.lineNumber, expected[label].lineNumber, `${label} lineNumber`);
    assert.equal(info.column, expected[label].column, `${label} column`);
    assert.equal(info.method, expected[label].method, `${label} method`);
    assert.equal(info.type, expected[label].type, `${label} type`);
  }

  for (const value of [undefined, null, 0, 42, 'plain', true, {}, [], new Date(0)]) {
    assert.equal(fnInspect.funcInfo(value), null, `funcInfo(${String(value)}) must be null`);
  }
  assert.equal(fnInspect.funcInfo(), null, 'funcInfo() must be null');

  return {
    result: {
      nativeBinding: true,
      funcInfo: true,
      plain: { lineNumber: expected.plain.lineNumber, column: expected.plain.column },
      arrow: { lineNumber: expected.arrow.lineNumber, column: expected.arrow.column },
      asyncFn: { lineNumber: expected.asyncFn.lineNumber, column: expected.asyncFn.column },
      method: { lineNumber: expected.method.lineNumber, column: expected.method.column },
      nonFunctionReturnsNull: true,
    },
    assets: [],
  };
}
