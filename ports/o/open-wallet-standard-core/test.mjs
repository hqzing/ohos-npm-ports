// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 1.4.5 declares optional native packages only for Linux glibc and macOS and publishes no Windows binding, so Windows cannot run the upstream baseline or the override package.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';

const upstream = '@open-wallet-standard/core';
const portPackage = '@ohos-npm-ports/open-wallet-standard-core';
const slotPackage = '@ohos-npm-ports/open-wallet-standard-core-openharmony-arm64';
const nativeBinary = 'ows-node.openharmony-arm64.node';
const cliBinary = 'ows';
const publicFunctions = [
  'generateMnemonic',
  'deriveAddress',
  'createWallet',
  'importWalletMnemonic',
  'importWalletPrivateKey',
  'listWallets',
  'getWallet',
  'deleteWallet',
  'exportWallet',
  'renameWallet',
  'signTransaction',
  'signMessage',
  'signTypedData',
  'signHash',
  'signAuthorization',
  'signNep413Message',
  'createPolicy',
  'listPolicies',
  'getPolicy',
  'deletePolicy',
  'createApiKey',
  'listApiKeys',
  'revokeApiKey',
  'signAndSend',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function verifyLoaders(packageRoot, includeOpenHarmony) {
  const source = readFileSync(join(packageRoot, 'index.js'), 'utf8');
  const realRequire = createRequire(join(packageRoot, 'package.json'));
  const realFs = realRequire('node:fs');
  const realPath = realRequire('node:path');
  const realChildProcess = realRequire('node:child_process');
  const cases = [
    ['linux', 'x64', false, '@open-wallet-standard/core-linux-x64-gnu'],
    ['linux', 'arm64', false, '@open-wallet-standard/core-linux-arm64-gnu'],
    ['linux', 'arm64', true, '@open-wallet-standard/core-linux-arm64-musl'],
    ['darwin', 'arm64', false, '@open-wallet-standard/core-darwin-arm64'],
    ['win32', 'x64', false, '@open-wallet-standard/core-win32-x64-msvc'],
  ];
  if (includeOpenHarmony) cases.unshift(['openharmony', 'arm64', false, slotPackage]);
  for (const [platform, arch, musl, expected] of cases) {
    const native = Object.fromEntries(publicFunctions.map((name) => [name, () => {}]));
    let selected;
    const module = { exports: {} };
    runInNewContext(source, {
      __dirname: packageRoot,
      module,
      exports: module.exports,
      process: {
        platform,
        arch,
        report: {
          getReport: () => ({ header: musl ? {} : { glibcVersionRuntime: '2.31' } }),
        },
      },
      require(id) {
        if (id === 'fs') return { existsSync: () => false, readFileSync: realFs.readFileSync };
        if (id === 'path') return realPath;
        if (id === 'child_process') return realChildProcess;
        if (id === expected) {
          selected = id;
          return native;
        }
        throw new Error(`unexpected require on ${platform}/${arch}: ${id}`);
      },
    });
    assert.equal(selected, expected, `${platform}/${arch}/${musl ? 'musl' : 'glibc'} loader selection`);
    assert.equal(module.exports.generateMnemonic, native.generateMnemonic);
  }
}

export default function test({ projectDir, requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  verifyLoaders(packageRoot, mode === 'overrides');

  const api = requirePackage(upstream);
  for (const name of publicFunctions) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedModules = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedModules.length > 0, 'the package did not load a native .node binding');

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.deepEqual(pkg.bin, { ows: 'bin/ows' });
    for (const file of ['index.js', 'index.d.ts', 'bin/ows', 'README.md']) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be cleared');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(optional[slotPackage], `${version}-${revision}`);
    for (const platform of ['linux-x64-gnu', 'linux-arm64-gnu', 'darwin-x64', 'darwin-arm64']) {
      const name = `@open-wallet-standard/core-${platform}`;
      assert.equal(optional[name], version, `${name} must keep the upstream version`);
    }
    assert.equal(Object.keys(optional).length, 5);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /case 'openharmony':/);
    assert.ok(loader.includes("require('@ohos-npm-ports/open-wallet-standard-core-openharmony-arm64')"));
    const cli = readFileSync(join(packageRoot, 'bin', 'ows'), 'utf8');
    assert.ok(cli.includes('"openharmony-arm64": {'));
    assert.ok(cli.includes('pkg: "@ohos-npm-ports/open-wallet-standard-core-openharmony-arm64"'));
    assert.ok(existsSync(join(packageRoot, 'bin', 'ows')));

    if (process.platform === 'openharmony') {
      const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
      const slotPkg = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotPkg.name, slotPackage);
      assert.equal(slotPkg.version, `${version}-${revision}`);
      assert.deepEqual(slotPkg.os, ['openharmony']);
      assert.deepEqual(slotPkg.cpu, ['arm64']);
      assert.equal(slotPkg.main, nativeBinary);
      assert.deepEqual(slotPkg.files, [nativeBinary, cliBinary]);
      const slotRoot = dirname(slotManifestPath);
      const nativePath = join(slotRoot, nativeBinary);
      const cliPath = join(slotRoot, cliBinary);
      assertAarch64Elf(nativePath);
      assertAarch64Elf(cliPath);
      assert.equal(lstatSync(nativePath).mode & 0o111, 0, 'native binding must not be executable');
      assert.notEqual(lstatSync(cliPath).mode & 0o111, 0, 'CLI binary must be executable');
      const realNative = realpathSync(nativePath).replaceAll('\\', '/');
      const loaded = loadedModules.map((file) => realpathSync(file).replaceAll('\\', '/'));
      assert.ok(
        loaded.includes(realNative),
        `OpenHarmony loader did not select ${realNative}: ${loaded.join(', ')}`,
      );
      const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
        file.replaceAll('\\', '/'),
      );
      assert.ok(
        sharedObjects.includes(realNative),
        `OpenHarmony binding is not mapped as a shared object: ${sharedObjects.join(', ')}`,
      );
    }
  }

  const vaultDir = mkdtempSync(join(tmpdir(), 'ows-port-vault-'));
  const cliHome = mkdtempSync(join(tmpdir(), 'ows-port-cli-'));
  let summary;
  try {
    const phrase12 = api.generateMnemonic(12);
    const phrase24 = api.generateMnemonic(24);
    assert.equal(phrase12.split(' ').length, 12);
    assert.equal(phrase24.split(' ').length, 24);

    const chains = [
      'ethereum',
      'solana',
      'sui',
      'bitcoin',
      'cosmos',
      'tron',
      'ton',
      'filecoin',
      'xrpl',
      'nano',
      'near',
      'cardano',
    ];
    const derived = {};
    for (const chain of chains) {
      const address = api.deriveAddress(phrase12, chain);
      assert.ok(address.length > 0, `empty address for ${chain}`);
      derived[chain] = address;
    }
    assert.equal(api.deriveAddress(phrase12, 'ethereum'), derived.ethereum);
    const previewAddress = api.deriveAddress(phrase12, 'midnight:preview');
    const mainnetAddress = api.deriveAddress(phrase12, 'midnight:mainnet');
    assert.ok(previewAddress.startsWith('mn_addr_preview1'));
    assert.ok(mainnetAddress.startsWith('mn_addr1'));

    const wallet = api.createWallet('lifecycle-test', undefined, 12, vaultDir);
    assert.equal(wallet.name, 'lifecycle-test');
    assert.equal(wallet.accounts.length, 16);
    const chainIds = wallet.accounts.map((account) => account.chainId);
    for (const prefix of [
      'eip155:',
      'solana:',
      'sui:',
      'bip122:',
      'cosmos:',
      'tron:',
      'ton:',
      'spark:',
      'fil:',
      'xrpl:',
      'nano:',
      'near:',
      'cip34:',
      'midnight:',
    ]) {
      assert.ok(chainIds.some((chainId) => chainId.startsWith(prefix)), `missing ${prefix} account`);
    }
    assert.equal(api.listWallets(vaultDir).length, 1);
    assert.equal(api.listWallets(vaultDir)[0].id, wallet.id);
    assert.equal(api.getWallet('lifecycle-test', vaultDir).id, wallet.id);
    api.renameWallet('lifecycle-test', 'renamed', vaultDir);
    assert.equal(api.getWallet('renamed', vaultDir).id, wallet.id);
    assert.equal(api.exportWallet('renamed', undefined, vaultDir).split(' ').length, 12);
    api.deleteWallet('renamed', vaultDir);
    assert.equal(api.listWallets(vaultDir).length, 0);

    const importPhrase = api.generateMnemonic(12);
    const expectedEvm = api.deriveAddress(importPhrase, 'ethereum');
    const expectedSol = api.deriveAddress(importPhrase, 'solana');
    const imported = api.importWalletMnemonic('mn-import', importPhrase, undefined, undefined, vaultDir);
    assert.equal(imported.accounts.length, 16);
    assert.equal(imported.accounts.find((account) => account.chainId.startsWith('eip155:')).address, expectedEvm);
    assert.equal(imported.accounts.find((account) => account.chainId.startsWith('solana:')).address, expectedSol);
    api.deleteWallet('mn-import', vaultDir);

    const privkey = '4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
    const secpWallet = api.importWalletPrivateKey('pk-secp', privkey, undefined, vaultDir, 'ethereum');
    assert.equal(secpWallet.accounts.length, 15);
    assert.ok(api.signMessage('pk-secp', 'base', 'hello', undefined, undefined, undefined, vaultDir).signature.length > 0);
    assert.ok(api.signMessage('pk-secp', 'solana', 'hello', undefined, undefined, undefined, vaultDir).signature.length > 0);
    const exported = JSON.parse(api.exportWallet('pk-secp', undefined, vaultDir));
    assert.equal(exported.secp256k1, privkey);
    assert.equal(exported.ed25519.length, 64);
    const hashSig = api.signHash(secpWallet.id, 'base', '11'.repeat(32), undefined, undefined, vaultDir);
    assert.ok(hashSig.signature.length > 0);
    assert.ok(hashSig.recoveryId === 0 || hashSig.recoveryId === 1);
    const authSig = api.signAuthorization(
      secpWallet.id,
      'base',
      '0x1111111111111111111111111111111111111111',
      '7',
      undefined,
      undefined,
      vaultDir,
    );
    assert.ok(authSig.signature.length > 0);
    assert.ok(authSig.recoveryId === 0 || authSig.recoveryId === 1);
    api.deleteWallet('pk-secp', vaultDir);

    const messageWallet = api.createWallet('all-chain-signer', undefined, 12, vaultDir);
    for (const chain of ['base', 'solana', 'sui', 'bitcoin', 'cosmos', 'tron', 'ton', 'filecoin', 'near']) {
      assert.ok(
        api.signMessage(messageWallet.id, chain, 'test', undefined, undefined, undefined, vaultDir).signature.length > 0,
        `empty signature for ${chain}`,
      );
    }
    const sigA = api.signMessage(messageWallet.id, 'base', 'deterministic', undefined, undefined, undefined, vaultDir);
    const sigB = api.signMessage(messageWallet.id, 'base', 'deterministic', undefined, undefined, undefined, vaultDir);
    assert.equal(sigA.signature, sigB.signature);
    api.deleteWallet(messageWallet.id, vaultDir);

    const txWallet = api.createWallet('tx-signer', undefined, 12, vaultDir);
    const txHex = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
    const solTxHex = `01${'00'.repeat(64)}deadbeefdeadbeef`;
    const nanoTxHex =
      `${'00'.repeat(31)}06` +
      `${'01'.repeat(32)}` +
      `${'00'.repeat(32)}` +
      `${'02'.repeat(32)}` +
      '00000000033b2e3c9fd0803ce8000000' +
      `${'03'.repeat(32)}`;
    const nearTxHex = '42'.repeat(80);
    const cardanoTxHex =
      '84a700818258208b9c96823c19f2047f32210a330434b3d163e194ea17b2b702c0667f6fea7a7a000d80018182581d6138fe1dd1d91221a199ff0dacf41fdd5b87506b533d00e70fae8dae8f1abfbac06a021a0002b645031a03962de305a1581de1b3cabd3914ef99169ace1e8b545b635f809caa35f8b6c8bc69ae48061abf4009040e80a100828258207dc05ac55cdfb9cc24571d491d3a3bdbd7d48489a916d27fce3ffe5c9af1b7f55840d7eda8457f1814fe3333b7b1916e3b034e6d480f97f4f286b1443ef72383279718a3a3fddf127dae0505b01a48fd9ffe0f52d9d8c46d02bcb85d1d106c13aa048258201b3d6e1236891a921abf1a3f90a9fb1b2568b1096b6cd6d3eaaeb0ef0ee0802f58401ce4658303c3eb0f2b9705992ccd62de30423ade90219e2c4cfc9eb488c892ea28ba3110f0c062298447f4f6365499d97d31207075f9815c3fe530bd9a927402f5f6';
    const xrplTxHex =
      '12000024000000016140000000000F424068400000000000000C8114AFF3C2E33458B30714CA16FFEE19952DD35C17C883145720939C1336A7356A70ED861D5934345C6B6360';
    const txHexByChain = { solana: solTxHex, nano: nanoTxHex, near: nearTxHex, xrpl: xrplTxHex, cardano: cardanoTxHex };
    for (const chain of [
      'base',
      'solana',
      'sui',
      'bitcoin',
      'cosmos',
      'tron',
      'ton',
      'filecoin',
      'xrpl',
      'nano',
      'near',
      'cardano',
    ]) {
      const result = api.signTransaction(txWallet.id, chain, txHexByChain[chain] ?? txHex, undefined, undefined, vaultDir);
      assert.ok(result.signature.length > 0, `empty transaction signature for ${chain}`);
    }
    api.deleteWallet(txWallet.id, vaultDir);

    const typedWallet = api.createWallet('typed-data', undefined, 12, vaultDir);
    const typedDataJson = JSON.stringify({
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        Mail: [{ name: 'contents', type: 'string' }],
      },
      primaryType: 'Mail',
      domain: {
        name: 'Ether Mail',
        version: '1',
        chainId: 8453,
        verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC',
      },
      message: { contents: 'Hello, Bob!' },
    });
    const typedSig = api.signTypedData(typedWallet.id, 'base', typedDataJson, undefined, undefined, vaultDir);
    assert.ok(typedSig.signature.length > 0);
    assert.ok(typedSig.recoveryId !== undefined && typedSig.recoveryId !== null);
    api.deleteWallet(typedWallet.id, vaultDir);

    const seed = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
    const nearWallet = api.importWalletPrivateKey('nep413-owner', seed, undefined, vaultDir, 'near');
    const nonce = '42'.repeat(32);
    const nepSig = api.signNep413Message(
      nearWallet.id,
      'near',
      'Sign in to example.com',
      nonce,
      'example.com',
      'https://example.com/callback',
      undefined,
      undefined,
      vaultDir,
    );
    assert.equal(
      nepSig.signature,
      'c76b8fd211f7545b9d3fb863ad38d9bb7fdb31521eea65e13efcf67a48ccbaef0e54c64ae2dd4fd6b8f28dba6463468487ec846e3b1e252588dfbedf0a86a709',
    );
    assert.equal(nepSig.recoveryId, undefined);
    assert.throws(
      () =>
        api.signNep413Message(
          nearWallet.id,
          'near',
          'hi',
          '42'.repeat(31),
          'example.com',
          null,
          undefined,
          undefined,
          vaultDir,
        ),
      /exactly 32 bytes/,
    );
    assert.throws(
      () =>
        api.signNep413Message(
          nearWallet.id,
          'solana',
          'hi',
          nonce,
          'example.com',
          null,
          undefined,
          undefined,
          vaultDir,
        ),
      /only supported for NEAR chains/,
    );
    api.deleteWallet(nearWallet.id, vaultDir);

    const policyWallet = api.createWallet('policy-test', undefined, 12, vaultDir);
    api.createPolicy(
      JSON.stringify({
        id: 'test-base-only',
        name: 'Base Only',
        version: 1,
        created_at: '2026-03-22T00:00:00Z',
        rules: [{ type: 'allowed_chains', chain_ids: ['eip155:8453', 'eip155:84532'] }],
        action: 'deny',
      }),
      vaultDir,
    );
    const key = api.createApiKey('test-agent', [policyWallet.id], ['test-base-only'], '', null, vaultDir);
    assert.ok(key.token.startsWith('ows_key_'));
    assert.equal(key.name, 'test-agent');
    assert.ok(api.signTransaction(policyWallet.id, 'base', 'deadbeef', key.token, null, vaultDir).signature.length > 0);
    assert.throws(
      () => api.signTransaction(policyWallet.id, 'ethereum', 'deadbeef', key.token, null, vaultDir),
      /not in allowlist/,
    );
    assert.ok(api.signTransaction(policyWallet.id, 'ethereum', 'deadbeef', '', null, vaultDir).signature.length > 0);
    api.revokeApiKey(key.id, vaultDir);
    assert.throws(
      () => api.signTransaction(policyWallet.id, 'base', 'deadbeef', key.token, null, vaultDir),
      /API key not found/,
    );
    api.deletePolicy('test-base-only', vaultDir);
    api.deleteWallet(policyWallet.id, vaultDir);

    const duplicate = api.createWallet('dup-name', undefined, 12, vaultDir);
    assert.throws(() => api.createWallet('dup-name', undefined, 12, vaultDir));
    api.deleteWallet(duplicate.id, vaultDir);
    assert.throws(() => api.getWallet('nonexistent', vaultDir));
    assert.throws(() => api.importWalletPrivateKey('bad', 'not-hex', undefined, vaultDir));

    const cliScript = join(packageRoot, 'bin', 'ows');
    const cliEnv = {
      ...process.env,
      HOME: cliHome,
      USERPROFILE: cliHome,
      OWS_MNEMONIC: undefined,
      OWS_PRIVATE_KEY: undefined,
      OWS_WALLET: undefined,
      OWS_PASSPHRASE: undefined,
    };
    const generated = run(process.execPath, [cliScript, 'mnemonic', 'generate', '--words', '12'], {
      cwd: cliHome,
      env: cliEnv,
      capture: true,
      timeout: 120000,
    });
    const cliPhrase = generated.stdout.trim();
    assert.equal(cliPhrase.split(' ').length, 12);
    const derivedCli = run(process.execPath, [cliScript, 'mnemonic', 'derive', '--chain', 'ethereum'], {
      cwd: cliHome,
      env: { ...cliEnv, OWS_MNEMONIC: cliPhrase },
      capture: true,
      timeout: 120000,
    });
    assert.equal(derivedCli.stdout.trim(), api.deriveAddress(cliPhrase, 'ethereum'));

    const createdCli = run(process.execPath, [cliScript, 'wallet', 'create', '--name', 'cli-wallet', '--words', '12'], {
      cwd: cliHome,
      env: cliEnv,
      capture: true,
      timeout: 120000,
    });
    assert.match(createdCli.stdout, /Wallet created:/);
    const cliVault = join(cliHome, '.ows');
    const cliSignatureRun = run(
      process.execPath,
      [cliScript, 'sign', 'message', '--wallet', 'cli-wallet', '--chain', 'base', '--message', 'hello', '--json'],
      { cwd: cliHome, env: cliEnv, capture: true, timeout: 120000 },
    );
    const cliSignature = JSON.parse(cliSignatureRun.stdout);
    const apiSignature = api.signMessage('cli-wallet', 'base', 'hello', undefined, undefined, undefined, cliVault);
    assert.equal(cliSignature.signature, apiSignature.signature);
    const listedCli = run(process.execPath, [cliScript, 'wallet', 'list'], {
      cwd: cliHome,
      env: cliEnv,
      capture: true,
      timeout: 120000,
    });
    assert.ok(listedCli.stdout.includes('cli-wallet'));
    run(process.execPath, [cliScript, 'wallet', 'delete', '--wallet', 'cli-wallet', '--confirm'], {
      cwd: cliHome,
      env: cliEnv,
      capture: true,
      timeout: 120000,
    });
    assert.equal(api.listWallets(cliVault).length, 0);

    summary = {
      name: pkg.name,
      version: pkg.version,
      publicFunctions: publicFunctions.length,
      mnemonicWords: [12, 24],
      derivedChains: chains.length,
      midnightAddresses: true,
      walletLifecycle: true,
      accounts: 16,
      mnemonicImport: true,
      privateKeyImport: true,
      messageChains: 9,
      transactionChains: 12,
      typedData: true,
      nep413: true,
      policyEngine: true,
      errorHandling: true,
      cli: true,
      loaderSelection: true,
      nativeBinary: basename(nativeBinary),
    };
  } finally {
    rmSync(vaultDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(cliHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  return { result: summary, assets: [] };
}
