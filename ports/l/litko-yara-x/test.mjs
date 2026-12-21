import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@litko/yara-x';
const portPackage = '@ohos-npm-ports/litko-yara-x';
const nativeBinary = 'yara-x.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'binding must be a regular file');
  assert.ok(stat.size > 0, 'binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'binding must not be executable');
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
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
      'published files must include the OpenHarmony binding',
    );
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes("require('./yara-x.openharmony-arm64.node')"));
    assert.equal(pkg.packageManager, undefined, 'packageManager must not require pnpm on OpenHarmony');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed from the published manifest');
    for (const script of ['preinstall', 'install', 'postinstall', 'prepare', 'prepublishOnly']) {
      assert.equal(pkg.scripts?.[script], undefined, `unexpected lifecycle script: ${script}`);
    }
    const optional = Object.entries(pkg.optionalDependencies ?? {});
    assert.equal(optional.length, 6, 'upstream desktop platform optionalDependencies must be preserved');
    for (const [name, range] of optional) {
      assert.ok(name.startsWith('@litko/yara-x-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must keep the upstream version`);
    }
  }

  const api = requirePackage(upstream);
  for (const name of [
    'BinaryMatchView',
    'YaraX',
    'compile',
    'compileFileToWasm',
    'compileToWasm',
    'create',
    'deserialize',
    'fromFile',
    'rulesFormatInfo',
    'validate',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }
  assert.equal(typeof api.compile, 'function');
  assert.equal(typeof api.YaraX, 'function');
  assert.equal(typeof api.BinaryMatchView, 'function');

  const formatInfo = api.rulesFormatInfo();
  assert.ok(Number.isInteger(formatInfo.formatVersion) && formatInfo.formatVersion > 0);
  assert.equal(formatInfo.packageVersion, version);
  assert.match(formatInfo.yaraXVersion, /^\d+\.\d+\.\d+/);

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loadedBindings.includes(join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  // Basic compilation, metadata, tags, namespaces, and match data.
  const rules = api.compile(
    `
      rule DetectPayload : malware highrisk {
        meta:
          author = "OpenHarmony"
          severity = 8
          active = true
        strings:
          $a = "malicious_payload"
          $b = { 48 65 6C 6C 6F }
        condition:
          $a and $b
      }
    `,
    { namespace: 'demo' },
  );
  assert.equal(rules.ruleCount, 1);
  assert.deepEqual(rules.getRules().map((rule) => rule.identifier), ['DetectPayload']);

  const sample = Buffer.from('prefix Hello then malicious_payload suffix');
  const matches = rules.scan(sample);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].ruleIdentifier, 'DetectPayload');
  assert.equal(matches[0].namespace, 'demo');
  assert.deepEqual(matches[0].tags, ['malware', 'highrisk']);
  assert.equal(matches[0].meta.author, 'OpenHarmony');
  assert.equal(matches[0].meta.severity, 8);
  assert.equal(matches[0].meta.active, true);
  assert.equal(matches[0].matches.length, 2);
  const payloadMatch = matches[0].matches.find((match) => match.identifier === '$a');
  assert.ok(payloadMatch);
  assert.equal(payloadMatch.offset, 18);
  assert.equal(payloadMatch.data, 'malicious_payload');
  assert.deepEqual(payloadMatch.dataBytes, Buffer.from('malicious_payload'));
  assert.equal(rules.isMatch(sample), true);
  assert.equal(rules.isMatch(Buffer.from('clean payload')), false);

  // Exact binary match bytes, XOR key, and the binary match ABI.
  const binaryRules = api.compile(`
    rule BinaryPayload {
      strings:
        $bytes = { 80 FF 41 }
        $xored = "secret" xor(0x42)
      condition:
        any of them
    }
  `);
  const binaryInput = Buffer.from([0x00, 0x80, 0xff, 0x41, 0x00]);
  const [binaryMatch] = binaryRules.scan(binaryInput);
  assert.equal(binaryMatch.ruleIdentifier, 'BinaryPayload');
  const bytesMatch = binaryMatch.matches.find((match) => match.identifier === '$bytes');
  assert.ok(bytesMatch);
  assert.deepEqual(bytesMatch.dataBytes, Buffer.from([0x80, 0xff, 0x41]));
  assert.equal(bytesMatch.offset, 1);
  assert.equal(bytesMatch.length, 3);

  const xoredSample = Buffer.from(Array.from('secret', (char) => char.charCodeAt(0) ^ 0x42));
  const [xoredMatch] = binaryRules.scan(xoredSample);
  assert.equal(xoredMatch.ruleIdentifier, 'BinaryPayload');
  const xorMatch = xoredMatch.matches.find((match) => match.identifier === '$xored');
  assert.ok(xorMatch);
  assert.equal(xorMatch.xorKey, 0x42);
  assert.deepEqual(xorMatch.dataBytes, xoredSample);

  const binaryResult = binaryRules.scanBinary(xoredSample);
  assert.equal(binaryResult.matchCount, 1);
  assert.equal(binaryResult.buffer.length, 24);
  assert.equal(binaryResult.catalog.rules.length, 1);
  assert.equal(binaryResult.catalog.rules[0].identifier, 'BinaryPayload');
  const view = new api.BinaryMatchView(binaryResult);
  assert.equal(view.matchCount, 1);
  assert.equal(view.getRule(0).identifier, 'BinaryPayload');
  assert.equal(view.getPattern(0), '$xored');
  assert.equal(view.getOffset(0), 0);
  assert.equal(view.getLength(0), 6);
  assert.equal(view.getXorKey(0), 0x42);
  assert.deepEqual(view.getSlice(0, xoredSample), xoredSample);
  const materialized = view.toRuleMatches(xoredSample);
  assert.equal(materialized.length, 1);
  assert.deepEqual(materialized[0].matches[0].dataBytes, xoredSample);
  assert.equal(view.getOffset(1), null);

  // Variable definitions and scan-time overrides.
  const variableRules = api.compile(
    'rule VariableRule { condition: threshold > 10 and enabled and family == "test" }',
    { defineVariables: { threshold: 20, enabled: true, family: 'test' } },
  );
  assert.equal(variableRules.scan(Buffer.from('')).length, 1);
  assert.equal(variableRules.scan(Buffer.from(''), { threshold: 5 }).length, 0);
  const incremental = api.create();
  incremental.defineVariable('flag', false);
  incremental.addRuleSource('rule Incremental { condition: flag }');
  assert.equal(incremental.scan(Buffer.from('')).length, 0);
  assert.equal(incremental.scan(Buffer.from(''), { flag: true }).length, 1);

  // Validation and structured compile diagnostics.
  const validResult = api.validate('rule Valid { strings: $a = "x" condition: $a }');
  assert.ok(Array.isArray(validResult.errors) && validResult.errors.length === 0);
  const invalidResult = api.validate('rule Broken { strings: $a = "unterminated condition: $a }');
  assert.ok(invalidResult.errors.length > 0);
  assert.ok(invalidResult.errors[0].code);
  assert.ok(invalidResult.errors[0].message);
  assert.throws(
    () => api.compile('rule Broken { condition: $missing }'),
    (error) => {
      assert.equal(error.kind, 'compile');
      assert.ok(error.ruleCode);
      assert.ok(error.message);
      return true;
    },
  );

  // Serialize/deserialize round trip, including file scanning.
  const workDir = mkdtempSync(join(tmpdir(), 'yara-x-port-'));
  try {
    const sampleFile = join(workDir, 'sample.bin');
    const ruleFile = join(workDir, 'rules.yar');
    const cleanFile = join(workDir, 'clean.txt');
    const scanRoot = join(workDir, 'scan-root');
    const scanSample = join(scanRoot, 'sample.bin');
    const scanClean = join(scanRoot, 'clean.txt');
    const scanCleanDir = join(scanRoot, 'clean-dir');
    const scanNestedDir = join(scanRoot, 'nested');
    const scanNested = join(scanNestedDir, 'nested.bin');
    mkdirSync(scanCleanDir, { recursive: true });
    mkdirSync(scanNestedDir, { recursive: true });
    writeFileSync(sampleFile, 'file header malicious_payload file footer');
    writeFileSync(cleanFile, 'benign content');
    writeFileSync(scanSample, 'file header malicious_payload file footer');
    writeFileSync(scanClean, 'benign content');
    writeFileSync(join(scanCleanDir, 'clean.txt'), 'benign content');
    writeFileSync(join(scanCleanDir, 'ignored.bin'), 'malicious_payload');
    writeFileSync(scanNested, 'nested malicious_payload');
    writeFileSync(
      ruleFile,
      'rule FileRule { strings: $a = "malicious_payload" condition: $a }',
    );

    const fromFileRules = api.fromFile(ruleFile);
    assert.equal(fromFileRules.scanFile(sampleFile).length, 1);
    assert.equal(fromFileRules.isFileMatch(sampleFile), true);
    assert.equal(fromFileRules.isFileMatch(cleanFile), false);

    const blob = rules.serialize();
    assert.ok(Buffer.isBuffer(blob) && blob.length > 0);
    assert.equal(blob.subarray(0, 6).toString('utf8'), 'YARA-X');
    const restored = api.deserialize(blob);
    assert.equal(restored.scan(sample).length, 1);
    assert.throws(() => api.deserialize(Buffer.from('not a blob')), /deserialize/i);
    assert.throws(
      () => fromFileRules.scanFile(join(workDir, 'missing.bin')),
      (error) => {
        assert.equal(error.kind, 'io');
        return true;
      },
    );

    const wasmPath = join(workDir, 'rules.wasm');
    fromFileRules.emitWasmFile(wasmPath);
    const wasmBytes = readFileSync(wasmPath);
    assert.deepEqual([...wasmBytes.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d]);
    const compiledWasmPath = join(workDir, 'compiled.wasm');
    api.compileToWasm('rule WasmRule { condition: true }', compiledWasmPath);
    assert.deepEqual([...readFileSync(compiledWasmPath).subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d]);

    // Asynchronous scanning and cancellation-compatible API.
    const asyncMatches = await fromFileRules.scanFileAsync(sampleFile);
    assert.equal(asyncMatches.length, 1);
    assert.equal(asyncMatches[0].ruleIdentifier, 'FileRule');
    assert.equal(await fromFileRules.isMatchAsync(Buffer.from('malicious_payload')), true);
    assert.equal(await fromFileRules.isMatchAsync(Buffer.from('clean')), false);
    const asyncBinary = await fromFileRules.scanFileBinaryAsync(sampleFile);
    assert.equal(asyncBinary.matchCount, 1);
    assert.equal((await fromFileRules.scanAsync(Buffer.from('malicious_payload'))).length, 1);

    // Batch and directory scanning.
    const filesResult = fromFileRules.scanFilesSync([scanSample, scanClean, scanNested]);
    assert.equal(filesResult.totalFiles, 3);
    assert.equal(filesResult.scannedFiles, 3);
    assert.equal(filesResult.matchedFiles, 2);
    assert.equal(filesResult.errors.length, 0);
    assert.equal(filesResult.results.length, 2);

    const asyncBatch = await fromFileRules.scanFiles([scanSample, scanClean], { includeCleanFiles: true });
    assert.equal(asyncBatch.totalFiles, 2);
    assert.equal(asyncBatch.scannedFiles, 2);
    assert.equal(asyncBatch.matchedFiles, 1);
    assert.equal(asyncBatch.results.length, 2);

    const directoryResult = fromFileRules.scanDirectorySync(scanRoot, {
      includePatterns: ['*.bin'],
      excludePatterns: ['**/clean-dir/**'],
    });
    assert.equal(directoryResult.totalFiles, 2);
    assert.equal(directoryResult.matchedFiles, 2);
    assert.equal(directoryResult.errors.length, 0);
    const depthResult = fromFileRules.scanDirectorySync(scanRoot, { maxDepth: 1 });
    assert.equal(depthResult.totalFiles, 2);
    assert.equal(depthResult.matchedFiles, 1);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      compileAndScan: true,
      metadataAndTags: true,
      matchBytes: true,
      xorMatches: true,
      binaryMatchAbi: true,
      variables: true,
      validation: true,
      serialization: true,
      wasmEmission: true,
      fileScanning: true,
      asyncScanning: true,
      batchAndDirectoryScanning: true,
      formatVersion: formatInfo.formatVersion,
    },
    assets: [],
  };
}
