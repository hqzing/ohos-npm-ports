import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@corsa-bind/napi';
const portPackage = '@ohos-npm-ports/corsa-bind-napi';
const nativeBinary = 'corsa_node.openharmony-arm64.node';

function findPackageRoot(projectDir, specifier) {
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  let directory = dirname(projectRequire.resolve(specifier));
  for (;;) {
    const manifestPath = join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (manifest.name === upstream || manifest.name === portPackage) return directory;
    }
    const parent = dirname(directory);
    assert.notEqual(parent, directory, `Cannot locate installed manifest for ${specifier}`);
    directory = parent;
  }
}

function realpathOrSelf(file) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

function assertAarch64OhosElf(file) {
  const contents = readFileSync(file);
  const header = contents.subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  assert.ok(contents.includes(Buffer.from('.note.ohos.ident')), 'binding must be linked for OpenHarmony');
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  mode,
  version,
  revision,
}) {
  const packageRoot = findPackageRoot(projectDir, upstream);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding',
    );
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 8, 'upstream desktop optional dependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const bindingPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(bindingPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
    if (process.platform === 'openharmony') {
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    }
    assertAarch64OhosElf(bindingPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const binding = projectRequire(join(packageRoot, 'index.js'));
  const api = await importPackage(upstream);
  assert.equal(api.default, binding);
  assert.equal(typeof binding.version, 'function');
  assert.equal(binding.version(), version);
  assert.equal(api.version(), version);

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = realpathOrSelf(join(packageRoot, nativeBinary));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map(realpathOrSelf);
    assert.ok(
      loaded.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  for (const name of [
    'CorsaApiClient',
    'CorsaSpanMap',
    'CorsaVirtualDocument',
    'classifyTypeText',
    'contentMappersFromConfig',
    'decodeSourceFile',
    'isContentMappedSourceFile',
    'isUnsafeAssignment',
    'isUnsafeReturn',
    'nativeLintRuleMetas',
    'runNativeLintRule',
    'splitTopLevelTypeText',
    'splitTypeText',
  ]) {
    assert.equal(typeof api[name], 'function', `missing native or wrapper export ${name}`);
  }

  assert.equal(api.classifyTypeText('"value"'), 'string');
  assert.equal(api.classifyTypeText('42n'), 'bigint');
  assert.deepEqual(api.splitTopLevelTypeText('Promise<string | number> | null', '|'), [
    'Promise<string | number>',
    'null',
  ]);
  assert.deepEqual(api.splitTypeText('string | Promise<Array<number>> & undefined'), [
    'string',
    'Promise<Array<number>>',
    'undefined',
  ]);
  assert.equal(api.isArrayLikeTypeTexts(['ReadonlyArray<string>']), true);
  assert.equal(api.isStringArrayLikeTypeTexts(['readonly string[]']), true);
  assert.equal(api.isStringArrayLikeTypeTexts(['Array<number>']), false);
  assert.equal(api.isPromiseLikeTypeTexts(['Promise<string>']), true);
  assert.equal(api.isPromiseLikeTypeTexts([], ['then']), true);
  assert.equal(api.isErrorLikeTypeTexts(['TypeError']), true);
  assert.equal(api.isAnyLikeTypeTexts(['any']), true);
  assert.equal(
    api.isUnsafeAssignment({ sourceTypeTexts: ['Set<any>'], targetTypeTexts: ['Set<string>'] }),
    true,
  );
  assert.equal(
    api.isUnsafeAssignment({ sourceTypeTexts: ['any'], targetTypeTexts: ['unknown'] }),
    false,
  );
  assert.equal(
    api.isUnsafeReturn({ sourceTypeTexts: ['Promise<any>'], targetTypeTexts: ['Promise<string>'] }),
    true,
  );

  const document = api.CorsaVirtualDocument.untitled(
    '/virtual/demo.ts',
    'typescript',
    'const value = 1;\n',
  );
  assert.equal(document.version, 1);
  document.applyChanges([
    {
      range: { start: { line: 0, character: 14 }, end: { line: 0, character: 15 } },
      text: '2',
    },
  ]);
  assert.equal(document.version, 2);
  assert.equal(document.text, 'const value = 2;\n');
  assert.ok(document.uri.includes('untitled:'));
  assert.equal(document.state().languageId, 'typescript');
  const memoryDocument = api.CorsaVirtualDocument.inMemory(
    'workspace',
    '/src/demo.ts',
    'typescript',
    'export const answer = 42;\n',
  );
  assert.ok(memoryDocument.uri.startsWith('corsa://'));
  assert.equal(memoryDocument.languageId, 'typescript');

  const spanMap = api.CorsaSpanMap.fromSegments([
    {
      virtualStart: 0,
      virtualEnd: 4,
      originalStart: 8,
      originalEnd: 12,
      kind: api.SpanMap.Kind.Verbatim,
      features: api.SpanMap.Feature.Hover,
    },
  ]);
  assert.equal(spanMap.segmentCount, 1);
  assert.deepEqual(spanMap.virtualToOriginalPosition(1, api.SpanMap.Feature.Hover), {
    position: 9,
    fidelity: api.SpanMap.Fidelity.Exact,
  });
  assert.equal(
    spanMap.virtualToOriginalPosition(1, api.SpanMap.Feature.Rename).fidelity,
    api.SpanMap.Fidelity.None,
  );
  assert.deepEqual(spanMap.originalToVirtualPositions(9, api.SpanMap.Feature.Rename), []);

  const mappers = api.contentMappersFromConfig({
    contentMappers: [{ package: 'vue-mapper', extensions: ['.vue'] }],
  });
  assert.deepEqual(mappers, [{ package: 'vue-mapper', extensions: ['.vue'] }]);
  assert.deepEqual(
    api.contentMappersFromConfig({
      raw: { contentMappers: [{ package: 'vue-mapper', extensions: ['.vue'] }] },
    }),
    mappers,
  );
  assert.deepEqual(api.contentMappersFromConfig({ compilerOptions: {} }), []);
  const invalidPayload = new Uint8Array([1, 2, 3]);
  assert.equal(api.isContentMappedSourceFile(invalidPayload), false);
  assert.throws(() => api.decodeSourceFile(invalidPayload), /shorter than the 44 byte header/);

  const diagnostics = api.runNativeLintRule('no-array-delete', {
    kind: 'UnaryExpression',
    range: { start: 0, end: 20 },
    fields: { operator: 'delete' },
    children: {
      argument: {
        kind: 'MemberExpression',
        range: { start: 7, end: 20 },
        fields: { computed: true },
        children: {
          object: {
            kind: 'Identifier',
            range: { start: 7, end: 13 },
            text: 'values',
            typeTexts: ['number[]'],
          },
          property: {
            kind: 'Identifier',
            range: { start: 14, end: 19 },
            text: 'index',
          },
        },
      },
    },
  });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].messageId, 'unexpected');
  assert.deepEqual(
    diagnostics[0].suggestions[0].fixes.map((fix) => fix.replacementText),
    ['', '.splice(', ', 1)'],
  );
  const metas = api.nativeLintRuleMetas();
  assert.ok(Array.isArray(metas) && metas.length > 50, 'native lint rule registry must be populated');
  const bridgeMetas = new Map(metas.map((meta) => [meta.name, meta.bridge]));
  assert.deepEqual(bridgeMetas.get('consistent-return'), { maxDepth: 5 });
  assert.deepEqual(bridgeMetas.get('no-array-delete'), {
    maxDepth: 2,
    typeTexts: { minDepth: 2, maxDepth: 2 },
  });

  const orchestrator = await importPackage(`${upstream}/orchestrator`);
  assert.equal(typeof orchestrator.resolveCheckerBatch, 'function');
  assert.equal(typeof orchestrator.resolveCheckerBatchAsync, 'function');
  const resolved = orchestrator.resolveCheckerBatch(
    {
      callJson(method, params) {
        assert.equal(method, 'batchRequests');
        return {
          responses: params.requests.map((request) => ({
            method: request.method,
            result: { id: 's0000000000000001', name: 'length', flags: 2, checkFlags: 0, declarations: [] },
          })),
        };
      },
    },
    { snapshot: 's1', project: 'p1' },
    [{ key: 'property', kind: 'propertyOfType', type: 't1', name: 'length' }],
  );
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].key, 'property');
  assert.equal(resolved[0].result.name, 'length');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeVersion: binding.version(),
      typeTextUtilities: true,
      typeFlowPredicates: true,
      nativeRuleCount: metas.length,
      virtualDocumentVersion: document.version,
      spanMapSegments: spanMap.segmentCount,
      contentMapperCount: mappers.length,
      orchestratorSubpath: true,
    },
    assets: [],
  };
}
