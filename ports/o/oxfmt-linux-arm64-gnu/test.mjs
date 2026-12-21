// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes only desktop prebuilt bindings and marks this package linux/glibc-only; this port replaces it with a source-built OpenHarmony arm64 N-API addon, so functional verification targets OpenHarmony while desktop installs keep upstream platform packages.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@oxfmt/linux-arm64-gnu';
const portPackage = '@ohos-npm-ports/oxfmt-linux-arm64-gnu';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.linux-arm64-gnu.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  const bytes = readFileSync(binaryPath);
  assert.ok(
    bytes.includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
  assert.ok(!bytes.includes(Buffer.from('GLIBC_')), 'binding must not depend on glibc');
  assert.ok(!bytes.includes(Buffer.from('libc.so.6')), 'binding must not depend on glibc libc');
}

function runCliOnce({ run, packageDir, args, projectDir, resultFile }) {
  const script = `
const fs = require('node:fs');
const addon = require(process.env.OXFMT_PACKAGE_DIR);
const init = async () => [];
const embedded = async (options, parserName, code) => code;
const file = async (options, parserName, fileName, code) => code;
const tailwind = async (filepath, options, classes) => classes;
(async () => {
  const result = await addon.runCli(
    JSON.parse(process.env.OXFMT_ARGS),
    init,
    embedded,
    file,
    tailwind,
  );
  fs.writeFileSync(process.env.OXFMT_RESULT, JSON.stringify(result));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;
  run(process.execPath, ['-e', script], {
    cwd: projectDir,
    capture: true,
    timeout: 30000,
    env: {
      OXFMT_PACKAGE_DIR: packageDir,
      OXFMT_ARGS: JSON.stringify(args),
      OXFMT_RESULT: resultFile,
    },
  });
  return JSON.parse(readFileSync(resultFile, 'utf8'));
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
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.libc, undefined, 'libc must be removed for OpenHarmony');
    assert.equal(pkg.type, 'commonjs');
    assert.equal(pkg.license, 'MIT');
    assert.ok(Array.isArray(pkg.files), 'published manifest must declare files');
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published manifest must include LICENSE');
    assert.ok(!pkg.files.includes(legacyBinary), 'glibc binding must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'glibc binding must not be installed');
    assert.ok(existsSync(join(packageDir, 'LICENSE')), 'installed package must include LICENSE');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), ['Severity', 'format', 'runCli']);
  assert.equal(addon.Severity.Error, 'Error');
  assert.equal(addon.Severity.Warning, 'Warning');
  assert.equal(addon.Severity.Advice, 'Advice');
  assert.equal(typeof addon.format, 'function');
  assert.equal(typeof addon.runCli, 'function');
  assert.match(Function.prototype.toString.call(addon.format), /\[native code\]/);

  if (mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const initCalls = [];
  const init = async (numThreads) => {
    initCalls.push(numThreads);
    return [];
  };
  const embedded = async (options, parserName, code) => code;
  const file = async (options, parserName, fileName, code) => code;
  const tailwind = async (filepath, options, classes) => classes;

  const jsResult = await addon.format(
    'sample.js',
    'const   answer={a:1,b:2}\n',
    {},
    init,
    embedded,
    file,
    tailwind,
  );
  assert.deepEqual(jsResult.errors, []);
  assert.equal(jsResult.code, 'const answer = { a: 1, b: 2 };\n');
  assert.deepEqual(initCalls, [1]);

  const tsResult = await addon.format(
    'sample.ts',
    'interface Foo{bar:string}\n',
    {},
    init,
    embedded,
    file,
    tailwind,
  );
  assert.deepEqual(tsResult.errors, []);
  assert.equal(tsResult.code, 'interface Foo {\n  bar: string;\n}\n');

  const optionsResult = await addon.format(
    'options.js',
    'const x={a:1};const s="hi";\n',
    { semi: false, singleQuote: true },
    init,
    embedded,
    file,
    tailwind,
  );
  assert.deepEqual(optionsResult.errors, []);
  assert.equal(optionsResult.code, "const x = { a: 1 }\nconst s = 'hi'\n");

  const brokenSource = 'const = ;\n';
  const brokenResult = await addon.format(
    'broken.js',
    brokenSource,
    {},
    init,
    embedded,
    file,
    tailwind,
  );
  assert.equal(brokenResult.code, brokenSource);
  assert.ok(brokenResult.errors.length > 0, 'syntax errors must be reported');
  assert.equal(brokenResult.errors[0].severity, addon.Severity.Error);
  assert.match(brokenResult.errors[0].message, /Unexpected token/);
  assert.ok(brokenResult.errors[0].labels.length > 0, 'syntax error must include labels');
  assert.match(brokenResult.errors[0].codeframe, /broken\.js:1:7/);

  const workDir = mkdtempSync(join(tmpdir(), 'oxfmt-port-'));
  try {
    const resultFile = join(workDir, 'cli-result.json');
    const samplePath = join(workDir, 'cli-sample.js');
    const unformatted = 'const  value={first:1,second:2};\n';
    const formatted = 'const value = { first: 1, second: 2 };\n';
    writeFileSync(samplePath, unformatted);

    const checkBefore = runCliOnce({
      run,
      packageDir,
      args: ['--check', samplePath],
      projectDir,
      resultFile,
    });
    assert.deepEqual(checkBefore, ['cli', 1]);
    assert.equal(readFileSync(samplePath, 'utf8'), unformatted, '--check must not modify files');

    const writeResult = runCliOnce({
      run,
      packageDir,
      args: ['--write', samplePath],
      projectDir,
      resultFile,
    });
    assert.deepEqual(writeResult, ['cli', 0]);
    assert.equal(readFileSync(samplePath, 'utf8'), formatted);

    const checkAfter = runCliOnce({
      run,
      packageDir,
      args: ['--check', samplePath],
      projectDir,
      resultFile,
    });
    assert.deepEqual(checkAfter, ['cli', 0]);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        exports: Object.keys(addon).sort(),
        formatJavaScript: true,
        formatTypeScript: true,
        formatOptions: true,
        parseErrors: brokenResult.errors.length,
        severityValues: [addon.Severity.Error, addon.Severity.Warning, addon.Severity.Advice],
        cliCheckUnformatted: checkBefore[1],
        cliWrite: writeResult[1],
        cliCheckFormatted: checkAfter[1],
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
