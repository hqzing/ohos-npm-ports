import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = "@dotsec/core";
const portPackage = "@ohos-npm-ports/dotsec-core";
const nativeBinary = 'dotsec-core.node';
const publicFunctions = [
  'parse',
  'validate',
  'toJson',
  'format',
  'validateAgainstSchema',
  'formatBySchema',
  'discoverSchema',
  'loadSchema',
  'parseSchema',
  'schemaToJsonSchema',
  'schemaToTypescript',
];
const slash = (value) => value?.replaceAll('\\', '/');

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published files must include the OpenHarmony binding',
    );
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const api = await importPackage(upstream);
  for (const name of publicFunctions) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.equal(typeof api.default, 'object', 'default export must be the native module');
  for (const name of ['generateHeader', 'hasHeader']) {
    assert.equal(typeof api.default[name], 'function', `missing native export ${name}`);
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const binaryPath = slash(join(packageRoot, nativeBinary));
    const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map(slash);
    assert.ok(
      sharedObjects.includes(binaryPath),
      `OpenHarmony loader did not load bundled ${nativeBinary}: ${sharedObjects.join(', ')}`,
    );
  }

  const parsed = api.parse([
    '# @default-encrypt',
    '# @encrypt',
    'DB_URL="postgres://localhost/db"',
    'DEBUG=true',
    'PORT=3000',
    'EMPTY=',
    "QUOTED='single quoted'",
    '',
  ].join('\n'));
  assert.equal(parsed.length, 5);
  assert.equal(parsed[0].key, 'DB_URL');
  assert.equal(parsed[0].value, 'postgres://localhost/db');
  assert.equal(parsed[0].quoteType, 'Double');
  assert.deepEqual(parsed[0].directives, [{ name: 'encrypt' }]);
  assert.equal(parsed[1].key, 'DEBUG');
  assert.equal(parsed[1].value, 'true');
  assert.equal(parsed[1].quoteType, 'None');
  assert.equal(parsed[2].key, 'PORT');
  assert.equal(parsed[2].value, '3000');
  assert.equal(parsed[3].key, 'EMPTY');
  assert.equal(parsed[3].value, '');
  assert.equal(parsed[4].key, 'QUOTED');
  assert.equal(parsed[4].value, 'single quoted');
  assert.equal(parsed[4].quoteType, 'Single');

  const typeErrors = api.validate('# @type=number\nPORT=hello\n');
  assert.equal(typeErrors.length, 1);
  assert.equal(typeErrors[0].key, 'PORT');
  assert.equal(typeErrors[0].severity, 'error');
  assert.match(typeErrors[0].message, /expected number/);
  assert.deepEqual(api.validate('# @type=number\nPORT=3000\n'), []);
  assert.throws(() => api.validate('# @bogus\nFOO=bar\n'), /Parse error/);

  assert.deepEqual(JSON.parse(api.toJson('FOO=bar\nPORT=3000\n')), { FOO: 'bar', PORT: '3000' });
  const formatted = '# @encrypt\nFOO="bar"\n# comment\nPORT=3000\n';
  assert.equal(api.format(formatted), formatted);

  const header = api.default.generateHeader();
  assert.ok(header.includes(`# dotsec v${version}`), 'header must report the upstream version');
  assert.equal(api.default.hasHeader(header), true);
  assert.equal(api.default.hasHeader('FOO=bar\n'), false);
  assert.equal(api.default.hasHeader(formatted), false);

  const schemaSource = [
    '# @type=string',
    '# @format=email',
    'EMAIL',
    '# @type=number',
    '# @min=1',
    '# @max=65535',
    'PORT',
    '# @optional',
    '# @default-encrypt',
    'DEBUG',
    '',
  ].join('\n');
  const schemaEntries = api.parseSchema(schemaSource);
  assert.deepEqual(schemaEntries.map((entry) => entry.key), ['EMAIL', 'PORT', 'DEBUG']);
  assert.deepEqual(schemaEntries[1].directives, [
    { name: 'type', value: 'number' },
    { name: 'min', value: '1' },
    { name: 'max', value: '65535' },
  ]);

  const schemaErrors = api.validateAgainstSchema('EMAIL=not-an-email\nPORT=99999\n', schemaSource);
  assert.equal(schemaErrors.length, 2);
  assert.equal(schemaErrors[0].key, 'EMAIL');
  assert.match(schemaErrors[0].message, /email/i);
  assert.equal(schemaErrors[1].key, 'PORT');
  assert.match(schemaErrors[1].message, /maximum/i);
  assert.deepEqual(api.validateAgainstSchema('EMAIL=a@b.com\nPORT=3000\n', schemaSource), []);

  const reordered = api.formatBySchema('DEBUG=true\nPORT=3000\nEMAIL=a@b.com\n', schemaSource);
  assert.ok(
    reordered.indexOf('EMAIL=') < reordered.indexOf('PORT=') &&
      reordered.indexOf('PORT=') < reordered.indexOf('DEBUG='),
    'formatBySchema must order keys by schema',
  );

  const jsonSchema = JSON.parse(api.schemaToJsonSchema(schemaSource));
  assert.equal(jsonSchema.$schema, 'http://json-schema.org/draft-07/schema#');
  assert.deepEqual(jsonSchema.properties.EMAIL, { format: 'email', type: 'string' });
  assert.equal(jsonSchema.properties.PORT.type, 'number');
  assert.equal(jsonSchema.properties.PORT.minimum, 1);
  assert.equal(jsonSchema.properties.PORT.maximum, 65535);
  assert.equal(jsonSchema.properties.DEBUG.type, 'string');
  assert.deepEqual(jsonSchema.required, ['EMAIL', 'PORT']);

  const typescript = api.schemaToTypescript(schemaSource);
  assert.match(typescript, /export interface Env/);
  assert.match(typescript, /EMAIL: string/);
  assert.match(typescript, /PORT: number/);
  assert.match(typescript, /DEBUG\?: string/);

  const fixtureRoot = mkdtempSync(join(tmpdir(), 'dotsec-core-port-'));
  try {
    const secPath = join(fixtureRoot, '.sec');
    const detectedSchema = join(fixtureRoot, 'dotsec.schema');
    const explicitSchema = join(fixtureRoot, 'explicit.schema');
    writeFileSync(secPath, 'FOO=bar\n');
    writeFileSync(detectedSchema, '# @type=string\nFOO\n');
    writeFileSync(explicitSchema, '# @type=number\nPORT\n');

    assert.equal(slash(api.discoverSchema(secPath)), slash(detectedSchema));
    assert.equal(slash(api.discoverSchema(secPath, explicitSchema)), slash(explicitSchema));
    assert.equal(api.discoverSchema(join(fixtureRoot, 'empty', '.sec')), null);
    assert.throws(
      () => api.discoverSchema(secPath, join(fixtureRoot, 'missing.schema')),
      /schema file not found/,
    );
    assert.deepEqual(api.loadSchema(secPath), [
      { key: 'FOO', directives: [{ name: 'type', value: 'string' }] },
    ]);
    assert.deepEqual(api.loadSchema(secPath, explicitSchema), [
      { key: 'PORT', directives: [{ name: 'type', value: 'number' }] },
    ]);
    assert.equal(api.loadSchema(join(fixtureRoot, 'empty', '.sec')), null);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      publicFunctions: publicFunctions.length,
      parsedEntries: parsed.length,
      validation: [typeErrors.length, schemaErrors.length],
      json: true,
      formatRoundtrip: true,
      header: true,
      schemaDiscovery: true,
      schemaLoading: true,
      jsonSchema: true,
      typescript: true,
    },
    assets: [],
  };
}
