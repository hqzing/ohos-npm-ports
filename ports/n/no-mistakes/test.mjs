import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'no-mistakes';
const portPackage = '@ohos-npm-ports/no-mistakes';
const slotName = 'no-mistakes-openharmony-arm64';
const slotPackage = `@ohos-npm-ports/${slotName}`;
const expectedExports = ['add', 'base'];
const expectedArtifacts = ['dependencies', 'dependents', 'symbols', 'plan'];
const expectedPlatformPackages = {
  'darwin/arm64': 'no-mistakes-darwin-arm64',
  'linux/arm64': 'no-mistakes-linux-arm64-gnu',
  'linux/x64': 'no-mistakes-linux-x64-gnu',
  'openharmony/arm64': slotName,
  'win32/x64': 'no-mistakes-win32-x64-msvc',
};

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function createFixture(projectDir) {
  const root = join(projectDir, 'fixture-project');
  write(
    join(root, 'package.json'),
    `${JSON.stringify({ name: 'no-mistakes-fixture', private: true, type: 'module' }, null, 2)}\n`,
  );
  write(
    join(root, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
        },
        include: ['src'],
      },
      null,
      2,
    )}\n`,
  );
  write(
    join(root, '.no-mistakes.yml'),
    [
      'projects:',
      '  root:',
      '    type: library',
      '    root: .',
      'test_plan:',
      '  vitest:',
      '    fullSuiteTriggers:',
      '      projects:',
      '        root: true',
      'rules: []',
      '',
    ].join('\n'),
  );
  write(
    join(root, 'src', 'utils.ts'),
    [
      'export function add(left: number, right: number): number {',
      '  return left + right;',
      '}',
      '',
      'export const base = 40;',
      '',
    ].join('\n'),
  );
  write(
    join(root, 'src', 'main.ts'),
    ['import { add, base } from "./utils";', '', 'export const total = add(base, 2);', ''].join(
      '\n',
    ),
  );
  write(
    join(root, 'src', 'utils.test.ts'),
    [
      'import { add, base } from "./utils";',
      '',
      'test("adds", () => {',
      '  if (add(base, 2) !== 42) throw new Error("unexpected total");',
      '});',
      '',
    ].join('\n'),
  );
  return root;
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
  helper,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const tools = await import(helper);
  const packageRoot = tools.packageRoot(upstream);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.equal(pkg.bin['no-mistakes'], 'bin/no-mistakes.js');
  for (const file of ['bin/', 'index.js', 'index.mjs', 'planning.js', 'scripts/native-package.js']) {
    assert.ok(pkg.files.includes(file), `published files must include ${file}`);
  }

  const nativePackage = createRequire(import.meta.url)(
    join(packageRoot, 'scripts', 'native-package.js'),
  );
  for (const [key, expected] of Object.entries(expectedPlatformPackages)) {
    // Upstream does not know about OpenHarmony; only the ported package maps it.
    if (key === 'openharmony/arm64' && mode !== 'overrides') continue;
    const [platform, arch] = key.split('/');
    assert.equal(nativePackage.nativePackageName(platform, arch), expected);
  }

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotName], `npm:${slotPackage}@${expectedVersion}`);
    for (const name of [
      'no-mistakes-darwin-arm64',
      'no-mistakes-linux-arm64-gnu',
      'no-mistakes-linux-x64-gnu',
      'no-mistakes-win32-x64-msvc',
    ]) {
      assert.equal(pkg.optionalDependencies[name], version);
    }
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const slotManifestPath = projectRequire.resolve(`${slotName}/package.json`);
    const slotRoot = dirname(slotManifestPath);
    const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.equal(slotManifest.main, 'bin/no-mistakes.node');
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.ok(slotManifest.files.includes('bin/'));
    const cliPath = join(slotRoot, 'bin', 'no-mistakes');
    const addonPath = join(slotRoot, 'bin', 'no-mistakes.node');
    assert.ok(lstatSync(cliPath).isFile() && !lstatSync(cliPath).isSymbolicLink());
    assert.ok(lstatSync(addonPath).isFile() && !lstatSync(addonPath).isSymbolicLink());
    assert.ok(statSync(cliPath).size > 0 && statSync(addonPath).size > 0);
    assert.equal(statSync(cliPath).mode & 0o111, 0o111, 'slot CLI must stay executable');
    const resolved = nativePackage.resolveNativePackage();
    assert.equal(resolved.name, slotName);
    assert.equal(realpathSync(resolved.cliPath), realpathSync(cliPath));
    assert.equal(realpathSync(resolved.addonPath), realpathSync(addonPath));
    assert.equal(resolved.cliPath, cliPath);
    assert.equal(resolved.addonPath, addonPath);
  }

  const root = createFixture(projectDir);
  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(typeof cjs.version, 'function');
  assert.equal(await cjs.version(), version);
  assert.equal(typeof esm.version, 'function');
  assert.equal(await esm.version(), version);
  assert.equal(await esm.default.version(), version);

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const slotRoot = dirname(projectRequire.resolve(`${slotName}/package.json`));
    const expectedAddon = realpathSync(join(slotRoot, 'bin', 'no-mistakes.node'));
    const loadedAddons = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loadedAddons.includes(expectedAddon),
      `OpenHarmony addon was not loaded: ${loadedAddons.join(', ')}`,
    );
  }

  const skillList = await cjs.listSkills();
  const skillNames = skillList.skills.map((skill) => skill.name);
  assert.deepEqual(skillNames, [...skillNames].sort());
  assert.ok(skillNames.includes('no-mistakes'));
  assert.ok(skillNames.includes('postgresql-rules'));
  const skill = await cjs.getSkill({ name: 'postgresql-rules' });
  assert.equal(skill.name, 'postgresql-rules');
  assert.ok(skill.text.startsWith('---\nname: postgresql-rules\n'));

  const validMermaid = await cjs.validateMermaidMarkdown({
    content: '```mermaid\nflowchart LR\n  A --> B\n```',
    file: 'docs/design.md',
  });
  assert.equal(validMermaid.valid, true);
  assert.equal(validMermaid.diagramCount, 1);
  assert.deepEqual(validMermaid.diagnostics, []);
  const invalidMermaid = await cjs.validateMermaidMarkdown({
    content: '```mermaid\nflowchart LR\n  A -->\n```',
    file: 'docs/bad.md',
  });
  assert.equal(invalidMermaid.valid, false);
  assert.ok(invalidMermaid.diagnostics.length > 0);

  const dependencies = await cjs.dependencies({
    root,
    files: ['src/main.ts'],
    relationships: ['import'],
  });
  assert.deepEqual(dependencies.roots.map((path) => path.replaceAll('\\', '/')), ['src/main.ts']);
  assert.deepEqual(
    dependencies.files.map((file) => file.path.replaceAll('\\', '/')),
    ['src/utils.ts'],
  );
  assert.deepEqual(await esm.dependencies({
    root,
    files: ['src/main.ts'],
    relationships: ['import'],
  }), dependencies);

  const dependents = await cjs.dependents({
    root,
    files: ['src/utils.ts'],
    relationships: ['import'],
  });
  const dependentPaths = dependents.files.map((file) => file.path.replaceAll('\\', '/')).sort();
  assert.ok(dependentPaths.includes('src/main.ts'));
  assert.ok(dependentPaths.includes('src/utils.test.ts'));
  assert.deepEqual(await esm.dependents({
    root,
    files: ['src/utils.ts'],
    relationships: ['import'],
  }), dependents);

  const symbols = await cjs.symbols({ root, files: ['src/utils.ts'], include: 'both' });
  const exportNames = symbols.files[0].exports.map((entry) => entry.name).sort();
  assert.deepEqual(exportNames, expectedExports);
  assert.deepEqual(await esm.symbols({ root, files: ['src/utils.ts'], include: 'both' }), symbols);

  const planOptions = { root, framework: 'vitest', changedFiles: ['src/utils.ts'] };
  const plan = await cjs.testsPlan(planOptions);
  assert.deepEqual(plan.changedFiles.map((path) => path.replaceAll('\\', '/')), ['src/utils.ts']);
  const selectedTests = plan.selectedTests.map((entry) => entry.testFile.replaceAll('\\', '/')).sort();
  assert.ok(selectedTests.includes('src/utils.test.ts'));
  assert.deepEqual(await esm.testsPlan(planOptions), plan);

  const batch = await cjs.analyzeProject({
    root,
    reports: [
      { type: 'dependencies', files: ['src/main.ts'], relationships: ['import'] },
      { type: 'dependents', files: ['src/utils.ts'], relationships: ['import'] },
      { type: 'symbols', files: ['src/utils.ts'], include: 'both' },
      { type: 'testsPlan', framework: 'vitest', changedFiles: ['src/utils.ts'] },
    ],
  });
  assert.equal(batch.reports.length, 4);
  assert.deepEqual(batch.reports[0].result, dependencies);
  assert.deepEqual(batch.reports[1].result, dependents);
  assert.deepEqual(batch.reports[2].result, symbols);
  assert.deepEqual(batch.reports[3].result, plan);

  const diagnosed = await cjs.collectDiagnostics('dependencies', {
    root,
    files: ['src/main.ts'],
    relationships: ['import'],
  });
  assert.deepEqual(diagnosed.result, dependencies);
  assert.ok(Array.isArray(diagnosed.diagnostics.timings));

  const policy = await import(
    pathToFileURL(join(packageRoot, 'test-timeout-policy', 'index.mjs')).href
  );
  assert.equal(typeof policy.assertTimeoutConfig, 'function');
  assert.equal(policy.assertTestTimeout(1000, 'testTimeout'), 1000);
  assert.throws(() => policy.assertTimeoutConfig({ testTimeout: 40000 }), RangeError);
  assert.doesNotThrow(() => policy.assertTimeoutConfig({ testTimeout: 1000, hookTimeout: 2000 }));

  const cliVersion = tools.cli(upstream, ['--version'], { cwd: root });
  assert.equal(cliVersion.stdout.trim(), `no-mistakes ${version}`);
  const cliSymbols = JSON.parse(
    tools.cli(upstream, ['symbols', 'src/utils.ts', '--root', root, '--include', 'both', '--json'], {
      cwd: root,
    }).stdout,
  );
  assert.deepEqual(
    cliSymbols.files[0].exports.map((entry) => entry.name).sort(),
    expectedExports,
  );
  const cliDependencies = JSON.parse(
    tools.cli(
      upstream,
      ['dependencies', 'src/main.ts', '--root', root, '--relationship', 'import', '--json'],
      { cwd: root },
    ).stdout,
  );
  assert.deepEqual(
    cliDependencies.files.map((file) => file.path.replaceAll('\\', '/')),
    ['src/utils.ts'],
  );
  const cliDependents = JSON.parse(
    tools.cli(
      upstream,
      ['dependents', 'src/utils.ts', '--root', root, '--relationship', 'import', '--json'],
      { cwd: root },
    ).stdout,
  );
  const cliDependentPaths = cliDependents.files.map((file) => file.path.replaceAll('\\', '/')).sort();
  assert.deepEqual(cliDependentPaths, dependentPaths);
  const cliPlan = JSON.parse(
    tools.cli(
      upstream,
      [
        'tests',
        'plan',
        'vitest',
        '--root',
        root,
        '--changed-file',
        'src/utils.ts',
        '--json',
      ],
      { cwd: root },
    ).stdout,
  );
  assert.deepEqual(
    cliPlan.selected_tests.map((entry) => entry.test_file.replaceAll('\\', '/')).sort(),
    selectedTests,
  );

  const impactDirectory = mkdtempSync(join(tmpdir(), 'no-mistakes-port-impact-'));
  let planningImpactResult;
  try {
    const manifestPath = join(impactDirectory, 'changed-files.txt');
    writeFileSync(manifestPath, 'src/utils.ts\n');
    const impactArgs = [
      'planning-impact',
      '--changed-files',
      manifestPath,
      '--output-dir',
      impactDirectory,
    ];
    if (process.platform === 'win32') {
      // Upstream intentionally rejects planning-impact artifacts on Windows
      // because Node cannot verify private Windows ACLs.
      const impact = tools.cli(upstream, impactArgs, { cwd: root, codes: [1] });
      assert.equal(impact.stdout, '');
      assert.equal(
        impact.stderr,
        'Error: planning impact artifacts are unavailable on Windows because Node cannot verify private Windows ACLs\n',
      );
      for (const name of expectedArtifacts) {
        for (const extension of ['json', 'status', 'stderr']) {
          assert.equal(
            existsSync(join(impactDirectory, `${name}.${extension}`)),
            false,
            `planning-impact must not write ${name}.${extension} on Windows`,
          );
        }
      }
      planningImpactResult = 'unsupported-on-windows';
    } else {
      const impact = tools.cli(upstream, impactArgs, { cwd: root });
      assert.equal(impact.stdout, '');
      assert.equal(impact.stderr, '');
      for (const name of expectedArtifacts) {
        const jsonPath = join(impactDirectory, `${name}.json`);
        const statusPath = join(impactDirectory, `${name}.status`);
        const stderrPath = join(impactDirectory, `${name}.stderr`);
        assert.ok(existsSync(jsonPath), `missing planning artifact ${name}.json`);
        assert.equal(readFileSync(statusPath, 'utf8'), '0\n');
        assert.equal(readFileSync(stderrPath, 'utf8'), '');
        assert.doesNotThrow(() => JSON.parse(readFileSync(jsonPath, 'utf8')));
        assert.equal(statSync(jsonPath).mode & 0o777, 0o600);
        assert.equal(statSync(statusPath).mode & 0o777, 0o600);
        assert.equal(statSync(stderrPath).mode & 0o777, 0o600);
      }
      const dependencyArtifact = JSON.parse(
        readFileSync(join(impactDirectory, 'dependencies.json'), 'utf8'),
      );
      assert.deepEqual(dependencyArtifact.roots.map((path) => path.replaceAll('\\', '/')), ['src/utils.ts']);
      const dependentsArtifact = JSON.parse(
        readFileSync(join(impactDirectory, 'dependents.json'), 'utf8'),
      );
      const artifactDependentPaths = dependentsArtifact.files
        .map((file) => file.path.replaceAll('\\', '/'))
        .sort();
      assert.deepEqual(artifactDependentPaths, dependentPaths);
      const planArtifact = JSON.parse(readFileSync(join(impactDirectory, 'plan.json'), 'utf8'));
      assert.deepEqual(
        planArtifact.selected_tests.map((entry) => entry.test_file.replaceAll('\\', '/')).sort(),
        selectedTests,
      );
      planningImpactResult = expectedArtifacts;
    }
  } finally {
    rmSync(impactDirectory, { recursive: true, force: true });
  }

  return {
    result: {
      package: {
        main: pkg.main,
        types: pkg.types,
        platformPackages: expectedPlatformPackages,
      },
      apiVersion: await cjs.version(),
      skills: skillNames,
      mermaid: {
        validDiagramCount: validMermaid.diagramCount,
        invalidDiagnostics: invalidMermaid.diagnostics.length,
      },
      dependencies: dependencies.files.map((file) => file.path.replaceAll('\\', '/')),
      dependents: dependentPaths,
      symbols: exportNames,
      testsPlan: selectedTests,
      diagnostics: Array.isArray(diagnosed.diagnostics.timings),
      timeoutPolicy: true,
      cli: {
        version: cliVersion.stdout.trim(),
        dependencies: cliDependencies.files.map((file) => file.path.replaceAll('\\', '/')),
        dependents: cliDependentPaths,
        symbols: cliSymbols.files[0].exports.map((entry) => entry.name).sort(),
        testsPlan: cliPlan.selected_tests.map((entry) => entry.test_file.replaceAll('\\', '/')).sort(),
      },
      planningImpact: planningImpactResult,
    },
    assets: [],
  };
}
