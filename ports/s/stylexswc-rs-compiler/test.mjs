import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@stylexswc/rs-compiler';
const portPackage = '@ohos-npm-ports/stylexswc-rs-compiler';
const nativeBinary = 'rs-compiler.openharmony-arm64.node';
const nativePath = `dist/${nativeBinary}`;

function assertAarch64OhosElf(file) {
  const contents = readFileSync(file);
  const header = contents.subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be an ELF file');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  assert.ok(contents.includes(Buffer.from('.note.ohos.ident')), 'binding must be linked for OpenHarmony');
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
  const root = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativePath), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the published manifest');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed from the published manifest');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    assert.ok(pkg.dependencies?.picomatch, 'picomatch runtime dependency must be preserved');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 7, 'upstream desktop optional dependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@stylexswc/rs-compiler-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const bindingPath = join(root, nativePath);
    assert.ok(existsSync(bindingPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    if (process.platform === 'openharmony') {
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    }
    assertAarch64OhosElf(bindingPath);
    const loader = readFileSync(join(root, 'dist', 'transform.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const api = requirePackage(upstream);
  const esmModule = await importPackage(upstream);
  const esmApi = esmModule.default ?? esmModule;
  const exports = [
    'admitsJsx',
    'normalizeRsOptions',
    'processStylexRules',
    'shouldTransformFile',
    'transform',
  ];
  for (const name of exports) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
    assert.equal(typeof esmApi[name], 'function', `missing ESM public export ${name}`);
  }
  assert.equal(api.SourceMaps.True, 'True');
  assert.equal(api.SourceMaps.False, 'False');
  assert.equal(api.SourceMaps.Inline, 'Inline');
  assert.equal(api.PropertyValidationMode.Throw, 'throw');
  assert.equal(api.PropertyValidationMode.Warn, 'warn');
  assert.equal(api.PropertyValidationMode.Silent, 'silent');
  assert.equal(api.admitsJsx('App.jsx'), true);
  assert.equal(api.admitsJsx('App.tsx'), true);
  assert.equal(api.admitsJsx('App.ts'), false);

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const expected = realpathSync(join(root, nativePath));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const normalized = api.normalizeRsOptions({ dev: true, include: ['src/**/*.tsx'] });
  assert.equal(normalized.dev, true);
  assert.equal(normalized.propertyValidationMode, 'silent');
  assert.ok(normalized.importSources.includes('stylex'));
  assert.deepEqual(normalized.include, ['src/**/*.tsx']);
  assert.deepEqual(normalized.exclude, []);

  const styleSource = `
    import stylex from "@stylexjs/stylex";

    export const styles = stylex.create({
      default: {
        backgroundColor: "red",
        color: "blue",
        backgroundPosition: "end",
        float: "start"
      },
    });
  `;
  const styleOptions = {
    dev: false,
    treeshakeCompensation: true,
    unstable_moduleResolution: { type: 'commonJS' },
  };
  const transformed = api.transform('page.tsx', styleSource, styleOptions);
  assert.equal(transformed.metadata.stylex.length, 4);
  assert.deepEqual(
    transformed.metadata.stylex.map(([className, rule, priority]) => [
      className,
      rule.ltr,
      rule.rtl ?? null,
      priority,
    ]),
    [
      ['xrkmrrc', '.xrkmrrc{background-color:red}', null, 3000],
      ['xju2f9n', '.xju2f9n{color:blue}', null, 3000],
      ['x1ifmvib', '.x1ifmvib{background-position:right}', '.x1ifmvib{background-position:left}', 2000],
      ['xrbpyxo', '.xrbpyxo{float:left}', '.xrbpyxo{float:right}', 3000],
    ],
  );
  assert.ok(transformed.code.includes('$$css: true'));
  assert.ok(transformed.code.includes('xrkmrrc'));
  assert.equal(esmApi.transform('page.tsx', styleSource, styleOptions).code, transformed.code);

  const sheet = api.processStylexRules(transformed.metadata.stylex, { useLayers: false });
  assert.ok(sheet.includes('.xrkmrrc') && sheet.includes('background-color:red'));
  assert.ok(sheet.includes('.xju2f9n') && sheet.includes('color:blue'));
  assert.ok(sheet.includes("html:not([dir='rtl']) .x1ifmvib{background-position:right}"));
  assert.ok(sheet.includes("html[dir='rtl'] .x1ifmvib{background-position:left}"));
  const layeredSheet = api.processStylexRules(transformed.metadata.stylex, true);
  assert.ok(layeredSheet.includes('@layer priority1'));
  assert.ok(layeredSheet.includes('@layer priority2'));
  assert.ok(layeredSheet.includes('.xrkmrrc{background-color:red}'));
  assert.ok(layeredSheet.includes("html:not([dir='rtl']) .xrbpyxo{float:left}"));

  const mappedSource = `
    import * as stylex from "@stylexjs/stylex";
    export const s = stylex.create({ r: { color: "red" } });
  `;
  const mapped = api.transform('Map.tsx', mappedSource, {
    sourceMap: api.SourceMaps.True,
    unstable_moduleResolution: { type: 'commonJS' },
  });
  const map = JSON.parse(mapped.map);
  assert.equal(map.version, 3);
  assert.deepEqual(map.sources, ['Map.tsx']);
  assert.deepEqual(map.sourcesContent, [mappedSource]);

  const filteredCode = '// comment\nexport const x = 1;\n';
  const filtered = api.transform(join(projectDir, 'src', 'ignored.tsx'), filteredCode, {
    include: ['nonexistent/**'],
  });
  assert.equal(filtered.code, filteredCode);
  assert.deepEqual(filtered.metadata, { stylex: [] });
  assert.equal(filtered.map, undefined);
  assert.equal(
    api.shouldTransformFile(join(projectDir, 'src', 'Button.tsx'), ['src/**/*.tsx'], []),
    true,
  );
  assert.equal(
    api.shouldTransformFile(join(projectDir, 'src', 'Button.test.tsx'), ['src/**/*.tsx'], [/\.test\./]),
    false,
  );

  const constantsSource = `
    import * as stylex from "@stylexjs/stylex";
    export const c = stylex.defineConsts({ a: null, b: 1, c: 'red', d: true, e: 0 });
  `;
  const constants = api.transform(join(projectDir, 'consts.stylex.js'), constantsSource, {
    dev: false,
    runtimeInjection: false,
    treeshakeCompensation: true,
    unstable_moduleResolution: { type: 'commonJS', rootDir: projectDir },
  });
  const constantValues = constants.metadata.stylex.map(([, rule]) => rule.constVal);
  assert.deepEqual(constantValues, [null, 1, 'red', true, 0]);

  assert.throws(
    () => api.transform('page.tsx', styleSource, { ...styleOptions, maxEvaluationDepth: -1 }),
    /maxEvaluationDepth must be a whole number between 1 and 8192/,
  );

  const packageRequire = createRequire(join(root, 'package.json'));
  const binding = packageRequire(join(root, 'dist', 'transform.js'));
  assert.equal(typeof binding.transform, 'function');
  assert.equal(typeof binding.processStylexRulesNative, 'function');
  assert.deepEqual(binding.mediaQueryWidthBound('(max-width: 600px)'), { kind: 'max', value: 600 });
  assert.equal(typeof binding.getPriority('color'), 'number');
  assert.equal(typeof binding.collationDataVersion().unicode, 'string');
  assert.equal(binding.transform('page.tsx', styleSource, styleOptions).code, transformed.code);

  return {
    result: {
      exports: exports.length,
      transformedRules: transformed.metadata.stylex.length,
      cssExtracted: true,
      rtlRule: true,
      processRules: true,
      layeredSheet: true,
      sourceMap: true,
      filteredFile: true,
      constants: constantValues,
      optionValidation: true,
      nativeBinding: true,
      esmMatchesCjs: true,
    },
    assets: [],
  };
}
