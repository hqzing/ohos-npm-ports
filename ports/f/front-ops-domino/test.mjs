// @test-setup: true
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@front-ops/domino';
const portPackage = '@ohos-npm-ports/front-ops-domino';
const nativeBinary = 'domino.openharmony-arm64.node';
const cliBinary = 'domino';

export function setup({ projectDir }) {
  if (process.platform !== 'win32') return;
  // Upstream 2.2.2 publishes its win32 optional platform package with
  // libc: ["musl"], so npm treats it as unsupported on Windows and omits the
  // native binding. Override npm's libc detection to match that metadata so
  // both baseline and overrides install the real upstream Windows binaries.
  writeFileSync(join(projectDir, '.npmrc'), 'libc=musl\n');
}

function writeFixture(root, relativePath, content) {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'domino-port-test-'));
  writeFixture(root, 'nx.json', '{}\n');
  writeFixture(
    root,
    'tsconfig.base.json',
    `${JSON.stringify(
      {
        compilerOptions: {
          baseUrl: '.',
          paths: { '@acme/lib': ['libs/lib/src/index.ts'] },
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFixture(root, 'libs/lib/project.json', `${JSON.stringify({ name: 'lib', sourceRoot: 'libs/lib/src' }, null, 2)}\n`);
  writeFixture(root, 'libs/lib/src/index.ts', 'export const widget = () => 1\nexport const stable = 1\n');
  writeFixture(root, 'apps/app/project.json', `${JSON.stringify({ name: 'app', sourceRoot: 'apps/app/src' }, null, 2)}\n`);
  writeFixture(
    root,
    'apps/app/src/main.ts',
    "import { widget } from '@acme/lib'\nexport const run = () => widget()\n",
  );
  writeFixture(root, 'libs/config/project.json', `${JSON.stringify({ name: 'config' }, null, 2)}\n`);
  writeFixture(
    root,
    'apps/web/project.json',
    `${JSON.stringify(
      {
        name: 'web',
        targets: { deploy: { dependsOn: [{ projects: ['config'], target: 'build' }] } },
      },
      null,
      2,
    )}\n`,
  );
  return root;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.bin, './bin/domino.js');
    assert.ok(!Object.hasOwn(pkg, 'packageManager'), 'packageManager must not be published');
    for (const script of ['prepublishOnly', 'prepare', 'version', 'preversion', 'artifacts']) {
      assert.ok(!Object.hasOwn(pkg.scripts ?? {}, script), `${script} script must not be published`);
    }
    assert.ok(Array.isArray(pkg.files), 'files must be an array');
    for (const file of ['domino*', nativeBinary, cliBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.ok(name.startsWith('@front-ops/domino-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }

    const bindingPath = join(packageRoot, nativeBinary);
    const cliPath = join(packageRoot, cliBinary);
    assert.ok(existsSync(join(packageRoot, 'index.d.ts')), 'missing type declarations');
    assert.ok(existsSync(bindingPath), `missing bundled binding: ${bindingPath}`);
    assert.ok(existsSync(cliPath), `missing bundled CLI binary: ${cliPath}`);
    assertAarch64Elf(bindingPath);
    assertAarch64Elf(cliPath);
    assert.equal(lstatSync(bindingPath).mode & 0o111, 0, 'binding must not be executable');
    if (process.platform !== 'win32') {
      assert.notEqual(lstatSync(cliPath).mode & 0o111, 0, 'CLI binary must be executable');
    }
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.discoverProjects, 'function');
  assert.equal(typeof api.findAffected, 'function');
  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  assert.equal(typeof esmApi.discoverProjects, 'function');
  assert.equal(typeof esmApi.findAffected, 'function');

  const root = createFixture();
  try {
    const git = (...args) =>
      run('git', args, { cwd: root, capture: true });
    git('init', '-q');
    git('checkout', '-q', '-B', 'main');
    git('add', '.');
    git('-c', 'user.email=test@example.com', '-c', 'user.name=Port Test', 'commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feature');
    writeFixture(root, 'libs/lib/src/index.ts', 'export const widget = () => 2\nexport const stable = 1\n');
    git('-c', 'user.email=test@example.com', '-c', 'user.name=Port Test', 'commit', '-q', '-am', 'change widget');

    const projects = api.discoverProjects(root);
    assert.deepEqual(
      projects.map((project) => project.name).sort(),
      ['app', 'config', 'lib', 'web'],
    );
    const web = projects.find((project) => project.name === 'web');
    assert.deepEqual([...(web.configDependencies ?? [])], ['config']);

    const options = { cwd: root, base: 'main', projects, lockfileStrategy: 'none' };
    const affected = api.findAffected(options);
    assert.deepEqual([...affected.affectedProjects].sort(), ['app', 'lib']);
    assert.throws(
      () => api.findAffected({ ...options, rootTsconfigStrategy: 'invalid' }),
      /Invalid root tsconfig strategy/,
    );

    const cliScript = join(packageRoot, 'bin', 'domino.js');
    const versionRun = run(process.execPath, [cliScript, '--version'], { capture: true });
    assert.equal(versionRun.stdout.trim(), `domino ${version}`);
    const allRun = run(
      process.execPath,
      [cliScript, 'affected', '--all', '--json', '--cwd', root],
      { capture: true },
    );
    assert.deepEqual(JSON.parse(allRun.stdout).sort(), ['app', 'config', 'lib', 'web']);
    const affectedRun = run(
      process.execPath,
      [cliScript, 'affected', '--base', 'main', '--json', '--cwd', root, '--lockfile-strategy', 'none'],
      { capture: true },
    );
    assert.deepEqual(JSON.parse(affectedRun.stdout).sort(), ['app', 'lib']);

    if (process.platform === 'openharmony' && mode === 'overrides') {
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
      assert.ok(
        loaded.some((file) => file === join(packageRoot, nativeBinary)),
        `OpenHarmony loader did not select the bundled binding: ${loaded.join(', ')}`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  return {
    result: {
      packageManifest: true,
      discoverProjects: true,
      configDependencies: true,
      findAffected: true,
      invalidStrategyRejected: true,
      cliVersion: true,
      cliAllProjects: true,
      cliAffectedProjects: true,
      bundledOpenHarmonyArtifacts: true,
    },
    assets: [],
  };
}
