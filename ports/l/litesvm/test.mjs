// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 1.6.4 publishes native bindings only for Linux and macOS; its napi targets and optionalDependencies omit Windows, so win32 consumers have no binding in either the baseline or override package.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'litesvm';
const portPackage = '@ohos-npm-ports/litesvm';
const systemProgram = '11111111111111111111111111111111';
const memoProgram = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const nativeBinary = 'dist/litesvm.openharmony-arm64.node';

export default async function test({ mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const packageDir = dirname(manifestPath);
    const bindingPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(bindingPath), 'OpenHarmony native binding is missing from the installed package');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile(), 'OpenHarmony native binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony native binding must not be executable');
    const header = Buffer.from(readFileSync(bindingPath).subarray(0, 20));
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'binding must be an ELF file');
    assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
    assert.ok(pkg.files.includes(nativeBinary), 'native binding must be declared in package files');
    assert.equal(pkg.packageManager, undefined, 'packageManager must be removed from the ported manifest');
  }

  const packageRequire = createRequire(manifestPath);
  const kit = packageRequire('@solana/kit');
  const system = packageRequire('@solana-program/system');
  const { LiteSVM, FailedTransactionMetadata, TransactionMetadata } = requirePackage(upstream);

  const svm = new LiteSVM();
  const [payer, recipient, broke] = await Promise.all([
    kit.generateKeyPairSigner(),
    kit.generateKeyPairSigner(),
    kit.generateKeyPairSigner(),
  ]);
  const transferAmount = 1_000_000_000n;
  svm.airdrop(payer.address, kit.lamports(2_000_000_000n));
  assert.equal(svm.getBalance(payer.address), 2_000_000_000n);
  assert.equal(svm.getBalance(recipient.address), null);

  const transferTransaction = await kit.pipe(
    kit.createTransactionMessage({ version: 0 }),
    (tx) => kit.setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => kit.appendTransactionMessageInstruction(system.getTransferSolInstruction({
      source: payer,
      destination: recipient.address,
      amount: kit.lamports(transferAmount),
    }), tx),
    (tx) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(tx),
    (tx) => kit.signTransactionMessageWithSigners(tx),
  );
  const transferResult = svm.sendTransaction(transferTransaction);
  assert.ok(transferResult instanceof TransactionMetadata, 'SOL transfer must succeed');
  assert.equal(svm.getBalance(recipient.address), transferAmount);
  assert.ok(svm.getBalance(payer.address) < 2_000_000_000n);
  const recipientAccount = svm.getAccount(recipient.address);
  assert.equal(recipientAccount.exists, true);
  assert.equal(recipientAccount.programAddress, systemProgram);
  assert.equal(recipientAccount.data.length, 0);

  const signature = kit.getSignatureFromTransaction(transferTransaction);
  assert.notEqual(svm.getTransaction(signature), null, 'successful transaction must be recorded');

  const memoText = 'litesvm-openharmony-port';
  const memoTransaction = await kit.pipe(
    kit.createTransactionMessage({ version: 0 }),
    (tx) => kit.setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => kit.appendTransactionMessageInstruction({
      accounts: [],
      programAddress: memoProgram,
      data: new TextEncoder().encode(memoText),
    }, tx),
    (tx) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(tx),
    (tx) => kit.signTransactionMessageWithSigners(tx),
  );
  const simulation = svm.simulateTransaction(memoTransaction);
  const memoResult = svm.sendTransaction(memoTransaction);
  assert.ok(memoResult instanceof TransactionMetadata, 'memo program must execute successfully');
  const logs = memoResult.logs();
  assert.ok(logs.some((line) => line.includes(memoText)), `memo program logs must contain the payload: ${logs.join('\n')}`);
  assert.deepEqual(simulation.meta().logs(), logs, 'simulation logs must match execution logs');

  const failedTransaction = await kit.pipe(
    kit.createTransactionMessage({ version: 0 }),
    (tx) => kit.setTransactionMessageFeePayerSigner(broke, tx),
    (tx) => kit.appendTransactionMessageInstruction(system.getTransferSolInstruction({
      source: broke,
      destination: recipient.address,
      amount: kit.lamports(1n),
    }), tx),
    (tx) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(tx),
    (tx) => kit.signTransactionMessageWithSigners(tx),
  );
  const failedResult = svm.sendTransaction(failedTransaction);
  assert.ok(failedResult instanceof FailedTransactionMetadata, 'unfunded payer must fail');
  assert.ok(String(failedResult.err()).length > 0, 'failed transaction must expose its error');

  const snapshot = svm.toBytes();
  const restored = LiteSVM.fromBytes(snapshot);
  assert.equal(restored.getBalance(recipient.address), transferAmount);
  assert.equal(restored.latestBlockhash(), svm.latestBlockhash());
  assert.equal(restored.getTransaction(signature) !== null, true);

  return {
    result: {
      transferredLamports: transferAmount.toString(),
      memoProgram: true,
      simulationLogsMatch: true,
      failedTransactionRejected: true,
      snapshotRestored: true,
    },
    assets: [],
  };
}
