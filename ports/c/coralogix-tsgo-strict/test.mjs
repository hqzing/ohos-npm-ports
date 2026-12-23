// @test-setup: true
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@coralogix/tsgo-strict';
const portPackage = '@ohos-npm-ports/coralogix-tsgo-strict';
const slotPackage = `${portPackage}-openharmony-arm64`;

export function setup({ projectDir }) {
  const manifestPath = join(projectDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dependencies ??= {};
  manifest.dependencies.tsrs = process.platform === 'openharmony'
    ? 'npm:@ohos-npm-ports/tsrs@7.1.0-1'
    : '7.1.0';
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function write(root, path, contents) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function createFixture(root) {
  write(root, 'tsconfig.json', `${JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'node16',
      moduleResolution: 'node16',
      strict: false,
      noEmit: true,
      skipLibCheck: true,
      plugins: [{ name: 'typescript-strict-plugin', paths: ['src/in-scope'] }],
    },
    // Upstream 0.3.0 drops out-of-scope files from include expansion on Windows.
    // Keep explicit files there so path and pragma filtering are still covered.
    ...(process.platform === 'win32'
      ? {
        files: [
          'src/in-scope/bad.ts',
          'src/in-scope/opt-out.ts',
          'src/out-of-scope/loose.ts',
          'src/out-of-scope/opt-in.ts',
        ],
      }
      : { include: ['src/**/*'] }),
  }, null, 2)}\n`);
  // The plugin paths prefix comparison does not normalize Windows verbatim paths.
  const badPragma = process.platform === 'win32' ? '// @ts-strict\n' : '';
  write(root, 'src/in-scope/bad.ts', `${badPragma}export function needsType(value) {\n  return value * 2;\n}\n`);
  write(root, 'src/in-scope/opt-out.ts', '// @ts-strict-ignore\nexport function skipped(value) {\n  return value * 2;\n}\n');
  write(root, 'src/out-of-scope/loose.ts', 'export function loose(value) {\n  return value * 2;\n}\n');
  write(root, 'src/out-of-scope/opt-in.ts', '// @ts-strict\nexport function optedIn(value) {\n  return value * 2;\n}\n');
}

export default async function test({ projectDir, requirePackage, resolvePackage, run, mode, version, revision }) {
  const resolvers = [
    createRequire(join(projectDir, 'node_modules', 'consumer-deps', 'package.json')),
    createRequire(join(projectDir, 'package.json')),
  ];
  const resolve = (specifier) => {
    for (const resolver of resolvers) {
      try {
        return resolver.resolve(specifier);
      } catch (error) {
        if (!['ERR_PACKAGE_PATH_NOT_EXPORTED', 'MODULE_NOT_FOUND'].includes(error.code)) throw error;
      }
    }
    return resolvePackage(specifier);
  };
  const load = (specifier) => {
    for (const resolver of resolvers) {
      try {
        return resolver(specifier);
      } catch (error) {
        if (!['ERR_PACKAGE_PATH_NOT_EXPORTED', 'MODULE_NOT_FOUND'].includes(error.code)) throw error;
      }
    }
    return requirePackage(specifier);
  };

  const manifestPath = resolve(`${upstream}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(manifest.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(manifest.bin['tsgo-strict'], 'bin/tsgo-strict');
  const packageRoot = dirname(manifestPath);
  const cliPath = join(packageRoot, manifest.bin['tsgo-strict']);
  const isScript = readFileSync(cliPath).subarray(0, 2).toString() === '#!';
  const runCli = (args, allowExitCodes = [0]) => {
    const options = { cwd: fixture, capture: true, allowExitCodes };
    return isScript
      ? run(process.execPath, [cliPath, ...args], options)
      : run(cliPath, args, options);
  };

  if (mode === 'overrides') {
    assert.equal(manifest.optionalDependencies[slotPackage], `${version}-${revision}`);
    for (const [name, range] of Object.entries(manifest.optionalDependencies)) {
      if (name.startsWith('@coralogix/tsgo-strict-')) assert.equal(range, version, `${name} must keep the upstream version`);
    }
    if (process.platform === 'openharmony') {
      const resolver = load(`${upstream}/lib/resolve.js`);
      assert.equal(resolver.pickPackage(), slotPackage);
      const slotManifestPath = resolve(`${slotPackage}/package.json`);
      const slotManifest = load(`${slotPackage}/package.json`);
      assert.equal(slotManifest.name, slotPackage);
      assert.equal(slotManifest.version, `${version}-${revision}`);
      const slotRoot = dirname(slotManifestPath);
      const binary = join(slotRoot, 'bin', 'tsgo-strict');
      const addon = join(slotRoot, 'native', 'tsgo-strict.node');
      assert.equal(resolver.resolveBinary(), binary);
      assert.equal(resolver.resolveNativeAddon(), addon);
      assert.ok(existsSync(binary));
      assert.ok(existsSync(addon));
    }
  }

  const fixture = mkdtempSync(join(projectDir, '.tsgo-strict-fixture-'));
  try {
    createFixture(fixture);

    const versionRun = runCli(['--version']);
    assert.ok(`${versionRun.stdout}${versionRun.stderr}`.includes(`tsgo-strict ${version}`), `${versionRun.stdout}${versionRun.stderr}`);

    if (process.platform !== 'win32') {
      const cliRun = runCli(['--project', 'tsconfig.json'], [1]);
      const cliOutput = `${cliRun.stdout}${cliRun.stderr}`;
      assert.match(cliOutput, /TS7006/);
      assert.match(cliOutput, /in-scope[\\/]bad\.ts/);
      assert.match(cliOutput, /out-of-scope[\\/]opt-in\.ts/);
      assert.doesNotMatch(cliOutput, /opt-out\.ts/);
      assert.doesNotMatch(cliOutput, /out-of-scope[\\/]loose\.ts/);

      const listed = runCli(['--project', 'tsconfig.json', '--list-files']);
      const listedFiles = listed.stdout.trim().split('\n').map((line) => line.replaceAll('\\', '/'));
      assert.ok(listedFiles.some((file) => file.endsWith('/src/in-scope/bad.ts')));
      assert.ok(
        listedFiles.some((file) => file.endsWith('/src/out-of-scope/opt-in.ts')),
        `Resolved files:\n${listedFiles.join('\n')}`,
      );
      assert.ok(listedFiles.every((file) => !file.endsWith('/src/in-scope/opt-out.ts')));
      assert.ok(listedFiles.every((file) => !file.endsWith('/src/out-of-scope/loose.ts')));
    }

    const api = load(upstream);
    assert.equal(typeof api.run, 'function');
    if (process.platform === 'win32') {
      // Upstream 0.3.0 canonicalizes the CLI cwd to a verbatim `\\?\` path.
      // tsrs normalizes that into a `//?/...` network path and refuses to read
      // the project, and this OpenHarmony-only port still ships the upstream
      // Windows binary in both baseline and override modes. Exercise file
      // listing through the N-API entry point, which receives an ordinary cwd.
      const listed = await api.run({ project: 'tsconfig.json', cwd: fixture, listFiles: true });
      assert.equal(listed.exitCode, 0);
      assert.ok(Array.isArray(listed.files));
      const listedFiles = listed.files.map((file) => file.replaceAll('\\', '/'));
      assert.ok(listedFiles.some((file) => file.endsWith('/src/in-scope/bad.ts')));
      assert.ok(
        listedFiles.some((file) => file.endsWith('/src/out-of-scope/opt-in.ts')),
        `Resolved files:\n${listedFiles.join('\n')}`,
      );
      assert.ok(listedFiles.every((file) => !file.endsWith('/src/in-scope/opt-out.ts')));
      assert.ok(listedFiles.every((file) => !file.endsWith('/src/out-of-scope/loose.ts')));
    }

    const full = await api.run({ project: 'tsconfig.json', cwd: fixture });
    assert.equal(full.backend, 'tsrs');
    assert.equal(full.exitCode, 1);
    assert.ok(full.errorCount > 0);
    assert.ok(Array.isArray(full.timings) && full.timings.length > 0);
    assert.ok(full.timings.every((entry) => typeof entry.label === 'string' && entry.durationMs >= 0));
    if (mode === 'overrides' && process.platform === 'openharmony') {
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(loaded.some((file) => file.endsWith('/native/tsgo-strict.node')), 'OpenHarmony addon was not loaded');
    }
    assert.ok(full.diagnostics.some((diagnostic) => diagnostic.code === 7006));
    const files = full.diagnostics.map((diagnostic) => diagnostic.file.replaceAll('\\', '/'));
    assert.ok(files.some((file) => file.endsWith('/src/in-scope/bad.ts')));
    assert.ok(
      files.some((file) => file.endsWith('/src/out-of-scope/opt-in.ts')),
      `Diagnostic files:\n${files.join('\n')}`,
    );
    assert.ok(files.every((file) => !file.endsWith('/src/in-scope/opt-out.ts')));
    assert.ok(files.every((file) => !file.endsWith('/src/out-of-scope/loose.ts')));

    const subset = await api.run({ project: 'tsconfig.json', cwd: fixture, subset: ['src/out-of-scope/loose.ts'] });
    assert.equal(subset.exitCode, 0);
    assert.equal(subset.errorCount, 0);
    assert.deepEqual(subset.diagnostics, []);

    await assert.rejects(
      api.run({ project: 'tsconfig.json', cwd: fixture, backend: 'invalid' }),
      /unknown backend/,
    );

    return {
      result: {
        cliVersion: true,
        cliStrict: 'TS7006',
        listFiles: true,
        apiRun: true,
        pragmas: true,
        subset: true,
        backend: 'tsrs',
        timings: true,
        invalidBackendRejected: true,
      },
      assets: [],
    };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}
