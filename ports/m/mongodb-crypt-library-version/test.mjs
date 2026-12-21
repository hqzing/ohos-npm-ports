import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'mongodb-crypt-library-version';
const portPackage = '@ohos-npm-ports/mongodb-crypt-library-version';
const addonFile = 'mongodb_crypt_library_version.node';

const fixtureSource = `
#include <stdint.h>
#if defined(_WIN32)
#define FIXTURE_EXPORT __declspec(dllexport)
#define FIXTURE_CALL __cdecl
#else
#define FIXTURE_EXPORT __attribute__((visibility("default")))
#define FIXTURE_CALL
#endif

#if defined(FIXTURE_CRYPT_V1)
static const char version_str[] = "mongo_crypt_v1-7.8.9";
FIXTURE_EXPORT uint64_t FIXTURE_CALL mongo_crypt_v1_get_version(void) {
  return 0x0102030405060708ULL;
}
FIXTURE_EXPORT const char* FIXTURE_CALL mongo_crypt_v1_get_version_str(void) {
  return version_str;
}
FIXTURE_EXPORT int FIXTURE_CALL mongo_crypt_v1_analyze_query(void) {
  return 1;
}
#elif defined(FIXTURE_CSFLE_V1)
static const char csfle_version_str[] = "mongo_csfle_v1-4.2.0";
FIXTURE_EXPORT uint64_t FIXTURE_CALL mongo_csfle_v1_get_version(void) {
  return 0x1122334455667788ULL;
}
FIXTURE_EXPORT const char* FIXTURE_CALL mongo_csfle_v1_get_version_str(void) {
  return csfle_version_str;
}
FIXTURE_EXPORT int FIXTURE_CALL mongo_csfle_v1_analyze_query(void) {
  return 1;
}
#elif defined(FIXTURE_ANALYZE_ONLY)
FIXTURE_EXPORT int FIXTURE_CALL mongo_crypt_v1_analyze_query(void) {
  return 1;
}
#else
FIXTURE_EXPORT int FIXTURE_CALL unrelated_symbol(void) {
  return 1;
}
#endif
`;

const fixtureVariants = [
  { name: 'crypt-v1', macro: 'FIXTURE_CRYPT_V1' },
  { name: 'csfle-v1', macro: 'FIXTURE_CSFLE_V1' },
  { name: 'analyze-only', macro: 'FIXTURE_ANALYZE_ONLY' },
  { name: 'unrelated', macro: 'FIXTURE_UNRELATED' },
];

function fixtureExtension() {
  if (process.platform === 'win32') return 'dll';
  if (process.platform === 'darwin') return 'dylib';
  return 'so';
}

function buildWindowsFixtures(fixtureDir, run) {
  const vswhere = join(
    process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe'
  );
  let vcvars = '';
  if (existsSync(vswhere)) {
    const lookup = run(
      vswhere,
      [
        '-latest',
        '-products',
        '*',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property',
        'installationPath',
      ],
      { capture: true }
    );
    const install = lookup.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)[0];
    if (install) {
      const candidate = join(install, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
      if (existsSync(candidate)) vcvars = candidate;
    }
  }
  const lines = ['@echo off'];
  if (vcvars) lines.push(`call "${vcvars}" >nul`);
  for (const variant of fixtureVariants) {
    const source = join(fixtureDir, `${variant.name}.c`);
    const object = join(fixtureDir, `${variant.name}.obj`);
    const output = join(fixtureDir, `${variant.name}.dll`);
    lines.push(`cl /nologo /LD /Fe:"${output}" /Fo:"${object}" "${source}"`);
    lines.push('if errorlevel 1 exit /b 1');
  }
  const batch = join(fixtureDir, 'build-fixtures.cmd');
  writeFileSync(batch, `${lines.join('\r\n')}\r\n`);
  run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'build-fixtures.cmd'], {
    cwd: fixtureDir,
    capture: true,
  });
}

function buildFixtures(projectDir, run) {
  const fixtureDir = join(projectDir, '.port-tests');
  mkdirSync(fixtureDir, { recursive: true });
  const extension = fixtureExtension();
  const outputs = {};
  for (const variant of fixtureVariants) {
    const sourcePath = join(fixtureDir, `${variant.name}.c`);
    const outputPath = join(fixtureDir, `${variant.name}.${extension}`);
    writeFileSync(sourcePath, `#define ${variant.macro} 1\n${fixtureSource}`);
    outputs[variant.name] = outputPath;
  }
  if (process.platform === 'win32') {
    buildWindowsFixtures(fixtureDir, run);
  } else {
    for (const variant of fixtureVariants) {
      const source = join(fixtureDir, `${variant.name}.c`);
      const output = outputs[variant.name];
      const args =
        process.platform === 'darwin'
          ? ['-dynamiclib', '-o', output, source]
          : ['-shared', '-fPIC', '-o', output, source];
      run('cc', args, { cwd: fixtureDir, capture: true });
    }
  }
  for (const variant of fixtureVariants) {
    assert.ok(existsSync(outputs[variant.name]), `failed to build fixture: ${outputs[variant.name]}`);
  }
  return { fixtureDir, outputs };
}

export default async function test({
  requirePackage,
  run,
  mode,
  version,
  revision,
  projectDir,
}) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const getVersion = requirePackage(upstream);
  assert.equal(typeof getVersion, 'function');
  const esm = await import(pathToFileURL(join(packageRoot, '.esm-wrapper.mjs')).href);
  assert.equal(esm.default, getVersion);

  const prebuildPath = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, addonFile);
  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node scripts/install.js');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'));
    assert.ok(pkg.files.includes('scripts/install.js'));
    assert.ok(existsSync(join(packageRoot, 'prebuilds', `openharmony-arm64`, addonFile)),
      'the port package must ship the OpenHarmony prebuild');
    assert.equal(existsSync(join(packageRoot, 'scripts', 'install.js')), true);
  }

  if (process.platform === 'openharmony') {
    assert.ok(existsSync(prebuildPath), `missing OpenHarmony prebuild: ${prebuildPath}`);
    assert.equal(lstatSync(prebuildPath).isSymbolicLink(), false);
    assert.ok(statSync(prebuildPath).size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(statSync(prebuildPath).mode & 0o111, 0, 'addon must not be executable');
    assert.equal(existsSync(join(packageRoot, 'build')), false,
      'installed port package must not contain local build outputs');
    assert.equal(requirePackage(prebuildPath).getMongoCryptSharedLibraryVersion, getVersion,
      'loader must select the packaged OpenHarmony prebuild');
  } else {
    assert.ok(existsSync(join(packageRoot, 'build', 'Release', addonFile)),
      'desktop install must build the native addon');
  }

  const { fixtureDir, outputs } = buildFixtures(projectDir, run);

  const crypt = getVersion(outputs['crypt-v1']);
  assert.deepEqual(Object.keys(crypt).sort(), ['version', 'versionStr']);
  assert.equal(crypt.version, 0x0102030405060708n);
  assert.equal(crypt.versionStr, 'mongo_crypt_v1-7.8.9');

  const csfle = getVersion(outputs['csfle-v1']);
  assert.equal(csfle.version, 0x1122334455667788n);
  assert.equal(csfle.versionStr, 'mongo_csfle_v1-4.2.0');

  const analyzeOnly = getVersion(outputs['analyze-only']);
  assert.equal(analyzeOnly.version, 0n);
  assert.equal(analyzeOnly.versionStr, 'mongo_crypt_v1-unknown');

  assert.throws(
    () => getVersion(outputs.unrelated),
    /Path is not a MongoDB Crypt shared library/
  );
  assert.throws(
    () => getVersion(join(fixtureDir, 'missing-library')),
    process.platform === 'win32' ? /LoadLibraryW failed/ : /dlopen\(\) failed/
  );

  const binPath = join(packageRoot, pkg.bin['mongodb-crypt-library-version']);
  assert.ok(existsSync(binPath), 'missing CLI entry point');
  const cliSuccess = run(process.execPath, [binPath, outputs['crypt-v1']], { capture: true });
  assert.equal(cliSuccess.stdout, 'mongo_crypt_v1-7.8.9 (0x0102030405060708)\n');
  assert.equal(cliSuccess.stderr, '');

  const cliUsage = run(process.execPath, [binPath], {
    capture: true,
    allowExitCodes: [1],
  });
  assert.match(cliUsage.stderr, /Usage: mongodb-csfle-library-version/);

  const cliFailure = run(process.execPath, [binPath, outputs.unrelated], {
    capture: true,
    allowExitCodes: [1],
  });
  assert.match(cliFailure.stderr, /Path is not a MongoDB Crypt shared library/);

  return {
    result: {
      nativeFunction: true,
      esmWrapper: true,
      cryptV1: {
        version: crypt.version.toString(16),
        versionStr: crypt.versionStr,
      },
      csfleV1: {
        version: csfle.version.toString(16),
        versionStr: csfle.versionStr,
      },
      analyzeOnly: {
        version: analyzeOnly.version.toString(16),
        versionStr: analyzeOnly.versionStr,
      },
      invalidLibraryRejected: true,
      missingLibraryRejected: true,
      cliSuccess: true,
      cliUsage: true,
      cliFailure: true,
    },
    assets: [],
  };
}
