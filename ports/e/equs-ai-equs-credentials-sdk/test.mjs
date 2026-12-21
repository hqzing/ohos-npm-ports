// @test-platforms: darwin,openharmony
// @test-platform-reason: Upstream declares os darwin/linux and publishes native bindings only for darwin-arm64, darwin-x64, and linux-x64, so win32 and linux-arm64 cannot run the upstream baseline.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signBytes, verify as verifyBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = '@equs-ai/equs-credentials-sdk';
const portPackage = '@ohos-npm-ports/equs-ai-equs-credentials-sdk';
const nativeBinary = 'equs-credentials-sdk.openharmony-arm64.node';
const KEY_TYPES = { Ed25519: 0, P256: 1, K256: 2 };
const ALGS = { ES256: 0, ES256K: 1, EdDSA: 2 };

function createJsKms() {
  const entries = new Map();
  let sequence = 0;
  function createEntry(keyType) {
    let publicKey;
    let privateKey;
    let alg;
    let algName;
    if (keyType === KEY_TYPES.Ed25519) {
      ({ publicKey, privateKey } = generateKeyPairSync('ed25519'));
      alg = ALGS.EdDSA;
      algName = 'EdDSA';
    } else if (keyType === KEY_TYPES.P256) {
      ({ publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }));
      alg = ALGS.ES256;
      algName = 'ES256';
    } else if (keyType === KEY_TYPES.K256) {
      ({ publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }));
      alg = ALGS.ES256K;
      algName = 'ES256K';
    } else {
      throw new Error(`unsupported key type ${keyType}`);
    }
    const jwk = { ...publicKey.export({ format: 'jwk' }), alg: algName };
    const pubKey = alg === ALGS.EdDSA
      ? [...Buffer.from(jwk.x, 'base64url')]
      : [4, ...Buffer.from(jwk.x, 'base64url'), ...Buffer.from(jwk.y, 'base64url')];
    const kid = `js-key-${++sequence}`;
    const entry = { kid, alg, privateKey, publicKey, jwk: JSON.stringify(jwk), pubKey };
    entries.set(kid, entry);
    return entry;
  }
  function handleFor(entry) {
    return {
      alg: entry.alg,
      jwk: entry.jwk,
      pubKey: entry.pubKey,
      async sign(payload) {
        const data = Buffer.from(payload);
        const signature = entry.alg === ALGS.EdDSA
          ? signBytes(null, data, entry.privateKey)
          : signBytes('sha256', data, { key: entry.privateKey, dsaEncoding: 'ieee-p1363' });
        return new Uint8Array(signature);
      },
      async verify(data, signature) {
        const payload = Buffer.from(data);
        const sig = Buffer.from(signature);
        const ok = entry.alg === ALGS.EdDSA
          ? verifyBytes(null, payload, entry.publicKey, sig)
          : verifyBytes('sha256', payload, { key: entry.publicKey, dsaEncoding: 'ieee-p1363' }, sig);
        if (!ok) throw new Error('signature verification failed');
      },
    };
  }
  return {
    async create(keyType) {
      return createEntry(keyType).kid;
    },
    async get(kid) {
      const entry = entries.get(kid);
      if (!entry) throw new Error(`unknown key ${kid}`);
      return handleFor(entry);
    },
    async getByPublicKey(publicKey) {
      const bytes = Buffer.from(publicKey);
      for (const entry of entries.values()) {
        if (Buffer.compare(Buffer.from(entry.pubKey), bytes) === 0) return handleFor(entry);
      }
      throw new Error('unknown public key');
    },
    async decrypt() {
      throw new Error('decrypt is not used');
    },
  };
}

function createJsVault() {
  const entries = new Map();
  let sequence = 0;
  const publicEntry = (entry) => ({ credential: entry.credential, kid: entry.kid, id: entry.id });
  return {
    async storeCredential(credential, metadata) {
      const id = `cred-${++sequence}`;
      entries.set(id, { credential, kid: metadata.kid, id });
      return id;
    },
    async deleteCredential(id) {
      entries.delete(id);
    },
    async getCredential(id) {
      const entry = entries.get(id);
      return entry ? publicEntry(entry) : null;
    },
    async getCredentials() {
      return [...entries.values()].map(publicEntry);
    },
    async findCredentials() {
      return [...entries.values()].map(publicEntry);
    },
  };
}

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'native binding must be ELF');
  assert.equal(header[4], 2, 'native binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'native binding must be little-endian');
  assert.equal(header.readUInt16LE(16), 3, 'native binding must be a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'native binding must target AArch64');
}

async function verifyDidsAndHttp(api) {
  const resolver = new api.UniversalDIDResolver();
  const kms = createJsKms();

  const edKid = await kms.create(KEY_TYPES.Ed25519);
  const edHandle = await kms.get(edKid);
  const edDid = new api.DIDKey().generate(edHandle);
  assert.ok(edDid.startsWith('did:key:z6Mk'), `unexpected Ed25519 DID: ${edDid}`);
  const edVm = await resolver.resolveVerificationMethod(edDid);
  assert.ok(edVm.id.startsWith(edDid));

  const kid = await kms.create(KEY_TYPES.P256);
  const keyHandle = await kms.get(kid);
  const did = new api.DIDKey().generate(keyHandle);
  assert.ok(did.startsWith('did:key:zDna'), `unexpected P-256 DID: ${did}`);
  const vm = await resolver.resolveVerificationMethod(did);
  assert.ok(vm.id.startsWith(did));
  const resolution = await resolver.resolve(did);
  assert.equal(resolution.document.id, did);
  assert.equal(typeof resolution.metadata.contentType, 'string');

  const web = new api.DIDWeb();
  assert.equal(web.generateDidFromUrl('https://example.com/users/alice'), 'did:web:example.com:users:alice');
  const vmKey = new api.VerificationMethodKey(keyHandle, [
    api.VerificationRelationshipType.Authentication,
    api.VerificationRelationshipType.Assertion,
  ]);
  const webDoc = web.generateDidDocument('did:web:example.com', [vmKey]);
  assert.equal(webDoc.id, 'did:web:example.com');
  assert.equal(webDoc.verificationMethod.length, 1);
  const peerDid = api.DIDPeer.generateDidPeer4([vmKey], []);
  assert.ok(peerDid.startsWith('did:peer:4'), `unexpected DID peer: ${peerDid}`);

  const seen = [];
  const response = await api.forHttpRequestTest(
    {
      asyncCall: async (request) => {
        seen.push(request);
        return { statusCode: 201, body: '{"ok":true}', headers: { 'content-type': 'application/json' } };
      },
    },
    { url: 'http://test.example.com/path', method: api.HttpMethod.GET, headers: { 'x-test': 'yes' }, body: undefined },
  );
  assert.equal(response.statusCode, 201);
  assert.equal(response.body, '{"ok":true}');
  assert.equal(response.headers['content-type'], 'application/json');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].url, 'http://test.example.com/path');
  assert.equal(seen[0].headers['x-test'], 'yes');

  const authorizationRequest = new api.AuthorizationRequest({
    client_id: 'https://verifier.example/client',
    nonce: 'nonce-123',
    response_uri: 'https://verifier.example/response',
    response_type: 'vp_token',
    state: 'state-1',
    dcql_query: { credentials: [] },
  });
  const rustRequest = authorizationRequest.toRustObject();
  assert.equal(rustRequest.client_id, 'https://verifier.example/client');
  assert.equal(rustRequest.nonce, 'nonce-123');
  assert.deepEqual(rustRequest.resolved_presentation_query, { dcql_query: { credentials: [] } });
  assert.equal(authorizationRequest.getAuthRequest().state, 'state-1');
  assert.throws(
    () => new api.AuthorizationRequest({ client_id: 'x' }).presentationQuery,
    /Either dcql_query or presentation_definition/,
  );

  const generatedMetadata = await api.createKeyMetadata(createJsKms());
  assert.ok(generatedMetadata.kid.startsWith('js-key-'));
  assert.ok(generatedMetadata.didUrl.startsWith('did:key:'));

  return {
    didKeyEd25519: true,
    didKeyP256: true,
    didResolution: true,
    didWeb: 'did:web:example.com:users:alice',
    didPeer: true,
    httpClient: true,
    authorizationRequest: 'dcql_query',
    keyMetadata: true,
  };
}

async function verifyCredentialFlow(api) {
  const resolver = new api.UniversalDIDResolver();
  const issuerKms = createJsKms();
  const holderKms = createJsKms();

  const issuerKid = await issuerKms.create(KEY_TYPES.P256);
  const issuerHandle = await issuerKms.get(issuerKid);
  const issuerDid = new api.DIDKey().generate(issuerHandle);
  const issuerVm = await resolver.resolveVerificationMethod(issuerDid);
  const issuerKeyMetadata = { didUrl: issuerVm.id, kid: issuerKid };

  const holderKid = await holderKms.create(KEY_TYPES.P256);
  const holderHandle = await holderKms.get(holderKid);
  const holderDid = new api.DIDKey().generate(holderHandle);
  const holderVm = await resolver.resolveVerificationMethod(holderDid);
  const holderKeyMetadata = { didUrl: holderVm.id, kid: holderKid };

  const issuerMetadata = {
    issuerId: 'https://issuer.example.org',
    credDefs: [
      {
        credDefId: 'CRED_DEF_ID',
        format: api.VCFormat.SdJwtVc,
        claims: {},
        supportedProofs: { Jwt: ['ES256'] },
        supportedSigningAlgs: [api.Alg.ES256],
        protocolData: {
          format: api.CredentialDefinitionFormat.SdJwt,
          payload: {
            vct: 'https://issuer.example/cred_schema',
            disclosures: ['$.givenName', '$.familyName'],
          },
        },
        keyMetadata: issuerKeyMetadata,
      },
    ],
  };
  const issuer = new api.VcCoreIssuer(issuerKms, issuerMetadata, resolver);
  const offer = issuer.offerCredential('CRED_DEF_ID');
  assert.equal(offer.credDefId, 'CRED_DEF_ID');
  assert.equal(offer.issuerId, 'https://issuer.example.org');

  const vault = createJsVault();
  const holder = new api.VcCoreHolder(
    holderKms,
    vault,
    { clientId: 'wallet-dev', pop: { lifetime: 300 } },
    resolver,
    api.ReqwestHttpClient.insecure(),
  );
  const request = await holder.requestCredential(offer, null, holderKeyMetadata);
  assert.equal(request.credDefId, 'CRED_DEF_ID');
  assert.equal(request.proof.format, 'jwt');
  assert.ok(request.proof.proof.length > 0);

  const claims = { givenName: 'Jane', familyName: 'Smith' };
  const credential = await issuer.issueCredential(request, claims, null, undefined);
  assert.equal(credential.format, api.VCFormat.SdJwtVc);
  assert.equal(typeof credential.payload, 'string');
  assert.ok(credential.payload.includes('~'));
  await holder.verifyCredential(credential);
  assert.equal(await holder.getCredentialStatus(credential), null);

  const parsed = await api.parseClaims(credential);
  assert.equal(parsed.givenName, claims.givenName);
  assert.equal(parsed.familyName, claims.familyName);
  assert.equal(parsed.vct, 'https://issuer.example/cred_schema');

  const credentialMetadata = {
    type: 'https://issuer.example/cred_schema',
    format: api.VCFormat.SdJwtVc,
    kid: holderKeyMetadata.kid,
    alg: api.Alg.ES256,
    fields: ['$.givenName', '$.familyName'],
  };
  const storedId = await holder.storeCredential(credential, credentialMetadata);
  assert.equal(storedId, 'cred-1');
  const stored = await vault.getCredential(storedId);
  assert.equal(stored.credential.payload, credential.payload);
  const resolvedMetadata = await api.resolveMetadata(credential, holderKeyMetadata);
  assert.equal(resolvedMetadata.type, credentialMetadata.type);
  assert.equal(resolvedMetadata.format, api.VCFormat.SdJwtVc);

  const presentationInput = {
    id: 'presentation-1',
    format: 'dc+sd-jwt',
    restrictions: [{ fields: ['$.givenName'], optional: false }],
  };
  const found = await holder.findVcsForPresentation(presentationInput);
  assert.ok(Array.isArray(found.data) && found.data.length === 1);
  const presentation = await holder.createPresentation(null, presentationInput, found.data[0]);
  assert.equal(presentation.format, api.PresentationFormat.SdJwtVp);
  assert.equal(typeof presentation.payload, 'string');
  assert.ok(presentation.payload.length > 0);

  let offerError;
  try {
    await api.OID4VCICredentialOfferResolver
      .withHttpClient(api.ReqwestHttpClient.insecure())
      .resolve(
        'closeid-credential-offer://?credential_offer={%22credential_issuer%22:%22http://localhost:9000%22,%22credential_configuration_ids%22:[%22IDENTITY_SD_JWT%22],%22grants%22:{%22urn:ietf:params:oauth:grant-type:pre-authorized_code%22:{%22pre-authorized_code%22:%22code%22,%22tx_code%22:null,%22interval%22:null,%22authorization_server%22:%22http://localhost:9000/auth%22}}}',
      );
  } catch (error) {
    offerError = JSON.parse(error.message);
  }
  assert.ok(offerError);
  assert.equal(offerError.code, api.CredentialOfferResolverError.Resolve);
  assert.equal(offerError.message, 'Offer resolution error');

  return {
    credentialFlow: true,
    credentialVerified: true,
    credentialStored: true,
    metadataResolved: true,
    presentationCreated: true,
    claims: { givenName: parsed.givenName, familyName: parsed.familyName },
    offerResolverError: offerError.code,
  };
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'baseline' ? upstream : portPackage);
  assert.equal(pkg.version, mode === 'baseline' ? version : `${version}-${revision}`);
  const root = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'OpenHarmony binding must be published');
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'));
    assert.equal('packageManager' in pkg, false, 'packageManager pin must be removed');
    const expectedOptional = [
      '@equs-ai/equs-credentials-sdk-darwin-arm64',
      '@equs-ai/equs-credentials-sdk-darwin-x64',
      '@equs-ai/equs-credentials-sdk-linux-x64-gnu',
    ];
    assert.deepEqual(Object.keys(pkg.optionalDependencies ?? {}).sort(), expectedOptional.sort());
    for (const name of expectedOptional) assert.equal(pkg.optionalDependencies[name], version);
    assert.ok(existsSync(join(root, nativeBinary)), 'packaged OpenHarmony binding is missing');
  }

  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    const loader = readFileSync(join(root, 'binary.js'), 'utf8');
    assert.match(loader, /case 'openharmony':/);
    assert.ok(loader.includes(`./${nativeBinary}`));
    assert.ok(loader.includes(portPackage));
    const nativePath = join(root, nativeBinary);
    assertAarch64Elf(nativePath);
    const stat = statSync(nativePath);
    assert.ok(stat.isFile() && stat.size > 0);
    assert.equal(stat.mode & 0o111, 0, 'native binding must not be executable');
  }

  const api = requirePackage(upstream);
  for (const name of [
    'DIDKey',
    'DIDPeer',
    'DIDWeb',
    'DIDWebVh',
    'UniversalDIDResolver',
    'VerificationMethodKey',
    'DIDCommService',
    'ReqwestHttpClient',
    'forHttpRequestTest',
    'createKeyMetadata',
    'resolveMetadata',
    'parseClaims',
    'VcCoreIssuer',
    'VcCoreHolder',
    'VcCoreVerifier',
    'OID4VCICredentialOfferResolver',
    'AuthorizationRequest',
  ]) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  assert.equal(api.HttpMethod.GET, 'GET');
  assert.equal(api.VCFormat.SdJwtVc, 3);
  assert.equal(api.Alg.ES256, 0);
  assert.equal(api.PresentationFormat.SdJwtVp, 2);

  if (process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => basename(file) === nativeBinary),
      `loader did not select ${nativeBinary}: ${loaded.join(', ')}`,
    );
  }

  const didResult = await verifyDidsAndHttp(api);
  const flowResult = await verifyCredentialFlow(api);
  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      ...didResult,
      ...flowResult,
    },
    assets: [],
  };
}
