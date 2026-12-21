import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'node-libxml';
const portPackage = '@ohos-npm-ports/node-libxml';
const nativeBinary = 'node-libxml.openharmony-arm64.node';

const fixtures = {
  'mydoctype.dtd': [
    '<!ELEMENT article (title,item)>',
    '<!ELEMENT title (#PCDATA)>',
    '<!ELEMENT item (#PCDATA)>',
    '<!ATTLIST item value CDATA #IMPLIED>',
    '',
  ].join('\n'),
  'other.dtd': [
    '<!ELEMENT article (title)>',
    '<!ELEMENT title (#PCDATA)>',
    '',
  ].join('\n'),
  'valid.xml': [
    '<!DOCTYPE article PUBLIC "my doctype of doom" "mydoctype.dtd">',
    '<article><title>Hello</title><item value="7">42</item></article>',
    '',
  ].join('\n'),
  'invalid-dtd.xml': [
    '<!DOCTYPE article PUBLIC "my doctype of doom" "mydoctype.dtd">',
    '<article><title>Hello</title><other/></article>',
    '',
  ].join('\n'),
  'invalid.xml': '<root><child></root>\n',
  'bom.xml': '\uFEFF<root><value>caf\u00e9</value></root>\n',
  'schemas/schema.xsd': [
    '<?xml version="1.0"?>',
    '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">',
    '  <xs:element name="root">',
    '    <xs:complexType>',
    '      <xs:sequence>',
    '        <xs:element name="item" type="xs:integer"/>',
    '      </xs:sequence>',
    '    </xs:complexType>',
    '  </xs:element>',
    '</xs:schema>',
    '',
  ].join('\n'),
  'schemas/valid.xml': '<root><item>42</item></root>\n',
  'schemas/invalid.xml': '<root><item>not-an-integer</item></root>\n',
};

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'published manifest must not contain development scripts');
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(join(packageDir, nativeBinary)), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(join(packageDir, nativeBinary));
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = Buffer.alloc(20);
    const fd = openSync(join(packageDir, nativeBinary), 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'OpenHarmony binding is not an ELF file');
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream version ${version}`);
    }
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.Libxml, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const originalCwd = process.cwd();
  const fixtureDir = mkdtempSync(join(tmpdir(), 'node-libxml-port-'));
  try {
    for (const [name, content] of Object.entries(fixtures)) {
      const fixturePath = join(fixtureDir, name);
      mkdirSync(dirname(fixturePath), { recursive: true });
      writeFileSync(fixturePath, content);
    }
    process.chdir(fixtureDir);

    const libxml = new api.Libxml();
    assert.equal(libxml.getMaxErrorNumber(), 100);
    assert.equal(libxml.setMaxErrorNumber(25), 25);
    assert.equal(libxml.setMaxErrorNumber('ignored'), 25);
    assert.equal(libxml.setMaxErrorNumber(-1), 25);
    assert.equal(libxml.setMaxErrorNumber(100), 100);

    assert.equal(libxml.loadXmlFromString('<root><item>42</item></root>'), true);
    assert.equal(Object.hasOwn(libxml, 'wellformedErrors'), false);
    assert.equal(libxml.xpathSelect('string(/root/item)'), '42');
    assert.equal(libxml.xpathSelect('number(/root/item)'), 42);
    assert.equal(libxml.xpathSelect('boolean(/root/item)'), true);
    assert.equal(libxml.xpathSelect('count(/root/*)'), 1);
    assert.equal(libxml.xpathSelect('/root/item'), null);
    assert.equal(libxml.getDtd(), null);

    assert.equal(libxml.loadXmlFromString('<root><child></root>'), false);
    assert.ok(Array.isArray(libxml.wellformedErrors));
    assert.ok(libxml.wellformedErrors.length >= 1);
    assert.equal(typeof libxml.wellformedErrors[0].message, 'string');
    assert.equal(libxml.wellformedErrors[0].level, 3);
    assert.equal(typeof libxml.wellformedErrors[0].line, 'number');
    assert.equal(typeof libxml.wellformedErrors[0].column, 'number');
    assert.equal(libxml.loadXmlFromString('<root/>'), true);
    assert.equal(Object.hasOwn(libxml, 'wellformedErrors'), false);
    libxml.freeXml();
    libxml.freeXml();
    assert.equal(Object.hasOwn(libxml, 'wellformedErrors'), false);
    assert.throws(() => libxml.xpathSelect('boolean(/root)'), /unable to create new XPath context/);

    assert.equal(libxml.loadXml('missing.xml'), false);
    assert.equal(libxml.wellformedErrors[0].level, 3);
    assert.equal(libxml.wellformedErrors[0].file, 'missing.xml');
    assert.equal(libxml.wellformedErrors[0].line, 0);
    assert.equal(libxml.wellformedErrors[0].column, 0);

    assert.equal(libxml.loadXml('bom.xml'), true);
    assert.equal(Object.hasOwn(libxml, 'wellformedErrors'), false);
    assert.equal(libxml.xpathSelect('string(/root/value)'), 'caf\u00e9');
    libxml.freeXml();
    assert.equal(libxml.loadXmlFromString(readFileSync('bom.xml', 'utf8')), true);
    assert.equal(libxml.xpathSelect('string(/root/value)'), 'caf\u00e9');

    assert.equal(libxml.loadXml('valid.xml'), true);
    assert.deepEqual(libxml.getDtd(), {
      name: 'article',
      externalId: 'my doctype of doom',
      systemId: 'mydoctype.dtd',
    });
    libxml.loadDtds([42, 'missing.dtd']);
    assert.deepEqual(libxml.dtdsLoadedErrors, ['missing.dtd']);
    libxml.loadDtds(['mydoctype.dtd']);
    assert.equal(Object.hasOwn(libxml, 'dtdsLoadedErrors'), false);
    assert.equal(libxml.validateAgainstDtds(), 'mydoctype.dtd');
    assert.equal(Object.hasOwn(libxml, 'validationDtdErrors'), false);

    libxml.loadDtds(['other.dtd']);
    assert.equal(libxml.validateAgainstDtds(), 'mydoctype.dtd');
    assert.equal(libxml.loadXml('invalid-dtd.xml'), true);
    assert.equal(libxml.validateAgainstDtds(), false);
    assert.ok(Array.isArray(libxml.validationDtdErrors['mydoctype.dtd']));
    assert.ok(Array.isArray(libxml.validationDtdErrors['other.dtd']));
    libxml.freeDtds();
    libxml.loadDtds(['mydoctype.dtd']);
    assert.equal(libxml.validateAgainstDtds(1), false);
    assert.ok(Array.isArray(libxml.validationDtdErrors['mydoctype.dtd']));
    assert.equal(libxml.validationDtdErrors['mydoctype.dtd'].length, 1);
    assert.equal(libxml.validationDtdErrors['mydoctype.dtd'][0].level, 2);
    assert.equal(libxml.getMaxErrorNumber(), 100);
    libxml.freeDtds();
    libxml.freeDtds();
    assert.equal(libxml.validateAgainstDtds(), null);
    assert.equal(Object.hasOwn(libxml, 'dtdsLoadedErrors'), false);
    assert.equal(Object.hasOwn(libxml, 'validationDtdErrors'), false);

    const schemaPath = 'schemas/schema.xsd';
    assert.equal(libxml.loadXml('schemas/valid.xml'), true);
    libxml.loadSchemas([7, 'missing.xsd']);
    assert.deepEqual(libxml.schemasLoadedErrors, ['missing.xsd']);
    libxml.loadSchemas([schemaPath]);
    assert.equal(Object.hasOwn(libxml, 'schemasLoadedErrors'), false);
    assert.equal(libxml.validateAgainstSchemas(), schemaPath);
    assert.equal(Object.hasOwn(libxml, 'validationSchemaErrors'), false);
    assert.equal(libxml.loadXml('schemas/invalid.xml'), true);
    assert.equal(libxml.validateAgainstSchemas(2), false);
    assert.ok(Array.isArray(libxml.validationSchemaErrors[schemaPath]));
    assert.ok(libxml.validationSchemaErrors[schemaPath].length >= 1);
    assert.equal(libxml.validationSchemaErrors[schemaPath][0].level, 2);
    assert.equal(typeof libxml.validationSchemaErrors[schemaPath][0].message, 'string');
    libxml.freeSchemas();
    libxml.freeSchemas();
    assert.equal(libxml.validateAgainstSchemas(), null);
    assert.equal(Object.hasOwn(libxml, 'schemasLoadedErrors'), false);
    assert.equal(Object.hasOwn(libxml, 'validationSchemaErrors'), false);

    libxml.loadXmlFromString('<root><item>1</item></root>');
    libxml.loadDtds(['other.dtd']);
    libxml.loadSchemas([schemaPath]);
    libxml.clearAll();
    for (const property of ['wellformedErrors', 'dtdsLoadedErrors', 'validationDtdErrors', 'schemasLoadedErrors', 'validationSchemaErrors']) {
      assert.equal(Object.hasOwn(libxml, property), false, `clearAll must remove ${property}`);
    }
    assert.equal(libxml.getDtd(), null);
    assert.equal(libxml.validateAgainstDtds(), null);
    assert.equal(libxml.validateAgainstSchemas(), null);

    const esm = await importPackage(upstream);
    const ESM = esm.Libxml ?? esm.default?.Libxml;
    assert.equal(typeof ESM, 'function');
    const esmLibxml = new ESM();
    assert.equal(esmLibxml.loadXmlFromString('<root>esm</root>'), true);
    assert.equal(esmLibxml.xpathSelect('string(/root)'), 'esm');
    esmLibxml.freeXml();

    return {
      result: {
        wellFormed: true,
        wellFormedErrors: true,
        dtd: true,
        dtdValidation: true,
        dtdValidationErrors: true,
        schemaValidation: true,
        schemaValidationErrors: true,
        xpath: true,
        bom: true,
        memoryCleanup: true,
        esmImport: true,
        maxErrorNumber: 100,
      },
      assets: [],
    };
  } finally {
    process.chdir(originalCwd);
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}
