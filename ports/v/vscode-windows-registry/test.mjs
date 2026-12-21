// @test-platforms: openharmony
// @test-platform-reason: Upstream is a Windows-only Win32 Registry addon; this port adds an OpenHarmony arm64 N-API backend that reads registry hive files from OpenHarmony filesystem locations, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@vscode/windows-registry';
const portPackage = '@ohos-npm-ports/vscode-windows-registry';
const nativeBinary = 'winregistry.openharmony-arm64.node';
const registryEnv = 'OHOS_WINDOWS_REGISTRY_DIR';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function writeMachineHive(directory, overrides = {}) {
  const longValue = 'L'.repeat(600);
  const lines = [
    'Windows Registry Editor Version 5.00',
    '',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion]',
    '"ProgramFilesPath"="C:\\\\Program Files"',
    '"Version"=dword:0000000a',
    '"ExpandPath"=hex(2):25,00,50,00,72,00,6f,00,67,00,72,00,61,00,6d,00,46,00,69,00,6c,00,65,00,73,00,25,00,00,00',
    '"OtherValue"=hex:01,02,03,04',
    '@="default value"',
    '"Quoted \\"Name\\""="quoted name value"',
    '"Unicode"="Héllo ✓"',
    '"Empty"=""',
    '"Escaped"="quote \\" slash \\\\ tab \\t newline \\n done"',
    `"Long"="${longValue}"`,
    '"WrongType"=dword:0000002a',
    '"DwordMax"=dword:ffffffff',
    '"DwordHigh"=dword:80000000',
    '"DwordZero"=dword:0',
    '"Deleted"=dword:00000001',
    '"Deleted"=-',
    '"Continued"=hex(2):41,00,\\',
    '  42,00,00,00',
    '',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\EmptyKey]',
    '',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\DeletedTree]',
    '"Value"="before deletion"',
    '',
    '[-HKEY_LOCAL_MACHINE\\SOFTWARE\\DeletedTree]',
    '',
    `[HKEY_LOCAL_MACHINE\\SOFTWARE\\${overrides.folder ?? 'Vendor'}\\${overrides.name ?? 'Application'}]`,
    `"Label"="${overrides.label ?? 'machine value'}"`,
  ];
  writeFileSync(join(directory, 'HKEY_LOCAL_MACHINE.reg'), `${lines.join('\r\n')}\r\n`);
  return { longValue };
}

function writeUserHive(directory, name = 'OpenHarmony') {
  const text = [
    'Windows Registry Editor Version 5.00',
    '',
    '[HKEY_CURRENT_USER\\Software\\Vendor\\App]',
    `"Name"="${name}"`,
    '"Dword"=dword:0000002a',
    '"Expand"=hex(2):25,00,55,00,53,00,45,00,52,00,25,00,00,00',
    '',
  ].join('\r\n');
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  writeFileSync(join(directory, 'HKEY_CURRENT_USER.reg'), bytes);
}

function assertCommonValidation(api, native) {
  assert.throws(
    () => api.GetStringRegKey('HKEY_UNKNOWN', 'SOFTWARE', 'Value'),
    (error) => error.message === 'Unable to open registry hive',
  );
  assert.throws(
    () => api.GetDWORDRegKey('hkey_local_machine', 'SOFTWARE', 'Value'),
    (error) => error.message === 'Unable to open registry hive',
  );
  for (const call of [
    () => native.GetStringRegKey(),
    () => native.GetStringRegKey('HKEY_LOCAL_MACHINE'),
    () => native.GetDWORDRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE'),
  ]) {
    assert.throws(
      call,
      (error) => error.code === 'EINVAL' && error.message === 'Wrong number of arguments',
    );
  }
  for (const invalid of [
    () => api.GetStringRegKey(),
    () => api.GetStringRegKey('HKEY_LOCAL_MACHINE'),
    () => api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE'),
    () => api.GetStringRegKey(1, 'SOFTWARE', 'Value'),
    () => api.GetStringRegKey('HKEY_LOCAL_MACHINE', 2, 'Value'),
    () => api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE', true),
  ]) {
    assert.throws(
      invalid,
      (error) => error.code === 'EINVAL' && error.message === 'Expected string',
    );
  }
  assert.throws(
    () => api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE', 'X'.repeat(16383)),
    (error) => error.code === 'EINVAL' && error.message === 'Arguments too long',
  );
  assert.throws(
    () => api.GetStringRegKey('HKEY_UNKNOWN', 'X'.repeat(16383), 'Value'),
    (error) => error.code === 'EINVAL' && error.message === 'Arguments too long',
  );
  assert.equal(
    api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion', 'X'.repeat(16382)),
    undefined,
  );
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'dist/index.js');
    assert.equal(pkg.typings, 'dist/index.d.ts');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of [
      'dist/index.js',
      'dist/index.d.ts',
      'dist/index.js.map',
      'README.md',
      'License.txt',
      'SECURITY.md',
      nativeBinary,
    ]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    assert.equal(existsSync(join(packageRoot, 'src')), false, 'Windows source must not be published');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not trigger install builds');
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    const loader = readFileSync(join(packageRoot, 'dist/index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`../${nativeBinary}`), 'loader must probe the packaged OpenHarmony addon');
    assertAarch64Elf(join(packageRoot, nativeBinary));
    const binary = readFileSync(join(packageRoot, nativeBinary));
    for (const symbol of [registryEnv, 'Unable to open registry key', 'HKEY_LOCAL_MACHINE']) {
      assert.ok(binary.includes(Buffer.from(symbol)), `addon must contain ${symbol}`);
    }
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const native = mode === 'overrides' ? projectRequire(join(packageRoot, nativeBinary)) : null;
  if (native) {
    assert.equal(typeof native.GetStringRegKey, 'function');
    assert.equal(typeof native.GetDWORDRegKey, 'function');
  }
  const api = requirePackage(upstream);
  assert.equal(typeof api.GetStringRegKey, 'function');
  assert.equal(typeof api.GetDWORDRegKey, 'function');
  const imported = await importPackage(upstream);
  const importedApi = imported.default?.GetStringRegKey ? imported.default : imported;
  assert.equal(typeof importedApi.GetStringRegKey, 'function');
  assert.equal(typeof importedApi.GetDWORDRegKey, 'function');

  if (mode === 'overrides') {
    const expectedBinding = resolve(packageRoot, nativeBinary);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === expectedBinding),
      `loader must select ${nativeBinary}`,
    );
  }

  const savedEnv = new Map(
    [registryEnv, 'HOME', 'XDG_DATA_HOME'].map((name) => [name, process.env[name]]),
  );
  const workDir = mkdtempSync(join(tmpdir(), 'vscode-windows-registry-port-'));
  try {
    const primaryDir = join(workDir, 'primary');
    const overrideDir = join(workDir, 'override');
    const homeDir = join(workDir, 'home');
    const xdgDir = join(workDir, 'xdg');
    mkdirSync(primaryDir);
    mkdirSync(overrideDir);
    mkdirSync(homeDir);
    mkdirSync(xdgDir);
    const { longValue } = writeMachineHive(primaryDir);
    writeUserHive(primaryDir, 'OpenHarmony');
    writeUserHive(overrideDir, 'Overridden');

    process.env[registryEnv] = primaryDir;

    const machinePath = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion';
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'ProgramFilesPath'), 'C:\\Program Files');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath.toLowerCase(), 'programfilespath'), 'C:\\Program Files');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE/Microsoft/Windows/CurrentVersion', 'ProgramFilesPath'), 'C:\\Program Files');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, ''), 'default value');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Quoted "Name"'), 'quoted name value');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'ExpandPath'), '%ProgramFiles%');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Continued'), 'AB');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Unicode'), 'Héllo ✓');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Empty'), '');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Escaped'), 'quote " slash \\ tab \t newline \n done');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Long'), longValue);

    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Version'), 10);
    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath, 'DwordMax'), 0xffffffff);
    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath, 'DwordHigh'), 0x80000000);
    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath, 'DwordZero'), 0);
    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath.toLowerCase(), 'version'), 10);

    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Version'), undefined);
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'OtherValue'), undefined);
    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath, 'ProgramFilesPath'), undefined);
    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath, 'OtherValue'), undefined);
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'Deleted'), undefined);
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'MissingValue'), undefined);
    assert.equal(api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', machinePath, 'MissingValue'), undefined);
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\EmptyKey', 'Missing'), undefined);
    assert.throws(
      () => api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\DeletedTree', 'Value'),
      (error) => error.message === 'Unable to open registry key',
    );
    assert.throws(
      () => api.GetDWORDRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\MissingKey', 'Value'),
      (error) => error.message === 'Unable to open registry key',
    );
    assert.throws(
      () => api.GetStringRegKey('HKEY_USERS', 'SOFTWARE', 'Value'),
      (error) => error.message === 'Unable to open registry key',
    );

    assert.equal(api.GetStringRegKey('HKEY_CURRENT_USER', 'Software\\Vendor\\App', 'Name'), 'OpenHarmony');
    assert.equal(api.GetDWORDRegKey('HKEY_CURRENT_USER', 'software\\vendor\\app', 'DWORD'), 42);
    assert.equal(api.GetStringRegKey('HKEY_CURRENT_USER', 'Software\\Vendor\\App', 'Expand'), '%USER%');
    assert.equal(typeof native?.GetStringRegKey, 'function');
    assertCommonValidation(api, native);

    process.env[registryEnv] = `${overrideDir}:${primaryDir}`;
    assert.equal(api.GetStringRegKey('HKEY_CURRENT_USER', 'Software\\Vendor\\App', 'Name'), 'Overridden');
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'ProgramFilesPath'), 'C:\\Program Files');
    process.env[registryEnv] = `${primaryDir}:${overrideDir}`;
    assert.equal(api.GetStringRegKey('HKEY_CURRENT_USER', 'Software\\Vendor\\App', 'Name'), 'OpenHarmony');

    delete process.env[registryEnv];
    delete process.env.XDG_DATA_HOME;
    process.env.HOME = homeDir;
    const defaultDir = join(homeDir, '.local', 'share', 'ohos', 'windows-registry');
    mkdirSync(defaultDir, { recursive: true });
    writeFileSync(
      join(defaultDir, 'HKEY_LOCAL_MACHINE.reg'),
      'Windows Registry Editor Version 5.00\r\n\r\n[HKEY_LOCAL_MACHINE\\SOFTWARE\\Location]\r\n"Source"="home"\r\n',
    );
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\Location', 'Source'), 'home');

    const xdgRegistryDir = join(xdgDir, 'ohos', 'windows-registry');
    mkdirSync(xdgRegistryDir, { recursive: true });
    writeFileSync(
      join(xdgRegistryDir, 'HKEY_LOCAL_MACHINE.reg'),
      'Windows Registry Editor Version 5.00\r\n\r\n[HKEY_LOCAL_MACHINE\\SOFTWARE\\Location]\r\n"Source"="xdg"\r\n',
    );
    process.env.XDG_DATA_HOME = xdgDir;
    assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\Location', 'Source'), 'xdg');

    process.env[registryEnv] = '';
    assert.throws(
      () => api.GetStringRegKey('HKEY_LOCAL_MACHINE', machinePath, 'ProgramFilesPath'),
      (error) => error.message === 'Unable to open registry key',
    );

    process.env[registryEnv] = primaryDir;
    const childScript = join(workDir, 'child.cjs');
    writeFileSync(childScript, `
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const [projectDir, upstream] = process.argv.slice(2);
const api = createRequire(path.join(projectDir, 'package.json'))(upstream);
assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\\\Microsoft\\\\Windows\\\\CurrentVersion', 'ProgramFilesPath'), 'C:\\\\Program Files');
assert.equal(api.GetDWORDRegKey('HKEY_CURRENT_USER', 'Software\\\\Vendor\\\\App', 'Dword'), 42);
assert.equal(api.GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\\\EmptyKey', 'Missing'), undefined);
process.stdout.write(JSON.stringify({ machine: true, user: true, missing: true }));
`);
    const child = run(
      process.execPath,
      [childScript, projectDir, upstream],
      {
        cwd: projectDir,
        capture: true,
        timeout: 30000,
        env: { [registryEnv]: primaryDir },
      },
    );
    assert.deepEqual(JSON.parse(child.stdout), { machine: true, user: true, missing: true });

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        nativeAddon: nativeBinary,
        hives: 2,
        stringValues: true,
        expandStrings: true,
        dwordValues: true,
        utf16le: true,
        unicode: true,
        longValues: true,
        caseInsensitive: true,
        deletions: true,
        searchOrder: true,
        defaultLocations: true,
        validation: true,
        crossProcess: true,
      },
      assets: [],
    };
  } finally {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
