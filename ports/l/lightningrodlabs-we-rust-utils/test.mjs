import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const upstream = '@lightningrodlabs/we-rust-utils';
const portPackage = '@ohos-npm-ports/lightningrodlabs-we-rust-utils';
const nativeBinary = 'we-rust-utils.openharmony-arm64.node';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function mpPack(value) {
  const chunks = [];
  const push = (bytes) => chunks.push(Buffer.from(bytes));
  const pushUint = (size, tag, number) => {
    const header = Buffer.alloc(1 + size);
    header[0] = tag;
    if (size === 1) header.writeUInt8(number, 1);
    else if (size === 2) header.writeUInt16BE(number, 1);
    else header.writeUInt32BE(number, 1);
    push(header);
  };
  const write = (item) => {
    if (item === null || item === undefined) {
      push([0xc0]);
    } else if (item === true) {
      push([0xc3]);
    } else if (item === false) {
      push([0xc2]);
    } else if (typeof item === 'string') {
      const bytes = Buffer.from(item, 'utf8');
      if (bytes.length < 32) push([0xa0 | bytes.length]);
      else if (bytes.length <= 0xff) pushUint(1, 0xd9, bytes.length);
      else if (bytes.length <= 0xffff) pushUint(2, 0xda, bytes.length);
      else pushUint(4, 0xdb, bytes.length);
      push(bytes);
    } else if (Buffer.isBuffer(item)) {
      if (item.length <= 0xff) pushUint(1, 0xc4, item.length);
      else if (item.length <= 0xffff) pushUint(2, 0xc5, item.length);
      else pushUint(4, 0xc6, item.length);
      push(item);
    } else if (Array.isArray(item)) {
      if (item.length < 16) push([0x90 | item.length]);
      else if (item.length <= 0xffff) pushUint(2, 0xdc, item.length);
      else pushUint(4, 0xdd, item.length);
      for (const entry of item) write(entry);
    } else if (item instanceof Map) {
      if (item.size < 16) push([0x80 | item.size]);
      else if (item.size <= 0xffff) pushUint(2, 0xde, item.size);
      else pushUint(4, 0xdf, item.size);
      for (const [key, entry] of item) {
        write(key);
        write(entry);
      }
    } else if (typeof item === 'number' && Number.isInteger(item) && item >= 0) {
      if (item < 0x80) push([item]);
      else if (item <= 0xff) pushUint(1, 0xcc, item);
      else if (item <= 0xffff) pushUint(2, 0xcd, item);
      else if (item <= 0xffffffff) pushUint(4, 0xce, item);
      else throw new Error(`integer out of msgpack range: ${item}`);
    } else {
      throw new Error(`unsupported msgpack value: ${String(item)}`);
    }
  };
  write(value);
  return Buffer.concat(chunks);
}

function mpUnpack(buffer) {
  const input = Buffer.from(buffer);
  let offset = 0;
  const take = (length) => {
    assert.ok(offset + length <= input.length, 'truncated msgpack fixture');
    const result = input.subarray(offset, offset + length);
    offset += length;
    return result;
  };
  const uint = (size) => {
    const bytes = take(size);
    if (size === 1) return bytes[0];
    if (size === 2) return bytes.readUInt16BE(0);
    return bytes.readUInt32BE(0);
  };
  const string = (length) => take(length).toString('utf8');
  const readMap = (length) => {
    const result = {};
    for (let index = 0; index < length; index++) {
      const key = read();
      result[String(key)] = read();
    }
    return result;
  };
  const readArray = (length) => {
    const result = [];
    for (let index = 0; index < length; index++) result.push(read());
    return result;
  };
  const read = () => {
    const tag = take(1)[0];
    if (tag <= 0x7f) return tag;
    if (tag >= 0x80 && tag <= 0x8f) return readMap(tag & 0x0f);
    if (tag >= 0x90 && tag <= 0x9f) return readArray(tag & 0x0f);
    if (tag >= 0xa0 && tag <= 0xbf) return string(tag & 0x1f);
    switch (tag) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return Buffer.from(take(uint(1)));
      case 0xc5: return Buffer.from(take(uint(2)));
      case 0xc6: return Buffer.from(take(uint(4)));
      case 0xcc: return uint(1);
      case 0xcd: return uint(2);
      case 0xce: return uint(4);
      case 0xd9: return string(uint(1));
      case 0xda: return string(uint(2));
      case 0xdb: return string(uint(4));
      case 0xdc: return readArray(uint(2));
      case 0xdd: return readArray(uint(4));
      case 0xde: return readMap(uint(2));
      case 0xdf: return readMap(uint(4));
      default: throw new Error(`unsupported msgpack tag: 0x${tag.toString(16)}`);
    }
  };
  const result = read();
  assert.equal(offset, input.length, 'unexpected trailing msgpack bytes');
  return result;
}

function bundleBytes(manifest, resources) {
  const payload = mpPack(new Map([
    ['manifest', manifest],
    ['resources', resources],
  ]));
  return gzipSync(payload);
}

function appManifest({ name = 'port-test-app', roles = [], urls = false } = {}) {
  const fields = [
    ['manifest_version', '0'],
    ['name', name],
    ['description', 'OpenHarmony port test fixture'],
    ['roles', roles],
    ['allow_deferred_memproofs', false],
  ];
  if (urls) {
    fields.push(['bootstrap_url', 'https://bootstrap.example.invalid']);
    fields.push(['relay_url', 'wss://relay.example.invalid']);
  }
  return new Map(fields);
}

function roleManifest(name, properties) {
  return new Map([
    ['name', name],
    ['provisioning', new Map([['strategy', 'create'], ['deferred', false]])],
    ['dna', new Map([
      ['path', 'dna-bundle'],
      ['modifiers', new Map([
        ['network_seed', null],
        ['properties', properties],
      ])],
      ['installed_hash', null],
      ['clone_limit', 0],
    ])],
  ]);
}

function webAppManifest(name = 'port-test-webapp') {
  return new Map([
    ['manifest_version', '0'],
    ['name', name],
    ['ui', new Map([['path', 'ui.zip']])],
    ['happ', new Map([['path', 'happ-bundle.happ']])],
  ]);
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(content);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    localParts.push(local, nameBytes, data);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function decodeBundle(bytes) {
  return mpUnpack(gunzipSync(Buffer.from(bytes)));
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision, projectDir }) {
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'baseline' ? upstream : portPackage);
  assert.equal(pkg.version, mode === 'baseline' ? version : `${version}-${revision}`);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  const packageRoot = dirname(resolvePackage(`${upstream}/package.json`));
  const api = requirePackage(upstream);
  for (const name of [
    'WeRustHandler',
    'happBytesWithCustomProperties',
    'legacyHappSha256FromBytes',
    'legacyHappSha256FromPath',
    'saveHappOrWebhapp',
    'validateHappOrWebhapp',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.equal(typeof api.WeRustHandler.connect, 'function');
  assert.equal(typeof api.WeRustHandler.prototype.signZomeCall, 'function');

  if (mode !== 'baseline') {
    assert.ok(pkg.files.includes(nativeBinary), `published files must include ${nativeBinary}`);
    assert.ok(existsSync(join(packageRoot, nativeBinary)), 'bundled OpenHarmony binding is missing');
    const binary = readFileSync(join(packageRoot, nativeBinary));
    assert.deepEqual([...binary.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(binary[4], 2);
    assert.equal(binary[5], 1);
    assert.equal(binary.readUInt16LE(18), 183);
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 5);
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `${name} must keep the upstream version`);
    }
  }

  if (process.platform === 'openharmony') {
    const loaded = process.report?.getReport?.().sharedObjects ?? [];
    assert.ok(
      loaded.some((file) => basename(file.replaceAll('\\', '/')) === nativeBinary),
      `loader did not select the bundled ${nativeBinary}: ${loaded.join(', ')}`,
    );
  }

  const root = mkdtempSync(join(tmpdir(), 'we-rust-utils-port-'));
  try {
    const happsDir = join(root, 'happs');
    const uisDir = join(root, 'uis');
    mkdirSync(happsDir);
    mkdirSync(uisDir);

    const initialProperties = new Map([['initial', 'value']]);
    const plainHapp = bundleBytes(
      appManifest({ roles: [roleManifest('role-a', initialProperties)] }),
      new Map([['dna-bundle', Buffer.from('opaque dna resource')]]),
    );
    const urlHapp = bundleBytes(
      appManifest({ roles: [roleManifest('role-a', initialProperties)], urls: true }),
      new Map([['dna-bundle', Buffer.from('opaque dna resource')]]),
    );
    const uiZip = makeZip([['index.html', '<h1>OpenHarmony</h1>']]);
    const innerBundle = decodeBundle(plainHapp);
    const webapp = bundleBytes(
      webAppManifest(),
      new Map([
        ['ui.zip', uiZip],
        ['happ-bundle.happ', plainHapp],
      ]),
    );
    const plainPath = join(root, 'plain.happ');
    const urlPath = join(root, 'url.happ');
    const webappPath = join(root, 'app.webhapp');
    writeFileSync(plainPath, plainHapp);
    writeFileSync(urlPath, urlHapp);
    writeFileSync(webappPath, webapp);
    assert.equal(innerBundle.manifest.roles[0].name, 'role-a');

    await assert.rejects(
      api.WeRustHandler.connect('not a keystore url', 'passphrase'),
      /Failed to parse keystore connection URL/,
    );
    await assert.rejects(
      api.validateHappOrWebhapp([1, 2, 3, 4]),
      /Failed to decode happ file/,
    );

    const plainValid = await api.validateHappOrWebhapp([...plainHapp]);
    assert.match(plainValid.happSha256, /^[0-9a-f]{64}$/);
    assert.equal(plainValid.webhappSha256 ?? null, null);
    assert.equal(plainValid.uiSha256 ?? null, null);

    const webappValid = await api.validateHappOrWebhapp([...webapp]);
    assert.equal(webappValid.happSha256, plainValid.happSha256);
    assert.equal(webappValid.webhappSha256, sha256(webapp));
    assert.equal(webappValid.uiSha256, sha256(uiZip));

    const savedPlain = await api.saveHappOrWebhapp(plainPath, happsDir);
    assert.equal(savedPlain.happSha256, plainValid.happSha256);
    assert.equal(savedPlain.happPath, join(happsDir, `${plainValid.happSha256}.happ`));
    assert.equal(savedPlain.webhappSha256 ?? null, null);
    assert.equal(savedPlain.uiSha256 ?? null, null);
    assert.ok(readFileSync(savedPlain.happPath).length > 0);

    const savedWebapp = await api.saveHappOrWebhapp(webappPath, happsDir, uisDir);
    assert.equal(savedWebapp.happSha256, plainValid.happSha256);
    assert.equal(savedWebapp.webhappSha256, sha256(webapp));
    assert.equal(savedWebapp.uiSha256, sha256(uiZip));
    assert.equal(savedWebapp.happPath, join(happsDir, `${savedWebapp.happSha256}.happ`));
    const uiAssets = join(uisDir, savedWebapp.uiSha256, 'assets');
    assert.equal(readFileSync(join(uiAssets, 'index.html'), 'utf8'), '<h1>OpenHarmony</h1>');
    assert.equal(existsSync(join(uiAssets, 'ui.zip')), false);

    const modified = Buffer.from(
      await api.happBytesWithCustomProperties(plainPath, { 'role-a': 'answer: 42\nmode: openharmony' }),
    );
    const modifiedBundle = decodeBundle(modified);
    assert.deepEqual(
      modifiedBundle.manifest.roles[0].dna.modifiers.properties,
      { answer: 42, mode: 'openharmony' },
    );
    assert.equal(
      modifiedBundle.resources['dna-bundle'].toString('utf8'),
      'opaque dna resource',
    );
    assert.notEqual(sha256(modified), sha256(plainHapp));

    const cleared = Buffer.from(
      await api.happBytesWithCustomProperties(plainPath, { 'role-a': null }),
    );
    const clearedBundle = decodeBundle(cleared);
    assert.equal(clearedBundle.manifest.roles[0].dna.modifiers.properties ?? null, null);

    const legacyPlain = await api.legacyHappSha256FromBytes([...plainHapp]);
    assert.match(legacyPlain, /^[0-9a-f]{64}$/);
    assert.equal(await api.legacyHappSha256FromBytes([...urlHapp]), legacyPlain);
    assert.equal(await api.legacyHappSha256FromBytes([...webapp]), legacyPlain);
    assert.equal(await api.legacyHappSha256FromPath(plainPath), legacyPlain);
    assert.equal(await api.legacyHappSha256FromPath(webappPath), legacyPlain);

    return {
      result: {
        exported: true,
        plainHappSha256: plainValid.happSha256,
        webhappSha256: webappValid.webhappSha256,
        uiSha256: webappValid.uiSha256,
        legacyHappSha256: legacyPlain,
        savedWebapp: true,
        customPropertiesApplied: true,
        emptyPropertiesCleared: true,
        invalidInputRejected: true,
        invalidKeystoreUrlRejected: true,
      },
      assets: [],
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
