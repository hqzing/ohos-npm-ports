import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@node-rs/jsonwebtoken';
const portPackage = '@ohos-npm-ports/node-rs-jsonwebtoken';
const nativeBinary = 'jsonwebtoken.openharmony-arm64.node';
const algorithmNames = [
  'HS256',
  'HS384',
  'HS512',
  'ES256',
  'ES384',
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'EdDSA',
];

function rsaKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    privateKey: privateKey.export({ type: 'pkcs1', format: 'pem' }),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

function ecKeyPair(namedCurve) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve });
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

function ed25519KeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const api = requirePackage(upstream);
  for (const name of ['sign', 'signSync', 'verify', 'verifySync', 'decodeHeader']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  for (const name of algorithmNames) {
    assert.equal(api.Algorithm[name], name, `unexpected Algorithm.${name}`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const secret = 'correct-horse-battery-staple';
  const claims = {
    sub: 'user-1',
    data: {
      id: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      pr: 33,
      isM: true,
      set: ['KL', 'TV', 'JI'],
      nest: { id: 'poly' },
    },
    iat: 1700000000,
    exp: 4102444800,
  };
  const header = { algorithm: api.Algorithm.HS256, contentType: 'JWT', keyId: 'test-key' };
  const syncToken = api.signSync(claims, secret, header);
  const asyncToken = await api.sign(claims, secret, header);
  assert.equal(syncToken, asyncToken, 'sync and async HMAC signing must produce the same token');

  const [encodedHeader, encodedPayload, signature] = syncToken.split('.');
  assert.ok(encodedHeader && encodedPayload && signature);
  assert.deepEqual(JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')), {
    typ: 'JWT',
    alg: 'HS256',
    cty: 'JWT',
    kid: 'test-key',
  });
  assert.deepEqual(JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')), claims);
  assert.equal(
    signature,
    crypto.createHmac('sha256', secret).update(`${encodedHeader}.${encodedPayload}`).digest('base64url'),
    'HMAC-SHA256 signature mismatch against node:crypto',
  );
  assert.deepEqual(api.decodeHeader(syncToken), {
    algorithm: 'HS256',
    contentType: 'JWT',
    keyId: 'test-key',
  });
  assert.throws(() => api.decodeHeader('not-a-jwt'));

  const validation = { algorithms: [api.Algorithm.HS256] };
  assert.deepEqual(api.verifySync(syncToken, secret, validation), claims);
  assert.deepEqual(await api.verify(syncToken, secret, validation), claims);
  assert.throws(() => api.verifySync(syncToken, 'wrong-secret', validation));
  await assert.rejects(() => api.verify(syncToken, 'wrong-secret', validation));
  assert.throws(() => api.verifySync(syncToken, secret, { algorithms: [api.Algorithm.HS384] }));

  const secretBytes = Buffer.from(secret);
  assert.equal(api.signSync(claims, secretBytes, header), syncToken);
  assert.deepEqual(api.verifySync(syncToken, secretBytes, validation), claims);

  const rsa = rsaKeyPair();
  const ec256 = ecKeyPair('P-256');
  const ec384 = ecKeyPair('P-384');
  const ed25519 = ed25519KeyPair();
  const keyPairs = {
    HS256: [secret, secret],
    HS384: [secret, secret],
    HS512: [secret, secret],
    ES256: [ec256.privateKey, ec256.publicKey],
    ES384: [ec384.privateKey, ec384.publicKey],
    RS256: [rsa.privateKey, rsa.publicKey],
    RS384: [rsa.privateKey, rsa.publicKey],
    RS512: [rsa.privateKey, rsa.publicKey],
    PS256: [rsa.privateKey, rsa.publicKey],
    PS384: [rsa.privateKey, rsa.publicKey],
    PS512: [rsa.privateKey, rsa.publicKey],
    EdDSA: [ed25519.privateKey, ed25519.publicKey],
  };
  const verifiedAlgorithms = {};
  for (const name of algorithmNames) {
    const [privateKey, publicKey] = keyPairs[name];
    const token = api.signSync(claims, privateKey, { algorithm: api.Algorithm[name] });
    assert.equal(api.decodeHeader(token).algorithm, name, `decodeHeader algorithm mismatch for ${name}`);
    const options = { algorithms: [api.Algorithm[name]] };
    assert.deepEqual(api.verifySync(token, publicKey, options), claims, `sync verify failed for ${name}`);
    assert.deepEqual(await api.verify(token, publicKey, options), claims, `async verify failed for ${name}`);
    verifiedAlgorithms[name] = true;
  }

  const expiredToken = api.signSync({ sub: 'expired-user', iat: 1600000000, exp: 1600000100 }, secret);
  assert.throws(() => api.verifySync(expiredToken, secret, { leeway: 0 }));
  await assert.rejects(() => api.verify(expiredToken, secret, { leeway: 0 }));
  assert.deepEqual(api.verifySync(expiredToken, secret, { validateExp: false }), {
    sub: 'expired-user',
    iat: 1600000000,
    exp: 1600000100,
  });

  const notBeforeToken = api.signSync({ sub: 'future-user', nbf: 4102444800, exp: 4102444900 }, secret);
  assert.equal(api.verifySync(notBeforeToken, secret).sub, 'future-user');
  assert.throws(() => api.verifySync(notBeforeToken, secret, { validateNbf: true }));
  await assert.rejects(() => api.verify(notBeforeToken, secret, { validateNbf: true }));

  const scopedClaims = {
    sub: 'user-1',
    iss: 'issuer-a',
    aud: ['audience-a', 'audience-b'],
    iat: 1700000000,
    exp: 4102444800,
  };
  const scopedToken = api.signSync(scopedClaims, secret);
  assert.deepEqual(
    api.verifySync(scopedToken, secret, {
      algorithms: [api.Algorithm.HS256],
      sub: 'user-1',
      iss: ['issuer-a'],
      aud: ['audience-b'],
    }),
    scopedClaims,
  );
  assert.throws(() => api.verifySync(scopedToken, secret, { sub: 'user-2' }));
  assert.throws(() => api.verifySync(scopedToken, secret, { iss: ['issuer-b'] }));
  assert.throws(() => api.verifySync(scopedToken, secret, { aud: ['audience-c'] }));

  const tamperedPayload = Buffer.from(JSON.stringify({ ...claims, sub: 'tampered' })).toString('base64url');
  const tamperedToken = `${encodedHeader}.${tamperedPayload}.${signature}`;
  assert.throws(() => api.verifySync(tamperedToken, secret, validation));
  assert.equal(
    api.verifySync(tamperedToken, secret, { validateSignature: false }).sub,
    'tampered',
  );

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.signSync, 'function');
  assert.equal(typeof esm.verifySync, 'function');
  assert.equal(esm.Algorithm.HS256, 'HS256');
  assert.equal(esm.decodeHeader(syncToken).algorithm, 'HS256');
  assert.deepEqual(esm.verifySync(syncToken, secret, validation), claims);

  return {
    result: {
      algorithms: verifiedAlgorithms,
      hmacSignature: true,
      validation: true,
      bufferKeys: true,
      esm: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
