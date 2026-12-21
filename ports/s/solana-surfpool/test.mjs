// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes native bindings only for darwin x64/arm64 and linux x64 gnu; Windows and Linux arm64 have no upstream binding, so functional tests verify the source-built OpenHarmony arm64 binding and kit integration while desktop platforms keep upstream optional packages.
// @test-setup: true
// @test-timeout: 900
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@solana/surfpool';
const portPackage = '@ohos-npm-ports/solana-surfpool';
const nativeBinding = 'surfpool-sdk.openharmony-arm64.node';
const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const NATIVE_MINT = 'So11111111111111111111111111111111111111112';

export function setup({ projectDir }) {
  const file = join(projectDir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  pkg.dependencies = {
    ...pkg.dependencies,
    '@solana/kit': '8.5.0',
    '@solana/kit-plugin-rpc': '0.22.0',
    '@solana/kit-plugin-signer': '0.19.0',
  };
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}

async function surfnetRpc(rpcUrl, method, params = []) {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${method}-${Date.now()}`,
      method,
      params,
    }),
  });
  const payload = await response.json();
  if (payload.error) throw new Error(`${method}: ${payload.error.message}`);
  return payload.result;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function disposeClient(client) {
  if (typeof client[Symbol.dispose] === 'function') {
    client[Symbol.dispose]();
  } else {
    client.surfnet.stop();
  }
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'package files must be an array');
    assert.ok(pkg.files.includes(`dist/${nativeBinding}`), 'OpenHarmony binding must be published');
    for (const name of [
      '@solana/surfpool-darwin-x64',
      '@solana/surfpool-darwin-arm64',
      '@solana/surfpool-linux-x64-gnu',
    ]) {
      assert.equal(pkg.optionalDependencies?.[name], version, `optional dependency ${name} drifted`);
    }
    const bindingPath = join(packageRoot, 'dist', nativeBinding);
    assertAarch64Elf(bindingPath);
    for (const [file, entry] of [
      ['dist/kit/surfpool.d.ts', '../index.js'],
      ['dist/kit/esm/surfpool.d.ts', '../../index.js'],
    ]) {
      const types = readFileSync(join(packageRoot, file), 'utf8');
      assert.ok(!types.includes("'@solana/surfpool'"), `${file} must not import the upstream package name`);
      assert.ok(!types.includes('"@solana/surfpool"'), `${file} must not import the upstream package name`);
      assert.ok(types.includes(entry), `${file} must reference the local declaration entry`);
    }
  }

  const { Surfnet, SurfnetVm } = requirePackage(upstream);
  assert.equal(typeof Surfnet, 'function');
  assert.equal(typeof SurfnetVm, 'function');

  if (process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/dist/${nativeBinding}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const generated = Surfnet.newKeypair();
  assert.equal(typeof generated.publicKey, 'string');
  assert.ok(generated.publicKey.length > 0);
  assert.equal(generated.secretKey.length, 64);

  const payer = Surfnet.newKeypair();
  const extra = Surfnet.newKeypair();
  const surfnet = Surfnet.startWithConfig({
    offline: true,
    blockProductionMode: 'manual',
    airdropSol: 1_000_000_000,
    airdropAddresses: [extra.publicKey],
    payerSecretKey: Uint8Array.from(payer.secretKey),
  });
  try {
    assert.equal(surfnet.payer, payer.publicKey);
    assert.match(surfnet.rpcUrl, /^http:\/\//);
    assert.match(surfnet.wsUrl, /^ws:\/\//);
    assert.ok(surfnet.instanceId.length > 0, 'expected instanceId');
    assert.ok(Array.isArray(surfnet.drainEvents()));
    assert.equal(
      (await surfnetRpc(surfnet.rpcUrl, 'getBalance', [payer.publicKey, { commitment: 'processed' }])).value,
      1_000_000_000,
    );
    assert.equal(
      (await surfnetRpc(surfnet.rpcUrl, 'getBalance', [extra.publicKey, { commitment: 'processed' }])).value,
      1_000_000_000,
    );

    const recipient = Surfnet.newKeypair().publicKey;
    surfnet.fundSol(recipient, 42_000);
    assert.equal(
      (await surfnetRpc(surfnet.rpcUrl, 'getBalance', [recipient, { commitment: 'processed' }])).value,
      42_000,
    );

    const account = Surfnet.newKeypair().publicKey;
    const owner = Surfnet.newKeypair().publicKey;
    surfnet.setAccount(account, 77_777, Uint8Array.from([0xaa, 0xbb, 0xcc]), owner);
    const accountInfo = await surfnetRpc(surfnet.rpcUrl, 'getAccountInfo', [
      account,
      { encoding: 'base64', commitment: 'processed' },
    ]);
    assert.equal(accountInfo.value.owner, owner);
    assert.equal(accountInfo.value.lamports, 77_777);
    assert.deepEqual(
      Array.from(Buffer.from(accountInfo.value.data[0], 'base64')),
      [0xaa, 0xbb, 0xcc],
    );
    surfnet.resetAccount(account, { includeOwnedAccounts: false });
    assert.equal(
      (await surfnetRpc(surfnet.rpcUrl, 'getBalance', [account, { commitment: 'processed' }])).value,
      0,
    );
    assert.equal(
      (await surfnetRpc(surfnet.rpcUrl, 'getAccountInfo', [
        account,
        { encoding: 'base64', commitment: 'processed' },
      ])).value,
      null,
    );

    const tokenOwner = Surfnet.newKeypair().publicKey;
    surfnet.fundToken(tokenOwner, NATIVE_MINT, 55, SPL_TOKEN_PROGRAM);
    const ata = surfnet.getAta(tokenOwner, NATIVE_MINT, SPL_TOKEN_PROGRAM);
    assert.equal(
      (await surfnetRpc(surfnet.rpcUrl, 'getTokenAccountBalance', [ata, { commitment: 'processed' }])).value.amount,
      '55',
    );

    const clock = surfnet.vm.clock();
    const moved = surfnet.vm.setClock(clock.slot + 100, 1_900_000_000);
    assert.equal(moved.slot, clock.slot + 100);
    assert.equal(surfnet.vm.clock().unixTimestamp, 1_900_000_000);
    assert.ok(surfnet.payer in surfnet.vm.exportSnapshot());
  } finally {
    surfnet.stop();
  }
  surfnet.stop();
  await assert.rejects(surfnetRpc(surfnet.rpcUrl, 'getVersion'));

  const kit = requirePackage(`${upstream}/kit`);
  for (const name of [
    'DEFAULT_SURFNET_ENDPOINT',
    'createSurfnetCheatcodesRpc',
    'surfnetCheatcodes',
    'surfpool',
  ]) {
    assert.ok(name in kit, `missing kit export: ${name}`);
  }
  const { createClient } = requirePackage('@solana/kit');
  const attachPayer = { address: Surfnet.newKeypair().publicKey };
  const attachClient = createClient({ payer: attachPayer }).use(
    kit.surfpool({ rpcUrl: 'http://127.0.0.1:12345' }),
  );
  assert.equal(attachClient.rpcUrl, 'http://127.0.0.1:12345');
  assert.equal(attachClient.wsUrl, 'ws://127.0.0.1:8900');
  assert.equal(attachClient.payer, attachPayer);
  assert.equal(attachClient.surfnet, undefined);
  assert.equal(typeof attachClient.cheatcodes.setAccount, 'function');
  assert.equal(typeof attachClient.rpc.getSlot, 'function');

  const cjsClient = await createClient().use(kit.surfpool({ surfnet: { offline: true } }));
  try {
    assert.equal(cjsClient.payer.address, cjsClient.surfnet.payer);
    assert.equal(cjsClient.rpcUrl, cjsClient.surfnet.rpcUrl);
    assert.equal(cjsClient.wsUrl, cjsClient.surfnet.wsUrl);
    const slot = await cjsClient.rpc.getSlot().send();
    assert.equal(typeof slot, 'bigint');
    const balance = await cjsClient.rpc.getBalance(cjsClient.payer.address).send();
    assert.ok(balance.value > 0n, 'expected pre-funded payer');
    const paused = await cjsClient.cheatcodes.pauseClock().send();
    assert.equal(typeof paused.absoluteSlot, 'bigint');
    const target = paused.absoluteSlot + 100n;
    const warped = await cjsClient.cheatcodes.timeTravel({ absoluteSlot: target }).send();
    assert.equal(warped.absoluteSlot, target);
    const resumed = await cjsClient.cheatcodes.resumeClock().send();
    assert.ok(resumed.absoluteSlot >= target);
    const account = Surfnet.newKeypair().publicKey;
    const owner = Surfnet.newKeypair().publicKey;
    const setResult = await cjsClient.cheatcodes
      .setAccount(account, { data: 'aabbcc', lamports: 777_777, owner })
      .send();
    assert.equal(setResult, null);
    const info = await cjsClient.rpc.getAccountInfo(account, { encoding: 'base64' }).send();
    assert.equal(info.value.lamports, 777_777n);
    assert.equal(info.value.owner, owner);
    assert.equal(info.value.data[0], Buffer.from('aabbcc', 'hex').toString('base64'));
  } finally {
    disposeClient(cjsClient);
  }

  const esmKit = await import(pathToFileURL(join(packageRoot, 'dist', 'kit', 'esm', 'index.js')).href);
  assert.equal(typeof esmKit.surfpool, 'function');
  assert.equal(esmKit.DEFAULT_SURFNET_ENDPOINT, 'http://127.0.0.1:8899');
  const esmClient = await createClient().use(esmKit.surfpool({ surfnet: { offline: true } }));
  try {
    const esmSlot = await esmClient.rpc.getSlot().send();
    assert.equal(typeof esmSlot, 'bigint');
  } finally {
    disposeClient(esmClient);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBindingLoaded: true,
      solFunding: true,
      accountState: true,
      tokenFunding: true,
      vmClock: true,
      stopIdempotent: true,
      kitAttach: true,
      kitEmbeddedCjs: true,
      kitEmbeddedEsm: true,
      cheatcodesBigInt: true,
    },
    assets: [],
  };
}
