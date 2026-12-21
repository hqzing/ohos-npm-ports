import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'libxmljs4';
const portPackage = '@ohos-npm-ports/libxmljs4';

function assertAarch64Elf(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({ requirePackage, projectDir, mode, version, revision }) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './dist/index.js');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'),
    'prebuilds must be included in the published files');
  for (const entry of ['dist', 'src', 'vendor', 'binding.gyp', 'CHANGELOG.md']) {
    assert.ok(pkg.files.includes(entry), `missing published entry: ${entry}`);
  }
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
  assert.equal(typeof pkg.dependencies?.['node-addon-api'], 'string');
  assert.equal(existsSync(join(packageDir, 'build')), false,
    'published package must not contain local build outputs');

  const openharmonyPrebuild = join(
    packageDir,
    'prebuilds',
    'openharmony-arm64',
    'libxmljs4.glibc.node',
  );
  if (mode === 'overrides') {
    assert.equal(pkg.packageManager, undefined, 'pnpm packageManager metadata must be removed');
    assert.ok(existsSync(openharmonyPrebuild), 'OpenHarmony prebuild is missing from the port package');
    const stat = lstatSync(openharmonyPrebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(),
      'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    assertAarch64Elf(openharmonyPrebuild);
  }

  const packageRequire = createRequire(manifestPath);
  const resolvedAddon = packageRequire('node-gyp-build').resolve(packageDir);
  assert.ok(existsSync(resolvedAddon), `native addon resolved to a missing file: ${resolvedAddon}`);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.equal(resolve(resolvedAddon), resolve(openharmonyPrebuild),
      'node-gyp-build did not select the packaged OpenHarmony prebuild');
  }

  const libxmljs = requirePackage(upstream);
  assert.equal(typeof libxmljs.parseXml, 'function');
  assert.equal(typeof libxmljs.parseHtml, 'function');
  assert.equal(typeof libxmljs.parseHtmlFragment, 'function');
  assert.equal(typeof libxmljs.Document, 'function');
  assert.equal(typeof libxmljs.Element, 'function');
  assert.equal(typeof libxmljs.SaxParser, 'function');
  assert.equal(typeof libxmljs.SaxPushParser, 'function');
  assert.equal(typeof libxmljs.SaxTransform, 'function');
  assert.equal(typeof libxmljs.TextWriter, 'function');
  assert.ok(Object.keys(packageRequire.cache).some((file) => resolve(file) === resolve(resolvedAddon)),
    'node-gyp-build did not load the resolved native addon');
  if (process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => resolve(file));
    assert.ok(loaded.some((file) => file === resolve(resolvedAddon)),
      `native addon was not loaded from ${resolvedAddon}`);
  }

  assert.equal(libxmljs.version, pkg.version);
  assert.equal(libxmljs.libxml_version, '2.9.14');
  assert.equal(libxmljs.libxml_parser_version, '20914');
  assert.equal(libxmljs.libxml_debug_enabled, false);
  for (const [feature, enabled] of Object.entries({
    THREAD: false,
    TREE: true,
    HTML: true,
    XPATH: true,
    SCHEMAS: true,
    SCHEMATRON: true,
    XINCLUDE: true,
    HTTP: false,
    ICONV: false,
    ZLIB: false,
  })) {
    assert.equal(libxmljs.features[feature], enabled, `unexpected libxml2 feature ${feature}`);
  }

  // XML parsing, XPath queries and namespaces.
  const xmlDoc = libxmljs.parseXml(
    '<root><child id="a">hello</child><child>world</child></root>',
  );
  assert.equal(xmlDoc.root().name(), 'root');
  assert.equal(xmlDoc.get('//child').text(), 'hello');
  assert.equal(xmlDoc.get('//child').attr('id').value(), 'a');
  assert.deepEqual(xmlDoc.find('//child').map((child) => child.text()), ['hello', 'world']);
  assert.equal(xmlDoc.get('count(//child)'), 2);
  assert.equal(xmlDoc.get('string(//child[1])'), 'hello');
  assert.equal(xmlDoc.get('//missing'), undefined);
  assert.equal(libxmljs.parseXml(Buffer.from('<buffer>ok</buffer>')).root().text(), 'ok');

  const nsDoc = libxmljs.parseXml(
    '<ex:root xmlns:ex="urn:example"><ex:item id="1">one</ex:item></ex:root>',
  );
  assert.equal(nsDoc.find('//ex:item', { ex: 'urn:example' }).length, 1);
  assert.equal(nsDoc.get('//ex:item', { ex: 'urn:example' }).text(), 'one');
  assert.equal(nsDoc.get('//ex:item', { ex: 'urn:example' }).attr('id').value(), '1');
  assert.equal(nsDoc.find('//xmlns:root', 'urn:example').length, 1);
  assert.equal(nsDoc.root().namespace().prefix(), 'ex');
  assert.equal(nsDoc.root().namespace().href(), 'urn:example');
  assert.ok(nsDoc.namespaces().some((ns) => ns.prefix() === 'ex' && ns.href() === 'urn:example'));

  // Parse errors and recovery.
  assert.throws(() => libxmljs.parseXml('<a><b></a>'), (error) => {
    assert.equal(error.line, 1);
    assert.ok(error.column > 0);
    assert.equal(typeof error.code, 'number');
    assert.equal(error.domain, 1);
    assert.equal(error.level, 3);
    assert.match(error.message, /Premature end of data/);
    return true;
  });
  const recovered = libxmljs.parseXml('<a><b></a>', { recover: true });
  assert.equal(recovered.errors.length, 2);
  assert.ok(recovered.errors.every((error) => error.line === 1 && typeof error.code === 'number'));
  assert.equal(recovered.root().name(), 'a');
  assert.equal(recovered.get('//b').name(), 'b');
  assert.equal(libxmljs.parseXml('<a><b></a>', { recover: true, maxErrors: 1 }).errors.length, 1);

  // HTML parsing and fragments.
  const htmlDoc = libxmljs.parseHtml('<div class="x">a &amp; b</div>');
  assert.equal(htmlDoc.root().name(), 'html');
  assert.equal(htmlDoc.get('//div').attr('class').value(), 'x');
  assert.equal(htmlDoc.get('//div').text(), 'a & b');
  assert.equal(htmlDoc.errors.length, 0);
  const fragmentDoc = libxmljs.parseHtmlFragment('<span>hi</span>');
  assert.equal(fragmentDoc.root().name(), 'span');
  assert.equal(fragmentDoc.toString(), '<span>hi</span>\n');
  assert.equal(fragmentDoc.errors.length, 0);
  assert.equal(libxmljs.Document.fromXml('<static/>').root().name(), 'static');
  assert.equal(libxmljs.Document.fromHtml('<p>static</p>').get('//p').text(), 'static');
  assert.equal(libxmljs.Document.fromHtmlFragment('<i>fragment</i>').root().name(), 'i');

  // Building and serializing documents, node classes and mutations.
  const built = new libxmljs.Document();
  built.node('root').node('child', 'content').attr({ id: 'a' }).parent().node('sibling');
  assert.equal(
    built.toString(),
    '<?xml version="1.0" encoding="UTF-8"?>\n<root>\n  <child id="a">content</child>\n  <sibling/>\n</root>\n',
  );
  assert.equal(
    built.toString({ declaration: false, format: false }),
    '<root><child id="a">content</child><sibling/></root>\n',
  );

  const nodeHolder = new libxmljs.Document();
  const nodeRoot = nodeHolder.node('root');
  nodeRoot.addChild(new libxmljs.Comment(nodeHolder, 'note'));
  nodeRoot.addChild(new libxmljs.ProcessingInstruction(nodeHolder, 'pi', 'data="1"'));
  nodeRoot.addChild(new libxmljs.Text(nodeHolder, 'body'));
  assert.deepEqual(nodeRoot.childNodes().map((node) => node.type()), ['comment', 'pi', 'text']);
  assert.equal(nodeRoot.toString(), '<root><!--note--><?pi data="1"?>body</root>');

  const mutated = libxmljs.parseXml('<root><a>1</a><b>2</b></root>');
  const elemA = mutated.get('//a');
  const elemB = mutated.get('//b');
  const inserted = elemA.addPrevSibling(elemB.clone());
  inserted.text('changed');
  elemA.replace('replaced');
  const added = elemB.addNextSibling(new libxmljs.Element(mutated, 'c', '3'));
  assert.equal(added.name(), 'c');
  elemB.remove();
  assert.equal(
    mutated.toString({ declaration: false, format: false }),
    '<root><b>changed</b>replaced<c>3</c></root>\n',
  );

  const attributes = libxmljs.parseXml('<root a="1" b="2"/>').root();
  assert.deepEqual(attributes.attrs().map((attribute) => [attribute.name(), attribute.value()]), [
    ['a', '1'],
    ['b', '2'],
  ]);
  attributes.attr('a', 'changed');
  attributes.attr('n', 5);
  assert.equal(attributes.attr('a').value(), 'changed');
  assert.equal(attributes.attr('n').value(), '5');

  const cdataDoc = libxmljs.parseXml('<root><![CDATA[abc]]></root>');
  assert.deepEqual(cdataDoc.root().childNodes().map((node) => [node.type(), node.text()]), [
    ['cdata', 'abc'],
  ]);
  const mergedDoc = libxmljs.parseXml('<root><![CDATA[abc]]></root>', { nocdata: true });
  assert.deepEqual(mergedDoc.root().childNodes().map((node) => [node.type(), node.text()]), [
    ['text', 'abc'],
  ]);
  mergedDoc.root().cdata('xyz');
  assert.ok(mergedDoc.toString().includes('<root>abc<![CDATA[xyz]]></root>'));

  const dtdDoc = libxmljs.parseXml('<!DOCTYPE root [<!ELEMENT root ANY>]><root/>');
  assert.deepEqual(dtdDoc.getDtd(), { name: 'root', externalId: null, systemId: null });

  // XML Schema, RELAX NG and Schematron validation.
  const xsd = libxmljs.parseXml(
    '<?xml version="1.0"?><xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">'
      + '<xs:element name="root"><xs:complexType><xs:sequence>'
      + '<xs:element name="item" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:schema>',
  );
  const xsdGood = libxmljs.parseXml('<root><item>ok</item></root>');
  const xsdBad = libxmljs.parseXml('<root><other>bad</other></root>');
  assert.equal(xsdGood.validate(xsd), true);
  assert.equal(xsdGood.validationErrors.length, 0);
  assert.equal(xsdBad.validate(xsd), false);
  assert.ok(xsdBad.validationErrors.length >= 1);

  const rng = libxmljs.parseXml(
    '<element name="root" xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<element name="item"><text/></element></element>',
  );
  const rngGood = libxmljs.parseXml('<root><item>ok</item></root>');
  const rngBad = libxmljs.parseXml('<root><other>bad</other></root>');
  assert.equal(rngGood.rngValidate(rng), true);
  assert.equal(rngGood.validationErrors.length, 0);
  assert.equal(rngBad.rngValidate(rng), false);
  assert.ok(rngBad.validationErrors.length >= 1);

  const schematron = libxmljs.parseXml(
    '<schema xmlns="http://www.ascc.net/xml/schematron"><pattern name="p">'
      + '<rule context="root"><assert test="item">must have item</assert></rule>'
      + '</pattern></schema>',
  );
  const schGood = libxmljs.parseXml('<root><item>ok</item></root>');
  const schBad = libxmljs.parseXml('<root><other>bad</other></root>');
  assert.equal(schGood.schematronValidate(schematron), true);
  assert.equal(schGood.validationErrors.length, 0);
  assert.equal(schBad.schematronValidate(schematron), false);
  assert.ok(schBad.validationErrors.length >= 1);
  assert.match(schBad.validationErrors[0].message, /must have item/);

  // SAX parser, push parser and transform stream.
  const saxEvents = [];
  const saxParser = new libxmljs.SaxParser({
    startDocument: () => saxEvents.push(['startDocument']),
    startElementNS: (...args) => saxEvents.push(['startElementNS', ...args]),
    characters: (chars) => saxEvents.push(['characters', chars]),
    cdata: (chars) => saxEvents.push(['cdata', chars]),
    comment: (chars) => saxEvents.push(['comment', chars]),
    endElementNS: (...args) => saxEvents.push(['endElementNS', ...args]),
    endDocument: () => saxEvents.push(['endDocument']),
    error: (message) => saxEvents.push(['error', message]),
  });
  assert.equal(
    saxParser.parseString('<root a="1"><child>hello</child><![CDATA[cd]]><!--cm--></root>'),
    true,
  );
  assert.deepEqual(saxEvents, [
    ['startDocument'],
    ['startElementNS', 'root', [['a', '', '', '1']], null, null, []],
    ['startElementNS', 'child', [], null, null, []],
    ['characters', 'hello'],
    ['endElementNS', 'child', null, null],
    ['cdata', 'cd'],
    ['comment', 'cm'],
    ['endElementNS', 'root', null, null],
    ['endDocument'],
  ]);

  const saxErrors = [];
  new libxmljs.SaxParser({
    startElementNS: () => {},
    error: (message) => saxErrors.push(message),
  }).parseString('<root><bad></root>');
  assert.ok(saxErrors.length >= 1);
  assert.match(saxErrors[0], /Opening and ending tag mismatch/);

  const pushed = [];
  const pushParser = new libxmljs.SaxPushParser({
    startElementNS: (name) => pushed.push(name),
    characters: (chars) => pushed.push(chars),
    error: (message) => pushed.push(`error:${message}`),
  });
  pushParser.push('<root><ch', false);
  pushParser.push('ild>hi</child></root>', true);
  assert.deepEqual(pushed, ['root', 'child', 'hi']);

  const transform = new libxmljs.SaxTransform();
  const transformNames = [];
  const transformChars = [];
  transform.on('startElementNS', (name) => transformNames.push(name));
  transform.on('characters', (chars) => transformChars.push(chars));
  const transformFinished = new Promise((resolvePromise, rejectPromise) => {
    transform.on('finish', resolvePromise);
    transform.on('error', rejectPromise);
  });
  const encoded = Buffer.from('<root>h\u00e9llo</root>', 'utf8');
  const split = encoded.indexOf(0xc3) + 1;
  transform.write(encoded.subarray(0, split));
  transform.write(encoded.subarray(split));
  transform.end();
  await transformFinished;
  assert.deepEqual(transformNames, ['root']);
  assert.equal(transformChars.join(''), 'h\u00e9llo');

  // TextWriter and libxml2 utility functions.
  const writer = new libxmljs.TextWriter();
  writer.startDocument('1.0', 'UTF-8');
  writer.startElementNS(null, 'root');
  writer.startAttributeNS(null, 'id');
  writer.writeString('7');
  writer.endAttribute();
  writer.startElementNS('ex', 'child', 'urn:example');
  writer.writeString('hi');
  writer.endElement();
  writer.endElement();
  writer.endDocument();
  assert.equal(
    writer.outputMemory(),
    '<?xml version="1.0" encoding="UTF-8"?>\n'
      + '<root id="7"><ex:child xmlns:ex="urn:example">hi</ex:child></root>\n',
  );
  assert.equal(writer.outputMemory(), '');
  assert.ok(libxmljs.memoryUsage() > 0);
  assert.ok(libxmljs.nodeCount() >= 0);

  // ESM entry point.
  const esm = await import(pathToFileURL(join(packageDir, 'dist', 'index.mjs')).href);
  assert.equal(typeof esm.parseXml, 'function');
  assert.equal(esm.version, libxmljs.version);
  assert.equal(esm.parseXml('<esm><x>1</x></esm>').get('//x').text(), '1');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeAddon: true,
      xmlParsing: true,
      xpath: true,
      namespaces: true,
      errorRecovery: true,
      htmlParsing: true,
      documentBuilding: true,
      mutations: true,
      validation: ['xsd', 'relaxng', 'schematron'],
      sax: true,
      saxPush: true,
      saxTransform: true,
      textWriter: true,
      utilities: true,
      esm: true,
    },
    assets: [],
  };
}
