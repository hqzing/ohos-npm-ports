import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = 'nemo-relay-node';
const portPackage = '@ohos-npm-ports/nemo-relay-node';
const nativeBinary = 'nemo-relay.openharmony-arm64.node';

function packageRoot(specifier, resolvePackage) {
  const names = new Set([upstream, portPackage]);
  let directory = dirname(resolvePackage(specifier));
  for (;;) {
    const manifestPath = join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (names.has(manifest.name)) return directory;
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`Cannot locate installed package root for ${specifier}`);
    directory = parent;
  }
}

class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
}

const pointCodec = {
  toJson(value) {
    return { x: value.x, y: value.y };
  },
  fromJson(data) {
    return new Point(data.x, data.y);
  },
};

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const root = packageRoot(upstream, resolvePackage);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
    assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must track ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    const binaryPath = join(root, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a regular non-empty file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian ELF');
    assert.equal(header.readUInt16LE(16), 3, 'OpenHarmony binding must be a shared object');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(root, 'binding.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`./${nativeBinary}`), 'loader must probe the packaged OpenHarmony binding');
  }

  const api = requirePackage(upstream);
  const typed = requirePackage(`${upstream}/typed`);
  const plugin = requirePackage(`${upstream}/plugin`);
  const adaptive = requirePackage(`${upstream}/adaptive`);
  const observability = requirePackage(`${upstream}/observability`);
  const pii = requirePackage(`${upstream}/pii_redaction`);
  const pricing = requirePackage(`${upstream}/model_pricing`);
  const diagnostics = requirePackage(`${upstream}/diagnostics`);
  const esm = await importPackage(upstream);

  for (const name of [
    'withScope', 'getHandle', 'pushScope', 'popScope', 'event', 'metric',
    'toolCallExecute', 'toolCallExecuteAsync', 'registerSubscriber',
    'deregisterSubscriber', 'flushSubscribers', 'getLastCallbackError',
    'registerMarkSanitizeGuardrail', 'deregisterMarkSanitizeGuardrail',
    'registerToolRequestIntercept', 'deregisterToolRequestIntercept',
  ]) {
    assert.equal(typeof api[name], 'function', `missing native export ${name}`);
  }
  assert.equal(api.__napiBindingTarget, 'native');
  assert.equal(typeof api.codecs, 'object');
  assert.equal(typeof api.OpenAIChatCodec, 'function');
  assert.equal(typeof esm.withScope, 'function');
  assert.equal(esm.ScopeType.Agent, api.ScopeType.Agent);
  assert.equal(typeof typed.typedToolExecute, 'function');
  assert.equal(typeof typed.JsonPassthrough, 'function');
  assert.equal(typeof plugin.validate, 'function');
  assert.equal(typeof plugin.initialize, 'function');
  assert.equal(typeof adaptive.defaultConfig, 'function');
  assert.equal(typeof adaptive.inMemoryBackend, 'function');
  assert.equal(typeof observability.ComponentSpec, 'function');
  assert.equal(typeof pii.ComponentSpec, 'function');
  assert.equal(typeof pricing.pricingConfig, 'function');
  assert.equal(typeof diagnostics.DiagnosticsReader, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedNative = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedNative.length > 0, 'the native binding was not loaded');
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = resolve(root, nativeBinary);
    assert.ok(
      loadedNative.some((file) => resolve(file) === expected),
      `loader did not select ${expected}: ${loadedNative.join(', ')}`,
    );
  }

  const events = [];
  const sanitizerInputs = [];
  let handleUuid;
  api.registerSubscriber('port-check-capture', (runtimeEvent) => events.push(runtimeEvent));
  api.registerMarkSanitizeGuardrail('port-check-sanitize', 1, (runtimeEvent, fields) => {
    if (runtimeEvent.name === 'port-check-mark') {
      sanitizerInputs.push(fields);
      return { ...fields, data: { ...fields.data, sanitized: true } };
    }
    return fields;
  });
  api.registerToolRequestIntercept('port-check-tool', 1, false, (_name, args) => ({
    ...args,
    count: args.count + 1,
  }));
  let execution;
  try {
    execution = await api.withScope('port-check-agent', api.ScopeType.Agent, async (handle) => {
      handleUuid = handle.uuid;
      api.event('port-check-mark', handle, { binding: 'node' }, null, null, null, api.LogSeverity.Info);
      return api.toolCallExecuteAsync('port-check-tool', { query: 'relay', count: 1 }, async (args) => ({
        result: { query: args.query, count: args.count },
        annotation: { source: 'port-test' },
      }));
    });
    await api.flushSubscribers();
  } finally {
    api.deregisterToolRequestIntercept('port-check-tool');
    api.deregisterMarkSanitizeGuardrail('port-check-sanitize');
    api.deregisterSubscriber('port-check-capture');
    await api.flushSubscribers();
  }
  assert.deepEqual(execution, {
    result: { query: 'relay', count: 2 },
    annotation: { source: 'port-test' },
  });
  assert.equal(api.getLastCallbackError(), null);
  assert.equal(sanitizerInputs.length, 1);
  assert.equal(sanitizerInputs[0].data.binding, 'node');
  assert.equal(sanitizerInputs[0].categoryProfile, null);
  const mark = events.find((runtimeEvent) => runtimeEvent.kind === 'mark' && runtimeEvent.name === 'port-check-mark');
  assert.ok(mark, 'sanitized mark was not delivered');
  assert.equal(mark.parent_uuid, handleUuid);
  assert.deepEqual(mark.data, { binding: 'node', sanitized: true });
  const toolStart = events.find((runtimeEvent) => runtimeEvent.name === 'port-check-tool' && runtimeEvent.scope_category === 'start');
  const toolEnd = events.find((runtimeEvent) => runtimeEvent.name === 'port-check-tool' && runtimeEvent.scope_category === 'end');
  assert.ok(toolStart && toolEnd, 'tool scope events were not delivered');
  assert.equal(toolStart.uuid, toolEnd.uuid);
  assert.equal(toolStart.parent_uuid, handleUuid);
  const agentStarts = events.filter((runtimeEvent) => runtimeEvent.category === 'agent' && runtimeEvent.name === 'port-check-agent' && runtimeEvent.scope_category === 'start');
  const agentEnds = events.filter((runtimeEvent) => runtimeEvent.category === 'agent' && runtimeEvent.name === 'port-check-agent' && runtimeEvent.scope_category === 'end');
  assert.equal(agentStarts.length, 1);
  assert.equal(agentEnds.length, 1);
  assert.equal(agentStarts[0].uuid, agentEnds[0].uuid);

  const codec = new api.OpenAIChatCodec();
  const request = codec.decode({ headers: {}, content: { messages: [{ role: 'user', content: 'question' }] } });
  assert.equal(api.codecs.lastUserMessage(request), 'question');
  const view = api.codecs.lastMessage({ messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(view.text(), 'hello');
  const response = codec.decodeResponse({
    choices: [{
      message: {
        content: 'answer',
        tool_calls: [{ id: 'c', type: 'function', function: { name: 'lookup', arguments: '{"q":1}' } }],
      },
    }],
  });
  const output = api.codecs.output(response);
  assert.equal(output.text(), 'answer');
  const responseParts = [...output.parts()];
  assert.deepEqual(responseParts.map((part) => part.kind), ['text', 'tool_call']);
  assert.equal(responseParts[1].toolCall.name, 'lookup');
  assert.deepEqual(responseParts[1].toolCall.arguments.value, { q: 1 });

  const typedResult = await typed.typedToolExecute(
    'port-check-typed',
    new Point(3, 4),
    (point) => ({ result: new Point(point.x * 2, point.y * 2) }),
    pointCodec,
    pointCodec,
  );
  assert.ok(typedResult.result instanceof Point);
  assert.equal(typedResult.result.x, 6);
  assert.equal(typedResult.result.y, 8);

  const config = {
    version: 1,
    components: [adaptive.ComponentSpec({ ...adaptive.defaultConfig(), state: { backend: adaptive.inMemoryBackend() } })],
  };
  const report = plugin.validate(config);
  assert.deepEqual(report.config.diagnostics, []);
  assert.equal(report.resolved_config.components[0].kind, 'adaptive');
  assert.ok(plugin.listKinds().includes('adaptive'));
  for (const kind of ['observability', 'pii_redaction', 'pricing']) {
    assert.ok(plugin.listKinds().includes(kind), `missing plugin kind ${kind}`);
  }
  assert.equal(observability.ComponentSpec({ version: 4 }).kind, 'observability');
  assert.equal(pii.ComponentSpec(pii.defaultConfig()).kind, 'pii_redaction');
  assert.equal(pricing.ComponentSpec(pricing.pricingConfig([])).kind, 'pricing');
  assert.deepEqual(pricing.validateConfig(pricing.pricingConfig([])).diagnostics, []);
  assert.throws(
    () => diagnostics.reader(),
    (error) => error instanceof diagnostics.DiagnosticsError && error.reason === 'not_initialized',
  );
  const activation = await plugin.initialize({ version: 1, components: [] });
  assert.deepEqual(activation.report.config.diagnostics, []);
  await activation.close();

  return {
    result: {
      nativeBinding: true,
      esm: true,
      scopes: { mark: true, agentStarted: true, agentEnded: true, toolStarted: true, toolEnded: true },
      sanitizer: { categoryProfile: null, data: ['binding', 'sanitized'] },
      toolIntercept: { count: 2, annotation: { source: 'port-test' } },
      codecs: { lastUser: 'question', lastMessage: 'hello', responseText: 'answer', responseParts: ['text', 'tool_call'] },
      typedTool: { x: 6, y: 8 },
      plugin: { kinds: ['adaptive', 'observability', 'pii_redaction', 'pricing', 'resource_metrics'], initialized: true },
      diagnostics: 'not_initialized',
    },
    assets: [],
  };
}
