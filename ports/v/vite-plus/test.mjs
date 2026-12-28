import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

function verifyCoreResolution(root, mode, version, revision) {
  const source = readFileSync(resolve(root, 'dist/bin.js'), 'utf8');
  const resolveStart = source.indexOf('function resolveCore(');
  assert.notEqual(resolveStart, -1);
  const implementation = source.slice(resolveStart, source.indexOf('\n}', resolveStart) + 2);
  const aliasStart = source.indexOf('function readAliasCoreVersion(');
  assert.notEqual(aliasStart, -1);
  const aliasImplementation = source.slice(aliasStart, source.indexOf('\n}', aliasStart) + 2);
  const cliManifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const aliasSpec = cliManifest.dependencies?.vite;
  assert.match(aliasSpec ?? '', /^npm:@voidzero-dev\/vite-plus-core@/);
  const coreVersion = aliasSpec.slice('npm:@voidzero-dev/vite-plus-core@'.length);
  assert.ok(coreVersion);
  const prerelease = `${version}-beta.1`;
  for (const platform of ['openharmony', 'linux', 'darwin', 'win32']) {
    for (const [name, packageVersion] of [
      ['@ohos-npm-ports/vite-plus', `${version}-${revision}`],
      ['@ohos-npm-ports/vite-plus', `${prerelease}-${revision}`],
      ['vite-plus', version],
      ['vite-plus', prerelease],
    ]) {
      if (mode === 'baseline' && name.startsWith('@ohos-npm-ports/')) continue;
      const checks = [];
      const manifests = {
        'vite-plus/package.json': {
          name,
          version: packageVersion,
          dependencies: { vite: `npm:@voidzero-dev/vite-plus-core@${coreVersion}` },
        },
      };
      const context = {
        process: { platform, cwd: () => '/project' },
        createRequire: () => ({ resolve: value => value }),
        readJsonFile: value => {
          assert.ok(Object.hasOwn(manifests, value), `Unexpected manifest read: ${value}`);
          return manifests[value];
        },
        coreAliasVersion: spec => spec?.startsWith('npm:@voidzero-dev/vite-plus-core@')
          ? spec.slice('npm:@voidzero-dev/vite-plus-core@'.length)
          : undefined,
        isObjectValue: value => typeof value === 'object' && value !== null && !Array.isArray(value),
        checkCoreVersion: (_, value) => {
          checks.push(value);
          return coreVersion;
        },
        checkProjectCoreVersion: (_, __, value) => checks.push(value),
      };
      context.readAliasCoreVersion = runInNewContext(`(${aliasImplementation})`, context);
      const fn = runInNewContext(`(${implementation.replace('import.meta.url', '"cli"')})`, context);
      assert.equal(fn('/pack'), 'vite/pack');
      assert.deepEqual(checks, [coreVersion, coreVersion], platform);
    }
  }
}

function verifyProjectBuild(root, projectDir) {
  const fixture = mkdtempSync(resolve(projectDir, '.vite-plus-test-'));
  try {
    writeFileSync(resolve(fixture, 'package.json'), '{"private":true,"type":"module"}\n');
    writeFileSync(resolve(fixture, 'index.html'), '<!doctype html><html><body><div id="app"></div><script type="module" src="/main.ts"></script></body></html>\n');
    writeFileSync(resolve(fixture, 'main.ts'), 'const message: string = "vite-plus-native-proof"; document.querySelector("#app")!.textContent = message;\n');
    execFileSync(process.execPath, [resolve(root, 'bin/vp'), 'build'], { cwd: fixture, encoding: 'utf8', timeout: 120000 });
    const output = resolve(fixture, 'dist');
    const files = readdirSync(output, { recursive: true }).filter(file => statSync(resolve(output, file)).isFile());
    const scripts = files.filter(file => file.endsWith('.js')).map(file => readFileSync(resolve(output, file), 'utf8')).join('\n');
    assert.ok(scripts.includes('vite-plus-native-proof'));
    assert.ok(!scripts.includes('message: string'));
    assert.match(readFileSync(resolve(output, 'index.html'), 'utf8'), /<script\b/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

export default function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const root = dirname(resolvePackage('vite-plus/package.json'));
  const binding = requirePackage(resolve(root, 'binding/index.cjs'));
  assert.equal(typeof binding.run, 'function');
  assert.equal(typeof binding.runCommand, 'function');
  const output = execFileSync(process.execPath, [resolve(root, 'bin/vp'), '--version'], { encoding: 'utf8', timeout: 30000 });
  assert.ok(output.includes(version), output);
  verifyCoreResolution(root, mode, version, revision);
  verifyProjectBuild(root, projectDir);
  return { result: { coreResolution: true, projectBuild: true }, assets: [] };
}
