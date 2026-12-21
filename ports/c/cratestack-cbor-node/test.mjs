// @test-setup: true
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@cratestack/cbor-node';
const portPackage = '@ohos-npm-ports/cratestack-cbor-node';
const nativeBinary = 'cratestack-cbor-node.openharmony-arm64.node';

const hexToBytes = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const bytesToHex = (bytes) => Buffer.from(bytes).toString('hex');

const COMPACT_ARTIFACT =
  '8301818466616d6f756e74006269640081846873686f702e707574582007070707070707070707070707070707070707070707070707070707070707070100';
const NAMED = 'a2626964616166616d6f756e7405';
const COMPACT = 'a20161610005';
const COSE_KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const COSE_CONTRACT = 'a73857a1ee92de06939047d9544afefd554ab8eb8df6c91dcd740ca875f0a56a';
const COSE_PAYLOAD =
  'a7626964500192f5a87c3e7b219d4f6a1e2c3b4d5e6570617965726d416d696e61205463686f75706f66616d6f756e741a0001e8486863757272656e6379635841466673746174757367736574746c65646a637265617465645f61741a6ab13b80646e6f74656972656e742073657074';
const COSE_SEALED =
  'd2845827a301320448be5de2f4bcdc383a0fa2061a6ab13b8007503c9a5e71d20b48f6a1c7e4029b6d5f83a05870a7626964500192f5a87c3e7b219d4f6a1e2c3b4d5e6570617965726d416d696e61205463686f75706f66616d6f756e741a0001e8486863757272656e6379635841466673746174757367736574746c65646a637265617465645f61741a6ab13b80646e6f74656972656e742073657074584068a4d23aa86784147bb8b16ee3d211e9640276f91605e3f9fccacb55030e7035683022a74d972b171c8b60a3eb7167a4a7fa72acdb2a71e36c8a46158ba27c06';
const COSE_RESPONSE =
  'd2844da201320448be5de2f4bcdc383aa05870a7626964500192f5a87c3e7b219d4f6a1e2c3b4d5e6570617965726d416d696e61205463686f75706f66616d6f756e741a0001e8486863757272656e6379635841466673746174757367736574746c65646a637265617465645f61741a6ab13b80646e6f74656972656e742073657074584077c5e17de4d8a71b0fbb8aa8fcf421b6f9efbdc442f944b989ed6798473fed8ff266d24c6b0af0243839a678cea6e0f542f0cf511b672802777bc387b8326404';
const COSE_KEYSET =
  '83a501010248be5de2f4bcdc383a0332200621582003a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8a601020248750ca40795ab23e50328200121582060fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb62258207903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299a5010102481595beaccf8469a903322006215820cd14b37f956e953194ff7fb73b3d81dcc561d61a7538094b7c3e1a643ee5f3aa';
const COSE_PINS = [
  'vl3i9LzcODrdP8mCfTRfGjfGoGAms4aW-zIpwAOzX0k',
  'dQykB5WrI-Uaddx2-hLAUvb2xXuopzIze5HwllkrbvY',
];

export function setup({ projectDir, version }) {
  // The upstream package's /cose entry imports @cratestack/ts-types at runtime
  // but only lists it as a devDependency; make it resolvable in both modes so
  // the baseline and ported packages can be compared on the same API surface.
  const manifestPath = join(projectDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dependencies = { ...(manifest.dependencies ?? {}), '@cratestack/ts-types': version };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function nested(depth) {
  const bytes = new Uint8Array(depth + 1).fill(0x81);
  bytes[depth] = 0x01;
  return bytes;
}

export default async function test({ projectDir, mode, version, revision }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.dependencies?.['@cratestack/ts-types'], version, 'COSE wrapper runtime dependency must be declared');
    assert.equal(Object.keys(pkg.scripts ?? {}).length, 0, 'build-only scripts must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 7, 'desktop optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const binaryPath = join(packageDir, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(packageDir, 'native.mjs'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const api = await import(pathToFileURL(join(packageDir, 'dist', 'index.js')).href);
  assert.equal(typeof api.createCborCodec, 'function');
  assert.equal(typeof api.createCompactKeys, 'function');
  assert.equal(api.default, api.cborCodec);
  assert.equal(api.cborCodec.contentType, 'application/cbor');
  assert.equal(api.cborCodec.encode.length, 1);
  assert.equal(api.cborCodec.decode.length, 1);

  const value = { cratestack: ['cool', 'stack'], n: 42, ok: true };
  const encoded = new Uint8Array(api.cborCodec.encode(value));
  assert.equal(bytesToHex(encoded), 'a36a6372617465737461636b8264636f6f6c65737461636b616e182a626f6bf5');
  assert.deepEqual(api.cborCodec.decode(encoded), value);
  assert.equal(bytesToHex(api.cborCodec.encode(['cool', 'stack'])), '8264636f6f6c65737461636b');
  assert.equal(bytesToHex(api.cborCodec.encode(null)), 'f6');
  assert.equal(api.cborCodec.decode(hexToBytes('f6')), null);
  assert.deepEqual(api.cborCodec.decode(hexToBytes('a26161f661628301f66178')), { a: null, b: [1, null, 'x'] });
  assert.deepEqual(api.cborCodec.encode({ a: null, b: [1, null, 'x'] }), hexToBytes('a26161f661628301f66178'));

  const bigints = [
    ['9223372036854775807', 'a168616d6f756e7445387339323233333732303336383534373735383037'],
    ['-9223372036854775808', 'a168616d6f756e744538742d39323233333732303336383534373735383038'],
    ['9007199254740993', 'a168616d6f756e7445387039303037313939323534373430393933'],
    ['0', 'a168616d6f756e7445386130'],
    ['-1', 'a168616d6f756e744538622d31'],
  ];
  for (const [decimal, expectedHex] of bigints) {
    const bytes = api.cborCodec.encode({ amountE8: decimal });
    assert.equal(bytesToHex(bytes), expectedHex);
    assert.equal(bytes[10] >> 5, 3);
    assert.deepEqual(api.cborCodec.decode(hexToBytes(expectedHex)), { amountE8: decimal });
  }

  const eightBytes = [1, 2, 3, 4, 5, 6, 7, 8];
  assert.equal(bytesToHex(api.cborCodec.encode({ p: new Uint8Array(eightBytes) })), 'a16170480102030405060708');
  assert.equal(bytesToHex(api.cborCodec.encode(Buffer.from(eightBytes))), '480102030405060708');
  assert.equal(bytesToHex(api.cborCodec.encode(new Uint8Array(eightBytes).buffer)), '480102030405060708');
  assert.equal(bytesToHex(api.cborCodec.encode(new Uint8Array(eightBytes).subarray(2, 5))), '43030405');
  assert.equal(bytesToHex(api.cborCodec.encode(new Uint8Array())), '40');
  const decodedBytes = api.cborCodec.decode(hexToBytes('480102030405060708'));
  assert.ok(decodedBytes instanceof Uint8Array);
  assert.deepEqual([...decodedBytes], eightBytes);
  assert.deepEqual(api.cborCodec.decode(api.cborCodec.encode({ p: eightBytes })), { p: eightBytes });

  assert.throws(() => api.cborCodec.decode(new Uint8Array([0x1b])), /./);
  assert.deepEqual(api.cborCodec.decode(nested(128)), Array(128).fill(0).reduce((v) => [v], 1));
  assert.throws(() => api.cborCodec.decode(nested(129)), /nesting too deep/);
  assert.throws(() => api.cborCodec.decode(nested(8000)), RangeError);
  const limited = api.createCborCodec({ maxDepth: 4 });
  assert.equal(limited.contentType, 'application/cbor');
  assert.deepEqual(limited.decode(nested(4)), [[[[1]]]]);
  assert.throws(() => limited.decode(nested(5)), /nesting too deep/);
  assert.deepEqual(limited.decode(limited.encode({ ok: true })), { ok: true });
  assert.throws(() => api.createCborCodec({ maxDepth: -1 }), RangeError);
  assert.throws(() => api.createCborCodec({ maxDepth: 1.5 }), RangeError);

  const keys = await api.createCompactKeys(hexToBytes(COMPACT_ARTIFACT));
  assert.deepEqual(keys.toCompact(hexToBytes(NAMED), 'shop.put', 'request'), hexToBytes(COMPACT));
  assert.deepEqual(keys.fromCompact(hexToBytes(COMPACT), 'shop.put', 'request'), hexToBytes(NAMED));
  assert.equal(keys.toCompactJson('{"id":"a","amount":5}', 'shop.put', 'request'), '{"1":"a","0":5}');
  assert.equal(keys.fromCompactJson('{"1":"a","0":5}', 'shop.put', 'request'), '{"id":"a","amount":5}');
  assert.deepEqual(keys.toCompact(hexToBytes(NAMED), 'shop.put', 'response'), hexToBytes(NAMED));
  assert.equal(keys.selector('shop.put'), 'BwcHBwcHBwc');
  assert.equal(keys.selector('shop.missing'), undefined);
  assert.throws(() => keys.toCompact(hexToBytes(NAMED), 'shop.missing', 'request'), /no compact key table/);
  assert.throws(() => keys.toCompact(hexToBytes(NAMED), 'shop.put', 'sideways'), /direction/);
  assert.throws(() => keys.toCompact(new Uint8Array([0x1b]), 'shop.put', 'request'));
  assert.throws(() => keys.fromCompactJson('{', 'shop.put', 'request'));
  await assert.rejects(() => api.createCompactKeys(new Uint8Array([1, 2, 3])));

  const cose = await import(pathToFileURL(join(packageDir, 'dist', 'cose.js')).href);
  assert.equal(typeof cose.createCoseClient, 'function');
  assert.equal(typeof cose.pinnedServerKeys, 'function');
  assert.equal(typeof cose.CoseFailure, 'function');
  assert.equal(typeof cose.cose.createCoseClient, 'function');
  const pinned = await cose.pinnedServerKeys(hexToBytes(COSE_KEYSET), COSE_PINS);
  assert.deepEqual(pinned.map((key) => [key.alg, key.bytes.length]), [
    ['ed25519', 32],
    ['esp256', 65],
  ]);
  const client = await cose.createCoseClient({
    signer: { type: 'ed25519-seed', seed: hexToBytes(COSE_KEY) },
    serverKeys: pinned,
    audience: 'payments',
    fixedIat: 1790000000,
    fixedCti: hexToBytes('3c9a5e71d20b48f6a1c7e4029b6d5f83'),
  });
  assert.equal(client.mode, 'sign1');
  assert.equal(client.mediaType, 'application/cose; cose-type="cose-sign1"');
  assert.equal(Buffer.from(client.kid).toString('hex'), 'be5de2f4bcdc383a');
  assert.equal(client.canonicalQuery('b=2&a=1&a=3'), 'a=1&a=3&b=2');
  assert.equal(client.contractHeader(hexToBytes(COSE_CONTRACT)), 'pzhXoe6S3gY');
  const binding = {
    method: 'POST',
    route: 'model.Payment.create',
    pathParams: [],
    contractSha: hexToBytes(COSE_CONTRACT),
  };
  assert.deepEqual(client.selectorHeaders(binding), {});
  const sealed = await client.sealRequest(hexToBytes(COSE_PAYLOAD), binding);
  assert.equal(bytesToHex(sealed), COSE_SEALED);
  const opened = await client.openResponse(hexToBytes(COSE_RESPONSE), binding, sealed, 200);
  assert.equal(bytesToHex(opened.payload), COSE_PAYLOAD);
  assert.equal(opened.payloadType, 'application/cbor');
  assert.equal(Buffer.from(opened.kid).toString('hex'), 'be5de2f4bcdc383a');
  assert.equal(opened.alg, 'ed25519');
  assert.equal(
    Buffer.from(opened.thumbprint).toString('hex'),
    'be5de2f4bcdc383add3fc9827d345f1a37c6a06026b38696fb3229c003b35f49',
  );
  await assert.rejects(
    () => client.openResponse(hexToBytes(COSE_RESPONSE), binding, sealed, 404),
    (error) => error instanceof cose.CoseFailure && error.code === 'rejected',
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      contentType: api.cborCodec.contentType,
      nullFixture: 'f6',
      binaryFixture: '480102030405060708',
      depthLimit: 128,
      compactSelector: keys.selector('shop.put'),
      coseMode: client.mode,
      coseKeyId: Buffer.from(client.kid).toString('hex'),
      coseOpenedPayload: opened.payload.length,
    },
    assets: [],
  };
}
