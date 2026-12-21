import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';

const upstream = '@laihoe/demoparser2';
const portPackage = '@ohos-npm-ports/laihoe-demoparser2';
const nativeExports = [
  'JsVariant', 'WantedPropState', 'listGameEvents', 'parseGrenades', 'parseWeapons',
  'parseHeader', 'parseEvent', 'parseEvents', 'parseTicks', 'parsePlayerInfo',
  'parsePlayerSkins', 'listUpdatedFields',
];

function encodeVarint(value) {
  const bytes = [];
  let remaining = BigInt(value);
  do {
    let byte = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (remaining !== 0n);
  return Buffer.from(bytes);
}

function encodeBytesField(tag, bytes) {
  return Buffer.concat([encodeVarint((tag << 3) | 2), encodeVarint(bytes.length), bytes]);
}

function encodeStringField(tag, value) {
  return encodeBytesField(tag, Buffer.from(value));
}

function encodeVarintField(tag, value) {
  return Buffer.concat([encodeVarint((tag << 3) | 0), encodeVarint(value)]);
}

function createDemoFixture() {
  const header = Buffer.concat([
    encodeStringField(1, 'PBDEMS2\0'),
    encodeVarintField(2, 13984),
    encodeStringField(3, 'OpenHarmony Test Server'),
    encodeStringField(4, 'SourceTV Demo'),
    encodeStringField(5, 'de_mirage'),
    encodeStringField(6, '/opt/srcds/cs2/csgo'),
    encodeVarintField(7, 2),
    encodeVarintField(8, 1),
    encodeVarintField(9, 0),
    encodeStringField(10, ''),
    encodeStringField(11, 'valve_demo_2'),
    encodeStringField(12, '8e9d71ab-04a1-4c01-bb61-acfede27c046'),
  ]);
  const shortHeader = Buffer.alloc(16);
  shortHeader.write('PBDEMS2\0', 0, 'latin1');
  shortHeader.writeUInt32LE(header.length, 8);
  const frame = Buffer.concat([encodeVarint(1), encodeVarint(0), encodeVarint(header.length), header]);
  // Leave a trailing byte because the parser rejects frames ending at EOF.
  return Buffer.concat([shortHeader, frame, Buffer.from([0])]);
}

function verifyOpenHarmonyLoader(packageRoot) {
  const source = readFileSync(join(packageRoot, 'index.js'), 'utf8');
  const native = Object.fromEntries(nativeExports.map((name) => [name, function nativeExport() {}]));
  let requested = '';
  const module = { exports: {} };
  runInNewContext(source, {
    process: { platform: 'openharmony', arch: 'arm64' },
    __dirname: packageRoot,
    module,
    exports: module.exports,
    require(id) {
      if (id === 'fs' || id === 'node:fs') {
        return {
          existsSync: (path) => path.endsWith('demoparser2.openharmony-arm64.node'),
          readFileSync: () => '',
        };
      }
      if (id === 'path' || id === 'node:path') {
        return { join: (...parts) => parts.join('/') };
      }
      requested = id;
      return native;
    },
  });
  assert.equal(requested, './demoparser2.openharmony-arm64.node');
  assert.equal(module.exports.parseHeader, native.parseHeader);
  assert.equal(module.exports.listUpdatedFields, native.listUpdatedFields);
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') verifyOpenHarmonyLoader(packageRoot);

  const api = requirePackage(upstream);
  for (const name of nativeExports) {
    assert.equal(typeof api[name], 'function', `missing export: ${name}`);
  }
  assert.match(Function.prototype.toString.call(api.parseHeader), /\[native code\]/);

  if (process.platform === 'openharmony') {
    const bindingPath = join(packageRoot, 'demoparser2.openharmony-arm64.node');
    assert.ok(existsSync(bindingPath), 'missing OpenHarmony native binding');
    assert.ok(statSync(bindingPath).size > 0, 'OpenHarmony native binding is empty');
    assert.equal(statSync(bindingPath).mode & 0o111, 0, 'native binding must not be executable');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith('/demoparser2.openharmony-arm64.node')),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const demo = createDemoFixture();
  const expectedHeader = {
    addons: '',
    allow_clientside_entities: 'true',
    allow_clientside_particles: 'false',
    client_name: 'SourceTV Demo',
    demo_file_stamp: 'PBDEMS2\0',
    demo_version_guid: '8e9d71ab-04a1-4c01-bb61-acfede27c046',
    demo_version_name: 'valve_demo_2',
    fullpackets_version: '2',
    game_directory: '/opt/srcds/cs2/csgo',
    map_name: 'de_mirage',
    patch_version: '13984',
    server_name: 'OpenHarmony Test Server',
  };
  const bufferHeader = api.parseHeader(demo);
  assert.deepEqual(bufferHeader, expectedHeader);

  const tempDir = mkdtempSync(join(tmpdir(), 'demoparser2-port-'));
  try {
    const demoPath = join(tempDir, 'fixture.dem');
    writeFileSync(demoPath, demo);
    assert.deepEqual(api.parseHeader(demoPath), bufferHeader);

    assert.throws(
      () => api.parseHeader(Buffer.from('not a demo file at all')),
      (error) => error instanceof Error && error.code === 'InvalidArg' && /UnknownFile/.test(error.message),
    );
    assert.throws(
      () => api.parseTicks(Buffer.from('not a demo file at all'), ['X']),
      (error) => error instanceof Error && error.code === 'InvalidArg' && /UnknownFile/.test(error.message),
    );
    assert.throws(
      () => api.listGameEvents(Buffer.from('not a demo file at all')),
      (error) => error instanceof Error && error.code === 'InvalidArg' && /UnknownFile/.test(error.message),
    );
    assert.throws(
      () => api.parseEvents(demo, null),
      (error) => error instanceof Error && error.code === 'InvalidArg' && /No events provided/.test(error.message),
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      apiExports: nativeExports.length,
      header: bufferHeader,
      pathMatchesBuffer: true,
      invalidInputErrors: true,
    },
    assets: [],
  };
}
