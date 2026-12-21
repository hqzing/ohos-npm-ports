// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a Linux x64 musl N-API binary; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@oxfmt/linux-x64-musl';
const portPackage = '@ohos-npm-ports/oxfmt-linux-x64-musl';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.linux-x64-musl.node';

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

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal('libc' in pkg, false, 'OpenHarmony package must not declare Linux libc');
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'commonjs');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include LICENSE');
    assert.ok(!pkg.files.includes(legacyBinary), 'Linux x64 musl binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'Linux x64 musl binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const binding = requirePackage(upstream);
  assert.equal(typeof binding.format, 'function');
  assert.equal(typeof binding.runCli, 'function');
  assert.ok('Severity' in binding, 'Severity export is missing');

  if (mode === 'overrides') {
    assert.equal(realpathSync(resolvePackage(upstream)), realpathSync(binaryPath));
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(realpathSync(binaryPath)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const initExternalFormatter = async () => [];
  const formatEmbedded = async (_options, _parserName, code) => code;
  const formatFile = async (_options, _parserName, _fileName, code) => code;
  const sortTailwindClasses = async (_filepath, _options, classes) => classes;
  const callbacks = [initExternalFormatter, formatEmbedded, formatFile, sortTailwindClasses];

  const jsSource = 'const obj={answer:42,nested:{ok:true}};export function greet(name){return `Hello, ${name}!`}\n';
  const jsResult = await binding.format('fixture.js', jsSource, { printWidth: 60, semi: true, singleQuote: false }, ...callbacks);
  assert.deepEqual(jsResult.errors, []);
  assert.equal(typeof jsResult.code, 'string');
  assert.match(jsResult.code, /const obj = \{ answer: 42, nested: \{ ok: true \} \};/);
  assert.match(jsResult.code, /export function greet\(name\) \{/);
  assert.match(jsResult.code, /return `Hello, \$\{name\}!`;/);
  assert.ok(jsResult.code.endsWith('\n'));

  const tsSource = 'interface User{id:number;name:string}\nconst user:User={id:1,name:"OpenHarmony"};\nexport const label:string=`用户:${user.name}_${user.id}`;\n';
  const tsResult = await binding.format('fixture.ts', tsSource, { printWidth: 80, singleQuote: true }, ...callbacks);
  assert.deepEqual(tsResult.errors, []);
  assert.match(tsResult.code, /interface User \{\n  id: number;\n  name: string;\n\}/);
  assert.match(tsResult.code, /const user: User = \{ id: 1, name: 'OpenHarmony' \};/);
  assert.match(tsResult.code, /export const label: string = `用户:\$\{user\.name\}_\$\{user\.id\}`;/);

  const idempotent = await binding.format('fixture.ts', tsResult.code, { printWidth: 80, singleQuote: true }, ...callbacks);
  assert.deepEqual(idempotent.errors, []);
  assert.equal(idempotent.code, tsResult.code);

  const invalidResult = await binding.format('broken.ts', 'const = ;\n', {}, ...callbacks);
  assert.ok(invalidResult.errors.length > 0, 'invalid TypeScript must report diagnostics');
  assert.equal(typeof invalidResult.errors[0].message, 'string');
  assert.ok(invalidResult.errors[0].message.length > 0);
  assert.equal(invalidResult.code, 'const = ;\n');

  const [cliMode, exitCode] = await binding.runCli(['--version'], ...callbacks);
  assert.equal(cliMode, 'cli');
  assert.equal(exitCode, 0);

  return {
    result: {
      formattedJavaScript: true,
      formattedTypeScript: true,
      idempotentFormatting: true,
      syntaxDiagnostics: invalidResult.errors.length,
      cliVersion: true,
      nativeBinary,
    },
    assets: [],
  };
}
