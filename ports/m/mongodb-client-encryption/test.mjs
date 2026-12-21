// @test-platforms: openharmony
// @test-platform-reason: This port ships only the source-built OpenHarmony arm64 libmongocrypt-backed N-API addon; desktop override consumers have no bundled native binary, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = 'mongodb-client-encryption';
const portPackage = '@ohos-npm-ports/mongodb-client-encryption';
const keyIdBase64 = 'YWFhYWFhYWFhYWFhYWFhYQ==';
const keyMaterialBase64 =
  'ACR7Hm33dDOAAD7l2ubZhSpSUWK8BkALUY+qW3UgBAEcTV8sBwZnaAWnzDsmrX55dgmYHWfynDlJogC/e33u6pbhyXvFTs5ow9OLCuCWBJ39T/Ivm3kMaZJybkejY0V+uc4UEdHvVVz/SbitVnzs2WXdMGmo1/HmDRrxGYZjewFslquv8wtUHF5pyB+QDlQBd/al9M444/8bJZFbMSmtIg==';
const localKey = new Uint8Array([
  0x9d, 0x94, 0x4b, 0x0d, 0x93, 0xd0, 0xc5, 0x44, 0xa5, 0x72, 0xfd, 0x32, 0x1b, 0x94, 0x30, 0x90,
  0x23, 0x35, 0x73, 0x7c, 0xf0, 0xf6, 0xc2, 0xf4, 0xda, 0x23, 0x56, 0xe7, 0x8f, 0x04, 0xcc, 0xfa,
  0xde, 0x75, 0xb4, 0x51, 0x87, 0xf3, 0x8b, 0x97, 0xd7, 0x4b, 0x44, 0x3b, 0xac, 0x39, 0xa2, 0xc6,
  0x4d, 0x91, 0x00, 0x3e, 0xd1, 0xfa, 0x4a, 0x30, 0xc1, 0xd2, 0xc6, 0x5e, 0xfb, 0xac, 0x41, 0xf2,
  0x48, 0x13, 0x3c, 0x9b, 0x50, 0xfc, 0xa7, 0x24, 0x7a, 0x2e, 0x02, 0x63, 0xa3, 0xc6, 0x16, 0x25,
  0x51, 0x50, 0x78, 0x3e, 0x0f, 0xd8, 0x6e, 0x84, 0xa6, 0xec, 0x8d, 0x2d, 0x24, 0x47, 0xe5, 0xaf,
]);

const NEED_MONGO_KEYS = 3;
const READY = 5;
const DONE = 6;

class WrappedError extends Error {}

function binary(subtype, data) {
  return { __binary: true, subtype, data };
}

function date(milliseconds) {
  return { __date: BigInt(milliseconds) };
}

function encodeElement(key, value) {
  const keyBytes = Buffer.concat([Buffer.from(key, 'utf8'), Buffer.from([0])]);
  if (typeof value === 'string') {
    const data = Buffer.from(value, 'utf8');
    const length = Buffer.alloc(4);
    length.writeInt32LE(data.length + 1);
    return Buffer.concat([Buffer.from([0x02]), keyBytes, length, data, Buffer.from([0])]);
  }
  if (typeof value === 'number') {
    const data = Buffer.alloc(4);
    data.writeInt32LE(value);
    return Buffer.concat([Buffer.from([0x10]), keyBytes, data]);
  }
  if (value && value.__binary) {
    const data = Buffer.from(value.data);
    const length = Buffer.alloc(4);
    length.writeInt32LE(data.length);
    return Buffer.concat([Buffer.from([0x05]), keyBytes, length, Buffer.from([value.subtype]), data]);
  }
  if (value && value.__date !== undefined) {
    const data = Buffer.alloc(8);
    data.writeBigInt64LE(BigInt(value.__date));
    return Buffer.concat([Buffer.from([0x09]), keyBytes, data]);
  }
  if (value && typeof value === 'object') {
    return Buffer.concat([Buffer.from([0x03]), keyBytes, serializeBson(value)]);
  }
  throw new Error(`Unsupported BSON test value: ${String(value)}`);
}

function serializeBson(document) {
  const body = Buffer.concat(Object.entries(document).map(([key, value]) => encodeElement(key, value)));
  const length = Buffer.alloc(4);
  length.writeInt32LE(body.length + 5);
  return Buffer.concat([length, body, Buffer.from([0])]);
}

function deserializeBson(buffer) {
  assert.equal(buffer.readInt32LE(0), buffer.length, 'invalid BSON document length');
  let offset = 4;
  const document = {};
  while (buffer[offset] !== 0) {
    const type = buffer[offset];
    offset += 1;
    let end = offset;
    while (buffer[end] !== 0) end += 1;
    const key = buffer.toString('utf8', offset, end);
    offset = end + 1;
    if (type === 0x02) {
      const length = buffer.readInt32LE(offset);
      offset += 4;
      document[key] = buffer.toString('utf8', offset, offset + length - 1);
      offset += length;
    } else if (type === 0x10) {
      document[key] = buffer.readInt32LE(offset);
      offset += 4;
    } else if (type === 0x05) {
      const length = buffer.readInt32LE(offset);
      offset += 4;
      const subtype = buffer[offset];
      offset += 1;
      document[key] = binary(subtype, buffer.subarray(offset, offset + length));
      offset += length;
    } else if (type === 0x09) {
      document[key] = { __date: buffer.readBigInt64LE(offset) };
      offset += 8;
    } else if (type === 0x03) {
      const length = buffer.readInt32LE(offset);
      document[key] = deserializeBson(buffer.subarray(offset, offset + length));
      offset += length;
    } else {
      throw new Error(`Unsupported BSON test type: ${type}`);
    }
  }
  return document;
}

function completeContext(context, keyDocumentBson) {
  if (context.state === NEED_MONGO_KEYS) {
    context.addMongoOperationResponse(keyDocumentBson);
    context.finishMongoOperation();
  }
  assert.equal(
    context.state,
    READY,
    `unexpected context state ${context.state}: ${JSON.stringify(context.status)}`
  );
  const result = context.finalize();
  assert.equal(
    context.state,
    DONE,
    `context did not finish: ${JSON.stringify(context.status)}`
  );
  return result;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

export default function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/index.js');
  assert.equal(pkg.types, 'lib/index.d.ts');

  const prebuildRelative = join('prebuilds', `${process.platform}-${process.arch}`, 'mongocrypt.node');
  const prebuildPath = join(packageRoot, prebuildRelative);
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts, undefined, 'install scripts must be removed');
    assert.equal(pkg.binary, undefined, 'prebuild-install metadata must be removed');
    assert.equal(pkg.dependencies, undefined, 'build dependencies must not be published');
    assert.deepEqual(pkg.files, ['LICENSE', 'README.md', 'HISTORY.md', 'lib', 'prebuilds']);
    assert.equal(existsSync(join(packageRoot, 'addon')), false);
    assert.equal(existsSync(join(packageRoot, 'src')), false);
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false);
    assert.equal(existsSync(join(packageRoot, 'build')), false);
    assert.equal(existsSync(join(packageRoot, 'deps')), false);
    assert.ok(existsSync(prebuildPath), `missing packaged addon: ${prebuildPath}`);
    assertAarch64Elf(prebuildPath);
  }

  const api = requirePackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), ['MongoCrypt', 'MongoCryptContext', 'cryptoCallbacks']);
  assert.equal(typeof api.MongoCrypt, 'function');
  assert.equal(typeof api.MongoCryptContext, 'function');
  assert.equal(typeof api.cryptoCallbacks, 'object');
  assert.equal(api.MongoCrypt.libmongocryptVersion, pkg['mongodb:libmongocrypt']);
  assert.equal(api.MongoCrypt.libmongocryptVersion, '1.20.5');
  if (mode === 'overrides') {
    assert.ok(statSync(prebuildPath).isFile());
    const packageRequire = createRequire(join(projectDir, 'package.json'));
    assert.ok(
      Object.keys(packageRequire.cache).some((file) => resolve(file) === resolve(prebuildPath)),
      `loader did not select packaged OpenHarmony addon: ${prebuildPath}`
    );
  }

  const keyId = Buffer.from(keyIdBase64, 'base64');
  const keyMaterial = Buffer.from(keyMaterialBase64, 'base64');
  assert.equal(keyId.length, 16);
  const keyDocumentBson = serializeBson({
    _id: binary(4, keyId),
    keyMaterial: binary(0, keyMaterial),
    creationDate: date(Date.parse('2023-08-21T14:28:20.875Z')),
    updateDate: date(Date.parse('2023-08-21T14:28:20.875Z')),
    status: 0,
    masterKey: { provider: 'local' },
  });
  const kmsProviders = serializeBson({ local: { key: binary(0, Buffer.from(localKey)) } });
  const errorWrapper = (error) => new WrappedError(error.message, { cause: error });
  const mongoCrypt = new api.MongoCrypt({
    kmsProviders,
    cryptoCallbacks: api.cryptoCallbacks,
    errorWrapper,
  });
  const opensslMajor = Number(process.versions.openssl.split('.')[0]);
  const expectedHooksProvider = opensslMajor === 3 ? 'native_openssl' : 'js';
  assert.equal(mongoCrypt.cryptoHooksProvider, expectedHooksProvider);
  assert.deepEqual(mongoCrypt.status, { type: 0, code: 0 });

  const plaintext = 'OpenHarmony client-side encryption payload';
  function encryptValue(algorithm, value) {
    const context = mongoCrypt.makeExplicitEncryptionContext(serializeBson({ v: value }), {
      keyId,
      algorithm,
      expressionMode: false,
    });
    const encrypted = deserializeBson(completeContext(context, keyDocumentBson)).v;
    assert.equal(encrypted.__binary, true);
    assert.equal(encrypted.subtype, 6);
    return encrypted;
  }
  function decryptValue(ciphertext) {
    const context = mongoCrypt.makeExplicitDecryptionContext(serializeBson({ v: ciphertext }));
    return deserializeBson(completeContext(context, keyDocumentBson)).v;
  }

  const deterministicAlgorithm = 'AEAD_AES_256_CBC_HMAC_SHA_512-Deterministic';
  const deterministicFirst = encryptValue(deterministicAlgorithm, plaintext);
  const deterministicSecond = encryptValue(deterministicAlgorithm, plaintext);
  assert.ok(deterministicFirst.data.length > keyId.length);
  assert.deepEqual(deterministicFirst.data, deterministicSecond.data);
  assert.equal(decryptValue(deterministicFirst), plaintext);

  const randomAlgorithm = 'AEAD_AES_256_CBC_HMAC_SHA_512-Random';
  const randomFirst = encryptValue(randomAlgorithm, plaintext);
  const randomSecond = encryptValue(randomAlgorithm, plaintext);
  assert.notDeepEqual(randomFirst.data, randomSecond.data);
  assert.equal(decryptValue(randomFirst), plaintext);
  assert.equal(decryptValue(randomSecond), plaintext);

  assert.throws(
    () => mongoCrypt.makeExplicitDecryptionContext(serializeBson({ v: binary(6, Buffer.from([255])) })),
    (error) => error instanceof WrappedError && /unsupported FLE blob subtype: 255/.test(error.message)
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      libmongocryptVersion: api.MongoCrypt.libmongocryptVersion,
      cryptoHooksProvider: mongoCrypt.cryptoHooksProvider,
      prebuild: prebuildRelative.split('\\').join('/'),
      deterministicEncryption: true,
      randomizedEncryption: true,
      decryptRoundTrip: true,
      errorWrapper: true,
    },
    assets: [],
  };
}
