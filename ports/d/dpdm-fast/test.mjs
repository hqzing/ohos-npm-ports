import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'dpdm-fast';
const portPackage = '@ohos-npm-ports/dpdm-fast';
const nativeBinary = 'native/openharmony-arm64/dpdm.node';
const stripAnsi = (value) => value.replace(/\x1b\[[0-9;]*m/g, '');
const slash = (value) => value.replaceAll('\\', '/');

function assertSameFile(actual, expected) {
  const left = statSync(actual);
  const right = statSync(expected);
  assert.deepEqual([left.dev, left.ino], [right.dev, right.ino]);
}

const publicFunctions = [
  'defineConfig',
  'findConfigFile',
  'loadConfig',
  'parseDependencyTree',
  'normalizeOptions',
  'globFiles',
  'appendSuffix',
  'simpleResolver',
  'createCachedSimpleResolver',
  'shortenTree',
  'getPackageName',
  'groupDependencyTreeByPackage',
  'groupEntriesByPackage',
  'uniqueCirculars',
  'groupCircularsByPackage',
  'parseCircular',
  'parseDependents',
  'parseWarnings',
  'prettyTree',
  'prettyCircular',
  'prettyWarning',
  'isEmpty',
];

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    const binaryPath = join(root, 'native', 'openharmony-arm64', 'dpdm.node');
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  for (const api of [cjs, esm]) {
    for (const name of publicFunctions) {
      assert.equal(typeof api[name], 'function', `missing public export ${name}`);
    }
    assert.equal(api.DependencyKind.CommonJS, 'CommonJS');
    assert.equal(api.DependencyKind.StaticImport, 'StaticImport');
    assert.equal(api.DependencyKind.DynamicImport, 'DynamicImport');
    assert.equal(api.DependencyKind.StaticExport, 'StaticExport');
    assert.equal(typeof api.defaultOptions, 'object');
    assert.equal(typeof api.defaultWarningOptions, 'object');
  }

  const fixtureRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dpdm-fast-port-')));
  try {
    const workDir = join(fixtureRoot, 'work');
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(workDir, 'package.json'), `${JSON.stringify({ name: 'dpdm-port-fixture', version: '1.0.0', private: true })}\n`);
    writeFileSync(join(workDir, 'a.ts'), "import { b } from './b';\nexport const a = b;\n");
    writeFileSync(join(workDir, 'b.ts'), "import { a } from './a';\nexport const b = a;\n");
    writeFileSync(
      join(workDir, 'entry.ts'),
      "import { a } from './a';\nimport type { Shape } from './types';\nexport const value: Shape = { a };\n",
    );
    writeFileSync(join(workDir, 'types.ts'), 'export interface Shape { a: string }\n');
    writeFileSync(join(workDir, 'missing.ts'), "import './not-there';\nexport const missing = true;\n");
    writeFileSync(join(workDir, 'dynamic.ts'), "export async function load() {\n  return import('./lazy');\n}\n");
    writeFileSync(join(workDir, 'lazy.ts'), 'export const lazyValue = 1;\n');

    const progress = [];
    const tree = await cjs.parseDependencyTree('entry.ts', {
      cwd: workDir,
      transform: true,
      onProgress(event, target) {
        progress.push([event, slash(target)]);
      },
    });
    assert.equal(tree['entry.ts'].length, 1);
    assert.deepEqual(tree['entry.ts'][0], {
      issuer: 'entry.ts',
      request: './a',
      kind: 'StaticImport',
      id: 'a.ts',
    });
    assert.equal(tree['a.ts'][0].id, 'b.ts');
    assert.equal(tree['b.ts'][0].id, 'a.ts');
    assert.ok(!('types.ts' in tree), 'transform must drop type-only dependencies');
    assert.ok(progress.some(([event]) => event === 'start'));
    assert.ok(progress.some(([event]) => event === 'end'));

    const untransformed = await cjs.parseDependencyTree('entry.ts', { cwd: workDir });
    assert.ok(untransformed['entry.ts'].some((dep) => dep.request === './types'));

    const circulars = cjs.parseCircular(tree);
    assert.deepEqual(circulars, [['a.ts', 'b.ts']]);
    assert.deepEqual(cjs.parseCircular(tree, false, [['b.ts', 'a.ts']]), []);
    const dependents = cjs.parseDependents(tree);
    assert.deepEqual(dependents['a.ts'], ['b.ts', 'entry.ts']);
    assert.ok(cjs.prettyTree(tree, ['entry.ts']).includes('entry.ts'));
    assert.equal(stripAnsi(cjs.prettyCircular(circulars)), '  1) a.ts -> b.ts');

    const dynamicTree = await cjs.parseDependencyTree('dynamic.ts', { cwd: workDir });
    assert.equal(dynamicTree['dynamic.ts'][0].kind, 'DynamicImport');
    assert.ok('lazy.ts' in dynamicTree);
    const skippedTree = await cjs.parseDependencyTree('dynamic.ts', { cwd: workDir, skipDynamicImports: true });
    assert.deepEqual(skippedTree['dynamic.ts'], []);
    assert.ok(!('lazy.ts' in skippedTree));

    const missingTree = await cjs.parseDependencyTree('missing.ts', { cwd: workDir });
    const missingDependents = cjs.parseDependents(missingTree);
    const warnings = cjs.parseWarnings(missingTree, missingDependents);
    assert.deepEqual(warnings, ['miss "./not-there" in "missing.ts"']);
    assert.deepEqual(stripAnsi(cjs.prettyWarning(warnings)), '  1) miss "./not-there" in "missing.ts"');
    assert.deepEqual(cjs.parseWarnings(missingTree, missingDependents, { ignoreMissWarnings: [/^\.\/not-there$/] }), []);

    const normalized = cjs.normalizeOptions({ cwd: workDir, transform: true, extensions: ['.ts', '.js'] });
    assert.equal(normalized.transform, true);
    assert.ok(normalized.extensions.includes('.ts'));
    assert.ok(normalized.include instanceof RegExp);
    assert.ok(normalized.exclude instanceof RegExp);
    assertSameFile(await cjs.appendSuffix(join(workDir, 'a'), ['', '.ts', '.js']), join(workDir, 'a.ts'));
    const globbed = await cjs.globFiles('*.ts', workDir);
    assert.ok(globbed.includes('a.ts') && globbed.includes('entry.ts'));
    const resolved = await cjs.simpleResolver(workDir, './a', ['', '.ts', '.js']);
    assert.ok(slash(resolved).endsWith('/a.ts'));
    const cachedResolver = cjs.createCachedSimpleResolver();
    assertSameFile(await cachedResolver(workDir, './a', ['', '.ts']), resolved);
    assertSameFile(await cachedResolver(workDir, './a', ['', '.ts']), resolved);
    assert.equal(await cachedResolver(workDir, 'fs', ['', '.ts']), 'fs');
    assert.equal(await cachedResolver(workDir, './absent', ['', '.ts']), null);

    assert.equal(cjs.getPackageName(workDir, 'a.ts'), 'dpdm-port-fixture');
    assert.equal(cjs.getPackageName(workDir, 'fs'), 'fs');
    assert.deepEqual(cjs.uniqueCirculars([['a', 'b'], ['b', 'a'], ['x', 'y']]), [['a', 'b'], ['x', 'y']]);
    assert.deepEqual(cjs.groupEntriesByPackage(['a.ts', 'entry.ts'], workDir), ['dpdm-port-fixture']);
    assert.deepEqual(cjs.groupCircularsByPackage(circulars, workDir), [['dpdm-port-fixture']]);
    const groupedTree = cjs.groupDependencyTreeByPackage(tree, workDir);
    assert.ok('dpdm-port-fixture' in groupedTree);
    assert.deepEqual(cjs.parseCircular(groupedTree), []);
    const shortened = cjs.shortenTree(workDir, {
      [join(workDir, 'a.ts')]: [{
        issuer: join(workDir, 'a.ts'),
        request: './b',
        kind: 'StaticImport',
        id: join(workDir, 'b.ts'),
      }],
      [join(workDir, 'b.ts')]: null,
    });
    assert.ok('a.ts' in shortened && 'b.ts' in shortened);
    assert.equal(cjs.isEmpty(null), true);
    assert.equal(cjs.isEmpty({}), true);
    assert.equal(cjs.isEmpty({ a: 1 }), false);

    const configDir = join(fixtureRoot, 'config');
    mkdirSync(join(configDir, 'src'), { recursive: true });
    writeFileSync(join(configDir, 'src', 'index.ts'), "import './dep';\nexport const index = 1;\n");
    writeFileSync(join(configDir, 'src', 'dep.ts'), 'export const dep = 2;\n');
    writeFileSync(
      join(configDir, 'dpdm.config.ts'),
      "export default { files: ['src/index.ts'], tree: false, circular: true, warning: false };\n",
    );
    const configObject = { files: ['src/index.ts'], transform: true };
    assert.equal(cjs.defineConfig(configObject), configObject);
    const configFile = cjs.findConfigFile(configDir);
    assert.ok(configFile && slash(configFile).endsWith('/dpdm.config.ts'));
    assert.deepEqual(await cjs.loadConfig(configDir), {
      files: ['src/index.ts'],
      tree: false,
      circular: true,
      warning: false,
    });

    const esmTree = await esm.parseDependencyTree('entry.ts', { cwd: workDir, transform: true });
    assert.deepEqual(Object.keys(esmTree).sort(), Object.keys(tree).sort());
    assert.deepEqual(esm.parseCircular(esmTree), circulars);

    if (process.platform === 'openharmony' && mode === 'overrides') {
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      const loaded = Object.keys(projectRequire.cache).map(slash);
      assert.ok(
        loaded.some((file) => file.endsWith('/native/openharmony-arm64/dpdm.node')),
        `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
      );
    }

    const cli = join(root, 'scripts', 'dpdm.js');
    const outputJson = join(fixtureRoot, 'output.json');
    run(process.execPath, [
      cli,
      '--cwd', workDir,
      'entry.ts',
      '--no-progress',
      '--no-tree',
      '--no-warning',
      '-o', outputJson,
    ], { capture: true });
    const output = JSON.parse(readFileSync(outputJson, 'utf8'));
    assert.deepEqual(output.entries, ['entry.ts']);
    assert.equal(output.circulars.length, 1);
    assert.deepEqual([...output.circulars[0]].sort(), ['a.ts', 'b.ts']);
    assert.equal(output.tree['entry.ts'][0].id, 'a.ts');

    const exitRun = run(process.execPath, [
      cli,
      '--cwd', workDir,
      'entry.ts',
      '--no-progress',
      '--no-tree',
      '--no-warning',
      '--exit-code', 'circular:2',
    ], { capture: true, allowExitCodes: [2] });
    assert.equal(exitRun.code, 2);

    const symbolJson = join(fixtureRoot, 'symbol.json');
    run(process.execPath, [
      cli,
      '--cwd', workDir,
      'entry.ts',
      '--symbol',
      '--no-progress',
      '--no-tree',
      '--no-warning',
      '-o', symbolJson,
    ], { capture: true });
    const symbolOutput = JSON.parse(readFileSync(symbolJson, 'utf8'));
    assert.ok(symbolOutput.symbol && symbolOutput.symbol['entry.ts']);
    assert.ok(Array.isArray(symbolOutput.symbol['entry.ts'].imports));

    const configJson = join(fixtureRoot, 'config-output.json');
    run(process.execPath, [
      cli,
      '--cwd', configDir,
      '--no-progress',
      '-o', configJson,
    ], { capture: true });
    const configOutput = JSON.parse(readFileSync(configJson, 'utf8'));
    assert.deepEqual(configOutput.entries, ['src/index.ts']);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        publicFunctions: publicFunctions.length,
        parseTree: Object.keys(tree).length,
        circulars: circulars.length,
        transform: true,
        dynamicImports: true,
        warnings: warnings.length,
        resolver: true,
        config: true,
        cli: {
          json: true,
          circularExitCode: 2,
          symbol: true,
          config: true,
        },
      },
      assets: [],
    };
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
}
