import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@gitsheets/core-napi';
const portPackage = '@ohos-npm-ports/gitsheets-core-napi';
const nativeBinary = 'gitsheets-core.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.equal(header[0], 0x7f, 'binding is not ELF');
  assert.equal(header[1], 0x45, 'binding is not ELF');
  assert.equal(header[2], 0x4c, 'binding is not ELF');
  assert.equal(header[3], 0x46, 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
}

export default async function test({
  projectDir,
  requirePackage,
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
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding',
    );
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /case 'openharmony':/);
    assert.ok(loader.includes("require('./gitsheets-core.openharmony-arm64.node')"));
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'version'), 'version script must be removed');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'artifacts'), 'artifacts script must be removed');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name.startsWith('@gitsheets/core-napi-')) {
        assert.equal(range, version, `optionalDependencies["${name}"] must keep the upstream version`);
      }
    }
  }

  const binding = requirePackage(upstream);
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(
    loadedBindings.some((file) => file.includes('gitsheets-core')),
    `gitsheets-core native binding was not loaded: ${loadedBindings.join(', ')}`,
  );
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(
      loadedBindings.includes(join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  for (const name of [
    'roundtrip',
    'parseRecords',
    'serializeRecords',
    'renderPathsBatch',
    'validateBatch',
    'canonicalContractHash',
    'runComparator',
    'collatorSort',
    'recordRead',
    'recordWrite',
    'recordDelete',
    'recordList',
    'writeBlob',
    'recordQuery',
    'recordAggregate',
    'createPatch',
    'applyMergePatch',
    'diffRecords',
    'coreDiscoverSheets',
    'coreCheckValidators',
    'sheetConfigCheck',
    'markdownSerialize',
    'markdownNormalizeBody',
    'markdownParse',
    'markdownParseHeaderOnly',
    'markdownExtractH1',
    'markdownRewriteH1',
    'simulateCoreError',
  ]) {
    assert.equal(typeof binding[name], 'function', `missing public export ${name}`);
  }
  for (const name of ['CompiledDefinition', 'CompiledSortPlan', 'CoreTransaction']) {
    assert.equal(typeof binding[name], 'function', `missing public class ${name}`);
  }
  for (const name of [
    'GitsheetsError',
    'ConfigError',
    'ValidationError',
    'TransactionError',
    'IndexError',
    'RefError',
    'PathTemplateError',
    'NotFoundError',
    'ContractError',
    'AggregationError',
  ]) {
    assert.equal(typeof binding[name], 'function', `missing error class ${name}`);
  }

  const date = new Date('2021-06-15T10:30:00.000Z');
  const [roundtripped] = binding.roundtrip([
    {
      int: 42,
      big: 9007199254740993n,
      float: 1.5,
      bool: true,
      text: 'hello',
      at: date,
      nested: { z: 1, a: [1, 'two'] },
      dropped: null,
    },
  ]);
  assert.equal(roundtripped.int, 42);
  assert.equal(roundtripped.big, 9007199254740993n);
  assert.equal(roundtripped.float, 1.5);
  assert.equal(roundtripped.bool, true);
  assert.equal(roundtripped.text, 'hello');
  assert.ok(roundtripped.at instanceof Date);
  assert.equal(roundtripped.at.getTime(), date.getTime());
  assert.deepEqual(roundtripped.nested, { z: 1, a: [1, 'two'] });
  assert.ok(!Object.hasOwn(roundtripped, 'dropped'));
  assert.throws(
    () => binding.roundtrip([{ list: [null] }]),
    (err) => err.code === 'invalid_arg' || /null/i.test(err.message),
  );

  const [canonical] = binding.serializeRecords([
    { slug: 'jane', legacyId: 31618, email: 'jane@x.org' },
  ]);
  assert.equal(canonical, 'email = "jane@x.org"\nlegacyId = 31618\nslug = "jane"\n');
  const parsedRecords = binding.parseRecords([canonical]);
  assert.equal(binding.serializeRecords(parsedRecords)[0], canonical);
  assert.throws(
    () => binding.parseRecords(['not = = toml\n']),
    (err) => err instanceof binding.ConfigError && err.code === 'config_invalid',
  );
  assert.throws(
    () => binding.simulateCoreError('validation_failed'),
    (err) =>
      err instanceof binding.ValidationError &&
      err instanceof binding.GitsheetsError &&
      err.code === 'validation_failed' &&
      Array.isArray(err.issues) &&
      err.issues.length > 0,
  );
  assert.throws(
    () => binding.simulateCoreError('index_unique_conflict'),
    (err) =>
      err instanceof binding.IndexError &&
      err.code === 'index_unique_conflict' &&
      Array.isArray(err.conflictingPaths),
  );

  const renderedPaths = binding.renderPathsBatch(
    '${{ publishedAt: YYYY/MM }}/${{ slug.toLowerCase() }}',
    [{ publishedAt: new Date('2026-03-09T12:00:00Z'), slug: 'POST' }],
  );
  assert.deepEqual(renderedPaths, ['2026/03/post']);
  const compiled = new binding.CompiledDefinition(
    '${{ domain }}/${{ slug.toUpperCase() }}',
    'return a - b;',
  );
  assert.equal(compiled.renderPath({ domain: 'af.mil', slug: 'jane' }), 'af.mil/JANE');
  assert.equal(compiled.componentCount(), 2);
  assert.equal(compiled.snippetCount(), 2);
  assert.ok(compiled.fieldNames().includes('domain'));
  assert.ok(compiled.compare(1, 2) < 0);
  assert.ok(compiled.compare(2, 1) > 0);
  assert.throws(
    () => binding.renderPathsBatch('${{ slug }}', [{ slug: 'a:b' }]),
    (err) => err instanceof binding.PathTemplateError && err.code === 'path_invalid_chars',
  );

  const schema = {
    type: 'object',
    required: ['slug', 'email'],
    additionalProperties: false,
    properties: {
      slug: { type: 'string', pattern: '^[a-z0-9-]+$' },
      email: { type: 'string', format: 'email' },
    },
  };
  const validation = binding.validateBatch(schema, [
    { slug: 'jane', email: 'jane@example.org' },
    { slug: 'BAD', email: 'not-an-email', extra: 1 },
  ]);
  assert.deepEqual(validation[0], []);
  const validationCodes = validation[1].map((issue) => issue.code).sort();
  assert.ok(validationCodes.includes('pattern'));
  assert.ok(validationCodes.includes('format'));
  assert.ok(validationCodes.includes('additionalProperties'));

  const words = ['Banana', 'apple', '10', '2', 'a-b', 'ab'];
  const sortedStrings = binding.collatorSort(words);
  const expectedSorted = [...words].sort((a, b) =>
    a.localeCompare(b, undefined, {
      sensitivity: 'base',
      ignorePunctuation: true,
      numeric: true,
    }),
  );
  assert.deepEqual(sortedStrings, expectedSorted);

  const contractData = {
    $id: 'https://example.com/people/v1',
    type: 'object',
    required: ['email'],
  };
  const contractHash = binding.canonicalContractHash(contractData);
  assert.match(contractHash, /^[0-9a-f]{64}$/);
  assert.equal(binding.canonicalContractHash(JSON.stringify(contractData), 'json'), contractHash);
  assert.equal(
    binding.canonicalContractHash(binding.serializeRecords([contractData])[0], 'toml'),
    contractHash,
  );

  const markdown = binding.markdownSerialize(
    { slug: 'hello', title: 'Hello, world', body: '# Hello, world\n\nBody text' },
    'body',
    'title',
  );
  const parsedMarkdown = binding.markdownParse(markdown, 'body', 'title');
  assert.equal(parsedMarkdown.slug, 'hello');
  assert.equal(parsedMarkdown.title, 'Hello, world');
  assert.ok(parsedMarkdown.body.includes('Body text'));
  assert.equal(binding.markdownParseHeaderOnly(markdown, 'body').body, undefined);
  assert.equal(binding.markdownExtractH1('# Hello   '), 'Hello');
  assert.equal(binding.markdownRewriteH1('No heading', 'Title'), '# Title\n\nNo heading');
  const normalizedBody = binding.markdownNormalizeBody('## Heading\n\n* item');
  assert.equal(binding.markdownNormalizeBody(normalizedBody), normalizedBody);

  const workDir = mkdtempSync(join(tmpdir(), 'gitsheets-core-napi-test-'));
  let transactionState;
  try {
    run('git', ['init', '-q', '-b', 'main', workDir]);
    run('git', ['-C', workDir, 'config', 'user.name', 'Port Test']);
    run('git', ['-C', workDir, 'config', 'user.email', 'port@example.org']);
    mkdirSync(join(workDir, '.gitsheets'), { recursive: true });
    writeFileSync(
      join(workDir, '.gitsheets', 'people.toml'),
      "[gitsheet]\npath = '${{ slug }}'\nroot = 'people'\n",
    );
    run('git', ['-C', workDir, 'add', '.gitsheets/people.toml']);
    run('git', ['-C', workDir, 'commit', '-q', '-m', 'init']);

    const gitDir = join(workDir, '.git');
    const options = {
      parent: undefined,
      branch: undefined,
      author: { name: 'Jane Doe', email: 'jane@example.org' },
      committer: undefined,
      message: 'people: add jane',
      trailers: undefined,
      timeSeconds: 1700000000,
      offsetMinutes: -300,
    };

    const tx = binding.CoreTransaction.begin(gitDir, options);
    let commitHash;
    try {
      tx.openSheet('people', '.gitsheets/people.toml', '.', '');
      tx.prepareUpsert('people', { slug: 'jane', email: 'jane@example.org' });
      tx.stageUpsert('people');
      commitHash = tx.finalize().commitHash;
    } catch (err) {
      tx.discard();
      throw err;
    }
    assert.match(commitHash, /^[0-9a-f]{40}$/);
    assert.equal(
      run('git', ['--git-dir', gitDir, 'log', '-1', '--format=%H'], { capture: true }).stdout.trim(),
      commitHash,
    );
    const recordText = run(
      'git',
      ['--git-dir', gitDir, 'show', `${commitHash}:people/jane.toml`],
      { capture: true },
    ).stdout;
    assert.equal(recordText, 'email = "jane@example.org"\nslug = "jane"\n');

    const tx2 = binding.CoreTransaction.begin(gitDir, options);
    let secondCommitHash = null;
    try {
      tx2.openSheet('people', '.gitsheets/people.toml', '.', '');
      tx2.prepareUpsert('people', { slug: 'jane', email: 'jane@example.org' });
      tx2.stageUpsert('people');
      secondCommitHash = tx2.finalize().commitHash ?? null;
    } catch (err) {
      tx2.discard();
      throw err;
    }
    assert.equal(secondCommitHash, null);

    const listed = binding.recordList(gitDir, 'HEAD', 'people');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].path, 'jane');
    assert.equal(listed[0].record.email, 'jane@example.org');

    transactionState = {
      committed: true,
      canonicalRecord: recordText,
      noop: true,
      listed: listed.length,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      canonicalToml: canonical,
      roundtrip: true,
      typedErrors: true,
      path: renderedPaths[0],
      compiledDefinition: true,
      validationIssues: validationCodes,
      collatorSorted: sortedStrings,
      contractHash,
      markdown: true,
      transaction: transactionState,
      nativeBinding: true,
    },
    assets: [],
  };
}
