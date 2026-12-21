import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@xberg-io/liter-llm';
const portPackage = '@ohos-npm-ports/xberg-io-liter-llm';
const slotPackage = '@ohos-npm-ports/xberg-io-liter-llm-openharmony-arm64';
const nativeBinary = 'liter-llm-node.openharmony-arm64.node';

function assertClose(actual, expected, label) {
  assert.equal(typeof actual, 'number', `${label}: expected a number, got ${typeof actual}`);
  assert.ok(Math.abs(actual - expected) < 1e-12, `${label}: expected ${expected}, got ${actual}`);
}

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

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const packageRoot = dirname(resolvePackage(upstream));
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], `${version}-${revision}`);
    for (const [name, range] of Object.entries(pkg.optionalDependencies)) {
      if (name.startsWith('@xberg-io/liter-llm-')) assert.equal(range, version, name);
    }
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed');
    const loader = readFileSync(join(dirname(manifestPath), 'index.js'), 'utf8');
    assert.ok(loader.includes('["openharmony", "arm64", null, "./liter-llm-node.openharmony-arm64.node", "@ohos-npm-ports/xberg-io-liter-llm-openharmony-arm64"]'));
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(join(packageRoot, 'index.mjs'));
  assert.equal((await importPackage(upstream)).default, cjs);
  assert.equal(esm.default, cjs);
  for (const api of [cjs, esm]) {
    for (const name of [
      'allProviders',
      'capabilities',
      'capabilitiesAsync',
      'catalogInfo',
      'catalogInfoAsync',
      'checkBound',
      'checkBoundAsync',
      'clearCatalogOverlay',
      'completionCost',
      'completionCostAsync',
      'completionCostWithCache',
      'completionCostWithCacheAsync',
      'completionCostWithCacheDetails',
      'completionCostWithCacheDetailsAsync',
      'createClient',
      'createClientFromJson',
      'createClientWithOptions',
      'decodeDataUrl',
      'decodeDataUrlAsync',
      'encodeDataUrl',
      'encodeDataUrlAsync',
      'ensureCryptoProvider',
      'ensureCryptoProviderAsync',
      'exactModelInfo',
      'exactModelInfoAsync',
      'listCatalogModels',
      'listCatalogModelsAsync',
      'modelInfo',
      'modelInfoAsync',
      'refreshCatalog',
      'unregisterCustomProvider',
      'unregisterCustomProviderAsync',
      'validateTools',
      'validateToolsAsync',
    ]) {
      assert.equal(typeof api[name], 'function', `missing public API ${name}`);
    }
    assert.equal(api.AuthType.Bearer, 'bearer');
    assert.equal(api.ToolType.Function, 'function');
    assert.equal(api.RefreshOutcome.Disabled, 'Disabled');
    assert.equal(typeof api.DefaultClient, 'function');
  }

  const providers = cjs.allProviders();
  assert.ok(providers.length > 100, `expected the embedded provider registry, got ${providers.length}`);
  for (const name of ['openai', 'anthropic', 'bedrock', 'gemini', 'ollama']) {
    assert.ok(providers.some((provider) => provider.name === name), `missing provider ${name}`);
  }
  assert.equal(cjs.capabilities('openai').functionCalling, true);
  assert.equal(cjs.capabilities('openai').vision, true);
  assert.equal(cjs.capabilities('anthropic').reasoning, true);
  assert.equal(cjs.capabilities('bedrock').vision, true);
  const unknownCapabilities = cjs.capabilities('openharmony-unknown-provider');
  for (const flag of ['vision', 'reasoning', 'structuredOutput', 'functionCalling', 'audioIn', 'audioOut', 'videoIn']) {
    assert.equal(unknownCapabilities[flag], false, `${flag} must default to false`);
  }
  assert.deepEqual(await cjs.capabilitiesAsync('openai'), cjs.capabilities('openai'));

  const catalogInfo = cjs.catalogInfo();
  assert.ok(catalogInfo && typeof catalogInfo === 'object');
  assert.equal(catalogInfo.origin, 'embedded');
  assert.equal(catalogInfo.schemaVersion, 1);
  assert.ok(typeof catalogInfo.libraryVersion === 'string' && catalogInfo.libraryVersion.length > 0);
  assert.ok(typeof catalogInfo.source === 'string' && catalogInfo.source.length > 0);
  assert.deepEqual(await cjs.catalogInfoAsync(), catalogInfo);
  const models = cjs.listCatalogModels();
  assert.ok(models.length > 100, `expected embedded catalog models, got ${models.length}`);
  const openaiModels = cjs.listCatalogModels('openai');
  assert.ok(openaiModels.length > 0);
  assert.ok(openaiModels.every((model) => model.provider === 'openai'));
  assert.equal(cjs.listCatalogModels('openharmony-unknown-provider').length, 0);
  assert.equal(cjs.listCatalogModels('').length, models.length);
  assert.deepEqual(await cjs.listCatalogModelsAsync('openai'), openaiModels);
  assert.ok(models.some((model) => model.key === 'openai/gpt-4o'));

  assertClose(cjs.completionCost('gpt-4o', 1000, 500), 0.0075, 'gpt-4o cost');
  assertClose(await cjs.completionCostAsync('gpt-4o', 1000, 500), 0.0075, 'gpt-4o async cost');
  assert.equal(cjs.completionCost('openharmony-unknown-model', 100, 50), null);
  const gpt4o = cjs.modelInfo('gpt-4o');
  assert.ok(gpt4o && typeof gpt4o === 'object');
  assert.equal(gpt4o.matchedKey, 'gpt-4o');
  assert.equal(gpt4o.exact, true);
  assert.equal(gpt4o.priceKnown, true);
  assert.ok(gpt4o.maxTokens > 0);
  assert.deepEqual(await cjs.modelInfoAsync('gpt-4o'), gpt4o);
  assert.deepEqual(cjs.exactModelInfo('gpt-4o'), gpt4o);
  assert.equal(cjs.modelInfo('openharmony-unknown-model'), null);
  assert.equal(cjs.exactModelInfo('gpt-4o-2024-05-13'), null);
  const prefixed = cjs.modelInfo('gpt-4o-2024-05-13');
  assert.ok(prefixed);
  assert.equal(prefixed.matchedKey, 'gpt-4o');
  assert.equal(prefixed.exact, false);
  const expectedCachedCost =
    (1000 - 200) * gpt4o.inputCostPerToken +
    200 * gpt4o.cacheReadInputTokenCost +
    500 * gpt4o.outputCostPerToken;
  const cachedCost = cjs.completionCostWithCache('gpt-4o', 1000, 200, 500);
  assertClose(cachedCost, expectedCachedCost, 'gpt-4o cached cost');
  assertClose(await cjs.completionCostWithCacheAsync('gpt-4o', 1000, 200, 500), expectedCachedCost, 'gpt-4o cached async cost');
  assertClose(
    cjs.completionCostWithCacheDetails('gpt-4o', 1000, 200, 0, 500),
    expectedCachedCost,
    'gpt-4o cached details cost',
  );
  assertClose(
    await cjs.completionCostWithCacheDetailsAsync('gpt-4o', 1000, 200, 0, 500),
    expectedCachedCost,
    'gpt-4o cached details async cost',
  );

  const bytes = Uint8Array.from([0, 1, 2, 255, 104, 105]);
  const dataUrl = 'data:application/octet-stream;base64,AAEC/2hp';
  assert.equal(cjs.encodeDataUrl(bytes, 'application/octet-stream'), dataUrl);
  assert.equal(await cjs.encodeDataUrlAsync(bytes, 'application/octet-stream'), dataUrl);
  assert.equal(cjs.encodeDataUrl(bytes), 'data:image/png;base64,AAEC/2hp');
  for (const decoded of [cjs.decodeDataUrl(dataUrl), await cjs.decodeDataUrlAsync(dataUrl)]) {
    assert.equal(decoded.mime, 'application/octet-stream');
    assert.deepEqual([...decoded.data], [...bytes]);
  }
  assert.equal(cjs.decodeDataUrl('https://example.com/image.png'), null);
  assert.equal(cjs.decodeDataUrl('data:image/png,plain'), null);
  assert.equal(cjs.decodeDataUrl('data:image/png;base64,!!!'), null);

  cjs.checkBound('port-test', 100, 50, 200);
  cjs.checkBound('port-test', 100, 100, 200);
  assert.throws(() => cjs.checkBound('port-test', 100, 101, 200));
  await cjs.checkBoundAsync('port-test', 100, 50, 200);
  await assert.rejects(() => cjs.checkBoundAsync('port-test', 100, 101, 200));

  const validTools = [{
    toolType: 'function',
    function: { name: 'get_weather', parameters: { type: 'object', properties: {} } },
  }];
  cjs.validateTools('openai', validTools);
  await cjs.validateToolsAsync('openai', validTools);
  const invalidTools = [{
    toolType: 'function',
    function: { name: 'get.weather', parameters: { type: 'object' } },
  }];
  assert.throws(() => cjs.validateTools('anthropic', invalidTools));
  await assert.rejects(() => cjs.validateToolsAsync('anthropic', invalidTools));

  cjs.ensureCryptoProvider();
  await cjs.ensureCryptoProviderAsync();
  assert.equal(await cjs.refreshCatalog({ enabled: false }), cjs.RefreshOutcome.Disabled);
  assert.equal(cjs.unregisterCustomProvider('openharmony-missing-provider'), false);
  assert.equal(await cjs.unregisterCustomProviderAsync('openharmony-missing-provider'), false);
  assert.throws(() => cjs.createClientFromJson('{not json'));
  const client = cjs.createClient('test-key', 'https://example.invalid/v1');
  assert.ok(client instanceof cjs.DefaultClient);
  for (const method of ['chat', 'chatStream', 'embed', 'listModels', 'createResponse']) {
    assert.equal(typeof client[method], 'function', `missing DefaultClient.${method}`);
  }

  let nativeSlotLoaded = false;
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.equal(pkg.files.includes('*.node'), true);
    const slotBinaryPath = resolvePackage(slotPackage);
    const slotRoot = dirname(slotBinaryPath);
    assert.equal(slotBinaryPath, join(slotRoot, nativeBinary));
    const slotManifest = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, `${version}-${revision}`);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, nativeBinary);
    assertAarch64Elf(slotBinaryPath);
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loadedBindings.includes(slotBinaryPath),
      `OpenHarmony loader did not load ${slotBinaryPath}: ${loadedBindings.join(', ')}`,
    );
    const slot = requirePackage(slotPackage);
    assert.equal(slot.allProviders().length, providers.length);
    assert.equal(slot.capabilities('openai').functionCalling, true);
    nativeSlotLoaded = true;
  }

  return {
    result: {
      providers: providers.length,
      catalogModels: models.length,
      catalogOrigin: catalogInfo.origin,
      gpt4oCost: cjs.completionCost('gpt-4o', 1000, 500),
      cachedCost,
      dataUrlRoundTrip: true,
      toolValidation: true,
      checkBound: true,
      esmInterop: true,
      nativeSlotLoaded,
    },
    assets: [],
  };
}
