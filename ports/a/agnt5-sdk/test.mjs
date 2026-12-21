import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = "@agnt5/sdk";
const portPackage = "@ohos-npm-ports/agnt5-sdk";
const bindingRel = 'native/agnt5-sdk-native.openharmony-arm64.node';

function assertAarch64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  importPackage,
  resolvePackage,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  const packageRoot = dirname(manifestPath);
  const projectRequire = createRequire(join(projectDir, 'package.json'));

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(bindingRel), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('native/*.node'), 'published files must include the native binding glob');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the published manifest');
    assert.equal(pkg.optionalDependencies?.['better-sqlite3'], 'npm:@ohos-npm-ports/better-sqlite3@13.2.0-1');
    assert.equal(pkg.dependencies?.ajv, '^8.17.1');
    const bindingPath = join(packageRoot, ...bindingRel.split('/'));
    assert.ok(existsSync(bindingPath), 'installed port is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertAarch64Elf(bindingPath);
  }

  const sdk = await importPackage(upstream);
  for (const name of [
    'VERSION',
    'fn',
    'step',
    'workflow',
    'Worker',
    'ContextImpl',
    'Client',
    'ConversationMemory',
    'SemanticMemory',
    'GraphMemory',
    'InMemorySandbox',
    'Sandbox',
    'ScorerResult',
    'structuredAssertions',
    'Tool',
    'MCPClient',
    'getBindingType',
  ]) {
    assert.ok(name in sdk, `missing public export ${name}`);
  }
  assert.equal(sdk.VERSION, version);
  assert.equal(sdk.getBindingType(), 'napi');

  const add = sdk.fn('port-add').run(async (_ctx, left, right) => left + right);
  const combine = sdk.workflow('port-combine', async (ctx, value) => {
    const doubled = await ctx.step('double', async () => value * 2);
    return { doubled, greeting: await add(ctx, 'Hello, ', 'OpenHarmony') };
  });
  const workflowResult = await combine(21);
  assert.deepEqual(workflowResult, { doubled: 42, greeting: 'Hello, OpenHarmony' });

  const conversation = new sdk.ConversationMemory('port-session');
  await conversation.add('user', 'hello');
  await conversation.add('assistant', 'hi');
  const messages = await conversation.getMessages();
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[1].content, 'hi');
  assert.deepEqual(await conversation.getAsLmMessages(), [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'hi' },
  ]);

  const memorySandbox = new sdk.InMemorySandbox('port-memory');
  await memorySandbox.start();
  await memorySandbox.writeFile('/note.txt', 'hello');
  assert.equal((await memorySandbox.readFile('/note.txt')).content.toString('utf8'), 'hello');
  assert.equal((await memorySandbox.listFiles()).total, 1);
  assert.equal((await memorySandbox.executeCode('1+1', 'javascript')).stdout, '[javascript] 1+1');
  assert.equal((await memorySandbox.health()).backendKind, 'memory');
  await memorySandbox.close();

  const graph = sdk.GraphMemory.fromNapi('port-graph');
  await graph.upsertNode('alice', 'User', { name: 'Alice' });
  await graph.upsertNode('typescript', 'Topic', { name: 'TypeScript' });
  const relationshipId = await graph.relate('alice', 'typescript', 'uses');
  assert.ok(relationshipId);
  const traversal = await graph.traverse('alice', 1);
  assert.equal(traversal.nodes.length, 2);
  assert.equal(traversal.relationships.length, 1);
  assert.equal((await graph.getNode('alice')).properties.name, 'Alice');

  let native = null;
  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.ok(graph._native, 'GraphMemory.fromNapi must use the packaged OpenHarmony binding');
    const passing = sdk.structuredAssertions({
      output: [1, 2, 3],
      expected: { expected_length: 3 },
      config: {
        assertions: [
          { name: 'unique_ids', expr: 'unique(output_json)' },
          { name: 'count', expr: 'size(output_json) == expected.expected_length' },
        ],
      },
    });
    assert.ok(passing instanceof sdk.ScorerResult);
    assert.equal(passing.passed, true);
    assert.equal(passing.score, 1);
    assert.equal(passing.label, 'pass');
    const failing = sdk.structuredAssertions({
      output: [1, 2, 3],
      expected: {},
      config: { assertions: [{ name: 'bad_length', expr: 'size(output_json) == 99' }] },
    });
    assert.equal(failing.passed, false);
    assert.equal(failing.score, 0);
    assert.equal(failing.label, 'fail');

    const nativeSandbox = new sdk.Sandbox({
      backend: 'remote',
      endpoint: 'http://127.0.0.1:9',
      timeoutSecs: 1,
    });
    assert.equal(nativeSandbox.backend, 'remote');
    assert.ok(Array.isArray(nativeSandbox.capabilities().languages));
    await nativeSandbox.close();

    const bindingPath = realpathSync(join(packageRoot, ...bindingRel.split('/')));
    const loaded = Object.keys(projectRequire.cache).map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(bindingPath),
      `packaged OpenHarmony binding was not loaded: ${loaded.filter((file) => file.endsWith('.node')).join(', ')}`,
    );
    native = projectRequire(bindingPath);
    assert.equal(native.getVersion(), version);
    assert.equal(typeof native.Worker, 'function');
    assert.equal(typeof native.MCPClientCore, 'function');
    assert.equal(typeof native.Span.create, 'function');
  }

  return {
    result: {
      workflow: workflowResult,
      memoryMessages: messages.length,
      graphNodes: traversal.nodes.length,
      graphRelationships: traversal.relationships.length,
      sandbox: true,
      native: native
        ? {
            binding: true,
            version: native.getVersion(),
            scorer: true,
            sandbox: true,
            graphNative: true,
          }
        : { binding: false },
    },
    assets: [],
  };
}
