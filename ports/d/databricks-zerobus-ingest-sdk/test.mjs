import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import util from 'node:util';

const upstream = '@databricks/zerobus-ingest-sdk';
const portPackage = '@ohos-npm-ports/databricks-zerobus-ingest-sdk';
const bindingName = 'zerobus-ingest-sdk.openharmony-arm64.node';

const localRequire = createRequire(import.meta.url);

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'wrapper.js');
  assert.equal(pkg.types, 'wrapper.d.ts');

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    const bindingPath = join(packageDir, bindingName);
    assert.ok(existsSync(bindingPath), `missing packaged OpenHarmony binding: ${bindingPath}`);
    assert.ok(statSync(bindingPath).size > 0, 'OpenHarmony binding must not be empty');
    assert.equal(statSync(bindingPath).mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assert.ok(pkg.files.includes(bindingName), 'package files must publish the OpenHarmony binding');
  }

  const sdk = requirePackage(upstream);
  for (const name of [
    'ZerobusSdk',
    'ZerobusStream',
    'UnaryClient',
    'OAuthToken',
    'getToken',
  ]) {
    assert.equal(typeof sdk[name], 'function', `missing package export: ${name}`);
  }
  assert.equal(typeof sdk.ZerobusError, 'function');
  assert.equal(sdk.RecordType.Json, 0);
  assert.equal(sdk.RecordType.Proto, 1);
  assert.equal(sdk.RecordType.Avro, 2);
  const supportsVariant = typeof sdk.encodeVariantJson === 'function';
  const supportsArrow = typeof sdk.ZerobusSdk.prototype.createArrowStream === 'function';
  const hasPatAuthMethod = typeof sdk.ZerobusSdk.prototype.createStreamWithPersonalAccessToken === 'function';
  if (supportsArrow) {
    assert.equal(sdk.IpcCompressionType.None, -1);
    assert.equal(sdk.IpcCompressionType.Lz4Frame, 0);
    assert.equal(sdk.IpcCompressionType.Zstd, 1);
    assert.equal(sdk.ArrowDataType.Int32, 3);
    assert.equal(typeof sdk.ZerobusArrowStream, 'function');
  }

  const loadedModules = Object.keys(localRequire.cache);
  assert.ok(
    loadedModules.some((file) => file.endsWith('.node') && file.includes('zerobus-ingest-sdk')),
    `native binding was not loaded: ${loadedModules.join(', ')}`,
  );
  if (process.platform === 'openharmony') {
    const bindingPath = join(packageDir, bindingName);
    assert.ok(existsSync(bindingPath), 'missing OpenHarmony arm64 native binding');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${bindingName}`)),
      `OpenHarmony loader did not select the packaged binding: ${sharedObjects.join(', ')}`,
    );
  }

  const endpoint = 'https://1234567890.zerobus.us-west-2.cloud.databricks.com';
  const workspace = 'https://test.cloud.databricks.com';
  assert.ok(new sdk.ZerobusSdk(endpoint, workspace));
  assert.throws(
    () => new sdk.ZerobusSdk('not-a-url', workspace),
    /Failed to extract workspace_id/,
  );

  if (supportsVariant) {
    for (const name of ['buildVariantColumn', 'variantStructType']) {
      assert.equal(typeof sdk[name], 'function', `missing VARIANT export: ${name}`);
    }
    const encoding = sdk.encodeVariantJson(['{"a":1}', null, undefined, '"null"']);
    assert.equal(encoding.nullCount, 2);
    assert.deepEqual(Array.from(encoding.validity), [0b1001]);
    assert.deepEqual(Array.from(encoding.metadataOffsets), [0, 5, 5, 5, 8]);
    assert.throws(() => sdk.encodeVariantJson('{"a":1}'), /expects an array of JSON texts/);
    assert.throws(() => sdk.encodeVariantJson(['{"a":1}', 42]), /row 1, got number/);
  }

  const previousNoProxy = process.env.NO_PROXY;
  const previousNoProxyLower = process.env.no_proxy;
  process.env.NO_PROXY = '127.0.0.1,localhost';
  process.env.no_proxy = '127.0.0.1,localhost';
  let status = 200;
  const secretToken = 'port-functional-secret-token';
  const server = http.createServer((request, response) => {
    request.resume().on('end', () => {
      const body = status === 200
        ? { access_token: secretToken, expires_in: 3600 }
        : { error: 'denied' };
      response.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
      response.end(JSON.stringify(body));
    });
  });
  let tokenTests = false;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = `http://127.0.0.1:${server.address().port}`;
    const fetchToken = () => sdk.getToken(url, 'c.s.t', 'client-id', 'client-secret', 'workspace-id');

    const before = Date.now();
    const token = await withTimeout(fetchToken(), 15000, 'getToken success');
    const after = Date.now();
    assert.ok(token instanceof sdk.OAuthToken);
    assert.equal(token.accessToken, secretToken);
    assert.ok(token.expiresAt instanceof Date);
    const expiresAt = token.expiresAt.getTime();
    assert.ok(expiresAt >= before + 3600_000 && expiresAt <= after + 3600_000);
    assert.ok(!util.inspect(token).includes(secretToken), 'OAuth token must be redacted when inspected');

    status = 401;
    const unauthorized = await withTimeout(fetchToken().catch((error) => error), 15000, 'getToken 401');
    assert.ok(unauthorized instanceof Error);
    assert.match(unauthorized.message, /401/);
    assert.equal(unauthorized.isRetryable, false);
    assert.doesNotMatch(unauthorized.message, /ZBRETRYABLE/);

    status = 429;
    const throttled = await withTimeout(fetchToken().catch((error) => error), 15000, 'getToken 429');
    assert.ok(throttled instanceof Error);
    assert.equal(throttled.isRetryable, true);
    assert.doesNotMatch(throttled.message, /ZBRETRYABLE/);
    tokenTests = true;
  } finally {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
    await closed;
    if (previousNoProxy === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = previousNoProxy;
    if (previousNoProxyLower === undefined) delete process.env.no_proxy;
    else process.env.no_proxy = previousNoProxyLower;
  }

  const direct = new sdk.ZerobusSdk('http://127.0.0.1:1', 'http://127.0.0.1:1');
  const oauth = { oauth: { clientId: 'unit-test-id', clientSecret: 'unit-test-secret' } };
  await assert.rejects(
    direct.createUnaryClient('', oauth),
    /tableName must be a non-empty string/,
  );
  await assert.rejects(
    direct.createUnaryClient('main.default.test', {}),
    /auth must set exactly one of oauth, headersProvider, or personalAccessToken/,
  );
  await assert.rejects(
    direct.createUnaryClient('main.default.test', oauth, { recoveryRetries: -1 }),
    /recoveryRetries must be an integer between/,
  );
  const client = await direct.createUnaryClient('main.default.test', oauth, { recovery: false });
  assert.ok(client instanceof sdk.UnaryClient);

  let supportsPatAuth = false;
  if (hasPatAuthMethod) {
    const patError = await direct.createStreamWithPersonalAccessToken(
      { tableName: 'main.default.test' },
      123,
      { recordType: sdk.RecordType.Json, recovery: false },
    ).then(
      () => null,
      (error) => error,
    );
    assert.ok(patError instanceof Error, 'createStreamWithPersonalAccessToken must reject a non-string token');
    if (/Personal access token authentication is not compiled in this build/.test(patError.message)) {
      assert.match(patError.message, /pat-auth.*Cargo feature/);
      assert.notEqual(
        process.platform,
        'openharmony',
        'OpenHarmony package must be built with the pat-auth feature',
      );
    } else {
      assert.match(patError.message, /token must be a string/);
      supportsPatAuth = true;
    }
  }
  if (process.platform === 'openharmony') {
    assert.ok(supportsPatAuth, 'OpenHarmony package must expose working personal access token authentication');
  }

  if (supportsArrow) {
    const arrowSdk = new sdk.ZerobusSdk(endpoint, workspace);
    await assert.rejects(
      arrowSdk.createArrowStream({ tableName: 'catalog.schema.table' }, '', '', {}),
      (error) => {
        assert.equal(error.code, 'InvalidArg');
        assert.match(error.message, /Exactly one of arrowSchema, schemaFields and schemaIpc/);
        return true;
      },
    );
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeLoaded: true,
      exports: true,
      variant: supportsVariant,
      token: tokenTests,
      unaryValidation: true,
      patAuth: supportsPatAuth,
      arrowValidation: supportsArrow,
    },
    assets: [],
  };
}
