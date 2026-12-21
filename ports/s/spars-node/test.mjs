import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = "@spars/node";
const portPackage = "@ohos-npm-ports/spars-node";

function makeDocument(NativeDocument, words, spaces = words.map((_, index) => index < words.length - 1)) {
  let text = '';
  const tokens = words.map((word, index) => {
    const start = Buffer.byteLength(text);
    const idx = [...text].length;
    text += word;
    const end = Buffer.byteLength(text);
    const whitespace = spaces[index];
    if (whitespace) text += ' ';
    return { start, end, idx, whitespace, norm: word.toLowerCase() };
  });
  return NativeDocument.fromSnapshot(JSON.stringify({
    format_version: 1,
    document: { text, tokens },
  }));
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const spars = requirePackage(upstream);
  assert.equal(spars.__napiBindingTarget, 'native');
  for (const name of [
    'Model', 'ModelStore', 'NativeDocument', 'NativeSpan', 'NativeToken',
    'PhraseMatcher', 'TokenMatcher', 'DependencyMatcher', 'EntityRuler',
    'SpanRuler', 'loadModel', 'downloadModel', 'reportedNativeMemory',
    'configureExecution', 'configureInputLimits', 'isSparsError',
    'isOfficialModelName',
  ]) {
    assert.equal(typeof spars[name], 'function', `missing export: ${name}`);
  }
  assert.equal(spars.isOfficialModelName('en_core_web_sm'), true);
  assert.equal(spars.isOfficialModelName('not_a_model'), false);
  assert.equal(spars.isSparsError(new Error('plain')), false);
  assert.ok(typeof spars.reportedNativeMemory() === 'number');
  assert.ok(spars.reportedNativeMemory() >= 0);

  if (process.platform === 'openharmony') {
    const addonPath = join(packageDir, 'spars-node.openharmony-arm64.node');
    assert.ok(existsSync(addonPath), 'missing OpenHarmony arm64 native addon');
    assert.ok(statSync(addonPath).size > 0, 'OpenHarmony arm64 native addon is empty');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/spars-node.openharmony-arm64.node')),
      `the packaged OpenHarmony addon was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const {
    NativeDocument,
    PhraseMatcher,
    TokenMatcher,
    DependencyMatcher,
    EntityRuler,
    SpanRuler,
    ModelStore,
    loadModel,
    configureExecution,
    configureInputLimits,
  } = spars;

  const doc = makeDocument(
    NativeDocument,
    ['Café', 'works', 'in', 'London', '.'],
    [true, true, true, false, false],
  );
  assert.equal(doc.text, 'Café works in London.');
  assert.equal(doc.length, 5);
  assert.equal(doc.utf16Length, doc.text.length);
  assert.equal(doc.token(0).text, 'Café');
  assert.equal(doc.span(0, 2).text, 'Café works');
  assert.equal(doc.token(0).index, 0);
  assert.equal(doc.token(0).head(), null);
  assert.equal(doc.sentenceViews(), null);
  assert.throws(() => doc.token(5), (error) => error.code === 'SPARS_BOUNDS');
  assert.throws(() => doc.span(3, 2), (error) => error.code === 'SPARS_BOUNDS');
  const originalSnapshot = doc.toSnapshot();
  assert.equal(NativeDocument.fromSnapshot(originalSnapshot).toSnapshot(), originalSnapshot);
  assert.deepEqual(NativeDocument.fromSnapshot(originalSnapshot).toObject(), doc.toObject());

  const tagged = doc.withEntities({
    entities: [{ start: 0, end: 2, label: 'ORG' }],
    default: 'outside',
  });
  assert.deepEqual(tagged.toObject().entities, [{ start: 0, end: 2, label: 'ORG', id: '' }]);
  assert.equal(tagged.token(0).annotations().entityIob, 'B');
  assert.equal(tagged.token(1).annotations().entityType, 'ORG');
  assert.equal(doc.toSnapshot(), originalSnapshot);
  assert.throws(
    () => doc.withEntities({ entities: [{ start: 0, end: 99, label: 'X' }] }),
    (error) => error.code === 'SPARS_BOUNDS',
  );

  const grouped = doc.withSpanGroup('custom', {
    name: 'gazetteer',
    attrs: { source: 'port-test', tags: ['a', 'b'] },
    spans: [{ start: 0, end: 2, label: 'ORG', id: 'org-1' }],
  });
  assert.equal(doc.toSnapshot(), originalSnapshot);
  assert.deepEqual(grouped.toObject().spanGroups, [{
    key: 'custom',
    name: 'gazetteer',
    attrs: { source: 'port-test', tags: ['a', 'b'] },
    spans: [{ start: 0, end: 2, label: 'ORG', id: 'org-1' }],
  }]);
  assert.deepEqual(grouped.withoutSpanGroup('custom').toObject().spanGroups, []);
  assert.deepEqual(NativeDocument.fromSnapshot(grouped.toSnapshot()).toObject(), grouped.toObject());

  const phrase = new PhraseMatcher('LOWER');
  phrase.add('ritz', [makeDocument(NativeDocument, ['the', 'ritz'])]);
  assert.equal(phrase.size, 1);
  assert.deepEqual(
    await phrase.findMatches(makeDocument(NativeDocument, ['The', 'Ritz'])),
    [{ rule: 'ritz', start: 0, end: 2 }],
  );

  const token = new TokenMatcher();
  token.add('alice', [{
    tokens: [{
      constraints: [{ attribute: 'text', predicate: { kind: 'equals', value: 'Alice' } }],
      repetition: { kind: 'once' },
    }],
  }]);
  assert.deepEqual(
    await token.findMatches(makeDocument(NativeDocument, ['Alice', 'works'])),
    [{ rule: 'alice', start: 0, end: 1 }],
  );

  const dependencyDoc = NativeDocument.fromSnapshot(JSON.stringify({
    format_version: 1,
    document: {
      text: 'a b',
      tokens: [
        { start: 0, end: 1, idx: 0, whitespace: true, norm: 'a', head: 1, dep: 'dep' },
        { start: 2, end: 3, idx: 2, whitespace: false, norm: 'b', head: 1, dep: 'ROOT' },
      ],
      sentences: null,
      entities: null,
      noun_chunks: null,
    },
  }));
  const dependency = new DependencyMatcher();
  dependency.add('subject', [{
    nodes: [
      { id: 'verb', constraints: [] },
      {
        id: 'subject',
        constraints: [{ attribute: 'dep', predicate: { kind: 'equals', value: 'dep' } }],
        link: { left: 'verb', relation: '>' },
      },
    ],
  }]);
  assert.deepEqual(
    await dependency.findMatches(dependencyDoc),
    [{ rule: 'subject', tokens: [1, 0] }],
  );

  const acme = {
    tokens: [{
      constraints: [{ attribute: 'lower', predicate: { kind: 'equals', value: 'acme' } }],
      repetition: { kind: 'once' },
    }],
  };
  const entityRuler = new EntityRuler();
  entityRuler.add([{ label: 'ORG', id: 'acme', tokens: acme }]);
  const ruled = await entityRuler.annotate(makeDocument(NativeDocument, ['Acme', 'rocks']));
  assert.deepEqual(ruled.toObject().entities, [{ start: 0, end: 1, label: 'ORG', id: 'acme' }]);

  const spanRuler = new SpanRuler({ annotateEntities: true });
  spanRuler.add([
    { label: 'ORG', id: 'acme', tokens: acme },
    { label: 'ORG', id: '', phrase: makeDocument(NativeDocument, ['Acme', 'Corp']) },
  ]);
  const spanInput = makeDocument(NativeDocument, ['Acme', 'Corp', 'rocks']);
  assert.deepEqual(await spanRuler.findMatches(spanInput), [
    { start: 0, end: 1, label: 'ORG', id: 'acme' },
    { start: 0, end: 2, label: 'ORG', id: '' },
  ]);
  const spanRuled = (await spanRuler.annotate(spanInput)).toObject();
  assert.deepEqual(spanRuled.spanGroups, [{
    key: 'ruler',
    name: 'ruler',
    attrs: {},
    spans: [
      { start: 0, end: 1, label: 'ORG', id: 'acme' },
      { start: 0, end: 2, label: 'ORG', id: '' },
    ],
  }]);
  assert.deepEqual(spanRuled.entities, [{ start: 0, end: 2, label: 'ORG', id: '' }]);

  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'spars-node-port-')));
  try {
    const root = join(workDir, 'models');
    const installed = join(root, 'installed');
    mkdirSync(installed, { recursive: true });
    const store = new ModelStore(root);
    await store.register('example', installed);
    const resolvedPath = await store.resolve('example');
    const actual = statSync(resolvedPath);
    const expected = statSync(installed);
    assert.deepEqual([actual.dev, actual.ino], [expected.dev, expected.ino]);
    await assert.rejects(
      store.resolve('missing'),
      (error) => spars.isSparsError(error) && error.code === 'SPARS_IO',
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  assert.throws(() => configureExecution({ maxActive: 0, maxQueued: 0 }), RangeError);
  configureExecution({ maxActive: 1, maxQueued: 0 });
  configureExecution(null);
  assert.throws(
    () => configureInputLimits({ maxTextLength: 1, maxBatchSize: 1, maxBatchTextLength: 1.5 }),
    RangeError,
  );
  configureInputLimits({ maxTextLength: 16, maxBatchSize: 1, maxBatchTextLength: 32 });
  configureInputLimits(null);
  await assert.rejects(
    loadModel(join(workDir, 'absent-model')),
    (error) => spars.isSparsError(error) && error.code === 'SPARS_IO',
  );

  const cli = join(packageDir, 'bin', 'spars.mjs');
  const help = run(process.execPath, [cli, '--help'], { capture: true });
  assert.match(help.stdout, /spars download MODEL/);
  const invalid = run(process.execPath, [cli, 'download', 'unknown_model'], {
    capture: true,
    allowExitCodes: [1],
  });
  assert.match(invalid.stderr, /Unknown model unknown_model/);

  return {
    result: {
      binding: spars.__napiBindingTarget,
      openharmonyAddon: process.platform === 'openharmony',
      snapshots: true,
      entities: true,
      spanGroups: true,
      matchers: true,
      rulers: true,
      modelStore: true,
      cli: true,
    },
    assets: [],
  };
}
