import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = '@kevaundray/lean-pq';
const portPackage = '@ohos-npm-ports/kevaundray-lean-pq';
const nativeBinary = 'lean_pq_node.openharmony-arm64.node';
const seed = (byte) => Buffer.alloc(32, byte);

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not an ELF file`);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'facade.js');
  assert.equal(pkg.types, 'facade.d.ts');

  const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
  assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
  assert.ok(loader.includes("require('./lean_pq_node.openharmony-arm64.node')"), 'loader must select the packaged OpenHarmony binding');

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the port manifest');
    assert.equal(pkg.publishConfig?.provenance, undefined, 'upstream provenance flag must be removed');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.ok(name.startsWith('@kevaundray/lean-pq-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
  }

  const lpq = requirePackage(upstream);
  assert.ok(Number.isInteger(lpq.PROTOCOL_VERSION) && lpq.PROTOCOL_VERSION >= 1);
  for (const name of [
    'setup',
    'setLowMemory',
    'warmMemory',
    'xmssVerify',
    'sphincsVerify',
    'vrfVerify',
    'aggregate',
    'Aggregate',
    'XmssSecretKey',
    'SphincsSecretKey',
    'VrfKey',
  ]) {
    assert.ok(lpq[name], `missing public export ${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = `${realpathSync(packageDir).replaceAll('\\', '/')}/${nativeBinary}`;
    assert.ok(loadedBindings.includes(expected), `OpenHarmony loader did not load the packaged binding: ${loadedBindings.join(', ')}`);
  } else {
    assert.ok(
      loadedBindings.some((file) => basename(file).startsWith('lean_pq_node.') && basename(file).endsWith('.node')),
      `native binding was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  const message = Buffer.alloc(40, 0x42);
  const other = Buffer.alloc(40, 0x43);
  const xmssKey = await lpq.XmssSecretKey.fromSeedPruned(seed(1), 4);
  const xmssSignature = await xmssKey.sign(message, 7);
  assert.equal(xmssKey.publicKey.length, 40);
  assert.deepEqual([xmssKey.firstLeafIndex, xmssKey.lastLeafIndex], [0, 15]);
  assert.equal(xmssSignature.length, 2264);
  assert.equal(xmssSignature.readUInt32BE(0), 7);
  lpq.xmssVerify(xmssKey.publicKey, message, xmssSignature);
  assert.throws(() => lpq.xmssVerify(xmssKey.publicKey, other, xmssSignature), /leanXMSS/);
  const moved = Buffer.from(xmssSignature);
  moved.writeUInt32BE(8, 0);
  assert.throws(() => lpq.xmssVerify(xmssKey.publicKey, message, moved), /at leaf index 8 does not verify/);
  for (const outside of [16, 2 ** 32 - 1]) {
    await assert.rejects(xmssKey.sign(message, outside), new RegExp(`leaf index ${outside} is outside the key's range`));
  }
  await assert.rejects(lpq.XmssSecretKey.fromSeedPruned(seed(1), 33), /pruning b = 33 is above 32/);
  await assert.rejects(lpq.XmssSecretKey.fromSeedPruned(seed(1), 2 ** 32), /b must be an integer/);
  await assert.rejects(lpq.XmssSecretKey.fromSeed(seed(1), 4), /fromSeedPruned/);
  await assert.rejects(lpq.XmssSecretKey.fromBytes(seed(1), 4), /fromSeedPruned/);
  await assert.rejects(lpq.XmssSecretKey.generate(4), /fromSeedPruned/);
  await assert.rejects(lpq.XmssSecretKey.fromSeedPruned(seed(1), 0, 15), /fromSeedPruned takes the seed and b/);
  await assert.rejects(lpq.XmssSecretKey.fromBytes(Buffer.alloc(31)), /leanXMSS secret key must be 32 bytes, got 31/);
  await assert.rejects(lpq.XmssSecretKey.fromSeed(Buffer.alloc(33)), { code: 'InvalidArg', message: /seed must be 32 bytes, got 33/ });

  const cache = xmssKey.cacheToBytes();
  const cachedKey = await lpq.XmssSecretKey.fromCacheBytes(seed(1), xmssKey.publicKey, cache);
  assert.deepEqual(cachedKey.publicKey, xmssKey.publicKey);
  assert.deepEqual([cachedKey.firstLeafIndex, cachedKey.lastLeafIndex], [0, 15]);
  assert.deepEqual(cachedKey.cacheToBytes(), cache);
  const cachedSignature = await cachedKey.sign(message, 3);
  assert.deepEqual(cachedSignature, await xmssKey.sign(message, 3));
  lpq.xmssVerify(xmssKey.publicKey, message, cachedSignature);
  const tamperedCache = Buffer.from(cache);
  tamperedCache[tamperedCache.length - 1] ^= 1;
  const otherPublicKey = (await lpq.XmssSecretKey.fromSeedPruned(seed(8), 4)).publicKey;
  for (const [publicKey, bytes] of [
    [xmssKey.publicKey, cache.subarray(1)],
    [xmssKey.publicKey, tamperedCache],
    [otherPublicKey, cache],
  ]) {
    await assert.rejects(lpq.XmssSecretKey.fromCacheBytes(seed(1), publicKey, bytes), /not this leanXMSS key's tree cache/);
  }

  const sphincsKey = await lpq.SphincsSecretKey.fromSeed(seed(2));
  const sphincsSignature = await sphincsKey.sign(message);
  assert.equal(sphincsKey.publicKey.length, 40);
  assert.equal(sphincsSignature.length, 6772);
  lpq.sphincsVerify(sphincsKey.publicKey, message, sphincsSignature);
  assert.throws(() => lpq.sphincsVerify(sphincsKey.publicKey, other, sphincsSignature), /leanSPHINCS/);
  assert.deepEqual(sphincsKey.toBytes(), seed(2));
  const sphincsRestored = await lpq.SphincsSecretKey.fromBytes(seed(2));
  assert.deepEqual(sphincsRestored.publicKey, sphincsKey.publicKey);
  lpq.sphincsVerify(sphincsRestored.publicKey, message, await sphincsRestored.sign(message));

  const vrfKey = await lpq.VrfKey.fromSeedPruned(seed(9), 100, 199);
  const root = vrfKey.root();
  assert.equal(root.toString('hex'), '7ceb04e3aeec914e9a1b97242e35cd77040a0585a85e44e87aaf217fe81494d340caab218024afca');
  const vrfProof = vrfKey.proof(150);
  assert.equal(vrfProof.length, 1320);
  lpq.vrfVerify(root, 150, vrfProof);
  assert.throws(() => lpq.vrfVerify(root, 151, vrfProof), /VRF proof for slot 151/);
  for (const slot of [100, 151, 199]) lpq.vrfVerify(root, slot, vrfKey.proof(slot));
  const vrfCache = vrfKey.cacheToBytes();
  const vrfLoaded = await lpq.VrfKey.fromCacheBytes(seed(9), root, vrfCache);
  assert.deepEqual(vrfLoaded.cacheToBytes(), vrfCache);
  lpq.vrfVerify(root, 150, vrfLoaded.proof(150));
  await assert.rejects(lpq.VrfKey.fromCacheBytes(seed(9), root, vrfCache.subarray(0, -1)), /not this VRF key's cache/);
  await assert.rejects(lpq.VrfKey.fromCacheBytes(seed(9), Buffer.alloc(40), vrfCache), /not this VRF key's cache/);
  await assert.rejects(lpq.VrfKey.fromCacheBytes(seed(9), Buffer.alloc(32), vrfCache), /root must be 40 bytes/);
  await assert.rejects(lpq.VrfKey.fromCacheBytes(Buffer.alloc(31), root, vrfCache), /seed must be 32 bytes/);
  await assert.rejects(lpq.VrfKey.fromSeedPruned(seed(9), 5, 4), /range from 5 to 4 is empty/);
  await assert.rejects(lpq.VrfKey.fromSeedPruned(seed(9), 0, 2 ** 32), /last must be an integer/);
  await assert.rejects(lpq.VrfKey.fromSeedPruned(Buffer.alloc(31), 0, 1), /seed must be 32 bytes/);
  await assert.rejects(lpq.VrfKey.fromSeed(seed(9), 0, 1), /fromSeedPruned\(seed, first, last\)/);
  const lastSlot = 2 ** 32 - 1;
  const lastKey = await lpq.VrfKey.fromSeedPruned(seed(9), lastSlot, lastSlot);
  lpq.vrfVerify(lastKey.root(), lastSlot, lastKey.proof(lastSlot));
  assert.throws(() => vrfKey.proof(99), /VRF slot 99/);
  assert.throws(() => vrfKey.proof(200), /VRF slot 200/);
  assert.throws(() => lpq.vrfVerify(root, 150, vrfProof.subarray(1)), /proof must be 1320 bytes/);

  await assert.rejects(lpq.setup(-1), /threads must be an integer/);
  await lpq.setup();
  lpq.setLowMemory(false);
  await assert.rejects(lpq.setup(1), /already started with 0 threads, not 1/);
  await lpq.warmMemory(1 << 20);
  await assert.rejects(lpq.warmMemory(-1), /bytes must be an integer/);
  if (process.platform !== 'win32') {
    await assert.rejects(lpq.warmMemory(Number.MAX_SAFE_INTEGER), /cannot allocate/);
  }

  const xmssClaims = [{ publicKey: xmssKey.publicKey, message }];
  const sphincsClaims = [{ publicKey: sphincsKey.publicKey, message }];
  await assert.rejects(
    lpq.aggregate({ xmss: [{ publicKey: xmssKey.publicKey, message, signature: moved }] }),
    /does not verify/,
  );
  await assert.rejects(lpq.aggregate(), /aggregation failed/);
  const leaf = await lpq.aggregate({
    xmss: [{ publicKey: xmssKey.publicKey, message, signature: xmssSignature }],
    sphincs: [{ publicKey: sphincsKey.publicKey, message, signature: sphincsSignature }],
  });
  assert.deepEqual(leaf.xmssClaims, xmssClaims);
  assert.deepEqual(leaf.sphincsClaims, sphincsClaims);
  const proof = leaf.toBytes();
  const received = await lpq.Aggregate.fromBytes(proof, { xmss: xmssClaims, sphincs: sphincsClaims });
  assert.deepEqual(received.xmssClaims, xmssClaims);
  assert.deepEqual(received.sphincsClaims, sphincsClaims);
  assert.deepEqual(received.toBytes(), proof);
  const reordered = await lpq.Aggregate.fromBytes(proof, {
    xmss: [xmssClaims[0], xmssClaims[0]],
    sphincs: sphincsClaims,
  });
  assert.deepEqual(reordered.xmssClaims, xmssClaims);
  await assert.rejects(lpq.Aggregate.fromBytes(proof, { xmss: xmssClaims }), /does not prove the given claims/);
  await assert.rejects(
    lpq.Aggregate.fromBytes(proof, { xmss: xmssClaims, sphincs: [{ publicKey: sphincsKey.publicKey, message: other }] }),
    /does not prove the given claims/,
  );
  const tamperedProof = Buffer.from(proof);
  tamperedProof[tamperedProof.length - 1] ^= 1;
  await assert.rejects(
    lpq.Aggregate.fromBytes(tamperedProof, { xmss: xmssClaims, sphincs: sphincsClaims }),
    /malformed aggregate|does not prove/,
  );
  await assert.rejects(
    lpq.Aggregate.fromBytes(proof.subarray(0, proof.length - 1), { xmss: xmssClaims, sphincs: sphincsClaims }),
    /malformed aggregate|does not prove/,
  );
  const only = await lpq.aggregate({ children: [leaf], only: { xmss: xmssClaims } });
  assert.deepEqual(only.xmssClaims, xmssClaims);
  assert.deepEqual(only.sphincsClaims, []);
  await assert.rejects(
    lpq.aggregate({ children: [leaf], only: { xmss: [{ publicKey: xmssKey.publicKey, message: other }] } }),
    /not covered by the inputs/,
  );

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.aggregate, 'function');
  assert.equal(typeof esm.xmssVerify, 'function');
  assert.equal(esm.PROTOCOL_VERSION, lpq.PROTOCOL_VERSION);
  assert.equal(typeof esm.XmssSecretKey?.fromSeedPruned, 'function');
  assert.equal(typeof esm.SphincsSecretKey?.fromSeed, 'function');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      protocolVersion: lpq.PROTOCOL_VERSION,
      nativeBinding: true,
      xmssSignatureBytes: xmssSignature.length,
      sphincsSignatureBytes: sphincsSignature.length,
      vrfRootHex: root.toString('hex'),
      aggregateProofBytes: proof.length,
      aggregateClaims: { xmss: leaf.xmssClaims.length, sphincs: leaf.sphincsClaims.length },
      cacheRoundTrip: true,
      errorChecks: true,
      setup: true,
      warmMemory: true,
      esm: true,
    },
    assets: [],
  };
}
