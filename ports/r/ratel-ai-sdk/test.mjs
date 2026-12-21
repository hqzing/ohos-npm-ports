import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@ratel-ai/sdk';
const portPackage = '@ohos-npm-ports/ratel-ai-sdk';
const bindingRel = 'native/ratel-sdk.openharmony-arm64.node';

function assertArm64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'native binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'native binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'native binding must target AArch64');
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  importPackage,
  requirePackage,
  resolvePackage,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(bindingRel), 'published port must include the OpenHarmony binding');
    const bindingPath = join(packageRoot, ...bindingRel.split('/'));
    assert.ok(existsSync(bindingPath), 'installed port is missing the OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertArm64Elf(bindingPath);
  }

  const sdk = await importPackage(upstream);
  const testkit = await importPackage(`${upstream}/testkit`);
  const platform = await importPackage(`${upstream}/platform`);
  const platformTesting = await importPackage(`${upstream}/platform/testing`);
  const serve = await importPackage(`${upstream}/serve`);
  const tools = await importPackage(`${upstream}/tools`);

  for (const name of [
    'ToolCatalog',
    'SkillCatalog',
    'ratel',
    'IntentGraph',
    'ToolRegistry',
    'SkillRegistry',
    'LocalFileIntentGraphStorage',
    'searchCapabilitiesTool',
    'invokeToolTool',
    'getSkillContentTool',
    'experimental',
  ]) {
    assert.ok(name in sdk, `missing main export ${name}`);
  }
  assert.equal(typeof testkit.adapterConformanceCases, 'function');
  assert.equal(typeof testkit.referenceConformanceOptions, 'function');
  assert.equal(typeof platform.RatelPlatformClient, 'function');
  assert.equal(typeof platformTesting.MockPlatform, 'function');
  assert.equal(typeof serve.serve, 'function');
  assert.equal(typeof tools.serveAgent, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const native = projectRequire(join(packageRoot, 'native', 'index.cjs'));
  for (const name of ['ToolRegistry', 'SkillRegistry', 'FactRegistry', 'IntentGraph']) {
    assert.equal(typeof native[name], 'function', `missing native export ${name}`);
  }
  assert.equal(typeof native.mergeEmbeddingArtifacts, 'function');
  assert.equal(typeof native.publicModelIdentity, 'function');
  if (process.platform === 'openharmony') {
    const loaded = Object.keys(projectRequire.cache);
    assert.ok(
      loaded.some((file) => file.endsWith(join('native', 'ratel-sdk.openharmony-arm64.node'))),
      `OpenHarmony binding was not loaded: ${loaded.filter((file) => file.endsWith('.node')).join(', ')}`,
    );
  }

  const nativeRegistry = new native.ToolRegistry();
  nativeRegistry.register({
    id: 'native_weather',
    name: 'native_weather',
    description: 'Read the forecast for a city.',
    inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
    outputSchema: { type: 'object' },
  });
  assert.equal(nativeRegistry.search('forecast for a city', 3)[0].toolId, 'native_weather');
  const emptyGraph = new native.IntentGraph();
  assert.equal(native.IntentGraph.fromJson(emptyGraph.toJson()).clusterCount, 0);

  const { ToolCatalog, SkillCatalog, ratel, experimental, LocalFileIntentGraphStorage } = sdk;
  const catalog = new ToolCatalog({ method: 'bm25' });
  await catalog.register([
    {
      id: 'get_weather',
      name: 'get_weather',
      description: 'Get the current weather for a city.',
      inputSchema: {
        type: 'object',
        properties: { city: { type: 'string', description: 'City to look up' } },
        required: ['city'],
      },
      outputSchema: { type: 'object', properties: { forecast: { type: 'string' } } },
      execute: ({ city }) => ({ forecast: `Sunny in ${city}` }),
    },
    {
      id: 'create_linear_task',
      name: 'create_linear_task',
      description: 'Create a task in the Linear issue tracker.',
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      },
      outputSchema: { type: 'object' },
      execute: ({ title }) => ({ created: title }),
    },
  ]);
  const toolHits = catalog.search('What is the weather in Rome?', 2);
  assert.equal(toolHits[0].toolId, 'get_weather');
  assert.equal(toolHits[0].rank, 0);
  const weather = await catalog.invoke('get_weather', { city: 'Rome' });
  assert.deepEqual(weather, { forecast: 'Sunny in Rome' });
  const asyncHits = await catalog.searchAsync('create a linear issue', 2);
  assert.equal(asyncHits[0].toolId, 'create_linear_task');

  const skills = new SkillCatalog({ method: 'bm25' });
  await skills.register([
    {
      id: 'deploy-playbook',
      name: 'deploy',
      description: 'Deploy services and roll them back safely.',
      tags: ['ops'],
      body: '# Deploy\nFollow the rollout checklist.',
    },
    {
      id: 'testing-playbook',
      name: 'testing',
      description: 'Write and run unit tests for a change.',
      body: '# Test',
    },
  ]);
  const skillHits = skills.search('how do I deploy a service', 2);
  assert.equal(skillHits[0].skillId, 'deploy-playbook');
  const skillBody = skills.invoke('deploy-playbook');
  assert.equal(skillBody, '# Deploy\nFollow the rollout checklist.');

  const runtime = ratel({ method: 'bm25' });
  await runtime.tools.register({
    id: 'lookup_order',
    name: 'lookup_order',
    description: 'Look up an order by its id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    outputSchema: { type: 'object' },
    execute: ({ id }) => ({ id, status: 'shipped' }),
  });
  await runtime.skills.register({
    id: 'refund-policy',
    name: 'refund_policy',
    description: 'Handle refunds and returns.',
    body: 'Refund checklist.',
  });
  const recall = await runtime.recall('find an order');
  assert.equal(recall.tools.groups[0].hits[0].toolId, 'lookup_order');
  const modelTools = runtime.modelTools();
  assert.deepEqual(Object.keys(modelTools).sort(), [
    'get_skill_content',
    'invoke_tool',
    'search_capabilities',
  ]);
  const capabilitySearch = await modelTools.search_capabilities.execute({ query: 'find an order' });
  assert.equal(capabilitySearch.tools.groups[0].hits[0].toolId, 'lookup_order');
  const capabilityInvoke = await modelTools.invoke_tool.execute({
    toolId: 'lookup_order',
    args: { id: 'A-42' },
  });
  assert.deepEqual(capabilityInvoke, { id: 'A-42', status: 'shipped' });
  assert.equal(
    (await modelTools.get_skill_content.execute({ skillId: 'refund-policy' })).body,
    'Refund checklist.',
  );
  let turnId;
  await runtime.turn(async () => {
    turnId = sdk.currentTurnId();
  }, { id: 'turn-port-test', endUserId: 'user-port-test' });
  assert.equal(turnId, 'turn-port-test');

  const facts = new experimental.FactCatalog({ method: 'bm25' });
  await facts.register([
    {
      id: 'shop-address',
      name: 'shop_address',
      description: 'Store address and opening hours.',
      body: '123 Main St',
    },
    {
      id: 'brand-voice',
      name: 'brand_voice',
      description: 'Brand tone of voice.',
      body: 'Friendly',
    },
  ]);
  const factHits = facts.search('where is the shop address', 2);
  assert.equal(factHits[0].factId, 'shop-address');
  const grounding = await facts.ground('where is the shop address', []);
  assert.equal(grounding.inject[0].body, '123 Main St');
  assert.equal(grounding.inject[0].reason, 'never');

  const directory = mkdtempSync(join(tmpdir(), 'ratel-port-'));
  try {
    const storage = new LocalFileIntentGraphStorage({ path: join(directory, 'intent-graph.json') });
    assert.equal(await storage.load(), null);
    const graph = new sdk.IntentGraph();
    await storage.save(graph);
    const loadedGraph = await storage.load();
    assert.equal(loadedGraph.rev, graph.rev);
    assert.equal(loadedGraph.clusterCount, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  const cases = testkit.adapterConformanceCases(testkit.referenceConformanceOptions());
  assert.ok(cases.length > 0, 'adapter conformance battery must not be empty');
  let conformancePassed = 0;
  for (const testCase of cases) {
    if (testCase.skipped) continue;
    await testCase.run();
    conformancePassed += 1;
  }
  assert.equal(conformancePassed, cases.length);

  return {
    result: {
      platform: process.platform,
      arch: process.arch,
      mainExports: true,
      subpaths: true,
      nativeRegistries: true,
      toolSearchTop: toolHits[0].toolId,
      toolSearchAsyncTop: asyncHits[0].toolId,
      toolForecast: weather.forecast,
      skillSearchTop: skillHits[0].skillId,
      skillBody,
      recallTop: recall.tools.groups[0].hits[0].toolId,
      capabilityStatus: capabilityInvoke.status,
      turnId,
      factSearchTop: factHits[0].factId,
      factInjectedBody: grounding.inject[0].body,
      intentGraphStorage: true,
      conformanceCases: conformancePassed,
    },
    assets: [],
  };
}
