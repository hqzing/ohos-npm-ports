// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream publishes prebuilt native packages only for Linux and macOS, so the upstream baseline cannot load on win32, while this port adds a source-built OpenHarmony arm64 binding.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@learncard/didkit-plugin-node';
const portPackage = '@ohos-npm-ports/learncard-didkit-plugin-node';
const bindingRel = 'index.openharmony-arm64.node';

function assertArm64Elf(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(bindingRel), 'published files must include the OpenHarmony binding');
    const bindingPath = join(packageRoot, bindingRel);
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertArm64Elf(bindingPath);
  }

  const cjs = requirePackage(upstream);
  assert.equal(typeof cjs.getDidKitPlugin, 'function', 'missing CommonJS getDidKitPlugin export');
  const esm = await importPackage(upstream);
  const esmExport = esm.getDidKitPlugin ?? esm.default?.getDidKitPlugin;
  assert.equal(typeof esmExport, 'function', 'missing ESM getDidKitPlugin export');

  const plugin = await cjs.getDidKitPlugin();
  assert.equal(plugin.name, 'DIDKit');
  assert.equal(plugin.displayName, 'DIDKit (Native)');
  assert.equal(typeof plugin.context.resolveStaticDocument, 'function');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  if (mode === 'overrides') {
    const loaded = Object.keys(projectRequire.cache).map((file) => file.replaceAll('\\', '/'));
    if (process.platform === 'openharmony') {
      assert.ok(
        loaded.some((file) => file.endsWith(`/${bindingRel}`)),
        `OpenHarmony binding was not loaded: ${loaded.filter((file) => file.endsWith('.node')).join(', ')}`,
      );
    } else {
      assert.ok(
        !loaded.some((file) => file.endsWith(`/${bindingRel}`)),
        'desktop override must keep using the upstream platform binding',
      );
    }
  }

  const methods = plugin.methods;
  for (const name of [
    'generateEd25519KeyFromBytes',
    'generateSecp256k1KeyFromBytes',
    'keyToDid',
    'keyToVerificationMethod',
    'didToVerificationMethod',
    'issueCredential',
    'verifyCredential',
    'issuePresentation',
    'verifyPresentation',
    'contextLoader',
    'resolveDid',
    'didResolver',
    'createJwe',
    'decryptJwe',
    'createDagJwe',
    'decryptDagJwe',
    'clearDidWebCache',
  ]) {
    assert.equal(typeof methods[name], 'function', `missing plugin method ${name}`);
  }

  const keypair = methods.generateEd25519KeyFromBytes(null, Buffer.alloc(32, 1));
  assert.equal(keypair.kty, 'OKP');
  assert.equal(keypair.crv, 'Ed25519');
  assert.equal(keypair.d, 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE');
  const did = methods.keyToDid(null, 'key', keypair);
  assert.equal(did, 'did:key:z6Mkon3Necd6NkkyfoGoHxid2znGc59LU3K7mubaRcFbLfLX');
  const vm = await methods.keyToVerificationMethod(null, 'key', keypair);
  assert.equal(vm, `${did}#z6Mkon3Necd6NkkyfoGoHxid2znGc59LU3K7mubaRcFbLfLX`);
  assert.equal(await methods.didToVerificationMethod(null, did), vm);

  const secpKey = methods.generateSecp256k1KeyFromBytes(null, Buffer.alloc(32, 2));
  assert.equal(secpKey.kty, 'EC');
  assert.equal(secpKey.crv, 'secp256k1');
  const secpDid = methods.keyToDid(null, 'key', secpKey);
  assert.ok(secpDid.startsWith('did:key:z'), 'secp256k1 did:key must be generated');

  const context = await plugin.context.resolveStaticDocument(null, 'https://www.w3.org/2018/credentials/v1');
  assert.ok(context && context['@context'], 'embedded credentials v1 context must load');
  assert.equal(await methods.contextLoader(null, 'https://example.invalid/unknown-context'), undefined);

  const learnCard = {
    context: {
      resolveDocument: async (uri) => plugin.context.resolveStaticDocument(learnCard, uri),
    },
    debug() {},
  };
  const proofOptions = {
    type: 'DataIntegrityProof',
    cryptosuite: 'eddsa-rdfc-2022',
    verificationMethod: vm,
    proofPurpose: 'assertionMethod',
  };
  const credential = {
    '@context': ['https://www.w3.org/2018/credentials/v1'],
    type: ['VerifiableCredential'],
    issuer: did,
    issuanceDate: '2020-03-16T22:37:26.544Z',
    credentialSubject: { id: did },
  };
  const issued = await methods.issueCredential(learnCard, credential, proofOptions, keypair);
  assert.equal(issued.proof.type, 'DataIntegrityProof');
  assert.equal(issued.proof.cryptosuite, 'eddsa-rdfc-2022');
  const verification = await methods.verifyCredential(learnCard, issued, {});
  assert.deepEqual(verification.errors, []);
  assert.ok(verification.checks.includes('proof'), 'credential proof must verify');

  const presentation = {
    '@context': ['https://www.w3.org/2018/credentials/v1'],
    type: ['VerifiablePresentation'],
    holder: did,
    verifiableCredential: [issued],
  };
  const issuedPresentation = await methods.issuePresentation(
    learnCard,
    presentation,
    { ...proofOptions, proofPurpose: 'authentication' },
    keypair,
  );
  assert.equal(issuedPresentation.proof.type, 'DataIntegrityProof');
  const presentationVerification = await methods.verifyPresentation(learnCard, issuedPresentation, {});
  assert.deepEqual(presentationVerification.errors, []);
  assert.ok(presentationVerification.checks.includes('proof'), 'presentation proof must verify');

  const resolved = await methods.resolveDid(null, did, {});
  assert.equal(resolved.id, did);
  const resolutionResult = await methods.didResolver(null, did, {});
  assert.equal(resolutionResult.didDocument.id, did);
  assert.ok(Array.isArray(resolutionResult.didDocument.verificationMethod));

  const jwe = await methods.createJwe(null, 'openharmony jwe', [did]);
  assert.equal(await methods.decryptJwe(null, jwe, [keypair]), 'openharmony jwe');
  const payload = { message: 'dag-jwe', values: [1, 2, { ok: true }] };
  const dagJwe = await methods.createDagJwe(null, payload, [did]);
  assert.deepEqual(await methods.decryptDagJwe(null, dagJwe, [keypair]), payload);
  await methods.clearDidWebCache();

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      cjsAndEsmExports: true,
      did,
      verificationMethod: vm,
      contextLoaded: true,
      secp256k1Key: true,
      credentialVerified: true,
      presentationVerified: true,
      didResolved: true,
      jweRoundTrip: true,
      dagJweRoundTrip: true,
    },
    assets: [],
  };
}
