import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = 'noxcturnal';
const portPackage = '@ohos-npm-ports/noxcturnal';
const nativeBinary = 'noxcturnal.openharmony-arm64.node';

function hostSuffix() {
  if (process.platform === 'darwin') return `darwin-${process.arch}`;
  if (process.platform === 'win32') return `win32-${process.arch}-msvc`;
  if (process.platform === 'linux') {
    const glibc = process.report?.getReport?.()?.header?.glibcVersionRuntime;
    return `linux-${process.arch}-${glibc ? 'gnu' : 'musl'}`;
  }
  return `${process.platform}-${process.arch}`;
}

export default async function test({
  importPackage,
  requirePackage,
  resolvePackage,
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
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    const binaryPath = join(root, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'OpenHarmony binding is not an ELF binary');
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  const publicFunctions = [
    'classify',
    'composeNativePipeline',
    'defineNativePipeline',
    'defineNativePlugin',
    'definePipelinePhase',
    'defineVisitor',
    'registerParserAdapter',
    'transform',
  ];
  for (const api of [cjs, esm]) {
    for (const name of publicFunctions) {
      assert.equal(typeof api[name], 'function', `missing public export ${name}`);
    }
    assert.equal(api.classify('fixture.js', 'const value = 1').syntax, 'js');
    assert.equal(api.classify('fixture.ts', 'const value: number = 1').syntax, 'ts');
    assert.equal(api.classify('fixture.tsx', 'const view = <View />').syntax, 'tsx');
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => basename(file));
  assert.ok(
    loadedBindings.includes(`noxcturnal.${hostSuffix()}.node`),
    `native binding for ${hostSuffix()} was not loaded: ${loadedBindings.join(', ')}`,
  );
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loadedModules = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loadedModules.includes(join(root, nativeBinary)), 'OpenHarmony loader did not select the packaged binding');
  }

  let visits = 0;
  const plugin = cjs.defineNativePlugin({
    name: 'port-smoke-visitor',
    visitors: [
      cjs.defineVisitor('NumericLiteral', { fields: ['value'] }, (path) => {
        if (path.node.value === 3) {
          visits++;
          path.replaceWith('4');
        }
      }),
    ],
  });
  const pipeline = cjs.defineNativePipeline({
    phases: [
      { name: 'parameters', native: { transforms: { parameters: true } } },
      { name: 'visitor', plugins: [plugin] },
    ],
  });
  const transformed = cjs.transform(
    'function read(value = 3) { return value; } globalThis.result = read();',
    'fixture.js',
    pipeline,
  );
  assert.equal(transformed.status, 'complete');
  assert.equal(visits, 1);
  const transformedContext = {};
  new Function('globalThis', transformed.code)(transformedContext);
  assert.equal(transformedContext.result, 4);

  const tsPipeline = esm.defineNativePipeline({
    phases: [{ name: 'typescript', native: { typescript: 'strip' } }],
  });
  const stripped = esm.transform('const value: number = 2; globalThis.result = value;', 'fixture.ts', tsPipeline);
  assert.equal(stripped.status, 'complete');
  assert.ok(!stripped.code.includes(': number'));
  const strippedContext = {};
  new Function('globalThis', stripped.code)(strippedContext);
  assert.equal(strippedContext.result, 2);

  const flow = cjs.transform(
    '// @flow\nconst value: number = 1;\nglobalThis.result = value;',
    'fixture.js',
    cjs.defineNativePipeline({ phases: [] }),
  );
  assert.equal(flow.status, 'complete');
  assert.ok(!flow.code.includes(': number'));
  const flowContext = {};
  new Function('globalThis', flow.code)(flowContext);
  assert.equal(flowContext.result, 1);

  const parsing = cjs.defineNativePipeline({
    phases: [
      {
        name: 'parse',
        plugins: [
          cjs.defineVisitor('NumericLiteral', { fields: ['value'] }, () => {}),
        ],
      },
    ],
  });
  assert.throws(
    () => cjs.transform('const =;', 'invalid.js', parsing),
    (error) =>
      error.name === 'SyntaxError' &&
      error.code === 'TRANSFORM_SYNTAX_ERROR' &&
      error.filename === join(projectDir, 'invalid.js') &&
      error.loc?.line === 1 &&
      /const =;/.test(error.codeFrame.replace(/\x1B\[[0-9;]*m/g, '')),
  );

  return {
    result: {
      classify: ['js', 'ts', 'tsx'],
      visitorTransform: transformedContext.result,
      typescriptStrip: strippedContext.result,
      flowErase: flowContext.result,
      syntaxDiagnostic: true,
      nativeBinding: `noxcturnal.${hostSuffix()}.node`,
    },
    assets: [],
  };
}
