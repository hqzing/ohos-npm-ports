// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a Linux x64 glibc N-API binding; this port replaces it with a source-built OpenHarmony arm64 binding from the same oxc release, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@oxfmt/linux-x64-gnu';
const portPackage = '@ohos-npm-ports/oxfmt-linux-x64-gnu';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.linux-x64-gnu.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const descriptor = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const binaryPath = join(packageRoot, nativeBinary);
  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.libc, undefined);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'commonjs');
    assert.deepEqual(pkg.files, ['LICENSE', nativeBinary]);
    assert.equal(existsSync(join(packageRoot, legacyBinary)), false, 'Linux x64 binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const callbackCalls = { init: [], file: [] };
  const initExternalFormatter = async (threads) => {
    callbackCalls.init.push(threads);
    return [];
  };
  const formatEmbedded = async (_options, _parserName, code) => code;
  const formatFile = async (options, parserName, fileName, code) => {
    callbackCalls.file.push({ optionsType: typeof options, parserName, fileName, code });
    return 'a {\n  color: red;\n}\n';
  };
  const sortTailwindClasses = async (_filepath, _options, classes) => classes;
  const callbacks = [
    initExternalFormatter,
    formatEmbedded,
    formatFile,
    sortTailwindClasses,
  ];

  const api = requirePackage(upstream);
  assert.equal(typeof api.format, 'function');
  assert.equal(typeof api.runCli, 'function');
  assert.equal(typeof api.Severity, 'object');
  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loadedBindings.includes(realpathSync(binaryPath)),
      `OpenHarmony binding was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  const basic = await api.format(
    'example.js',
    'const answer={value:42,enabled:true}\nfunction greet(name){return `hi ${name}`}\n',
    {},
    ...callbacks,
  );
  assert.deepEqual(basic.errors, []);
  assert.equal(
    basic.code,
    'const answer = { value: 42, enabled: true };\nfunction greet(name) {\n  return `hi ${name}`;\n}\n',
  );

  const styled = await api.format(
    'style.js',
    'export const message = "hello"\nexport const list = [{alpha: 1, beta: 2, gamma: 3}, {delta: 4, epsilon: 5}]\n',
    { printWidth: 40, singleQuote: true, semi: false, tabWidth: 2 },
    ...callbacks,
  );
  assert.deepEqual(styled.errors, []);
  assert.equal(
    styled.code,
    "export const message = 'hello'\nexport const list = [\n  { alpha: 1, beta: 2, gamma: 3 },\n  { delta: 4, epsilon: 5 },\n]\n",
  );

  const typescript = await api.format(
    'types.ts',
    'interface User {name:string; age:number}\nconst user:User={name:"Ada",age:36}\n',
    {},
    ...callbacks,
  );
  assert.deepEqual(typescript.errors, []);
  assert.equal(
    typescript.code,
    'interface User {\n  name: string;\n  age: number;\n}\nconst user: User = { name: "Ada", age: 36 };\n',
  );

  const external = await api.format('style.css', 'a{color:red}', {}, ...callbacks);
  assert.deepEqual(external.errors, []);
  assert.equal(external.code, 'a {\n  color: red;\n}\n');
  assert.deepEqual(callbackCalls.file.at(-1), {
    optionsType: 'object',
    parserName: 'css',
    fileName: 'style.css',
    code: 'a{color:red}',
  });
  assert.ok(callbackCalls.init.length >= 4);
  assert.ok(callbackCalls.init.every((threads) => Number.isInteger(threads) && threads > 0));

  const invalid = await api.format('broken.js', 'const = ;\n', {}, ...callbacks);
  assert.equal(invalid.code, 'const = ;\n');
  assert.ok(invalid.errors.length > 0);
  assert.equal(invalid.errors[0].severity, 'Error');
  assert.equal(invalid.errors[0].message, 'Unexpected token');

  const workDir = mkdtempSync(join(projectDir, 'oxfmt-port-'));
  try {
    const target = join(workDir, 'sample.js');
    writeFileSync(target, 'const value=1\n');
    const childScript = [
      "const fs = require('node:fs');",
      'const api = require(process.env.OXFMT_PACKAGE_ROOT);',
      'const init = async () => [];',
      'const embedded = async (_options, _parserName, code) => code;',
      'const file = async (_options, _parserName, _fileName, code) => code;',
      'const sort = async (_filepath, _options, classes) => classes;',
      '(async () => {',
      '  const args = process.env.OXFMT_CHECK ? ["--check", process.env.OXFMT_TARGET] : [process.env.OXFMT_TARGET];',
      '  const result = await api.runCli(args, init, embedded, file, sort);',
      '  fs.writeFileSync(process.env.OXFMT_RESULT_FILE, JSON.stringify({ result, content: fs.readFileSync(process.env.OXFMT_TARGET, "utf8") }));',
      '})().catch((error) => { console.error(error); process.exit(1); });',
    ].join('\n');

    const writeResultFile = join(workDir, 'write-result.json');
    const written = run(process.execPath, ['-e', childScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        OXFMT_PACKAGE_ROOT: packageRoot,
        OXFMT_TARGET: target,
        OXFMT_RESULT_FILE: writeResultFile,
      },
    });
    const writeResult = JSON.parse(readFileSync(writeResultFile, 'utf8'));
    assert.deepEqual(writeResult.result, ['cli', 0]);
    assert.equal(writeResult.content, 'const value = 1;\n');

    const checkResultFile = join(workDir, 'check-result.json');
    const checked = run(process.execPath, ['-e', childScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        OXFMT_PACKAGE_ROOT: packageRoot,
        OXFMT_TARGET: target,
        OXFMT_CHECK: '1',
        OXFMT_RESULT_FILE: checkResultFile,
      },
    });
    const checkResult = JSON.parse(readFileSync(checkResultFile, 'utf8'));
    assert.deepEqual(checkResult.result, ['cli', 0]);
    assert.equal(checkResult.content, 'const value = 1;\n');
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      format: true,
      typescript: true,
      options: true,
      externalFormatter: true,
      diagnostics: true,
      runCli: true,
    },
    assets: [],
  };
}
