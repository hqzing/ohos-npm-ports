import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'code-gauge';
const portPackage = '@ohos-npm-ports/code-gauge';
const expectedLanguages = [
  'javascript', 'jsx', 'typescript', 'tsx', 'python', 'go', 'rust', 'java', 'ruby', 'c', 'cpp', 'csharp', 'kotlin',
];
const demoJavaScript = `function demo(x) {
  if (x > 0) {
    return x + 1;
  }
  return 0;
}
`;
const pythonGrade = `def grade(score):
    if score >= 90:
        return "A"
    elif score >= 60:
        return "B"
    return "C"
`;
const calcSource = `export function classify(value) {
  if (value < 0) {
    return 'negative';
  } else if (value === 0) {
    return 'zero';
  }
  for (let i = 0; i < value; i += 1) {
    if (i % 2 === 0) {
      console.log(i);
    }
  }
  return 'positive';
}
`;
const duplicateSource = `export function copyOne(a, b) {
  const total = a + b;
  if (total > 10) {
    return total * 2;
  }
  return total;
}
`;
const repeatedFunctions = Array.from({ length: 4 }, (_, index) => `function copy${index}(a, b) {
  const total = a + b;
  if (total > 10) {
    return total * 2;
  }
  return total;
}
`).join('\n');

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
  let packageDir = dirname(resolvePackage(upstream));
  while (!existsSync(join(packageDir, 'package.json'))) {
    const parent = dirname(packageDir);
    assert.notEqual(parent, packageDir, 'installed package manifest was not found');
    packageDir = parent;
  }
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const nativeBinary = join(packageDir, 'native', 'code-gauge.node');
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('native/code-gauge.node'),
      'OpenHarmony native addon must be declared in package files');
    assert.ok(existsSync(nativeBinary), 'OpenHarmony native addon is missing from the installed package');
    assert.ok(!existsSync(join(packageDir, 'build')), 'local build outputs must not be installed');
    assert.ok(!existsSync(join(packageDir, 'target')), 'Cargo target outputs must not be installed');
    const stat = lstatSync(nativeBinary);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony native addon must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'the native addon must not be executable');
    const header = Buffer.alloc(20);
    const fd = openSync(nativeBinary, 'r');
    try { readSync(fd, header, 0, header.length, 0); } finally { closeSync(fd); }
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony native addon must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony native addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony native addon must target AArch64');
  }

  const api = requirePackage(upstream);
  assert.deepEqual(api.supportedLanguages, expectedLanguages);
  assert.equal(api.detectLanguage('src/app.ts'), 'typescript');
  assert.equal(api.detectLanguage('src/view.jsx'), 'jsx');
  assert.equal(api.detectLanguage('include/core.h'), 'cpp');
  assert.equal(api.detectLanguage('README.md'), undefined);
  for (const name of [
    'TreeMeasurer',
    'collectCrossFileDuplicationFileData',
    'collectDuplicationCandidates',
    'collectFunctionTokenSequences',
    'defaultMeasurer',
    'measureCode',
    'measureCrossFileDuplication',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }

  const jsMetrics = api.measureCode(demoJavaScript, { language: 'javascript', includeSyntaxTree: true });
  assert.equal(jsMetrics.language, 'javascript');
  assert.equal(jsMetrics.bytes, Buffer.byteLength(demoJavaScript));
  assert.deepEqual(jsMetrics.lines, { total: 7, code: 6, comment: 0, blank: 1 });
  assert.equal(jsMetrics.ncssCount, 4);
  assert.equal(jsMetrics.functions.length, 1);
  const demo = jsMetrics.functions[0];
  assert.equal(demo.name, 'demo');
  assert.equal(demo.nodeType, 'function_declaration');
  assert.equal(demo.startLine, 1);
  assert.equal(demo.endLine, 6);
  assert.equal(demo.cyclomaticComplexity, 2);
  assert.equal(demo.cognitiveComplexity, 1);
  assert.equal(demo.nestingDepth, 1);
  assert.equal(demo.ncss, 4);
  assert.equal(demo.parameterCount, 1);
  assert.deepEqual(demo.cognitiveBlocks, [{ startLine: 2, endLine: 4, cognitiveComplexity: 1 }]);
  assert.equal(demo.halstead.distinctOperators, 3);
  assert.equal(demo.halstead.distinctOperands, 4);
  assert.equal(demo.halstead.totalOperators, 4);
  assert.equal(demo.halstead.totalOperands, 7);
  assert.equal(demo.halstead.vocabulary, 7);
  assert.equal(demo.halstead.length, 11);
  assert.ok(Math.abs(demo.halstead.volume - 11 * Math.log2(7)) < 1e-9);
  assert.ok(Math.abs(demo.halstead.difficulty - 2.625) < 1e-9);
  assert.ok(Math.abs(demo.halstead.effort - demo.halstead.volume * demo.halstead.difficulty) < 1e-9);
  assert.equal(typeof jsMetrics.syntaxTree, 'string');
  assert.match(jsMetrics.syntaxTree, /function_declaration/);

  const pyMetrics = api.measureCode(pythonGrade, { language: 'python' });
  assert.equal(pyMetrics.language, 'python');
  assert.equal(pyMetrics.lines.code, 6);
  assert.equal(pyMetrics.ncssCount, 6);
  assert.equal(pyMetrics.functions.length, 1);
  assert.equal(pyMetrics.functions[0].name, 'grade');
  assert.equal(pyMetrics.functions[0].cyclomaticComplexity, 3);
  assert.equal(pyMetrics.functions[0].cognitiveComplexity, 2);
  assert.equal(pyMetrics.maxCognitiveComplexity, 2);

  const measurer = new api.TreeMeasurer();
  assert.ok(measurer.getSupportedLanguages().includes('typescript'));
  assert.equal(measurer.resolveLanguage('ts').name, 'typescript');
  assert.deepEqual(measurer.measure(demoJavaScript, { language: 'javascript' }), api.measureCode(demoJavaScript, { language: 'javascript' }));
  const asyncMetrics = await api.defaultMeasurer.measureAsync('const answer = 42;\n', { language: 'javascript' });
  assert.equal(asyncMetrics.language, 'javascript');
  assert.equal(asyncMetrics.ncssCount, 1);
  assert.throws(() => api.measureCode('x', { language: 'unknown' }), /Unsupported language: unknown/);
  assert.equal(api.measureCode('function broken( {', { language: 'javascript' }).language, 'javascript');

  const withinFile = api.measureCode(repeatedFunctions, { language: 'javascript', duplication: { minTokens: 20 } });
  assert.equal(withinFile.duplication.duplicateBlockCount, 3);
  assert.equal(withinFile.duplication.duplicateBlockGroupCount, 1);
  assert.equal(withinFile.duplication.duplicateLineCount, 28);
  assert.equal(withinFile.duplication.duplicationRatio, 1);
  assert.equal(withinFile.duplication.maxDuplicateBlockSize, 25);
  assert.equal(withinFile.duplication.duplicateBlockGroups[0].length, 4);

  const sequences = api.collectFunctionTokenSequences(demoJavaScript, { language: 'javascript' });
  assert.equal(sequences.length, 1);
  assert.ok(sequences[0] instanceof Int32Array);
  assert.ok(sequences[0].length > 10);
  const candidates = api.collectDuplicationCandidates(repeatedFunctions, {
    language: 'javascript',
    duplication: { minTokens: 20 },
  });
  assert.equal(candidates.length, 9);
  assert.equal(typeof candidates[0].fingerprint, 'string');
  assert.equal(candidates[0].tokenCount, 25);

  const withCrossFile = api.defaultMeasurer.measureWithCrossFileData(repeatedFunctions, {
    language: 'javascript',
    duplication: { minTokens: 20 },
  });
  assert.equal(withCrossFile.metrics.duplication.duplicateBlockCount, 3);
  assert.equal(withCrossFile.crossFileData.candidates.length, 9);
  assert.equal(withCrossFile.crossFileData.tokens.length, 128);
  const crossFile = api.measureCrossFileDuplication([
    { file: 'src/a.js', ...withCrossFile.crossFileData },
    { file: 'src/b.js', ...withCrossFile.crossFileData },
  ], { minTokens: 20 });
  assert.equal(crossFile.duplicateBlockCount, 1);
  assert.deepEqual(crossFile.groups[0].files, ['src/a.js', 'src/b.js']);
  assert.deepEqual(crossFile.duplicateBlockGroupCountByFile, { 'src/a.js': 1, 'src/b.js': 1 });
  assert.equal(crossFile.duplicateLineNumbersByFile['src/a.js'].length, 28);
  assert.ok(crossFile.duplicateLineNumbersByFile['src/a.js'].includes(1));
  assert.ok(!crossFile.duplicateLineNumbersByFile['src/a.js'].includes(8));

  const imported = await importPackage(upstream);
  const importedApi = imported.default ?? imported;
  assert.equal(typeof importedApi.measureCode, 'function');
  assert.equal(importedApi.measureCode(demoJavaScript, { language: 'javascript' }).ncssCount, 4);
  const esmApi = await import(pathToFileURL(join(packageDir, 'dist', 'index.js')).href);
  assert.equal(esmApi.measureCode(pythonGrade, { language: 'python' }).functions[0].name, 'grade');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/native/code-gauge.node')),
      `OpenHarmony loader did not dlopen the bundled addon: ${sharedObjects.join(', ')}`,
    );
  }

  const fixtureRoot = mkdtempSync(join(projectDir, '.code-gauge-fixture-'));
  try {
    mkdirSync(join(fixtureRoot, 'src'), { recursive: true });
    writeFileSync(join(fixtureRoot, 'src', 'calc.js'), calcSource);
    writeFileSync(join(fixtureRoot, 'src', 'dup1.js'), duplicateSource);
    writeFileSync(join(fixtureRoot, 'src', 'dup2.js'), duplicateSource);

    const cliPath = join(packageDir, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[upstream]);
    const rank = run(process.execPath, [
      cliPath, fixtureRoot, '--json', '--duplication-min-tokens', '10',
    ], { cwd: projectDir, capture: true });
    const ranked = JSON.parse(rank.stdout);
    assert.deepEqual(ranked.summary, {
      fileCount: 3,
      functionCount: 3,
      linesOfCode: 27,
      maxCognitiveComplexity: 5,
      ncssCount: 20,
    });
    assert.equal(ranked.totalRankedFiles, 3);
    assert.equal(ranked.truncated, false);
    assert.deepEqual(ranked.errors, []);
    assert.deepEqual(ranked.warnings, []);
    assert.deepEqual(ranked.files.map(({ file }) => file), ['src/calc.js', 'src/dup1.js', 'src/dup2.js']);
    assert.equal(ranked.files[0].worstFunction.name, 'classify');
    assert.equal(ranked.files[0].worstFunction.cognitiveComplexity, 5);
    assert.equal(ranked.files[0].worstFunction.ncss, 10);
    assert.equal(ranked.files[0].worstFunction.nestingDepth, 2);
    assert.equal(ranked.files[0].ncss, 10);
    assert.equal(ranked.files[0].codeLines, 13);
    assert.equal(ranked.files[0].duplicatedLineCount, 0);
    assert.equal(ranked.files[1].duplicatedLineCount, 7);
    assert.deepEqual(ranked.files[1].crossFilePartners, ['src/dup2.js']);
    assert.deepEqual(ranked.files[2].crossFilePartners, ['src/dup1.js']);

    const topRank = run(process.execPath, [
      cliPath, fixtureRoot, '--json', '--duplication-min-tokens', '10', '--top', '2',
    ], { cwd: projectDir, capture: true });
    const topRanked = JSON.parse(topRank.stdout);
    assert.equal(topRanked.files.length, 2);
    assert.equal(topRanked.truncated, true);

    const textRank = run(process.execPath, [cliPath, fixtureRoot, '--top', '1'], {
      cwd: projectDir,
      capture: true,
    });
    assert.match(textRank.stdout, /Measured 3 files/);
    assert.match(textRank.stdout, /classify/);

    const passCheck = run(process.execPath, [cliPath, 'check', fixtureRoot, '--json'], {
      cwd: projectDir,
      capture: true,
    });
    const passed = JSON.parse(passCheck.stdout);
    assert.equal(passed.passed, true);
    assert.deepEqual(passed.violations, []);
    assert.equal(passed.summary.checkedFileCount, 3);
    assert.equal(passed.summary.checkedFunctionCount, 3);

    const warnCheck = run(process.execPath, [
      cliPath, 'check', fixtureRoot, '--warn', 'functionCognitiveComplexity=1', '--json',
    ], { cwd: projectDir, capture: true });
    const warned = JSON.parse(warnCheck.stdout);
    assert.equal(warned.passed, true);
    assert.equal(warned.summary.warningViolationCount, 1);
    assert.equal(warned.violations[0].level, 'warning');
    assert.equal(warned.violations[0].name, 'classify');
    assert.equal(warned.violations[0].exceeded[0].metric, 'functionCognitiveComplexity');
    assert.equal(warned.violations[0].exceeded[0].value, 5);

    const failedCheck = run(process.execPath, [
      cliPath, 'check', fixtureRoot, '--error', 'functionCognitiveComplexity=1', '--json',
    ], { cwd: projectDir, capture: true, allowExitCodes: [1] });
    assert.equal(failedCheck.code, 1);
    const failed = JSON.parse(failedCheck.stdout);
    assert.equal(failed.passed, false);
    assert.equal(failed.summary.errorViolationCount, 1);
    assert.equal(failed.violations[0].level, 'error');
    assert.equal(failed.violations[0].file, 'src/calc.js');

    return {
      result: {
        languages: expectedLanguages.length,
        javascript: {
          lines: jsMetrics.lines.code,
          functions: jsMetrics.functions.length,
          cognitiveComplexity: demo.cognitiveComplexity,
          cyclomaticComplexity: demo.cyclomaticComplexity,
          ncss: demo.ncss,
          halsteadVocabulary: demo.halstead.vocabulary,
        },
        python: {
          lines: pyMetrics.lines.code,
          functions: pyMetrics.functions.length,
          cyclomaticComplexity: pyMetrics.functions[0].cyclomaticComplexity,
          cognitiveComplexity: pyMetrics.functions[0].cognitiveComplexity,
        },
        asyncMeasure: true,
        withinFileDuplication: {
          blocks: withinFile.duplication.duplicateBlockCount,
          groups: withinFile.duplication.duplicateBlockGroupCount,
          lines: withinFile.duplication.duplicateLineCount,
          maxBlockTokens: withinFile.duplication.maxDuplicateBlockSize,
        },
        crossFileDuplication: {
          blocks: crossFile.duplicateBlockCount,
          files: crossFile.groups[0].files,
          linesPerFile: crossFile.duplicateLineNumbersByFile['src/a.js'].length,
        },
        tokenSequences: sequences.length,
        candidates: candidates.length,
        esm: true,
        cliRank: {
          files: ranked.totalRankedFiles,
          functions: ranked.summary.functionCount,
          topTruncated: topRanked.truncated,
        },
        cliCheck: {
          passes: passed.passed,
          warnings: warned.summary.warningViolationCount,
          errors: failed.summary.errorViolationCount,
        },
      },
      assets: [],
    };
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
}
