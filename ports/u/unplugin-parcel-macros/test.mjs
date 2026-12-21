import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = 'unplugin-parcel-macros';
const portPackage = '@ohos-npm-ports/unplugin-parcel-macros';

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(resolvePackage('unplugin-parcel-macros/package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'unplugin-macros.js');
  if (mode === 'overrides') {
    assert.equal('packageManager' in pkg, false, 'packageManager pin must be removed');
    assert.equal(pkg.dependencies['@swc/wasm'], pkg.dependencies['@swc/core']);
  }

  const macros = requirePackage('unplugin-parcel-macros');
  for (const framework of ['vite', 'webpack', 'rollup', 'esbuild']) {
    assert.equal(typeof macros[framework], 'function', `${framework} plugin factory missing`);
  }
  const plugin = macros.vite();
  assert.equal(plugin.name, 'unplugin-macros');

  const fixture = mkdtempSync(join(projectDir, '.unplugin-parcel-macros-'));
  try {
    writeFileSync(join(fixture, 'macro.js'), [
      'exports.answer = function answer(a, b) { return a + b; };',
      'exports.css = function css(rule) {',
      "  const className = '_' + Buffer.from(rule).toString('hex').slice(0, 8);",
      '  this.addAsset({ type: \'css\', content: `.${className} { ${rule} }` });',
      '  return className;',
      '};',
      '',
    ].join('\n'));
    writeFileSync(join(fixture, 'ts-macro.ts'), [
      'export function double(value: number): number { return value * 2; }',
      'export function greet(name: string): string { return `hello ${name}`; }',
      '',
    ].join('\n'));

    const inputPath = join(fixture, 'input.ts');
    const input = [
      "import { answer, css } from './macro.js' with { type: 'macro' };",
      "import { double, greet } from './ts-macro.ts' with { type: 'macro' };",
      'const total: number = answer(20, 22);',
      'const twice: number = double(total);',
      "const message: string = greet('openharmony');",
      "const className: string = css('color: red');",
      'export { total, twice, message, className };',
      '',
    ].join('\n');
    writeFileSync(inputPath, input);

    assert.equal(plugin.transformInclude(inputPath), true);
    assert.equal(plugin.transformInclude('/project/node_modules/nested.js'), false);
    assert.equal(
      await plugin.transform.call({ addWatchFile() {} }, 'export const untouched = 1;\n', inputPath),
      undefined,
      'source without macro imports must be left unchanged',
    );

    const transformed = await plugin.transform.call({ addWatchFile() {} }, input, inputPath);
    assert.ok(transformed && typeof transformed.code === 'string');
    assert.match(transformed.code, /const total: number = 42;/);
    assert.match(transformed.code, /const twice: number = 84;/);
    assert.match(transformed.code, /const message: string = "hello openharmony";/);
    assert.match(transformed.code, /const className: string = "_636f6c6f";/);
    assert.equal(transformed.map.version, 3);
    assert.ok(transformed.map.sources.some((source) => source.endsWith('input.ts')));

    const assetMatch = transformed.code.match(/import "([^"]+\.css)";/);
    assert.ok(assetMatch, 'macro CSS asset import missing');
    const assetId = assetMatch[1];
    assert.equal(plugin.resolveId(assetId), assetId);
    assert.equal(plugin.loadInclude(assetId), true);
    const asset = plugin.load(assetId);
    assert.match(asset, /\._636f6c6f \{ color: red \}/);
    assert.match(asset, /sourceMappingURL=data:application\/json/);

    return {
      result: { transformed: true, typescriptMacro: true, asset: true, sourceMap: true },
      assets: [],
    };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}
