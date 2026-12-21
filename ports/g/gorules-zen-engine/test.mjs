import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = '@gorules/zen-engine';
const portPackage = '@ohos-npm-ports/gorules-zen-engine';
const nativeBinary = 'zen-engine.openharmony-arm64.node';

const functionDecision = {
  nodes: [
    { id: 'in', type: 'inputNode', position: { x: 180, y: 240 }, name: 'Request' },
    {
      id: 'fn',
      type: 'functionNode',
      position: { x: 470, y: 240 },
      name: 'functionNode 1',
      content: 'const handler = (input) => ({ output: input.input * 2 });',
    },
    { id: 'out', type: 'outputNode', position: { x: 780, y: 240 }, name: 'Response' },
  ],
  edges: [
    { id: 'e1', sourceId: 'in', targetId: 'fn', type: 'edge' },
    { id: 'e2', sourceId: 'fn', targetId: 'out', type: 'edge' },
  ],
};

const tableDecision = {
  nodes: [
    { id: 'in', type: 'inputNode', position: { x: 150, y: 210 }, name: 'Request' },
    {
      id: 'table',
      type: 'decisionTableNode',
      position: { x: 410, y: 210 },
      name: 'Hello',
      content: {
        hitPolicy: 'first',
        inputs: [{ field: 'input', id: 'input', name: 'Input', type: 'expression' }],
        outputs: [{ field: 'output', id: 'output', name: 'Output', type: 'expression' }],
        rules: [
          { _id: 'above', input: '> 10', output: '10' },
          { _id: 'fallback', input: '', output: '0' },
        ],
      },
    },
    { id: 'out', type: 'outputNode', position: { x: 660, y: 210 }, name: 'Response' },
  ],
  edges: [
    { id: 'e1', sourceId: 'in', targetId: 'table', type: 'edge' },
    { id: 'e2', sourceId: 'table', targetId: 'out', type: 'edge' },
  ],
};

const customDecision = {
  nodes: [
    { id: 'in', type: 'inputNode', position: { x: 180, y: 240 }, name: 'Request' },
    {
      id: 'custom',
      type: 'customNode',
      position: { x: 470, y: 240 },
      name: 'customNode1',
      content: { kind: 'sum', config: { prop1: '{{ a + 10 }}' } },
    },
    { id: 'out', type: 'outputNode', position: { x: 780, y: 240 }, name: 'Response' },
  ],
  edges: [
    { id: 'e1', sourceId: 'in', targetId: 'custom', type: 'edge' },
    { id: 'e2', sourceId: 'custom', targetId: 'out', type: 'edge' },
  ],
};

const workspaceGraph = {
  nodes: [
    {
      id: 'in',
      name: 'in',
      type: 'inputNode',
      content: {
        schema: JSON.stringify({
          type: 'object',
          properties: { age: { type: 'number' } },
          required: ['age'],
        }),
      },
    },
    {
      id: 'expr',
      name: 'expr',
      type: 'expressionNode',
      content: { expressions: [{ id: 'e1', key: 'next', value: 'age + 1' }] },
    },
    { id: 'out', name: 'out', type: 'outputNode', content: {} },
  ],
  edges: [
    { id: 'a', sourceId: 'in', targetId: 'expr' },
    { id: 'b', sourceId: 'expr', targetId: 'out' },
  ],
};

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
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
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, './index.d.ts');
  assert.ok(Array.isArray(pkg.files), 'package files must be an array');
  for (const file of ['index.js', 'index.d.ts', 'browser.js', 'ts-support.js', 'ts-support.d.ts', 'README.md']) {
    assert.ok(pkg.files.includes(file), `published files must include ${file}`);
  }
  const optional = pkg.optionalDependencies ?? {};
  assert.equal(Object.keys(optional).length, 8, 'upstream platform optionalDependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.equal(range, version, `optionalDependencies["${name}"] must remain ${version}`);
  }
  if (mode === 'overrides') {
    assert.equal(pkg.packageManager, undefined, 'packageManager must be removed from the port');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed from the port');
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assertAarch64Elf(join(packageDir, nativeBinary));
    const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
    assert.ok(loader.includes('@gorules/zen-engine-openharmony-arm64'));
  }

  const api = requirePackage(upstream);
  for (const name of [
    'ZenEngine',
    'ZenDecision',
    'ZenDecisionContent',
    'Workspace',
    'evaluateExpression',
    'evaluateExpressionSync',
    'evaluateUnaryExpression',
    'evaluateUnaryExpressionSync',
    'renderTemplate',
    'renderTemplateSync',
    'slotBatch',
    'overrideConfig',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.equal(api.__napiBindingTarget, 'native');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => basename(file.replaceAll('\\', '/')) === nativeBinary),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const esm = await importPackage(upstream);
  assert.equal(esm.ZenEngine, api.ZenEngine);
  assert.equal(esm.evaluateExpressionSync, api.evaluateExpressionSync);

  assert.equal(await api.evaluateExpression('1 + 1'), 2);
  assert.equal(api.evaluateExpressionSync('a > b', { a: 5, b: 3 }), true);
  assert.equal(await api.evaluateExpression('sum(a)', { a: [1, 2, 3, 4] }), 10);
  assert.equal(api.evaluateExpressionSync('contains("some", "none")'), false);
  assert.equal(api.evaluateExpressionSync('matches("test@email.com", "\\w+@\\w+\\.com")'), true);
  assert.equal(await api.evaluateUnaryExpression('>= 5', { $: 5 }), true);
  assert.equal(api.evaluateUnaryExpressionSync('< 5', { $: 5 }), false);
  assert.equal(api.evaluateUnaryExpressionSync('contains($, "some")', { $: 'some-string' }), true);
  assert.equal(await api.renderTemplate('{{ a + 10 }}', { a: 10 }), 20);
  assert.equal(api.renderTemplateSync('Hello {{ name }}!', { name: 'ZEN' }), 'Hello ZEN!');

  let customCalls = 0;
  const documents = {
    'function.json': functionDecision,
    'table.json': tableDecision,
    'custom.json': customDecision,
  };
  const engine = new api.ZenEngine({
    loader: async (key) => {
      const document = documents[key];
      if (!document) throw new Error(`decision not found: ${key}`);
      return Buffer.from(JSON.stringify(document));
    },
    customHandler: async (request) => {
      customCalls += 1;
      assert.equal(request.getField('prop1'), 15);
      assert.equal(request.getFieldRaw('prop1'), '{{ a + 10 }}');
      assert.equal(request.node.kind, 'sum');
      assert.equal(request.node.config.prop1, '{{ a + 10 }}');
      return { output: { data: request.getField('prop1') + 10 } };
    },
  });

  assert.equal((await engine.evaluate('function.json', { input: 5 })).result.output, 10);
  assert.equal((await engine.evaluate('table.json', { input: 2 })).result.output, 0);
  assert.equal((await engine.evaluate('table.json', { input: 12 })).result.output, 10);
  assert.equal((await engine.evaluate('custom.json', { a: 5 })).result.data, 25);
  assert.equal(customCalls, 1);

  const functionDecisionHandle = await engine.getDecision('function.json');
  assert.equal((await functionDecisionHandle.evaluate({ input: 10 })).result.output, 20);
  const tableDecisionHandle = await engine.getDecision('table.json');
  assert.equal((await tableDecisionHandle.evaluate({ input: 5 })).result.output, 0);
  assert.equal((await tableDecisionHandle.evaluate({ input: 12 })).result.output, 10);

  const content = new api.ZenDecisionContent(Buffer.from(JSON.stringify(tableDecision)));
  assert.ok(Buffer.isBuffer(content.toBuffer()));
  assert.equal((await engine.createDecision(content).evaluate({ input: 12 })).result.output, 10);
  assert.equal((await engine.createDecision(Buffer.from(JSON.stringify(functionDecision))).evaluate({ input: 15 })).result.output, 30);

  const batch = await engine.evaluateBatch([
    { key: 'function.json', context: { input: 5 } },
    { key: 'table.json', context: { input: 12 } },
  ]);
  assert.equal(batch.length, 2);
  assert.equal(batch[0].success, true);
  assert.equal(batch[0].data.result.output, 10);
  assert.equal(batch[1].success, true);
  assert.equal(batch[1].data.result.output, 10);

  const safeMissing = await engine.safeEvaluate('missing.json', {});
  assert.equal(safeMissing.success, false);
  const safeDecision = await engine.safeGetDecision('table.json');
  assert.equal(safeDecision.success, true);
  assert.equal((await safeDecision.data.evaluate({ input: 12 })).result.output, 10);

  const workspace = new api.Workspace();
  workspace.setDocument('g', workspaceGraph);
  assert.equal(workspace.isGraph('g'), true);
  assert.deepEqual(workspace.paths(), ['g']);
  assert.deepEqual(workspace.diagnostics('g'), []);
  const outputs = workspace.outputs({ policyPath: 'g' });
  const next = outputs.find((output) => output.path === 'next');
  assert.equal(next?.resolvedType?.type, 'number');

  const tsSupport = requirePackage(join(packageDir, 'ts-support.js'));
  assert.equal(tsSupport.variableTypeToTs({ type: 'object', fields: { total: { type: 'number' } } }), '{ total: number }');

  return {
    result: {
      decisions: 5,
      expressions: 9,
      templates: 2,
      customNode: true,
      workspace: true,
      batch: true,
      errors: true,
      esm: true,
      tsSupport: true,
    },
    assets: [],
  };
}
