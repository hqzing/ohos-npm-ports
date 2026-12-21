import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@canboat/canboatjs';
const portPackage = '@ohos-npm-ports/canboat-canboatjs';
const prebuildRelative = 'prebuilds/openharmony-arm64/canSocket.node';
const actisense =
  '2017-03-13T01:00:00.146Z,2,127245,204,255,8,fc,f8,ff,7f,ff,7f,ff,ff';
const ydwg = '16:29:27.082 R 09F8017F 50 C3 B8 13 47 D8 2B C6';
const mxpgn = '$MXPGN,01F801,2801,C1308AC40C5DE343*19';
const rudderMessage = {
  pgn: 127245,
  prio: 2,
  src: 204,
  dst: 255,
  fields: {
    Instance: 252,
    'Direction Order': 0,
    Reserved1: '62',
  },
};

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);

  const api = requirePackage(upstream);
  const imported = await importPackage(upstream);
  const importedApi = imported.default ?? imported;
  assert.equal(typeof importedApi.FromPgn, 'function');

  for (const name of [
    'FromPgn',
    'toPgn',
    'parseN2kString',
    'isN2KString',
    'encodeActisense',
    'encodeYDRAW',
    'encodePCDIN',
    'pgnToActisenseSerialFormat',
    'pgnToActisenseN2KAsciiFormat',
    'pgnToYdgwRawFormat',
    'pgnToPCDIN',
    'pgnToMXPGN',
    'lookupEnumerationValue',
    'lookupEnumerationName',
    'CanDevice',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }
  assert.equal(typeof api.FromPgn, 'function');
  assert.equal(typeof api.toPgn, 'function');

  const parser = new api.FromPgn();
  const warnings = [];
  const errors = [];
  parser.on('warning', (pgn, warning) => warnings.push(`${pgn.pgn}:${warning}`));
  parser.on('error', (pgn, error) => errors.push(`${pgn}:${error}`));

  const rudder = parser.parseString(actisense);
  assert.ok(rudder, 'failed to parse Actisense rudder sentence');
  assert.equal(rudder.pgn, 127245);
  assert.equal(rudder.description, 'Rudder');
  assert.equal(rudder.prio, 2);
  assert.equal(rudder.src, 204);
  assert.equal(rudder.dst, 255);
  assert.equal(rudder.timestamp, '2017-03-13T01:00:00.146Z');
  assert.deepEqual(rudder.fields, {
    instance: 252,
    directionOrder: 'No Order',
  });

  const position = parser.parseString(ydwg);
  assert.ok(position, 'failed to parse YDWG-02 position sentence');
  assert.equal(position.pgn, 129025);
  assert.equal(position.description, 'Position, Rapid Update');
  assert.equal(position.prio, 2);
  assert.equal(position.src, 127);
  assert.equal(position.dst, 255);
  assert.ok(Math.abs(position.fields.latitude - 33.0875728) < 1e-9);
  assert.ok(Math.abs(position.fields.longitude - -97.0205113) < 1e-9);

  const mxPosition = parser.parseString(mxpgn);
  assert.ok(mxPosition, 'failed to parse MiniPlex MXPGN sentence');
  assert.equal(mxPosition.pgn, 129025);
  assert.equal(mxPosition.src, 1);
  assert.equal(mxPosition.prio, 2);
  assert.equal(mxPosition.dst, 255);
  assert.equal(mxPosition.description, 'Position, Rapid Update');
  assert.equal(typeof mxPosition.fields.latitude, 'number');
  assert.equal(typeof mxPosition.fields.longitude, 'number');

  const parts = api.parseN2kString(actisense);
  assert.equal(parts.format, 'Actisense');
  assert.equal(parts.pgn, 127245);
  assert.equal(parts.prio, 2);
  assert.equal(parts.src, 204);
  assert.equal(parts.dst, 255);
  assert.equal(parts.len, 8);
  assert.equal(parts.data.toString('hex'), 'fcf8ff7fff7fffff');
  assert.equal(api.isN2KString(actisense), true);
  assert.equal(api.isN2KString(ydwg), true);
  assert.equal(api.isN2KString(mxpgn), true);
  assert.equal(api.isN2KString('not an n2k sentence'), false);
  const invalid = api.parseN2kString('not an n2k sentence');
  assert.ok(invalid.error instanceof Error);
  assert.equal(invalid.format, 'MISSING_PARSER');

  const encoded = api.toPgn(rudderMessage);
  assert.equal(Buffer.from(encoded).toString('hex'), 'fcf0ff7fff7fffff');
  const n2kAscii = api.pgnToActisenseN2KAsciiFormat(rudderMessage);
  assert.equal(n2kAscii, 'A000000.000 CCFF2 1F10D FCF0FF7FFF7FFFFF');
  const ydgwLine = api.pgnToYdgwRawFormat(rudderMessage);
  assert.deepEqual(ydgwLine, ['09f10dcc fc f0 ff 7f ff 7f ff ff']);
  const pcdin = api.encodePCDIN({
    pgn: 127257,
    dst: 15,
    data: Buffer.from('2aaf00d1067414ff', 'hex'),
  });
  assert.equal(pcdin, '$PCDIN,01F119,0000180C,0F,2AAF00D1067414FF*23');

  const analyzerPath = join(packageDir, 'dist', 'bin', 'analyzerjs.js');
  const analyzed = run(process.execPath, [analyzerPath, '--pgn', '127245'], {
    cwd: projectDir,
    input: `${actisense}\n`,
    capture: true,
  });
  const analyzerLines = analyzed.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(analyzerLines.length, 1);
  assert.equal(analyzerLines[0].pgn, 127245);
  assert.equal(analyzerLines[0].description, 'Rudder');
  assert.deepEqual(analyzerLines[0].fields, { Instance: 252, 'Direction Order': 'No Order' });

  const toPgnPath = join(packageDir, 'dist', 'bin', 'to-pgn.js');
  const converted = run(process.execPath, [toPgnPath, '--format=n2kascii'], {
    cwd: projectDir,
    input: `${JSON.stringify(rudderMessage)}\n`,
    capture: true,
  });
  assert.equal(converted.stdout.trim(), n2kAscii);

  assert.deepEqual(warnings, []);
  assert.deepEqual(errors, []);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'),
      'published files must include the OpenHarmony prebuild directory');
    assert.equal(typeof pkg.scripts?.install, 'string');
    assert.match(pkg.scripts.install, /process\.platform === 'linux'/);
    assert.ok(
      !pkg.files.some((entry) => entry === 'build' || entry.startsWith('build/')),
      'local build outputs must not be published',
    );
    const buildDir = join(packageDir, 'build');
    if (process.platform === 'openharmony') {
      assert.ok(!existsSync(buildDir), 'OpenHarmony install must not create local build outputs');
      const prebuild = join(packageDir, prebuildRelative);
      assert.ok(existsSync(prebuild), 'OpenHarmony CAN socket prebuild is missing');
      const stat = lstatSync(prebuild);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony CAN socket prebuild must be a regular file');
      assert.equal(stat.mode & 0o111, 0, 'OpenHarmony CAN socket prebuild must not be executable');
      const header = readFileSync(prebuild).subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(header[4], 2, 'OpenHarmony CAN socket prebuild must be a 64-bit ELF');
      assert.equal(header[5], 1, 'OpenHarmony CAN socket prebuild must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony CAN socket prebuild must target AArch64');

      const addon = requirePackage(prebuild);
      for (const name of ['openCanReadSocket', 'openCanWriteSocket', 'writeCanFrame', 'readCanFrames', 'CanPoller']) {
        assert.equal(typeof addon[name], 'function', `missing native export ${name}`);
      }
      assert.match(Function.prototype.toString.call(addon.openCanReadSocket), /\[native code\]/,
        'the OpenHarmony CAN socket addon must be loaded');
      const { CanChannel } = requirePackage(join(packageDir, 'dist', 'canSocket.js'));
      assert.equal(typeof CanChannel, 'function');
      assert.throws(
        () => new CanChannel('canboat-missing0'),
        (error) => error instanceof Error && /socket\(PF_CAN\)|ioctl\(SIOCGIFINDEX\)|bind\(\)/.test(error.message),
        'CanChannel must reach the native OpenHarmony CAN socket binding',
      );
      const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        sharedObjects.some((file) => file.endsWith(`/${prebuildRelative}`)),
        `OpenHarmony loader did not select the packaged addon: ${sharedObjects.join(', ')}`,
      );
    } else if (process.platform === 'linux') {
      assert.ok(
        existsSync(join(buildDir, 'Release', 'canSocket.node')),
        'Linux local build outputs must come from the install rebuild',
      );
    } else {
      assert.ok(
        !existsSync(buildDir),
        'unsupported desktop platforms must not create local build outputs',
      );
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      parsedFormats: 3,
      encodedHex: Buffer.from(encoded).toString('hex'),
      n2kAscii,
      cliAnalyzer: analyzerLines.length,
      cliToPgn: true,
      native: process.platform === 'openharmony',
    },
    assets: [],
  };
}
