// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream version 1.5.0 declares optional native packages only for Linux and macOS; it has no Windows binding.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';

const upstream = '@envio-dev/hypersync-client';
const portPackage = '@ohos-npm-ports/envio-dev-hypersync-client';
const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const fromAddress = '0x1111111111111111111111111111111111111111';
const toAddress = '0x2222222222222222222222222222222222222222';
const amount = 123456789n;

function word(value) {
  return value.replace(/^0x/, '').toLowerCase().padStart(64, '0');
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const pkg = JSON.parse(
    readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'),
  );
  assert.equal(pkg.name, mode === 'baseline' ? upstream : portPackage);
  assert.equal(pkg.version, mode === 'baseline' ? version : `${version}-${revision}`);

  const root = dirname(resolvePackage(`${upstream}/package.json`));
  const loader = readFileSync(resolve(root, 'index.js'), 'utf8');
  assert.match(loader, /process\.platform === 'openharmony'/);
  assert.match(loader, /require\('\.\/hypersync-client\.openharmony-arm64\.node'\)/);
  if (mode !== 'baseline') {
    assert.ok(pkg.files.includes('hypersync-client.openharmony-arm64.node'));
  }

  const api = requirePackage(upstream);
  for (const name of [
    'CallDecoder',
    'Decoder',
    'EventStream',
    'HeightStream',
    'HypersyncClient',
    'QueryResponseStream',
    'presetQueryBlocksAndTransactionHashes',
    'presetQueryBlocksAndTransactions',
    'presetQueryLogs',
    'presetQueryLogsOfEvent',
    'setLogLevel',
  ]) {
    assert.equal(typeof api[name], 'function', name);
  }

  api.setLogLevel('warn');

  const callDecoder = api.CallDecoder.fromSignatures(['transfer(address to, uint256 amount)']);
  const calldata = `0xa9059cbb${word(toAddress)}${word(amount.toString(16))}`;
  const decodedCalls = callDecoder.decodeInputsSync([calldata]);
  assert.equal(decodedCalls.length, 1);
  assert.equal(decodedCalls[0].length, 2);
  assert.match(decodedCalls[0][0].val, /^0x[0-9a-f]{40}$/);
  assert.equal(typeof decodedCalls[0][1].val, 'bigint');
  const asyncCalls = await callDecoder.decodeInputs([calldata]);
  assert.deepEqual(asyncCalls, decodedCalls);
  assert.deepEqual(callDecoder.decodeInputsSync(['0xdeadbeef']), [null]);
  assert.deepEqual(await callDecoder.decodeInputs(['0xdeadbeef']), [null]);
  assert.throws(() => api.CallDecoder.fromSignatures(['not a function']), /signature/);

  const eventSignature = 'event Transfer(address indexed from, address indexed to, uint256 value)';
  const log = {
    topics: [transferTopic, `0x${word(fromAddress)}`, `0x${word(toAddress)}`],
    data: `0x${word(amount.toString(16))}`,
  };
  const decoder = api.Decoder.fromSignatures([eventSignature]);
  const decodedLogs = decoder.decodeLogsSync([log]);
  assert.equal(decodedLogs.length, 1);
  assert.deepEqual(decodedLogs[0].indexed, [{ val: fromAddress }, { val: toAddress }]);
  assert.deepEqual(decodedLogs[0].body, [{ val: amount }]);
  const asyncLogs = await decoder.decodeLogs([log]);
  assert.deepEqual(asyncLogs, decodedLogs);
  const decodedEvents = decoder.decodeEventsSync([{ log }]);
  assert.deepEqual(decodedEvents, decodedLogs);

  const checksumDecoder = api.Decoder.fromSignaturesWithChecksum([eventSignature], true);
  const checksumAddress = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed';
  const checksummed = checksumDecoder.decodeLogsSync([
    {
      topics: [transferTopic, `0x${word(checksumAddress)}`, `0x${word(toAddress)}`],
      data: `0x${word(amount.toString(16))}`,
    },
  ]);
  assert.equal(checksummed[0].indexed[0].val, '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');

  const preset = api.presetQueryLogsOfEvent(fromAddress, transferTopic, 100, 200);
  assert.equal(preset.fromBlock, 100);
  assert.equal(preset.toBlock, 200);
  assert.equal(preset.logs.length, 1);
  assert.deepEqual(preset.logs[0].address, [fromAddress]);
  assert.deepEqual(preset.logs[0].topics, [[transferTopic]]);
  const blockPreset = api.presetQueryBlocksAndTransactions(7, 12);
  assert.equal(blockPreset.fromBlock, 7);
  assert.equal(blockPreset.toBlock, 12);
  assert.ok(blockPreset.fieldSelection.block.includes('Number'));

  const token = '00000000-0000-0000-0000-000000000001';
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
    });
    response.setHeader('content-type', 'application/json');
    if (request.url === '/height') {
      response.end(JSON.stringify({ height: 424242 }));
    } else if (request.url === '/chain_id') {
      response.end(JSON.stringify({ chain_id: 1 }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'not found' }));
    }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  let height;
  let chainId;
  try {
    const client = new api.HypersyncClient({
      url: `http://127.0.0.1:${port}`,
      apiToken: token,
      httpReqTimeoutMillis: 2000,
      maxNumRetries: 0,
      serializationFormat: 'Json',
    });
    assert.equal(client.rateLimitInfo(), null);
    height = await client.getHeight();
    chainId = await client.getChainId();
    assert.equal(height, 424242);
    assert.equal(chainId, 1);
    assert.deepEqual(requests, [
      { method: 'GET', url: '/height', authorization: `Bearer ${token}` },
      { method: 'GET', url: '/chain_id', authorization: `Bearer ${token}` },
    ]);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      callDecoded: true,
      eventDecoded: true,
      checksummed: true,
      presetQuery: true,
      client: { height, chainId },
    },
    assets: [],
  };
}
