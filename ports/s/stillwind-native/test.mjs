import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@stillwind/native';
const portPackage = '@ohos-npm-ports/stillwind-native';
const nativeBinary = 'dist/stillwind_native.openharmony-arm64.node';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function realpathOrSelf(file) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

export default async function test({
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('dist/index.js'), 'published files must include the ESM loader');
    for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) {
      assert.equal(pkg.scripts?.[name], undefined, `${name} script must not run during installation`);
    }
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name.startsWith('@stillwind/native-')) assert.equal(range, version, `${name} must match upstream ${version}`);
    }
    const binaryPath = join(packageRoot, ...nativeBinary.split('/'));
    assert.ok(existsSync(binaryPath), 'installed port is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'dist', 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must select OpenHarmony');
    assert.ok(loader.includes("require('./stillwind_native.openharmony-arm64.node')"), 'loader must probe the packaged OpenHarmony binding');
  }

  const binding = await importPackage(upstream);
  assert.equal(binding.__napiBindingTarget, 'native');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const binaryPath = join(packageRoot, ...nativeBinary.split('/'));
    const loaded = process.report.getReport().sharedObjects.map(realpathOrSelf);
    assert.ok(
      loaded.includes(realpathOrSelf(binaryPath)),
      `OpenHarmony binding was not loaded from the port package: ${loaded.join(', ')}`,
    );
  }
  for (const name of [
    'NativeDesignSystemLoader',
    'NativeProjectSession',
    'compileSource',
    'compileProject',
    'minifyCss',
    'fingerprint',
    'candidateSegments',
    'decodeArbitraryValue',
    'foldCalcExpressions',
    'customPropertyReferences',
  ]) {
    assert.equal(typeof binding[name], 'function', `missing export ${name}`);
  }

  const minified = binding.minifyCss('.a { color: red }');
  assert.equal(minified.css, '.a{color:red}');
  assert.deepEqual(minified.warnings, []);

  const fingerprint = binding.fingerprint('stillwind');
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(fingerprint, binding.fingerprint(new TextEncoder().encode('stillwind')));
  assert.notEqual(fingerprint, binding.fingerprint('stillwind '));

  const segments = binding.candidateSegments('hover:bg-[red]/50', ':');
  assert.deepEqual(segments, ['hover', 'bg-[red]/50']);
  const decoded = binding.decodeArbitraryValue('calc(1px_+_2px)');
  assert.equal(decoded, 'calc(1px + 2px)');
  const references = binding.customPropertyReferences('a{color:var(--x);width:--spacing(2);background:url(--not)}');
  assert.deepEqual(references, ['--spacing', '--x']);
  const folded = binding.foldCalcExpressions('a{width:calc(1px + 2px);height:calc(10% + 2rem)}');
  assert.equal(folded, 'a{width:3px;height:calc(10% + 2rem)}');
  assert.equal(binding.completionDetail('.a { color: red }'), 'color: red;');

  const definitions = '@theme{--color-brand:red;}:root,:host{@stillwind-slot theme;}@utility tone{color:var(--color-brand);}@stillwind-slot utilities;';
  const loader = new binding.NativeDesignSystemLoader();
  const provided = loader.provide(0, 'root.css', definitions);
  assert.equal(provided.kind, 'complete');
  const query = loader.editorQuery();
  const preview = query.previewCandidate('tone');
  assert.equal(preview, '&{color:var(--color-brand);}');
  const themeValues = query.themeValues();
  assert.deepEqual(themeValues, { '--color-brand': 'red' });

  const compiled = binding.compileSource({
    source: 'import {style} from "stillwind/react";export const item=style("tone");',
    moduleId: 'sample.tsx',
    uri: 'file:///sample.tsx',
    sourceMapSource: 'file:///sample.tsx',
    language: 'tsx',
    moduleKind: 'unambiguous',
    css: {
      content: definitions,
      name: 'root.css',
      uri: 'file:///root.css',
      sourceMapSource: 'file:///root.css',
    },
  });
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(compiled.lintFindings, []);
  assert.equal(compiled.classes.length, 1);
  const className = compiled.classes[0].className;
  assert.match(className, /^sw_/);
  assert.equal(compiled.code, `export const item={className:"${className}"};`);
  assert.ok(compiled.css.includes(`.${className}{color:var(--color-brand);}`));

  return {
    result: {
      target: binding.__napiBindingTarget,
      minified: minified.css,
      fingerprint,
      segments,
      decoded,
      references,
      folded,
      completion: binding.completionDetail('.a { color: red }'),
      preview,
      themeValues,
      className,
      code: compiled.code,
      css: compiled.css,
    },
    assets: [],
  };
}
