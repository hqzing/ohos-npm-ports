// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream version 3.10.2 publishes native addons only for Linux and macOS (the generated loader has no Windows optional package available), so functional verification covers Linux, macOS, and OpenHarmony.
import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const upstream = "@quicknode/sdk";
const portPackage = "@ohos-npm-ports/quicknode-sdk";
const bindingRel = 'index.openharmony-arm64.node';
const publicExports = [
  'QuicknodeSdk',
  'TemplateArgs',
  'StreamRegion',
  'StreamDataset',
  'StreamDestination',
  'FilterLanguage',
  'StreamMetadataLocation',
  'ProductType',
  'StreamStatus',
  'WebhookTemplateId',
  'WebhookStartFrom',
  'AdminApiClient',
  'StreamsApiClient',
  'WebhooksApiClient',
  'KvStoreApiClient',
  'SqlApiClient',
  'RpcApiClient',
  'generatePaymentWallet',
  'QuicknodeError',
  'ConfigError',
  'HttpError',
  'TimeoutError',
  'ConnectionError',
  'ApiError',
  'DecodeError',
  'RpcError',
  'PaymentError',
  'PaymentUnsupportedError',
  'PaymentRejectedError',
  'PaymentIndeterminateError',
];
const paymentMethods = [
  'paymentAddress',
  'gatewayAuthenticate',
  'gatewayCredits',
  'gatewayBuyCredits',
  'gatewayDrip',
  'gatewayDrawdownCall',
  'mppOpen',
  'mppTopUp',
  'mppClose',
  'mppStatus',
  'mppSessionCall',
];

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
  requirePackage,
  importPackage,
  run,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  let bindingPath = '';
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(bindingRel), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('*.node'), 'published files must retain the native binding glob');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the published manifest');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 5, 'desktop optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@quicknode/sdk-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optional dependency ${name} must equal ${version}`);
    }
    bindingPath = join(packageRoot, bindingRel);
    assert.ok(existsSync(bindingPath), 'installed port is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertAarch64Elf(bindingPath);
  }

  const sdk = requirePackage(upstream);
  for (const name of publicExports) {
    assert.ok(name in sdk, `missing public export ${name}`);
  }
  assert.equal(typeof sdk.QuicknodeSdk, 'function');
  assert.equal(typeof sdk.generatePaymentWallet, 'function');
  const esm = await importPackage(upstream);
  assert.equal((esm.default ?? esm).QuicknodeSdk, sdk.QuicknodeSdk);

  const esmRun = run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { QuicknodeSdk, TemplateArgs, ApiError, generatePaymentWallet } from '@quicknode/sdk';"
        + "if ([QuicknodeSdk, TemplateArgs, ApiError, generatePaymentWallet].some((v) => typeof v !== 'function')) process.exit(1);"
        + "const wallet = generatePaymentWallet('evm');"
        + "if (wallet.chain !== 'evm' || !/^0x[0-9a-fA-F]{40}$/.test(wallet.address)) process.exit(1);"
        + "console.log('esm-ok');",
    ],
    { cwd: projectDir, capture: true },
  );
  assert.equal(esmRun.stdout.trim(), 'esm-ok');

  assert.ok(sdk.TimeoutError.prototype instanceof sdk.HttpError);
  assert.ok(sdk.ConnectionError.prototype instanceof sdk.HttpError);
  assert.ok(sdk.ApiError.prototype instanceof sdk.QuicknodeError);
  assert.ok(sdk.RpcError.prototype instanceof sdk.QuicknodeError);
  assert.ok(sdk.PaymentUnsupportedError.prototype instanceof sdk.PaymentError);
  assert.ok(sdk.PaymentRejectedError.prototype instanceof sdk.PaymentError);
  assert.ok(sdk.PaymentIndeterminateError.prototype instanceof sdk.PaymentError);
  assert.equal(sdk.StreamRegion.UsaEast, 'UsaEast');
  assert.equal(sdk.StreamStatus.Active, 'Active');
  assert.equal(sdk.WebhookStartFrom.Latest, 'Latest');

  const template = sdk.TemplateArgs.evmWalletFilter({ wallets: ['0x0000000000000000000000000000000000000001'] });
  assert.equal(template.templateId, 'evmWalletFilter');
  assert.deepEqual(template.args, { wallets: ['0x0000000000000000000000000000000000000001'] });
  for (const name of [
    'evmWalletFilter',
    'evmContractEvents',
    'evmAbiFilter',
    'solanaWalletFilter',
    'bitcoinWalletFilter',
    'xrplWalletFilter',
    'hyperliquidWalletEventsFilter',
    'stellarWalletTransactionsFilter',
  ]) {
    assert.equal(typeof sdk.TemplateArgs[name], 'function', `missing TemplateArgs.${name}`);
  }

  const generated = sdk.generatePaymentWallet('evm');
  assert.equal(generated.chain, 'evm');
  assert.match(generated.address, /^0x[0-9a-fA-F]{40}$/);
  assert.match(generated.key, /^0x[0-9a-fA-F]{64}$/);
  const svmWallet = sdk.generatePaymentWallet('svm');
  assert.equal(svmWallet.chain, 'svm');
  assert.ok(svmWallet.address.length > 20 && svmWallet.key.length > 20);
  assert.throws(
    () => sdk.generatePaymentWallet('dogecoin'),
    (error) => error instanceof sdk.ConfigError && /unknown payment chain/.test(error.message),
  );

  const paymentSdk = new sdk.QuicknodeSdk({
    rpc: {
      payment: {
        scheme: 'x402',
        key: generated.key,
        payNetwork: 'eip155:84532',
        asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        maxAmount: '10000',
      },
    },
  });
  assert.equal(paymentSdk.rpc.paymentAddress(), generated.address);
  for (const name of paymentMethods) {
    assert.equal(typeof paymentSdk.rpc[name], 'function', `missing rpc.${name}`);
  }
  await assert.rejects(
    () => paymentSdk.rpc.call('eth_blockNumber', []),
    (error) => error instanceof sdk.ConfigError && /requires `network`/.test(error.message),
  );
  await assert.rejects(
    () => paymentSdk.rpc.mppOpen('12.5'),
    (error) => error instanceof sdk.ConfigError && /decimal base-unit/.test(error.message),
  );
  await assert.rejects(
    () => paymentSdk.rpc.mppStatus({ channelId: '0xabc' }),
    (error) => error instanceof sdk.ConfigError && /missing token/.test(error.message),
  );

  const savedEnv = {};
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('QN_SDK__')) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  }
  try {
    assert.throws(
      () => sdk.QuicknodeSdk.fromEnv(),
      (error) => error instanceof sdk.ConfigError && /api_key is required/.test(error.message),
    );
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) process.env[key] = value;
  }

  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const send = (status, payload, contentType = 'application/json') => {
        res.writeHead(status, { 'content-type': contentType });
        res.end(payload);
      };
      if (req.method === 'GET' && req.url === '/v0/account/info') {
        send(200, JSON.stringify({
          data: {
            id: 42,
            name: 'ohos-test',
            created_at: '2026-01-01T00:00:00Z',
            billing_version: 'v6',
            subscription: { plan_name: 'Accelerate', status: 'active', interval: 'monthly' },
          },
          error: null,
        }));
      } else if (req.method === 'GET' && req.url === '/v0/chains') {
        send(200, JSON.stringify({
          data: [{
            slug: 'ethereum',
            networks: [{ slug: 'mainnet', name: 'Ethereum Mainnet', chain_id: 1 }],
            is_select_chain: true,
          }],
          error: null,
        }));
      } else if (req.method === 'GET' && req.url === '/v0/endpoints/missing') {
        send(404, 'fixture missing endpoint', 'text/plain');
      } else if (req.method === 'POST' && req.url === '/rpc') {
        const parsed = JSON.parse(body);
        if (parsed.method === 'eth_blockNumber') {
          send(200, JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: '0x10' }));
        } else {
          send(200, JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id ?? 1,
            error: { code: -32602, message: 'invalid params' },
          }));
        }
      } else {
        send(404, `unexpected request ${req.method} ${req.url}`, 'text/plain');
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}/v0/`;
    const rpcUrl = `http://127.0.0.1:${port}/rpc`;
    const qn = new sdk.QuicknodeSdk({
      apiKey: 'fixture-key',
      admin: { baseUrl },
      http: { headers: { 'X-Correlation-Id': 'port-test' } },
    });

    const info = await qn.admin.accountInfo();
    assert.equal(info.data.id, 42);
    assert.equal(info.data.name, 'ohos-test');
    assert.equal(info.data.createdAt, '2026-01-01T00:00:00Z');
    assert.equal(info.data.billingVersion, 'v6');
    assert.equal(info.data.subscription.planName, 'Accelerate');
    const infoRequest = requests.at(-1);
    assert.equal(infoRequest.url, '/v0/account/info');
    assert.equal(infoRequest.headers['x-api-key'], 'fixture-key');
    assert.equal(infoRequest.headers['x-correlation-id'], 'port-test');
    assert.equal(infoRequest.headers.accept, 'application/json');
    assert.equal(infoRequest.headers['content-type'], 'application/json');
    assert.ok(infoRequest.headers['user-agent'].startsWith(`quicknode-sdk-node/${version} `));

    const chains = await qn.admin.listChains();
    assert.equal(chains.data.length, 1);
    assert.equal(chains.data[0].slug, 'ethereum');
    assert.equal(chains.data[0].networks[0].slug, 'mainnet');
    assert.equal(chains.data[0].networks[0].chainId, 1);
    assert.equal(chains.data[0].isSelectChain, true);

    let apiError;
    try {
      await qn.admin.showEndpoint('missing');
      assert.fail('expected ApiError');
    } catch (error) {
      apiError = error;
    }
    assert.ok(apiError instanceof sdk.ApiError);
    assert.equal(apiError.status, 404);
    assert.equal(apiError.body, 'fixture missing endpoint');
    assert.match(apiError.message, /404/);

    const rpcResult = await qn.rpc.call('eth_blockNumber', [], null, rpcUrl);
    assert.equal(rpcResult, '0x10');
    const rpcRequest = requests.at(-1);
    assert.equal(rpcRequest.url, '/rpc');
    assert.equal(rpcRequest.headers['x-api-key'], undefined);
    assert.equal(rpcRequest.headers.authorization, undefined);
    const rpcBody = JSON.parse(rpcRequest.body);
    assert.equal(rpcBody.method, 'eth_blockNumber');
    assert.deepEqual(rpcBody.params, []);

    const receipt = await qn.rpc.callWithReceipt('eth_blockNumber', [], null, rpcUrl);
    assert.deepEqual(receipt, { result: '0x10', paymentReceipt: null });

    let rpcError;
    try {
      await qn.rpc.call('eth_invalid', [], null, rpcUrl);
      assert.fail('expected RpcError');
    } catch (error) {
      rpcError = error;
    }
    assert.ok(rpcError instanceof sdk.RpcError);
    assert.equal(rpcError.code, -32602);
    assert.equal(rpcError.message, 'invalid params');

    await assert.rejects(
      () => qn.rpc.call('eth_blockNumber', [], 'solana-mainnet', rpcUrl),
      (error) => error instanceof sdk.ConfigError && /mutually exclusive/.test(error.message),
    );

    const envKey = 'QN_SDK__API_KEY';
    const envAdmin = 'QN_SDK__ADMIN__BASE_URL';
    const previousEnv = { [envKey]: process.env[envKey], [envAdmin]: process.env[envAdmin] };
    process.env[envKey] = 'fixture-env-key';
    process.env[envAdmin] = baseUrl;
    try {
      const envSdk = sdk.QuicknodeSdk.fromEnv();
      const envInfo = await envSdk.admin.accountInfo();
      assert.equal(envInfo.data.name, 'ohos-test');
      assert.equal(requests.at(-1).headers['x-api-key'], 'fixture-env-key');
    } finally {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    if (mode === 'overrides' && process.platform === 'openharmony') {
      const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) => {
        try {
          return realpathSync(file);
        } catch {
          return file;
        }
      });
      assert.ok(
        loaded.includes(realpathSync(bindingPath)),
        `OpenHarmony loader did not load bundled ${bindingRel}: ${loaded.join(', ')}`,
      );
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        exports: publicExports.length,
        esm: true,
        wallet: generated.chain,
        paymentAddress: true,
        templates: 8,
        account: info.data.name,
        chains: chains.data[0].slug,
        apiError: apiError.status,
        rpc: rpcResult,
        rpcErrorCode: rpcError.code,
      },
      assets: [],
    };
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}
