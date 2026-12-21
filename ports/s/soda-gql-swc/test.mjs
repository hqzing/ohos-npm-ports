// @test-platforms: openharmony
// @test-platform-reason: Upstream's generated native loader uses CommonJS syntax inside a package declared as ESM, so the upstream baseline cannot load on desktop.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const upstream = "@soda-gql/swc";
const portPackage = "@ohos-npm-ports/soda-gql-swc";

const normalizePath = (value) => value.replaceAll('\\', '/');

function createConfig(root) {
  const outdir = join(root, 'graphql-system');
  return {
    analyzer: 'ts',
    baseDir: root,
    outdir,
    graphqlSystemAliases: ['@/graphql-system'],
    include: [],
    exclude: [],
    schemas: {
      default: {
        schema: [],
        inject: {
          scalars: join(outdir, 'scalars.ts'),
        },
        defaultInputDepth: 3,
        inputDepthOverrides: {},
      },
    },
    styles: { importExtension: false },
    codegen: { chunkSize: 100 },
    plugins: {},
  };
}

function relativeArtifact(root, sourcePath, idSuffix, element) {
  const relativePath = normalizePath(relative(root, sourcePath));
  const id = `${relativePath}::${idSuffix}`;
  return {
    elements: {
      [id]: {
        ...element,
        id,
        metadata: {
          sourcePath: relativePath,
          contentHash: 'port-test-content-hash',
        },
      },
    },
    report: {
      durationMs: 0,
      warnings: [],
      stats: { hits: 0, misses: 0, skips: 0 },
    },
  };
}

export default async function test({ requirePackage, resolvePackage, importPackage, mode, version, revision }) {
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRoot = dirname(resolvePackage(`${upstream}/package.json`));
  const nativeDir = join(packageRoot, 'dist', 'native');
  const loaderSource = readFileSync(join(nativeDir, 'index.js'), 'utf8');
  const localNative = join(nativeDir, 'swc.openharmony-arm64.node');
  if (mode === 'overrides') {
    assert.match(loaderSource, /case 'openharmony':/);
    assert.ok(loaderSource.includes('swc.openharmony-arm64.node'));
    assert.equal(JSON.parse(readFileSync(join(nativeDir, 'package.json'), 'utf8')).type, 'commonjs');
    assert.ok(existsSync(localNative), 'missing packaged OpenHarmony native binding');
    const binary = readFileSync(localNative);
    assert.deepEqual([...binary.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(binary[5], 1);
    assert.equal(binary.readUInt16LE(18), 183);
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(typeof cjs.createTransformer, 'function');
  assert.equal(typeof cjs.transform, 'function');
  assert.equal(typeof esm.createTransformer, 'function');
  assert.equal(typeof esm.transform, 'function');

  if (process.platform === 'openharmony') {
    const packageRequire = createRequire(resolvePackage(`${upstream}/package.json`));
    const loader = packageRequire(join(nativeDir, 'index.js'));
    const directNative = packageRequire(localNative);
    assert.equal(typeof directNative.transform, 'function');
    assert.equal(typeof directNative.SwcTransformer, 'function');
    assert.equal(loader.transform, directNative.transform);
    assert.equal(loader.SwcTransformer, directNative.SwcTransformer);
  }

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'soda-gql-swc-port-')));
  try {
    const sourceDir = join(root, 'src');
    const graphqlSystemDir = join(root, 'graphql-system');
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(graphqlSystemDir, { recursive: true });

    const graphqlSystemPath = join(graphqlSystemDir, 'index.ts');
    const scalarsPath = join(graphqlSystemDir, 'scalars.ts');
    const sourcePath = join(sourceDir, 'user.ts');
    const queryPath = join(sourceDir, 'query.ts');
    const plainPath = join(sourceDir, 'plain.ts');
    const sourceCode = [
      'import { gql } from "@/graphql-system";',
      '',
      'export const userFragment = gql.default(({ fragment }) => fragment.User({}, "id name"));',
      '',
    ].join('\n');
    const querySource = [
      'import { gql } from "@/graphql-system";',
      '',
      'export const userQuery = gql.default(({ query }) => query.user({ id: 1 }, "id name"));',
      '',
    ].join('\n');
    writeFileSync(graphqlSystemPath, 'export const gql = { default: () => {} };\n');
    writeFileSync(scalarsPath, 'export const scalar = {};\n');
    writeFileSync(sourcePath, sourceCode);
    writeFileSync(queryPath, querySource);
    writeFileSync(plainPath, 'export const untouched = 42;\n');

    const config = createConfig(root);
    const fragmentArtifact = relativeArtifact(root, sourcePath, 'userFragment', {
      type: 'fragment',
      prebuild: { typename: 'User' },
    });
    const operationArtifact = relativeArtifact(root, queryPath, 'userQuery', {
      type: 'operation',
      prebuild: {
        operationType: 'query',
        operationName: 'UserQuery',
        variableNames: [],
        document: { kind: 'Document', definitions: [] },
      },
    });

    const transformer = await esm.createTransformer({
      compilerOptions: { module: 'ESNext' },
      config,
      artifact: fragmentArtifact,
      sourceMap: true,
    });
    const esmResult = transformer.transform({ sourceCode, sourcePath });
    assert.equal(esmResult.transformed, true);
    assert.deepEqual(esmResult.errors, []);
    assert.ok(!esmResult.sourceCode.includes('gql.default'));
    assert.ok(!esmResult.sourceCode.includes('@/graphql-system'));
    assert.match(esmResult.sourceCode, /import \{ gqlRuntime \} from "@soda-gql\/core\/runtime";/);
    assert.match(esmResult.sourceCode, /gqlRuntime\.fragment\(\{\s*prebuild: \{\s*typename: "User"/);
    assert.ok(esmResult.sourceMap, 'source map should be generated');
    const sourceMap = JSON.parse(esmResult.sourceMap);
    assert.equal(sourceMap.version, 3);
    assert.ok(Array.isArray(sourceMap.sources));

    const cjsTransformer = await cjs.createTransformer({
      compilerOptions: { module: 'CommonJS' },
      config,
      artifact: fragmentArtifact,
    });
    const cjsResult = cjsTransformer.transform({ sourceCode, sourcePath });
    assert.equal(cjsResult.transformed, true);
    assert.deepEqual(cjsResult.errors, []);
    assert.match(cjsResult.sourceCode, /const __soda_gql_runtime = require\("@soda-gql\/core\/runtime"\);/);
    assert.match(cjsResult.sourceCode, /__soda_gql_runtime\.gqlRuntime\.fragment\(/);
    assert.equal(cjsResult.sourceMap, undefined);

    const stubResult = transformer.transform({
      sourceCode: 'export const gql = { default: () => {} };\n',
      sourcePath: graphqlSystemPath,
    });
    assert.equal(stubResult.transformed, true);
    assert.equal(stubResult.sourceCode, 'export {};');
    const scalarStub = transformer.transform({
      sourceCode: 'export const scalar = {};\n',
      sourcePath: scalarsPath,
    });
    assert.equal(scalarStub.transformed, true);
    assert.equal(scalarStub.sourceCode, 'export {};');

    const plainResult = transformer.transform({
      sourceCode: 'export const untouched = 42;\n',
      sourcePath: plainPath,
    });
    assert.equal(plainResult.transformed, false);
    assert.equal(plainResult.sourceCode, 'export const untouched = 42;\n');

    const operationResult = await esm.transform({
      sourceCode: querySource,
      sourcePath: queryPath,
      artifact: operationArtifact,
      config,
    });
    assert.equal(operationResult.transformed, true);
    assert.deepEqual(operationResult.errors, []);
    assert.match(operationResult.sourceCode, /gqlRuntime\.operation\(\{/);
    assert.match(operationResult.sourceCode, /gqlRuntime\.getOperation\("UserQuery"\)/);
    assert.ok(operationResult.sourceCode.includes('JSON.parse('));

    const operationCjsResult = await cjs.transform({
      sourceCode: querySource,
      sourcePath: queryPath,
      artifact: operationArtifact,
      config,
      isCjs: true,
    });
    assert.equal(operationCjsResult.transformed, true);
    assert.deepEqual(operationCjsResult.errors, []);
    assert.match(operationCjsResult.sourceCode, /__soda_gql_runtime\.gqlRuntime\.operation\(\{/);
    assert.match(operationCjsResult.sourceCode, /__soda_gql_runtime\.gqlRuntime\.getOperation\("UserQuery"\)/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        esm: true,
        cjs: true,
        operation: true,
        internalModuleStubs: true,
        unchangedFile: true,
        sourceMap: true,
      },
      assets: [],
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
