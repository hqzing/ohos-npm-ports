import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const upstream = 'slacc';
const portPackage = '@ohos-npm-ports/slacc';
const nativeBinary = 'slacc.openharmony-arm64.node';
const messageParts = [
  Buffer.from('{"type":"DataIntegrityProof"}'),
  Buffer.from('{"body":"Hello, world!"}'),
];
const combinedMessage = Buffer.concat(
  messageParts.map((part) => crypto.createHash('sha256').update(part).digest()),
);
const suites = [
  {
    name: 'Mldsa44',
    keyType: 'ml-dsa-44',
    options: { params: { seed: Buffer.alloc(32, 0x42) } },
    publicKeyLength: 1312,
    signatureLength: 2420,
  },
  {
    name: 'Eddsa',
    keyType: 'ed25519',
    options: { params: { seed: Buffer.alloc(32, 0x42) } },
    publicKeyLength: 32,
    signatureLength: 64,
  },
  {
    name: 'Rsa2048_8192',
    keyType: 'rsa',
    options: { modulusLength: 2048, publicExponent: 0x10001 },
    publicKeyLength: 270,
    signatureLength: 256,
  },
];

export default async function test({
  requirePackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.packageManager, undefined, 'packageManager pin must be removed');
    assert.equal(pkg.scripts?.prepublishOnly, undefined, 'prepublishOnly script must be removed');
    const bindingPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(bindingPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony binding must be ELF');
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const slacc = requirePackage(upstream);
  for (const name of ['init', 'AhoCorasick', 'Signer', 'Verifier']) {
    assert.equal(typeof slacc[name], 'function', `missing public export ${name}`);
  }
  assert.deepEqual(slacc.SignatureAlgorithmIdentifier, {
    Mldsa44: 'Mldsa44',
    Eddsa: 'Eddsa',
    Rsa2048_8192: 'Rsa2048_8192',
  });

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const bindingPath = join(packageDir, nativeBinary).replaceAll('\\', '/');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `the OpenHarmony binding was not loaded: ${sharedObjects.join(', ')}`,
    );
    assert.ok(existsSync(bindingPath));
  }

  const matcher = slacc.AhoCorasick.withPatterns(['needle', 'haystack', 'é']);
  assert.equal(matcher.isMatch('find the needle'), true);
  assert.equal(matcher.isMatch('a haystack appears'), true);
  assert.equal(matcher.isMatch('café'), true);
  assert.equal(matcher.isMatch('nothing here'), false);
  assert.equal(slacc.AhoCorasick.withPatterns([]).isMatch('anything'), false);

  slacc.init(1);
  assert.throws(() => slacc.init(1), /already initialized/);

  for (const suite of suites) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync(suite.keyType, suite.options);
    const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' });
    const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
    const spkiPem = publicKey.export({ type: 'spki', format: 'pem' });

    const signer = slacc.Signer.fromPkcs8Der(suite.name, pkcs8Der);
    const pemSigner = slacc.Signer.fromPkcs8Pem(suite.name, pkcs8Pem);
    assert.ok(Buffer.isBuffer(signer.publicKey));
    assert.equal(signer.publicKey.length, suite.publicKeyLength);
    assert.ok(signer.publicKey.equals(spkiDer.subarray(spkiDer.length - suite.publicKeyLength)));
    assert.ok(pemSigner.publicKey.equals(signer.publicKey));

    const signature = await promisify(signer.signParts.bind(signer))(messageParts);
    assert.ok(Buffer.isBuffer(signature));
    assert.equal(signature.length, suite.signatureLength);
    assert.equal(crypto.verify(null, combinedMessage, publicKey, signature), true);

    const verifier = slacc.Verifier.fromSpkiDer(suite.name, spkiDer);
    const pemVerifier = slacc.Verifier.fromSpkiPem(suite.name, spkiPem);
    assert.equal(await promisify(verifier.verifyParts.bind(verifier))(signature, messageParts), true);
    assert.equal(await promisify(pemVerifier.verifyParts.bind(pemVerifier))(signature, messageParts), true);
    assert.equal(
      await promisify(verifier.verifyParts.bind(verifier))(signature, [Buffer.from('tampered')]),
      false,
    );

    const rawPayload = Buffer.from(`raw payload for ${suite.name}`);
    const rawSignature = await promisify(signer.signRaw.bind(signer))(rawPayload);
    assert.equal(
      await promisify(verifier.verifyRaw.bind(verifier))(rawSignature, rawPayload),
      true,
    );
    assert.equal(
      await promisify(verifier.verifyRaw.bind(verifier))(
        rawSignature,
        Buffer.concat([rawPayload, Buffer.from('!')]),
      ),
      false,
    );
  }

  assert.throws(
    () => slacc.Signer.fromPkcs8Der('Eddsa', Buffer.from('invalid')),
    (error) => error.code === 'InvalidArg',
  );
  assert.throws(
    () => slacc.Signer.fromPkcs8Pem('Eddsa', 'not a pem'),
    (error) => error.code === 'InvalidArg',
  );
  assert.throws(
    () => slacc.Verifier.fromSpkiDer('Eddsa', Buffer.from('invalid')),
    (error) => error.code === 'InvalidArg',
  );
  assert.throws(
    () => slacc.Signer.fromPkcs8Der('Unsupported', Buffer.alloc(0)),
    (error) => error.code === 'InvalidArg',
  );

  const uninitializedScript = [
    'const crypto = require("node:crypto");',
    `const slacc = require(${JSON.stringify(upstream)});`,
    'const { privateKey } = crypto.generateKeyPairSync("ed25519");',
    'const signer = slacc.Signer.fromPkcs8Der("Eddsa", privateKey.export({ type: "pkcs8", format: "der" }));',
    'try {',
    '  signer.signRaw(Buffer.from("payload"), () => {});',
    '  console.log(JSON.stringify({ ok: true }));',
    '} catch (error) {',
    '  console.log(JSON.stringify({ ok: false, message: error.message, code: error.code }));',
    '}',
  ].join('\n');
  const uninitialized = run(process.execPath, ['-e', uninitializedScript], {
    cwd: projectDir,
    capture: true,
  });
  const uninitializedResult = JSON.parse(uninitialized.stdout.trim());
  assert.equal(uninitializedResult.ok, false);
  assert.match(uninitializedResult.message, /slacc is not initialized/);
  assert.equal(uninitializedResult.code, 'GenericFailure');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      ahoCorasick: true,
      suites: suites.map((suite) => suite.name),
      partsSigning: true,
      rawSigning: true,
      pemKeys: true,
      invalidKeyRejection: true,
      uninitializedGuard: true,
    },
    assets: [],
  };
}
