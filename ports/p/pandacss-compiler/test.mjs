import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = "@pandacss/compiler";
const portPackage = "@ohos-npm-ports/pandacss-compiler";

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const compilerPkg = await importPackage(upstream);
  assert.equal(compilerPkg.getBindingInfo().native, true);
  assert.equal(typeof compilerPkg.compile, 'function');
  assert.equal(typeof compilerPkg.createCompiler, 'function');

  if (process.platform === 'openharmony') {
    const bindingFile = join(dirname(manifestPath), 'compiler.openharmony-arm64.node');
    assert.ok(existsSync(bindingFile), 'missing OpenHarmony native binding');
    assert.ok(statSync(bindingFile).size > 0, 'OpenHarmony native binding is empty');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/compiler.openharmony-arm64.node')),
      `the OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const config = {
    cwd: '/virtual',
    outdir: 'styled-system',
    importMap: {
      css: ['@panda/css'],
      recipe: ['@panda/recipes'],
      pattern: ['@panda/patterns'],
      jsx: ['@panda/jsx'],
      tokens: ['@panda/tokens'],
    },
    jsxFactory: 'styled',
    jsxFramework: 'react',
    utilities: { color: { className: 'c' } },
  };

  const output = compilerPkg.compile({
    config,
    files: [
      { path: '/virtual/App.tsx', content: "import { css } from '@panda/css'; css({ color: 'red' })" },
      { path: '/virtual/Other.tsx', content: "import { css } from '@panda/css'; css({ color: 'blue' })" },
    ],
  });
  assert.deepEqual(output.diagnostics, []);
  assert.equal(output.manifest.files.length, 2);
  assert.match(output.css, /@layer utilities \{/);
  assert.match(output.css, /\.c_red\s*\{\s*color: red;\s*\}/);
  assert.match(output.css, /\.c_blue\s*\{\s*color: blue;\s*\}/);

  const compiler = compilerPkg.createCompiler(config, { crossFile: false });
  compiler.parseFileSource(
    '/virtual/Button.tsx',
    "import { css } from '@panda/css'; css({ color: 'red' })",
  );
  const atoms = compiler
    .atoms()
    .map(({ prop, value, conditions }) => ({ prop, value, conditions }))
    .sort((left, right) => left.prop.localeCompare(right.prop));
  assert.deepEqual(atoms, [
    { prop: 'color', value: 'red', conditions: [] },
  ]);
  assert.match(compiler.compile({ emitLayerDeclaration: false }).css, /\.c_red\s*\{\s*color: red;/);
  assert.equal(compiler.removeFile('/virtual/Button.tsx'), true);
  assert.deepEqual(compiler.atoms(), []);

  return {
    result: {
      native: true,
      oneShot: {
        files: output.manifest.files.length,
        diagnostics: output.diagnostics.length,
        redUtility: true,
        blueUtility: true,
      },
      stateful: {
        atoms: atoms.map(({ prop, value }) => ({ prop, value })),
        removed: true,
      },
    },
    assets: [],
  };
}
