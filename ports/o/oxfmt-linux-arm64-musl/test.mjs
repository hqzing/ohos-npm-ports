// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a linux-arm64-musl N-API binary and marks the package linux/arm64/musl-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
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

const upstream = '@oxfmt/linux-arm64-musl';
const portPackage = '@ohos-npm-ports/oxfmt-linux-arm64-musl';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.linux-arm64-musl.node';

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
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

export default async function test({ projectDir, mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  const binaryPath = join(packageRoot, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.equal(pkg.type, 'commonjs');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.libc, undefined, 'musl libc metadata must not apply to OpenHarmony');
    assert.equal(pkg.license, 'MIT');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include the license');
    assert.ok(!pkg.files.includes(legacyBinary), 'linux-arm64-musl binary must not be published');
    assert.equal(existsSync(join(packageRoot, legacyBinary)), false, 'linux-arm64-musl binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), ['Severity', 'format', 'runCli']);
  assert.equal(typeof addon.format, 'function');
  assert.equal(typeof addon.runCli, 'function');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  const initExternalFormatter = async () => [];
  const formatEmbedded = async (_options, _parserName, code) => code;
  const formatFile = async (_options, _parserName, _fileName, code) => code;
  const sortTailwindClasses = async (_filepath, _options, classes) => classes;
  const formatCode = (fileName, source, options) => addon.format(
    fileName,
    source,
    options,
    initExternalFormatter,
    formatEmbedded,
    formatFile,
    sortTailwindClasses,
  );

  const typescript = await formatCode('example.ts', 'const answer:number=40+2', { singleQuote: true });
  assert.deepEqual(typescript, { code: 'const answer: number = 40 + 2;\n', errors: [] });
  const repeated = await formatCode('example.ts', typescript.code, { singleQuote: true });
  assert.deepEqual(repeated, { code: typescript.code, errors: [] });

  const optionsResult = await formatCode('example.ts', "const message='hello'", {
    singleQuote: false,
    semi: false,
  });
  assert.deepEqual(optionsResult, { code: 'const message = "hello"\n', errors: [] });

  const packageJson = '{"name":"demo","version":"1.0.0","dependencies":{"b":"1","a":"2"}}';
  const sorted = await formatCode('package.json', packageJson, {});
  assert.deepEqual(sorted, {
    code: '{"name":"demo","version":"1.0.0","dependencies":{"a":"2","b":"1"}}',
    errors: [],
  });
  const unsorted = await formatCode('package.json', packageJson, { experimentalSortPackageJson: false });
  assert.deepEqual(unsorted, { code: packageJson, errors: [] });

  const workDir = mkdtempSync(join(tmpdir(), 'oxfmt-port-'));
  const previousCwd = process.cwd();
  try {
    writeFileSync(join(workDir, 'sample.ts'), 'const greeting:string="hello"\n');
    process.chdir(workDir);
    const [cliMode, exitCode] = await addon.runCli(
      ['sample.ts', '--write'],
      initExternalFormatter,
      formatEmbedded,
      formatFile,
      sortTailwindClasses,
    );
    assert.equal(cliMode, 'cli');
    assert.equal(exitCode, 0);
    assert.equal(readFileSync(join(workDir, 'sample.ts'), 'utf8'), 'const greeting: string = "hello";\n');
  } finally {
    process.chdir(previousCwd);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  // Run CLI before syntax-error diagnostics: oxfmt's miette hook is global and
  // format() installs it on diagnostic rendering, which would make the CLI's
  // own miette::set_hook() call in this process fail.
  const invalid = await formatCode('broken.ts', 'const value =', {});
  assert.equal(invalid.code, 'const value =');
  assert.ok(invalid.errors.length > 0, 'syntax error must be reported');
  assert.equal(invalid.errors[0].severity, 'Error');
  assert.match(invalid.errors[0].message, /Unexpected|Expected|error/i);
  assert.ok(invalid.errors[0].codeframe?.includes('broken.ts'), 'diagnostic must include a code frame');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinary,
      exports: Object.keys(addon).sort(),
      format: true,
      cli: true,
    },
    assets: [],
  };
}
