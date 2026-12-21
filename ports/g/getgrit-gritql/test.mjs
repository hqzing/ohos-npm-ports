import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@getgrit/gritql';
const portPackage = '@ohos-npm-ports/getgrit-gritql';

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const pkgPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, '__generated__/index.js');

  if (mode === 'overrides') {
    const binding = join(dirname(pkgPath), '__generated__', 'gritql.openharmony-arm64.node');
    if (process.platform === 'openharmony') {
      const header = readFileSync(binding).subarray(0, 20);
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
      assert.equal(header[5], 1);
      assert.equal(header.readUInt16LE(18), 183);
    }
  }

  const workDir = mkdtempSync(join(tmpdir(), 'getgrit-gritql-test-'));
  const previousGlobal = process.env.GRIT_GLOBAL_DIR;
  const globalDir = join(workDir, '.grit');
  process.env.GRIT_GLOBAL_DIR = globalDir;
  mkdirSync(join(globalDir, '.gritmodules', 'github.com', 'getgrit', 'stdlib'), { recursive: true });
  writeFileSync(join(globalDir, 'grit.yaml'), 'version: 0.0.1\npatterns: []\n');

  try {
    const { QueryBuilder, JsResolvedBinding, SearchOutputOptions } = requirePackage(upstream);
    assert.equal(typeof QueryBuilder, 'function');
    assert.equal(typeof JsResolvedBinding, 'function');
    assert.equal(SearchOutputOptions.AbsolutePaths, 'AbsolutePaths');
    assert.equal(SearchOutputOptions.RelativePaths, 'RelativePaths');

    const file = {
      path: 'test.js',
      content: 'console.log("hello")\nconsole.log("world")',
    };

    const rewrite = new QueryBuilder('js"console.log($msg)" => js"console.error($msg)"');
    const rewritten = await rewrite.applyToFile(file);
    assert.ok(rewritten);
    assert.equal(rewritten.path, 'test.js');
    assert.equal(rewritten.content, 'console.error("hello")\nconsole.error("world")');

    // Filter callbacks hold a N-API thread-safe function open until process exit,
    // so exercise the callback API and JsResolvedBinding methods in a child Node
    // process that exits explicitly after its assertions pass.
    const callbackOut = join(workDir, 'callback.json');
    const callbackScript = `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const gritql = require(process.env.GRITQL_TEST_PACKAGE);
(async () => {
  const file = { path: 'test.js', content: 'console.log("hello")\\nconsole.log("world")' };
  const query = new gritql.QueryBuilder('js"console.log($msg)"');
  const texts = [];
  let message = null;
  query.filter((binding) => {
    assert.ok(binding instanceof gritql.JsResolvedBinding);
    assert.equal(binding.filename(), 'test.js');
    const text = binding.text();
    const range = binding.range();
    message = binding.var('$msg');
    assert.ok(text.includes('console.log'));
    assert.ok(range && range.start.line >= 1 && range.end.line >= range.start.line);
    assert.equal(typeof message, 'string');
    texts.push(text);
    binding.insertAfter('\\n^^^inserted^^^');
    return true;
  });
  const result = await query.applyToFile(file);
  assert.ok(result);
  assert.equal(texts.length, 2);
  assert.equal(result.content, 'console.log("hello")\\n^^^inserted^^^\\nconsole.log("world")\\n^^^inserted^^^');
  fs.writeFileSync(process.env.GRITQL_TEST_OUT, JSON.stringify({ texts, message }));
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;
    run(process.execPath, ['-e', callbackScript], {
      cwd: projectDir,
      capture: true,
      env: {
        GRITQL_TEST_PACKAGE: dirname(pkgPath),
        GRITQL_TEST_OUT: callbackOut,
        GRIT_GLOBAL_DIR: globalDir,
      },
    });
    const callbackData = JSON.parse(readFileSync(callbackOut, 'utf8'));
    assert.equal(callbackData.texts.length, 2);
    assert.equal(callbackData.message, '"world"');

    const replacementQuery = new QueryBuilder('js"console.log($msg)"');
    replacementQuery.setReplacement('console.log(REPLACED)');
    const replaced = await replacementQuery.applyToFile(file);
    assert.equal(replaced.content, 'console.log(REPLACED)\nconsole.log(REPLACED)');

    const insertionQuery = new QueryBuilder('js"console.log($msg)"');
    insertionQuery.addInsertion('\n<<inserted>>');
    const withInsertion = await insertionQuery.applyToFile(file);
    assert.equal(
      withInsertion.content,
      'console.log("hello")\n<<inserted>>\nconsole.log("world")\n<<inserted>>',
    );

    const noMatchQuery = new QueryBuilder('js"console.loud($msg)" => js"console.error($msg)"');
    assert.equal(await noMatchQuery.applyToFile(file), null);

    const project = join(workDir, 'project');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'match.js'), 'console.log("hello")\n');
    writeFileSync(join(project, 'other.js'), 'const answer = 42;\n');

    const searchQuery = new QueryBuilder('js"console.log($msg)"');
    const relative = await searchQuery.run({
      targetPaths: [project],
      stepId: 'test',
      outputFormat: SearchOutputOptions.RelativePaths,
    });
    const absolute = await searchQuery.run({ targetPaths: [project], stepId: 'test' });
    const verified = await searchQuery.run({
      targetPaths: [project],
      stepId: 'test',
      verifyOnly: true,
    });
    assert.deepEqual(relative.map((file) => file.replaceAll('\\', '/')), ['./match.js']);
    assert.equal(absolute.length, 1);
    const actual = statSync(absolute[0]);
    const expected = statSync(join(project, 'match.js'));
    assert.deepEqual([actual.dev, actual.ino], [expected.dev, expected.ino]);
    assert.deepEqual(verified, []);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        rewrite: true,
        callbackMatches: callbackData.texts.length,
        replacement: true,
        insertion: true,
        noMatch: true,
        searchRelative: relative[0],
        searchMatches: absolute.length,
        verifyOnly: verified.length,
      },
      assets: [],
    };
  } finally {
    if (previousGlobal === undefined) delete process.env.GRIT_GLOBAL_DIR;
    else process.env.GRIT_GLOBAL_DIR = previousGlobal;
    rmSync(workDir, { recursive: true, force: true });
  }
}
