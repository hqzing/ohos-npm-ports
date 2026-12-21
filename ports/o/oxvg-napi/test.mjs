import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@oxvg/napi';
const portPackage = '@ohos-npm-ports/oxvg-napi';
const nativeBinary = 'oxvg.openharmony-arm64.node';

const basicSvg = `<svg xmlns="http://www.w3.org/2000/svg">
    <!-- Should convert to hex -->
    <g color="black"/>
    <g color="BLACK"/>
    <path fill="rgb(64 64 64)"/>
    <path fill="rgb(64, 64, 64)"/>
    <path fill="rgb(86.27451%,86.666667%,87.058824%)"/>
    <path fill="rgb(-255,100,500)"/>
</svg>`;
const basicExpected = '<svg xmlns="http://www.w3.org/2000/svg"/>';

const configSvg = `<svg xmlns="http://www.w3.org/2000/svg">
    <!-- Should convert to currentColor -->
    <g color="black"/>
    <g color="BLACK"/>
    <g color="none"/>
    <path fill="rgb(64, 64, 64)"/>
    <path fill="rgb(86.27451%,86.666667%,87.058824%)"/>
    <path fill="rgb(-255,100,500)"/>
    <path fill="none"/>
</svg>`;
const configExpected =
  '<svg xmlns="http://www.w3.org/2000/svg"><!-- Should convert to currentColor -->' +
  '<g color="currentColor"/><g color="currentColor"/><g color="none"/>' +
  '<path fill="currentColor"/><path fill="currentColor"/><path fill="currentColor"/>' +
  '<path fill="none"/></svg>';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} is not 64-bit`);
  assert.equal(header[5], 1, `${file} is not little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} is not AArch64`);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);
  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.ok(Array.isArray(pkg.files), 'published manifest must declare files');
    for (const file of ['index.js', 'index.d.ts', 'test.js', 'test.js.snapshot', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published manifest must include ${file}`);
    }
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    assert.equal(pkg.packageManager, undefined, 'packageManager pin must be removed');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.equal(range, version, `optionalDependencies["${name}"] must track ${version}`);
    }
    const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes("require('./oxvg.openharmony-arm64.node')"), 'loader must select the packaged binding');
  }

  const api = requirePackage(upstream);
  for (const name of [
    'Actor',
    'AttributeGroup',
    'ElementCategory',
    'Extends',
    'Method',
    'RemoveUnused',
    'XMLNSOrder',
    'convertSvgoConfig',
    'extend',
    'optimise',
    'optimize',
  ]) {
    assert.ok(name in api, `missing public export ${name}`);
  }
  for (const name of ['Actor', 'ElementCategory', 'AttributeGroup', 'convertSvgoConfig', 'extend', 'optimise', 'optimize']) {
    assert.equal(typeof api[name], 'function', `${name} must be a function`);
  }
  assert.equal(api.Extends.Default, 'Default');
  assert.equal(api.Extends.None, 'None');
  assert.equal(api.Extends.Safe, 'Safe');
  assert.equal(api.Method.CurrentColor, 'CurrentColor');
  assert.equal(api.XMLNSOrder.Alphabetical, 'Alphabetical');
  assert.equal(api.RemoveUnused.True, 'True');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(nativeBinary) && dirname(file) === packageDir),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  assert.equal(api.optimise(basicSvg), basicExpected);
  assert.equal(api.optimize(basicSvg), basicExpected);
  assert.equal(
    api.optimise(configSvg, { convertColors: { method: 'CurrentColor' } }),
    configExpected,
  );
  assert.throws(
    () => api.optimise(configSvg, { unknown: {} }),
    { message: 'Detected invalid optimise key: unknown' },
  );

  const defaults = api.extend('Default');
  assert.deepEqual(api.extend('Default', null), defaults);
  assert.deepEqual(api.extend('Default', undefined), defaults);
  const extended = api.extend('Default', { removeComments: null, collapseGroups: false });
  assert.equal(extended.collapseGroups, false);
  assert.equal(Object.hasOwn(extended, 'removeComments'), false);
  assert.throws(() => api.extend('Default', { collapseGroups: 'invalid' }), /bool/);
  for (const preset of ['Default', 'Safe', 'None']) {
    const base = api.extend(preset);
    assert.deepEqual(api.extend(preset, undefined), base);
    const overridden = api.extend(preset, { removeComments: null, collapseGroups: false });
    assert.equal(overridden.collapseGroups, false);
    assert.equal(Object.hasOwn(overridden, 'removeComments'), false);
  }

  assert.deepEqual(api.convertSvgoConfig(), api.extend('Default'));
  assert.deepEqual(api.convertSvgoConfig([]), api.extend('None'));
  assert.deepEqual(api.convertSvgoConfig([{ name: 'inlineStyles' }]), {
    inlineStyles: {
      onlyMatchedOnce: true,
      removeMatchedSelectors: true,
      useMqs: ['', 'screen'],
      usePseudos: [''],
    },
  });

  const actor = new api.Actor(
    '<svg xmlns="http://www.w3.org/2000/svg"><g class="group"><path d="M0 0h2v2H0Z"/><path d="M1 1h2v2H1Z"/></g></svg>',
  );
  const initial = actor.deriveState();
  assert.deepEqual(initial.history, []);
  assert.deepEqual(initial.selection, []);
  actor.select('path');
  const selected = actor.deriveState();
  assert.equal(selected.history.length, 1);
  assert.deepEqual(selected.history[0], { type: 'Select', query: 'path' });
  assert.equal(selected.selection.length, 2);
  actor.attr('fill', 'red');
  const documentWithAttr = actor.document();
  assert.match(documentWithAttr, /<path d="M0 0h2v2H0Z" fill="red"\/>/);
  assert.match(documentWithAttr, /<path d="M1 1h2v2H1Z" fill="red"\/>/);
  assert.ok(documentWithAttr.includes('<oxvg:selection oxvg:ids='));
  actor.dispatch({ type: 'Delete' });
  const finalState = actor.deriveState();
  assert.equal(finalState.history.length, 3);
  assert.deepEqual(finalState.history[2], { type: 'Delete' });
  assert.deepEqual(finalState.selection, []);
  const finalDocument = actor.document();
  assert.ok(!finalDocument.includes('<path'));
  assert.match(finalDocument, /<g class="group"\/>/);

  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  assert.equal(typeof esm.optimise, 'function');
  assert.equal(typeof esmApi.optimise, 'function');
  assert.equal(esm.optimise(basicSvg), basicExpected);
  assert.equal(esmApi.extend('Default').collapseGroups, defaults.collapseGroups);

  return {
    result: {
      exports: 11,
      optimise: true,
      optimiseConfig: true,
      invalidConfigError: true,
      extendPresets: 3,
      convertSvgoConfig: true,
      actor: {
        selected: selected.selection.length,
        history: finalState.history.length,
        deletedSelection: finalState.selection.length,
      },
      esm: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
