import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = "@datadog/native-appsec";
const portPackage = "@ohos-npm-ports/datadog-native-appsec";
const TIMEOUT = 9999e3;

export default function test({ projectDir, mode, version, revision, requirePackage }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.gypfile, false);

  const addonPath = join(packageDir, 'prebuilds', 'openharmony-arm64', 'node-napi.node');
  const libddwafPath = join(packageDir, 'prebuilds', 'openharmony-arm64', 'libddwaf.so');
  if (process.platform === 'openharmony') {
    assert.ok(existsSync(addonPath), 'missing packaged OpenHarmony addon');
    assert.ok(existsSync(libddwafPath), 'missing packaged OpenHarmony libddwaf');
  }

  const { DDWAF } = requirePackage(upstream);
  assert.equal(typeof DDWAF, 'function');
  assert.equal(DDWAF.version(), pkg.libddwaf_version);

  if (process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.split('\\').join('/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/prebuilds/openharmony-arm64/node-napi.node')),
      `OpenHarmony addon was not loaded: ${JSON.stringify(loaded)}`
    );
    assert.ok(
      loaded.some((file) => file.endsWith('/prebuilds/openharmony-arm64/libddwaf.so')),
      `OpenHarmony libddwaf was not loaded: ${JSON.stringify(loaded)}`
    );
  }

  const rules = {
    version: '2.2',
    metadata: { rules_version: '1.0.0' },
    rules: [{
      id: 'matched-value',
      name: 'matched value',
      tags: { type: 'test', category: 'test' },
      conditions: [{
        operator: 'match_regex',
        parameters: {
          inputs: [{ address: 'server.request.headers.no_cookies' }],
          regex: '^attack$'
        }
      }],
      transformers: ['lowercase']
    }]
  };

  const waf = new DDWAF(rules, 'rules');
  let context;
  let subcontext;
  try {
    assert.deepEqual(waf.configPaths, ['rules']);
    assert.ok(waf.knownAddresses.has('server.request.headers.no_cookies'));
    assert.deepEqual(waf.diagnostics.rules.loaded, ['matched-value']);
    assert.deepEqual(waf.diagnostics.rules.failed, []);

    const safeContext = waf.createContext();
    const safe = safeContext.run({ 'server.request.headers.no_cookies': 'safe' }, TIMEOUT);
    assert.equal(safe.timeout, false);
    assert.notEqual(safe.status, 'match');
    safeContext.dispose();

    context = waf.createContext();
    assert.ok(context);
    subcontext = context.createSubcontext();
    const subMatched = subcontext.run({ 'server.request.headers.no_cookies': 'attack' }, TIMEOUT);
    assert.equal(subMatched.status, 'match');
    subcontext.dispose();
    assert.equal(subcontext.disposed, true);
    assert.throws(() => subcontext.run({}, TIMEOUT), /disposed subcontext/);

    const matched = context.run({ 'server.request.headers.no_cookies': 'ATTACK' }, TIMEOUT);
    assert.equal(matched.timeout, false);
    assert.equal(matched.status, 'match');
    assert.equal(matched.events[0].rule_matches[0].parameters[0].value, 'attack');
    context.dispose();
    assert.equal(context.disposed, true);
    assert.throws(() => context.run({}, TIMEOUT), /disposed context/);
  } finally {
    if (subcontext && !subcontext.disposed) subcontext.dispose();
    if (context && !context.disposed) context.dispose();
    waf.dispose();
  }

  const inheritanceRules = {
    version: '2.2',
    metadata: { rules_version: '1.0.0' },
    rules: [{
      id: 'needs-both-addresses',
      name: 'needs both addresses',
      tags: { type: 'test', category: 'test' },
      conditions: [
        {
          operator: 'match_regex',
          parameters: { inputs: [{ address: 'server.request.headers.no_cookies' }], regex: 'PARENTVAL' }
        },
        {
          operator: 'match_regex',
          parameters: { inputs: [{ address: 'server.io.net.url' }], regex: 'SUBVAL' }
        }
      ],
      transformers: []
    }]
  };

  const parentData = { 'server.request.headers.no_cookies': 'PARENTVAL' };
  const subData = { 'server.io.net.url': 'http://SUBVAL/' };
  const parentWaf = new DDWAF(inheritanceRules, 'two-address');
  let parentContext;
  let beforeSnapshot;
  let inheritedSubcontext;
  try {
    parentContext = parentWaf.createContext();
    beforeSnapshot = parentContext.createSubcontext();
    parentContext.run(parentData, TIMEOUT);
    inheritedSubcontext = parentContext.createSubcontext();
    const inherited = inheritedSubcontext.run(subData, TIMEOUT);
    assert.equal(inherited.status, 'match');
    const isolated = beforeSnapshot.run(subData, TIMEOUT);
    assert.notEqual(isolated.status, 'match');
  } finally {
    if (inheritedSubcontext && !inheritedSubcontext.disposed) inheritedSubcontext.dispose();
    if (beforeSnapshot && !beforeSnapshot.disposed) beforeSnapshot.dispose();
    if (parentContext && !parentContext.disposed) parentContext.dispose();
    parentWaf.dispose();
  }

  const mutableWaf = new DDWAF(rules, 'initial');
  try {
    assert.equal(mutableWaf.createOrUpdateConfig({ rules: [{ id: 'broken' }] }, 'invalid'), false);
    assert.deepEqual(mutableWaf.configPaths, ['initial']);
    assert.equal(mutableWaf.removeConfig('initial'), true);
    assert.deepEqual(mutableWaf.configPaths, []);
    assert.equal(mutableWaf.createContext(), null);
  } finally {
    mutableWaf.dispose();
  }

  return {
    result: {
      libddwafVersion: DDWAF.version(),
      rulesMatched: true,
      subcontextIsolated: true,
      configRemoval: true
    },
    assets: []
  };
}
