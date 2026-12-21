// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 0.1.3 declares optional native packages only for Linux and macOS and publishes no Windows binding; this port adds the source-built OpenHarmony arm64 addon.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'marxml';
const portPackage = '@ohos-npm-ports/marxml';
const nativeBinary = 'marxml.openharmony-arm64.node';

function verifyLoaders(packageRoot, version) {
  const source = readFileSync(join(packageRoot, 'index.js'), 'utf8');
  assert.match(source, /process\.platform === 'openharmony'/);
  assert.ok(source.includes("require('./marxml.openharmony-arm64.node')"));
  const branchStart = source.indexOf("process.platform === 'openharmony'");
  assert.notEqual(branchStart, -1);
  const bindingBranch = source.slice(branchStart, branchStart + 2500);
  assert.ok(bindingBranch.includes('marxml-openharmony-arm64'));
  assert.ok(bindingBranch.includes(version));
}

export default async function test({
  projectDir,
  run,
  mode,
  version,
  revision,
}) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'].import, './marxml.mjs');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary));
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name.startsWith('marxml-')) assert.equal(range, version, name);
    }
  }

  const api = await import(pathToFileURL(join(packageDir, 'marxml.mjs')).href);
  assert.equal(typeof api.parse, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
      file.replaceAll('\\', '/'),
    );
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not load the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const source =
    'Intro\n<phase id="1" status="open">\n  <task id="1.1" status="todo">first</task>\n  <task id="1.2" status="done">second</task>\n</phase>\nOutro';
  const doc = api.parse(source);
  assert.equal(doc.raw, source);
  assert.equal(doc.elements.length, 1);
  const phase = doc.elements[0];
  assert.equal(phase.tag, 'phase');
  assert.equal(phase.attrs.id, '1');
  assert.equal(phase.attrs.status, 'open');
  assert.equal(phase.selfClosing, false);
  assert.equal(phase.children.length, 2);
  assert.equal(phase.children[0].tag, 'task');
  assert.equal(phase.children[0].attrs.id, '1.1');
  assert.equal(phase.children[0].content, 'first');
  assert.equal(phase.children[1].attrs.status, 'done');
  assert.equal(phase.loc.start.line, 2);
  assert.equal(phase.loc.start.offset, 6);

  const selfClosed = api.parse('<spacer/>');
  assert.equal(selfClosed.elements[0].selfClosing, true);
  assert.equal(selfClosed.elements[0].content, '');
  assert.throws(() => api.parse('<unclosed'), /./);

  assert.deepEqual(
    doc.select('task').map((task) => task.attrs.id),
    ['1.1', '1.2'],
  );
  assert.deepEqual(
    doc.select('task[status="todo"]').map((task) => task.attrs.id),
    ['1.1'],
  );
  assert.deepEqual(
    doc.select('task[id^="1."]').map((task) => task.attrs.id),
    ['1.1', '1.2'],
  );
  assert.deepEqual(
    doc.select('phase task').map((task) => task.attrs.id),
    ['1.1', '1.2'],
  );
  assert.equal(doc.select('task[status="missing"]').length, 0);
  assert.throws(() => doc.select('task['), /./);

  assert.equal(
    doc.updateAttrs('task[status="todo"]', [{ name: 'status', value: 'done' }]),
    'Intro\n<phase id="1" status="open">\n  <task id="1.1" status="done">first</task>\n  <task id="1.2" status="done">second</task>\n</phase>\nOutro',
  );
  assert.equal(
    doc.updateAttrs('task[id="1.1"]', [{ name: 'owner', value: 'port' }]),
    'Intro\n<phase id="1" status="open">\n  <task id="1.1" status="todo" owner="port">first</task>\n  <task id="1.2" status="done">second</task>\n</phase>\nOutro',
  );
  assert.equal(doc.updateAttrs('phase', [{ name: 'status', value: 'closed' }]).includes('phase id="1" status="closed"'), true);
  assert.equal(doc.updateAttrs('missing', [{ name: 'x', value: 'y' }]), source);
  assert.throws(() => doc.updateAttrs('task', [{ name: '1bad', value: 'x' }]), /./);
  assert.throws(
    () =>
      doc.updateAttrs('task', [
        { name: 'id', value: 'a' },
        { name: 'id', value: 'b' },
      ]),
    /./,
  );

  assert.equal(doc.replaceContent('task[id="1.1"]', '<b>raw</b>'), 'Intro\n<phase id="1" status="open">\n  <task id="1.1" status="todo"><b>raw</b></task>\n  <task id="1.2" status="done">second</task>\n</phase>\nOutro');
  assert.equal(selfClosed.replaceContent('spacer', 'ignored'), '<spacer/>');
  assert.equal(
    doc.replaceText('task[id="1.1"]', '<not-a-tag> & "quote"'),
    'Intro\n<phase id="1" status="open">\n  <task id="1.1" status="todo">&lt;not-a-tag&gt; &amp; "quote"</task>\n  <task id="1.2" status="done">second</task>\n</phase>\nOutro',
  );
  assert.equal(
    doc.replaceText('task[id="1.1"]', '</task><evil/>'),
    'Intro\n<phase id="1" status="open">\n  <task id="1.1" status="todo">&lt;/task&gt;&lt;evil/&gt;</task>\n  <task id="1.2" status="done">second</task>\n</phase>\nOutro',
  );

  const note = api.parse('<note>foo foo</note>');
  assert.equal(note.replaceInContent('note', 'foo', 'bar'), '<note>bar bar</note>');
  assert.equal(note.replaceInContent('note', /foo/g, 'bar'), '<note>bar bar</note>');
  assert.equal(api.parse('<note>FOO foo</note>').replaceInContent('note', /foo/gi, 'bar'), '<note>bar bar</note>');
  assert.equal(api.parse('<note>line1\nline2</note>').replaceInContent('note', /^line/gm, 'row'), '<note>row1\nrow2</note>');
  assert.equal(note.replaceInContent('note', { source: 'foo', flags: 'i' }, 'baz'), '<note>baz baz</note>');
  assert.throws(() => note.replaceInContent('note', '[', 'x'), /./);

  assert.equal(api.parse('intro\n<task/>\noutro').toXml(), '<task/>');
  assert.equal(api.parse('<root><a/><b/></root>').toXml({ pretty: true }), '<root>\n  <a/>\n  <b/>\n</root>');
  const json = api.parse('<task id="1"/>').toJson();
  assert.ok(Array.isArray(json));
  assert.equal(json[0].tag, 'task');
  assert.equal(json[0].attrs.id, '1');
  assert.equal(json[0].selfClosing, true);

  const validDoc = api.parse('<task id="1" status="todo">write tests<status>todo</status></task>');
  const schema = {
    task: {
      attrs: {
        id: { kind: 'string', required: true },
        status: { kind: 'enum', values: ['todo', 'done'] },
      },
      childrenRequired: ['status'],
      contentRequired: true,
    },
  };
  const validReport = validDoc.validate(schema);
  assert.equal(validReport.valid, true);
  assert.deepEqual(validReport.errors, []);

  const missingAttr = api.parse('<task status="todo"/>').validate(schema);
  assert.equal(missingAttr.valid, false);
  assert.ok(missingAttr.errors.some((error) => error.kind === 'missing_attr' && error.tag === 'task' && error.line === 1));

  const invalidEnum = api.parse('<task id="1" status="bogus"/>').validate(schema);
  assert.equal(invalidEnum.valid, false);
  assert.ok(invalidEnum.errors.some((error) => error.kind === 'invalid_attr' && error.tag === 'task'));

  const missingChild = api.parse('<task id="1" status="todo">body</task>').validate(schema);
  assert.ok(missingChild.errors.some((error) => error.kind === 'missing_child' && error.tag === 'task'));

  const unexpectedChild = api.parse('<task id="1" status="todo">body<extra/></task>').validate({
    task: {
      childrenRequired: ['status'],
      childrenOptional: [],
      childrenExclusive: true,
    },
  });
  assert.ok(unexpectedChild.errors.some((error) => error.kind === 'unexpected_child' && error.tag === 'task'));

  const regexReport = api.parse('<task id="abc"/>').validate({
    task: { attrs: { id: { kind: 'regex', pattern: '^[0-9]+$' } } },
  });
  assert.ok(regexReport.errors.some((error) => error.kind === 'invalid_attr'));
  assert.throws(
    () => api.parse('<task id="1"/>').validate({ task: { attrs: { id: { kind: 'regex', pattern: '[' } } } }),
    /./,
  );

  const reused = api.parse('<task id="1" status="todo"/>');
  assert.equal(reused.select('task').length, 1);
  assert.equal(reused.updateAttrs('task', [{ name: 'status', value: 'done' }]), '<task id="1" status="done"/>');
  assert.equal(reused.toXml(), '<task id="1" status="todo"/>');
  assert.equal(reused.raw, '<task id="1" status="todo"/>');

  const probe = run(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      [
        "import { parse } from 'marxml';",
        "const doc = parse('<task id=\"cli\" status=\"todo\">probe</task>');",
        "console.log(JSON.stringify({ raw: doc.raw, updated: doc.updateAttrs('task', [{ name: 'status', value: 'done' }]) }));",
      ].join('\n'),
    ],
    { cwd: projectDir, capture: true },
  );
  const probeResult = JSON.parse(probe.stdout.trim());
  assert.equal(probeResult.raw, '<task id="cli" status="todo">probe</task>');
  assert.equal(probeResult.updated, '<task id="cli" status="done">probe</task>');

  if (mode === 'overrides') verifyLoaders(packageDir, version);

  return {
    result: {
      imported: true,
      directImport: true,
      nativeLoaded: true,
      parse: true,
      selectors: true,
      attributes: true,
      contentReplacement: true,
      textEscaping: true,
      regexReplacement: true,
      serialization: true,
      jsonTree: true,
      validation: {
        valid: validReport.valid,
        missingAttr: missingAttr.errors[0].kind,
        invalidEnum: invalidEnum.errors.find((error) => error.kind === 'invalid_attr').kind,
        missingChild: missingChild.errors.find((error) => error.kind === 'missing_child').kind,
        unexpectedChild: unexpectedChild.errors.find((error) => error.kind === 'unexpected_child').kind,
        regexRejected: true,
      },
      handleReuse: true,
      cliProbe: probeResult,
      esmImport: true,
    },
    assets: [],
  };
}
