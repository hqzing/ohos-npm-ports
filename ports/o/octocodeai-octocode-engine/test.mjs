import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@octocodeai/octocode-engine';
const portPackage = '@ohos-npm-ports/octocodeai-octocode-engine';
const nativeBinary = 'octocode-engine.openharmony-arm64.node';
const publicExports = [
  'SIGNATURES_ONLY_HINT',
  'getExtension',
  'minifyContentSync',
  'minifyContentResult',
  'minifyContent',
  'applyMinification',
  'applyContentViewMinification',
  'removeComments',
  'minifyConservativeCore',
  'minifyAggressiveCore',
  'minifyJsonCore',
  'minifyJsonReadable',
  'minifyCodeCore',
  'minifyGeneralCore',
  'minifyMarkdownCore',
  'minifyCSSCore',
  'minifyHTMLCore',
  'minifyJavaScriptCore',
  'minifyCSSQuality',
  'minifyHTMLQuality',
  'stripPythonDocstrings',
  'extractSignatures',
  'extractJsSymbols',
  'findInFileReferences',
  'extractGraphFacts',
  'scanGraphFacts',
  'getSupportedJsTsExtensions',
  'getSupportedGraphFactExtensions',
  'getGraphFactCapabilities',
  'structuralSearch',
  'structuralSearchDetailed',
  'structuralSearchFiles',
  'structuralSearchFilesDetailed',
  'getSupportedStructuralExtensions',
  'getSemanticBoundaryOffsets',
  'getSupportedSignatureExtensions',
  'jsonToYamlString',
  'getMINIFY_CONFIG',
  'MINIFY_CONFIG',
  'SUPPORTED_SIGNATURE_EXTENSIONS',
  'SUPPORTED_GRAPH_FACT_EXTENSIONS',
  'SUPPORTED_STRUCTURAL_EXTENSIONS',
  'parseRipgrepJson',
  'searchRipgrep',
  'validateRipgrepPattern',
  'queryFileSystem',
  'charToByteOffset',
  'byteToCharOffset',
  'byteSliceContent',
  'sliceContent',
  'extractMatchingLines',
  'filterPatch',
  'computeLineDiff',
  'PatchLineType',
  'NativeLspClient',
  'resolvePosition',
  'resolvePositionFromContent',
  'toUri',
  'fromUri',
  'resolveWorkspaceRootForFile',
  'detectLanguageId',
  'getLanguageServerForFile',
  'isCommandAvailable',
  'safeReadFile',
  'safeReadLineWindow',
  'validateLspServerPath',
  'convertSymbolKind',
  'toLspSymbolKind',
  'sanitizeContent',
  'maskSensitiveData',
  'patternCount',
];
const fakeGithubToken = `ghp_${'a'.repeat(36)}`;
const slash = (value) => value.replaceAll('\\', '/');

export default async function test({
  mode,
  version,
  revision,
  importPackage,
  requirePackage,
  resolvePackage,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const entryPath = resolvePackage(upstream);
  const packageRoot = dirname(entryPath);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  let bundledBinaryPath = null;
  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published files must include the bundled OpenHarmony binding',
    );
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 6, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@octocodeai/octocode-engine-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `${name} must track upstream ${version}`);
    }
    bundledBinaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(bundledBinaryPath), 'installed port package is missing its OpenHarmony binding');
    const stat = lstatSync(bundledBinaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(bundledBinaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const cjs = requirePackage(upstream);
  const esm = await import(pathToFileURL(join(packageRoot, 'index.js')).href);
  const imported = await importPackage(upstream);
  if (bundledBinaryPath && process.platform === 'openharmony') {
    const loaded = (process.report?.getReport?.().sharedObjects ?? []).map(slash);
    const expected = slash(realpathSync(bundledBinaryPath));
    assert.ok(
      loaded.some((file) => slash(file) === expected || slash(file) === slash(bundledBinaryPath)),
      `OpenHarmony loader did not load bundled ${nativeBinary}: ${loaded.join(', ')}`,
    );
  }
  for (const name of publicExports) {
    assert.ok(name in esm, `missing ESM export ${name}`);
    assert.ok(name in cjs, `missing CJS export ${name}`);
    assert.notEqual(esm[name], undefined, `undefined ESM export ${name}`);
    assert.notEqual(cjs[name], undefined, `undefined CJS export ${name}`);
  }
  assert.equal(esm.default, cjs, 'ESM default export must be the loaded native binding');
  assert.equal(imported.default, cjs, 'importPackage context must resolve the native binding');
  assert.equal(typeof cjs.SIGNATURES_ONLY_HINT, 'string');
  assert.ok(cjs.SIGNATURES_ONLY_HINT.length > 0);

  const structuralExtensions = cjs.getSupportedStructuralExtensions();
  for (const ext of ['ts', 'tsx', 'js', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'css', 'html', 'json', 'sql']) {
    assert.ok(structuralExtensions.includes(ext), `missing structural language ${ext}`);
  }
  assert.ok(cjs.SUPPORTED_STRUCTURAL_EXTENSIONS.includes('ts'));
  assert.equal(cjs.MINIFY_CONFIG.fileTypes.ts.strategy, 'conservative');
  assert.equal(cjs.getExtension('src/main.ts', { lowercase: true }), 'ts');
  assert.equal(cjs.detectLanguageId('src/main.ts'), 'typescript');

  const security = await importPackage(`${upstream}/security`);
  assert.deepEqual(security.getSecurityBackendStatus(), { backend: 'native' });
  const sanitized = esm.sanitizeContent(`token=${fakeGithubToken}`, '/tmp/config.ts');
  assert.equal(sanitized.hasSecrets, true);
  assert.ok(sanitized.secretsDetected.length > 0);
  assert.ok(!sanitized.content.includes(fakeGithubToken));
  assert.ok(sanitized.content.includes('[REDACTED-'));
  const clean = esm.sanitizeContent('const answer = 42; // clean', 'src/main.ts');
  assert.equal(clean.hasSecrets, false);
  assert.equal(clean.content, 'const answer = 42; // clean');
  const masked = esm.maskSensitiveData(`token=${fakeGithubToken}`);
  assert.ok(!masked.includes(fakeGithubToken));
  assert.ok(masked.includes('*'));
  assert.ok(esm.patternCount() > 0);
  const wrapped = security.ContentSanitizer.sanitizeContent(`key=${fakeGithubToken}`);
  assert.equal(wrapped.hasSecrets, true);
  assert.ok(!wrapped.content.includes(fakeGithubToken));

  const jsonResult = esm.minifyContentResult('{ "a": 1 }', 'data.json');
  assert.equal(jsonResult.failed, false);
  assert.equal(jsonResult.content, '{"a":1}');
  const asyncJson = await esm.minifyContent('{ "k": 1 }', 'data.json');
  assert.equal(asyncJson.failed, false);
  assert.equal(asyncJson.content, '{"k":1}');
  const minifiedJs = esm.minifyContentSync('const x = 1; // comment\n', 'file.js');
  assert.ok(!minifiedJs.includes('comment'));
  const minifiedCss = esm.minifyCSSQuality('h1 { color: red; } /* comment */ p { margin: 0px 0px; }');
  assert.ok(!minifiedCss.includes('comment'));
  assert.ok(minifiedCss.length < 'h1 { color: red; } /* comment */ p { margin: 0px 0px; }'.length);
  const minifiedHtml = esm.minifyHTMLQuality('<html><body><!-- comment --><h1>Hi</h1></body></html>');
  assert.ok(!minifiedHtml.includes('comment'));
  assert.ok(minifiedHtml.includes('Hi'));

  const signatureSource = [
    'export function add(a: number, b: number): number {',
    '  return a + b;',
    '}',
    'export class Calc {',
    '  multiply(x: number): number { return x; }',
    '}',
  ].join('\n');
  const signatures = esm.extractSignatures(signatureSource, 'calc.ts');
  assert.ok(signatures && signatures.includes('add') && signatures.includes('Calc'));
  assert.ok(!signatures.includes('return a + b'));
  assert.equal(esm.extractSignatures('', 'calc.ts'), null);

  const graphSource = [
    "import { helper } from './helper';",
    'export function run() {',
    '  helper();',
    '}',
  ].join('\n');
  const facts = JSON.parse(esm.extractGraphFacts(graphSource, 'main.ts'));
  assert.equal(facts.imports[0].specifier, './helper');
  assert.ok(facts.declarations.some((item) => item.name === 'run' && item.exported === true));
  assert.ok(facts.calls.some((item) => item.caller === 'run' && item.callee === 'helper'));
  assert.equal(esm.extractGraphFacts('target(value);', 'file.xyz123'), null);

  const detailed = esm.structuralSearchDetailed('target(value);\n', 'a.ts', 'target($X)', null);
  assert.equal(detailed.status, 'ok');
  assert.equal(detailed.matches.length, 1);
  assert.deepEqual(detailed.matches[0].metavars.X, ['value']);
  const unsupported = esm.structuralSearchDetailed('target(value);\n', 'note.txt', 'target($X)', null);
  assert.equal(unsupported.status, 'unsupported');
  assert.equal(unsupported.matches.length, 0);
  assert.equal(unsupported.diagnostics[0].code, 'structural.language.unsupported');
  const cssMatches = await esm.structuralSearch('.btn { color: red; }\n', 'a.css', '.btn { color: $C; }', null);
  assert.equal(cssMatches.length, 1);
  assert.deepEqual(cssMatches[0].metavars.C, ['red']);

  const diff = esm.computeLineDiff('a\nb\nc\n', 'a\nB\nc\n');
  assert.deepEqual(
    diff.filter((op) => op.opType !== 'same'),
    [
      { opType: 'remove', line: 'b' },
      { opType: 'add', line: 'B' },
    ],
  );
  const patchText = '@@ -1,3 +1,3 @@\n context\n+line2\n+line3';
  assert.ok(esm.filterPatch(patchText, { additions: [2] }).includes('+2:'));
  assert.ok(!esm.filterPatch(patchText, { additions: [2] }).includes('+3:'));
  assert.ok(esm.jsonToYamlString({ a: 1, b: 'hello' }).includes('a: 1'));
  assert.equal(esm.validateRipgrepPattern('(', false, false).valid, false);
  assert.equal(esm.validateRipgrepPattern('(?<=foo)bar', false, true).valid, true);

  const workDir = mkdtempSync(join(tmpdir(), 'octocode-engine-port-'));
  try {
    mkdirSync(join(workDir, 'src'), { recursive: true });
    writeFileSync(join(workDir, 'src', 'main.ts'), 'target(value);\nexport const answer = 42;\n');
    writeFileSync(join(workDir, 'src', 'other.js'), 'console.log(answer);\n');
    const query = await esm.queryFileSystem({
      path: workDir,
      names: ['*.ts'],
      maxDepth: 3,
      entryType: 'f',
    });
    assert.deepEqual(query.entries.map((entry) => entry.relativePath), ['src/main.ts']);
    const structuralFiles = await esm.structuralSearchFiles({
      path: workDir,
      pattern: 'target($X)',
      include: ['*.ts'],
      maxFiles: 10,
    });
    assert.equal(structuralFiles.totalMatches, 1);
    assert.deepEqual(structuralFiles.files[0].matches[0].metavars.X, ['value']);
    const graphScan = await esm.scanGraphFacts({ path: workDir, maxFiles: 10 });
    assert.deepEqual(graphScan.candidatePaths.sort(), ['src/main.ts', 'src/other.js']);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const lspPlatform = await importPackage(`${upstream}/lsp/platform`);
  assert.match(lspPlatform.detectPlatformId(), /^(darwin|linux|win32)-(x64|arm64)(-musl)?$/);
  assert.equal(lspPlatform.executableNames('gopls')[0], 'gopls');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: publicExports.length,
      nativeSecurity: true,
      minify: true,
      signatures: true,
      graphFacts: true,
      structural: true,
      filesystem: true,
      lspPlatform: true,
    },
    assets: [],
  };
}
