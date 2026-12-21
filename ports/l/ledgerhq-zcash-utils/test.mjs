import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@ledgerhq/zcash-utils';
const portPackage = '@ohos-npm-ports/ledgerhq-zcash-utils';
const slotPackage = '@ohos-npm-ports/ledgerhq-zcash-utils-openharmony-arm64';
const nativeBinary = 'index.openharmony-arm64.node';
const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

// Conformance vectors from upstream crates/zcash-crypto/tests/get_orchard_address.rs.
const ufvk0 = 'uview1zkk7f8hp2m5v09kq7h29vkgngwhhvgy2ey32cy5j0kp69g7ju2vqjvnue03u99z382rtkgvj3f8vtqdtxfxvgjytezgt39dqc0lyt2sj084jdq4md69snc3wxdcl8uah8sxw3rrt9pnxnfl3r4xnczapts7gr4l0cuell7dcjv36gkdcsl4axps827xt6fgmfl78zlhddec72tn2p0eqnpkuy7a08puhj97v0ahxuqlyzmyqtldqnc0p3696d9ww8x6mpd56mz6w32twryevru2rx34lf8dtqsp50gar';
const ufvk1 = 'uview15lcx60j8zufp6qe5xveppqjjw3ukg5n90ln8uhgdxukp60tejk626763gffftfw4a2mjkxy4s9mpjdd6ckfkecz846jdvth57djchnpq7699v09g7eu9xnyyfeqtvm5jxhvpn6dxkzqq3726xwhxmn458a8hd2agvl30r2kz9cde8d8nd3e7akdkufuzp3hyule9v0w3a6qx5p5fx8qa3wvjcj9qg9ypnr56m672rsv9y8fqn20usqzhxmrnmm2jf7gnh8kdk68dyvej9jlsm522w24jvce0lcqpn3mf';
const orchard0 = 'u1u2h4ce7e2cn3z4nzur95muq2dl4da9x8h8kdp2l80gm9nl9raj8zzpx79ycjnfvar4v5exea5pqr5y9qsnlp0cdunwf9yjjx5c4q7ar9';
const orchard1 = 'u1n4d94z4l9zs0kxhhytwyktg3rsmr9u0eagt3kn78j9m3lmnuzswuwn63az5jzfwqmvrfn0g8s3rvvg0wr0pklnkejm6d69hv8u5g6w9e';

// Deterministic BIP-39/ZIP-32 vectors for the all-abandon mnemonic, account 0.
const mainnetUfvk = 'uview1qggz6nejagvka9wtm9r7xf84kkwy4cc0cgchptr98w0cyz33cj4958q5ulkd32nz2u3s0sp9yhcw7tu2n3nlw9x6ulghyd2zgc857tnzme2zpr3vn24zhtm2rjduv9a5zxlmzz404n7l0k69gmu4tfn2g3vpcn03rhz63e3l92fn8gra37tyly7utvgveswl20vz23pu84rc2nyqess38wvlgr2xzyhgj232ne5qutpe6ql6ghzetdy7pfzcmdzd5gd5dnwk25fwv7nnzmnty7u5ax3nzzgr6pdc905ckpd0s9v2cvn7e03qm7r46e5ngax536ywz7zxjptymm90px0rhvmqtwvttuy6d7degly023lqvskclk6mezyt69dwu6c4tfzrjgq4uuh5xa9m5dclgatykgtrrw268qe5pldfkx73f2kd5yyy2tjpjql92pa6tsk2nh2h88q23nee9z379het4akl6haqmuwf9d0nl0susg4tnxyk';
const mainnetXpub = 'xpub6CLX6bXDznyoBCRaHYmzfApq4dLc34UydL1gRHQTG55pNwbKSC2GvXjTQ4VS3n6P24fRd14uKz7P92xJQ3MWdRzUxGkqiftZf3riboiJLJs';
const testnetUfvk = 'uviewtest1qrszyn6racamvpj9gxwpjvncxa0ygs9gx9cn3urafy8vzrtak7caw4ps8skfmfu2yk0y5mua5ys2fdndfq0wsv79xcw3u4j3w84v325e7cq2fmtxngxn9lg2rxxtsx7aj3vpmywxqrthlhmmfs8x38trge5u3exluydsypfysem62pmtnr2f9zte23sdgl28duv3uyx50g00f39dryhvqh8f68kzcxwrv4nupr0g63fsvneyqn4nmfkg27jx6cqgfkx550hg6qyxqecful5a6zzxs6f228lcpyxv7ugslsthzurvla95zy4eskh73yz4pucyyrflttzkczh7eac8smw5f2ee6gdm59psx243wamxlt2rs3ggut6xnpavssejdt595st5tz0w4t5zxnha223wuj3pqh8vdrw83aw3cslwq5umkpxsgc7tmkge0wh0fwrlrxlc9pt942jg7vxtf56yftn4yk9aj2jmc3muapw38c073g0gd46v';
const testnetXpub = 'tpubDCi9cqLui4wFSzcRjjm5s6ACPkSG2Sz3AxbymqTbbyqi8EG2WQsN4yQHe6aDaH3coyCLEaams5wRqDSunuCkWsSn1sW9QCYoF1T8MpEk1fa';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('index.js') && pkg.files.includes('index.d.ts'));

  const api = requirePackage(upstream);
  for (const name of [
    'TransactionStream',
    'startSync',
    'getChainTip',
    'findBlockHeight',
    'buildTransaction',
    'buildIronwoodTransaction',
    'finalizeTransaction',
    'broadcastTransaction',
    'transactionDetails',
    'parsePczt',
    'orchardAddressFromUfvk',
    'testDeriveKeys',
    'testSignPczt',
  ]) {
    assert.ok(name in api, `missing export ${name}`);
  }
  assert.equal(typeof api.TransactionStream, 'function');
  for (const name of [
    'startSync',
    'getChainTip',
    'findBlockHeight',
    'buildTransaction',
    'buildIronwoodTransaction',
    'finalizeTransaction',
    'broadcastTransaction',
    'transactionDetails',
    'parsePczt',
    'orchardAddressFromUfvk',
    'testDeriveKeys',
    'testSignPczt',
  ]) {
    assert.equal(typeof api[name], 'function', `${name} must be a function`);
  }

  assert.equal(api.orchardAddressFromUfvk(ufvk0), orchard0);
  assert.equal(api.orchardAddressFromUfvk(ufvk1), orchard1);
  assert.equal(api.orchardAddressFromUfvk(ufvk0), api.orchardAddressFromUfvk(ufvk0));
  assert.notEqual(api.orchardAddressFromUfvk(ufvk0), api.orchardAddressFromUfvk(ufvk1));
  assert.throws(() => api.orchardAddressFromUfvk(''), /invalid UFVK/);
  assert.throws(() => api.orchardAddressFromUfvk('notavalidufvk'), /invalid UFVK/);
  assert.throws(() => api.orchardAddressFromUfvk(ufvk0.slice(0, 40)), /invalid UFVK/);

  const mainnet = api.testDeriveKeys(mnemonic, 0, 'mainnet');
  assert.equal(mainnet.ufvk, mainnetUfvk);
  assert.equal(mainnet.xpub, mainnetXpub);
  assert.deepEqual(api.testDeriveKeys(mnemonic, 0, 'mainnet'), mainnet);
  assert.equal(api.orchardAddressFromUfvk(mainnet.ufvk), 'u1y2z9wqt9du4stq2keex78l4vvlkfh3c0n7le0pz80lc4ttcuz5h9qyts73awns77lkgw8zy67qwf0s86rauwg6e9wz7te7yf6vxjtk5g');

  const testnet = api.testDeriveKeys(mnemonic, 0, 'testnet');
  assert.equal(testnet.ufvk, testnetUfvk);
  assert.equal(testnet.xpub, testnetXpub);
  assert.equal(api.orchardAddressFromUfvk(testnet.ufvk), 'utest16gxxqp2n35ze6p2qzlxx2sd0e9s6favez0spnxe6f8useeew37hkm5zrk90373268u70e3l6en9dav8ytzp2q5lnj4gvjcprkg63xcxc');
  assert.notEqual(api.testDeriveKeys(mnemonic, 1, 'mainnet').ufvk, mainnet.ufvk);
  assert.throws(() => api.testDeriveKeys('not a valid mnemonic phrase', 0, 'mainnet'), /invalid mnemonic/);
  assert.throws(() => api.testDeriveKeys(mnemonic, 0, 'regtest'), /unknown network/);

  assert.throws(() => api.parsePczt('00'), /PCZT parse failed: TooShort/);
  await assert.rejects(api.testSignPczt(mnemonic, 0, 'mainnet', '00'), /PCZT parse failed: TooShort/);

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies?.[slotPackage], `${version}-${revision}`);
    assert.ok(!existsSync(join(packageDir, nativeBinary)), 'the main package must not embed the OpenHarmony addon');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name === slotPackage) continue;
      assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `${name} must keep the bare upstream version`);
    }
    if (process.platform === 'openharmony') {
      const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
      const slotDir = dirname(slotManifestPath);
      const slotPkg = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotPkg.name, slotPackage);
      assert.equal(slotPkg.version, `${version}-${revision}`);
      assert.deepEqual(slotPkg.os, ['openharmony']);
      assert.deepEqual(slotPkg.cpu, ['arm64']);
      assert.equal(slotPkg.main, nativeBinary);
      const addonPath = join(slotDir, nativeBinary);
      const stat = lstatSync(addonPath);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
      assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
      const header = readFileSync(addonPath).subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(header[4], 2, 'OpenHarmony addon must be a 64-bit ELF');
      assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
      const slotAddon = createRequire(slotManifestPath)(slotDir);
      assert.equal(typeof slotAddon.testDeriveKeys, 'function');
      assert.equal(typeof slotAddon.TransactionStream, 'function');
      const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
        'the loader did not select the OpenHarmony slot addon',
      );
    }
  }

  return {
    result: {
      orchardAddress: true,
      keyDerivation: true,
      pcztErrors: true,
      asyncSigning: true,
      slotLoading: process.platform === 'openharmony',
    },
    assets: [],
  };
}
