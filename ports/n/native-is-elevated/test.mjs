// @test-platforms: openharmony
// @test-platform-reason: This port builds and ships an OpenHarmony arm64 N-API backend for the upstream native addon and restricts the package to OpenHarmony arm64, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = 'native-is-elevated';
const portPackage = '@ohos-npm-ports/native-is-elevated';
const nativeBinary = 'iselevated.openharmony-arm64.node';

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
  assert.ok(
    readFileSync(file).includes(Buffer.from('isElevated')),
    'addon must contain the isElevated export',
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
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'index.d.ts', 'README.md', 'LICENSE', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not be shipped');
    assert.equal(existsSync(join(packageRoot, 'src')), false, 'native source must not be shipped');
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`./${nativeBinary}`), 'loader must probe the packaged OpenHarmony addon');
    assert.ok(loader.includes("process.platform === 'win32'"), 'Windows loader branch must remain');
    assert.ok(
      loader.includes("require('./build/Release/iselevated')"),
      'upstream Windows addon path must remain',
    );
    assertAarch64Elf(join(packageRoot, nativeBinary));
  }

  const isElevated = requirePackage(upstream);
  assert.equal(typeof isElevated, 'function');
  const expected = process.geteuid() === 0;
  assert.equal(isElevated(), expected);
  assert.equal(typeof isElevated(), 'boolean');
  for (let call = 0; call < 4; call += 1) {
    assert.equal(isElevated(), expected, `repeated call ${call} must stay consistent`);
  }

  const imported = await importPackage(upstream);
  assert.equal(typeof imported.default, 'function');
  assert.equal(imported.default(), expected);

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  if (process.platform === 'openharmony') {
    const nativePath = resolve(packageRoot, nativeBinary);
    const native = requirePackage(nativePath);
    assert.equal(typeof native.isElevated, 'function');
    assert.equal(native.isElevated(), expected);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === nativePath),
      'OpenHarmony loader must select the packaged native addon',
    );
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony addon was not loaded: ${sharedObjects.join(', ')}`,
    );

    const childScript = [
      "'use strict';",
      "const path = require('node:path');",
      "const { createRequire } = require('node:module');",
      "const projectDir = process.argv[1];",
      `const api = createRequire(path.join(projectDir, 'package.json'))('${upstream}');`,
      'const value = api();',
      "if (typeof value !== 'boolean') throw new Error('expected a boolean result');",
      "if (value !== (process.geteuid() === 0)) throw new Error('elevation result mismatch');",
      "process.stdout.write(JSON.stringify({ elevated: value, euid: process.geteuid() }));",
    ].join('\n');
    const child = run(process.execPath, ['-e', childScript, projectDir], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
    });
    const childResult = JSON.parse(child.stdout.trim());
    assert.equal(childResult.elevated, expected);
    assert.equal(childResult.euid, process.geteuid());

    if (process.geteuid() === 0) {
      const copyRoot = mkdtempSync(join(tmpdir(), 'native-is-elevated-port-'));
      try {
        cpSync(packageRoot, copyRoot, { recursive: true });
        chmodSync(copyRoot, 0o755);
        const unprivilegedScript = [
          "'use strict';",
          "const api = require(process.env.PORT_PACKAGE_DIR);",
          'const value = api();',
          "if (typeof value !== 'boolean') throw new Error('expected a boolean result');",
          'process.stdout.write(JSON.stringify({ elevated: value, euid: process.geteuid() }));',
        ].join('\n');
        const unprivileged = spawnSync(
          process.execPath,
          ['-e', unprivilegedScript],
          {
            cwd: copyRoot,
            encoding: 'utf8',
            timeout: 30000,
            uid: 65534,
            gid: 65534,
            env: { ...process.env, PORT_PACKAGE_DIR: copyRoot },
          },
        );
        assert.equal(unprivileged.error, undefined, `unprivileged child failed to start: ${unprivileged.error}`);
        assert.equal(unprivileged.status, 0, `unprivileged child failed: ${unprivileged.stderr}`);
        const unprivilegedResult = JSON.parse(unprivileged.stdout.trim());
        assert.equal(unprivilegedResult.euid, 65534);
        assert.equal(unprivilegedResult.elevated, false, 'non-root child must not be elevated');
      } finally {
        rmSync(copyRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      platform: process.platform,
      elevated: expected,
      nativeAddon: process.platform === 'openharmony',
      repeatedCalls: true,
      esmInterop: true,
      crossProcess: true,
      unprivilegedResult: true,
    },
    assets: [],
  };
}
