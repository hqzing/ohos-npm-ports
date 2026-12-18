import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'secp256k1';
const portPackage = '@ohos-npm-ports/secp256k1';
const order = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const generatorCompressed = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const generatorUncompressed = '0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8';

const hex = (value) => Buffer.from(value).toString('hex');
const scalar = (value) => Buffer.from(BigInt(value).toString(16).padStart(64, '0'), 'hex');
const signatureParts = (signature) => ({
  r: BigInt(`0x${Buffer.from(signature.subarray(0, 32)).toString('hex')}`),
  s: BigInt(`0x${Buffer.from(signature.subarray(32, 64)).toString('hex')}`),
});

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('secp256k1/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const secp256k1 = requirePackage('secp256k1');
  const bindings = requirePackage('secp256k1/bindings');
  assert.equal(secp256k1, bindings, 'native bindings must be loaded instead of elliptic.js');
  const elliptic = requirePackage('secp256k1/elliptic');

  if (process.platform === 'openharmony') {
    const packageDir = dirname(manifestPath);
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'secp256k1.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 native prebuild');
    const addon = requirePackage('secp256k1/prebuilds/openharmony-arm64/secp256k1.node');
    assert.equal(typeof addon.Secp256k1, 'function');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/prebuilds/openharmony-arm64/secp256k1.node')),
      `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  secp256k1.contextRandomize(null);
  secp256k1.contextRandomize(Uint8Array.from({ length: 32 }, (_, index) => index + 1));
  assert.throws(
    () => secp256k1.contextRandomize(new Uint8Array(31)),
    /Expected seed to be an Uint8Array with length 32/,
  );

  const key1 = scalar(1);
  const key2 = scalar(2);
  const key3 = scalar(3);
  assert.equal(secp256k1.privateKeyVerify(key1), true);
  assert.equal(secp256k1.privateKeyVerify(Buffer.alloc(32)), false);
  assert.equal(secp256k1.privateKeyVerify(scalar(order)), false);
  assert.throws(() => secp256k1.privateKeyVerify(Buffer.alloc(31)), /length 32/);

  const negatedKey = secp256k1.privateKeyNegate(Buffer.from(key1));
  assert.notEqual(hex(negatedKey), hex(key1));
  assert.equal(secp256k1.privateKeyVerify(negatedKey), true);
  assert.equal(hex(secp256k1.privateKeyNegate(negatedKey)), hex(key1));
  assert.equal(hex(secp256k1.privateKeyTweakAdd(Buffer.from(key1), scalar(2))), hex(key3));
  assert.equal(hex(secp256k1.privateKeyTweakMul(Buffer.from(key1), scalar(2))), hex(key2));
  assert.throws(
    () => secp256k1.privateKeyTweakMul(Buffer.from(key1), Buffer.alloc(32)),
    /tweak was out of range/,
  );

  const public1 = secp256k1.publicKeyCreate(key1);
  const public1Uncompressed = secp256k1.publicKeyCreate(key1, false);
  assert.equal(hex(public1), generatorCompressed);
  assert.equal(hex(public1Uncompressed), generatorUncompressed);
  assert.equal(secp256k1.publicKeyVerify(public1), true);
  assert.equal(secp256k1.publicKeyVerify(public1Uncompressed), true);
  assert.equal(secp256k1.publicKeyVerify(Buffer.alloc(33)), false);
  assert.equal(hex(secp256k1.publicKeyConvert(public1Uncompressed, true)), generatorCompressed);
  assert.equal(hex(secp256k1.publicKeyConvert(public1, false)), generatorUncompressed);

  const negatedPublic = secp256k1.publicKeyNegate(public1);
  assert.equal(hex(negatedPublic), `03${generatorCompressed.slice(2)}`);
  assert.equal(hex(secp256k1.publicKeyNegate(negatedPublic)), generatorCompressed);
  const public2 = secp256k1.publicKeyCreate(key2);
  const public3 = secp256k1.publicKeyCreate(key3);
  assert.equal(hex(secp256k1.publicKeyCombine([public1, public1])), hex(public2));
  assert.equal(hex(secp256k1.publicKeyTweakAdd(public1, scalar(1))), hex(public2));
  assert.equal(hex(secp256k1.publicKeyTweakMul(public1, scalar(2))), hex(public2));
  assert.equal(hex(secp256k1.publicKeyTweakAdd(public1, scalar(2))), hex(public3));
  assert.throws(
    () => secp256k1.publicKeyCombine([public1, negatedPublic]),
    /sum of the public keys is not valid/,
  );
  const outputBuffer = Buffer.alloc(33);
  assert.equal(secp256k1.publicKeyCreate(Uint8Array.from(key1), true, outputBuffer), outputBuffer);
  assert.equal(hex(outputBuffer), generatorCompressed);

  const message = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
  const signed = secp256k1.ecdsaSign(message, key1);
  assert.equal(signed.signature.length, 64);
  assert.ok(signed.recid >= 0 && signed.recid <= 3);
  assert.equal(secp256k1.ecdsaVerify(signed.signature, message, public1), true);
  assert.equal(secp256k1.ecdsaVerify(signed.signature, message, public1Uncompressed), true);
  assert.equal(secp256k1.ecdsaVerify(signed.signature, Buffer.alloc(32, 0xff), public1), false);
  assert.equal(hex(secp256k1.ecdsaRecover(signed.signature, signed.recid, message)), generatorCompressed);
  assert.equal(
    hex(secp256k1.ecdsaRecover(signed.signature, signed.recid, message, false)),
    generatorUncompressed,
  );

  const { r, s } = signatureParts(signed.signature);
  assert.ok(r > 0n && r < order && s > 0n && s < order);
  const highSignature = Buffer.concat([scalar(r), scalar(order - s)]);
  assert.equal(secp256k1.ecdsaVerify(highSignature, message, public1), false);
  assert.equal(hex(secp256k1.signatureNormalize(highSignature)), hex(signed.signature));

  const der = secp256k1.signatureExport(signed.signature);
  assert.equal(der[0], 0x30);
  assert.ok(der.length >= 8 && der.length <= 72);
  assert.equal(hex(secp256k1.signatureImport(der)), hex(signed.signature));
  assert.throws(() => secp256k1.signatureImport(Uint8Array.of(0x30, 0x00)), /Signature could not be parsed/);

  assert.equal(hex(elliptic.publicKeyCreate(key1)), generatorCompressed);
  const ellipticSigned = elliptic.ecdsaSign(message, key1);
  assert.equal(secp256k1.ecdsaVerify(ellipticSigned.signature, message, public1), true);
  assert.equal(elliptic.ecdsaVerify(signed.signature, message, public1), true);
  assert.throws(
    () => secp256k1.ecdsaSign(message, Buffer.alloc(32)),
    /private key was invalid/,
  );

  const keyInput = Uint8Array.from(key1);
  const customData = Buffer.from('nonce-data');
  let nonceCalls = 0;
  const customSigned = secp256k1.ecdsaSign(
    message,
    keyInput,
    {
      data: customData,
      noncefn(msg, seckey, algo, data) {
        nonceCalls += 1;
        assert.equal(msg, message);
        assert.equal(seckey, keyInput);
        assert.equal(algo, null);
        assert.equal(data, customData);
        return Buffer.from(scalar(7));
      },
    },
    (length) => Buffer.alloc(length),
  );
  assert.equal(nonceCalls >= 1, true);
  assert.equal(secp256k1.ecdsaVerify(customSigned.signature, message, public1), true);
  assert.notEqual(hex(customSigned.signature), hex(signed.signature));

  const ecdhDefault1 = secp256k1.ecdh(public2, key1);
  const ecdhDefault2 = secp256k1.ecdh(public1, key2);
  assert.equal(ecdhDefault1.length, 32);
  assert.equal(hex(ecdhDefault1), hex(ecdhDefault2));

  const hashfn = (x, y) => {
    const point = new Uint8Array(33);
    point[0] = (y[31] & 1) === 0 ? 0x02 : 0x03;
    point.set(x, 1);
    return point;
  };
  const shared1 = secp256k1.ecdh(public2, key1, { hashfn }, Buffer.alloc(33));
  const shared2 = secp256k1.ecdh(public1, key2, { hashfn }, Buffer.alloc(33));
  assert.equal(hex(shared1), hex(shared2));
  assert.equal(secp256k1.publicKeyVerify(shared1), true);
  assert.notEqual(hex(shared1), hex(ecdhDefault1));

  const xbuf = new Uint8Array(32);
  const ybuf = new Uint8Array(32);
  const ecdhData = Buffer.from([1, 2, 3, 4]);
  const customEcdh = new Uint8Array(2);
  let hashCalls = 0;
  secp256k1.ecdh(
    public2,
    key1,
    {
      data: ecdhData,
      xbuf,
      ybuf,
      hashfn(x, y, data) {
        hashCalls += 1;
        assert.deepEqual(Uint8Array.from(x), Uint8Array.from(xbuf));
        assert.deepEqual(Uint8Array.from(y), Uint8Array.from(ybuf));
        assert.equal(data, ecdhData);
        return Uint8Array.of((x[31] ^ y[31]) & 1, (x[0] ^ y[0]) & 1);
      },
    },
    customEcdh,
  );
  assert.equal(hashCalls, 1);
  assert.deepEqual(
    customEcdh,
    Uint8Array.of((xbuf[31] ^ ybuf[31]) & 1, (xbuf[0] ^ ybuf[0]) & 1),
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      privateKey: true,
      publicKey: true,
      pointOperations: true,
      ecdsaSign: true,
      ecdsaVerify: true,
      ecdsaRecover: true,
      signatureDer: true,
      signatureNormalize: true,
      ecdh: true,
      ellipticInterop: true,
      nonceCallback: true,
    },
    assets: [],
  };
}
