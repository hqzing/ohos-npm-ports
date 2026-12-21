import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = "@polylint/skif";
const portPackage = "@ohos-npm-ports/polylint-skif";

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function writeWorkspace(root, { dirty }) {
  writeJson(join(root, 'package.json'), {
    name: 'skif-port-fixture',
    version: '0.0.0',
    private: true,
    packageManager: 'npm@11.6.2',
    workspaces: ['packages/*'],
  });
  const member = join(root, 'packages', 'a');
  mkdirSync(member, { recursive: true });
  writeJson(join(member, 'package.json'), {
    name: '@fixture/a',
    version: '0.0.0',
    dependencies: dirty
      ? { 'is-number': '7.0.0', 'is-odd': '3.0.1' }
      : { 'is-number': '7.0.0' },
  });
  writeFileSync(join(member, 'index.js'), 'import isNumber from "is-number";\nexport const check = (value) => isNumber(value);\n');
}

export default async function test({ projectDir, importPackage, requirePackage, resolvePackage, run, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const api = await importPackage(upstream);
  assert.equal(typeof api.lint, 'function');
  assert.equal(typeof api.lintAsync, 'function');
  assert.equal(typeof api.run, 'function');
  assert.equal(api.__napiBindingTarget, 'native');

  const required = requirePackage(upstream);
  assert.equal(typeof required.lint, 'function');
  assert.equal(typeof required.lintAsync, 'function');
  assert.equal(typeof required.run, 'function');

  const root = mkdtempSync(join(tmpdir(), 'skif-port-'));
  const cleanDir = join(root, 'clean');
  const dirtyDir = join(root, 'dirty');
  mkdirSync(cleanDir);
  mkdirSync(dirtyDir);
  writeWorkspace(cleanDir, { dirty: false });
  writeWorkspace(dirtyDir, { dirty: true });
  try {
    const cleanOptions = { noConfig: true, cache: false };
    const cleanReport = JSON.parse(api.lint(cleanDir, cleanOptions));
    assert.equal(cleanReport.version, 2);
    assert.equal(cleanReport.summary.errors, 0);
    assert.equal(cleanReport.summary.warnings, 0);
    assert.deepEqual(cleanReport.diagnostics, []);

    const asyncOutcome = await api.lintAsync(cleanDir, cleanOptions);
    assert.ok(asyncOutcome.error == null);
    assert.deepEqual(JSON.parse(asyncOutcome.report), cleanReport);

    const dirtyReport = JSON.parse(api.lint(dirtyDir, cleanOptions));
    const rules = dirtyReport.diagnostics.map((diagnostic) => diagnostic.rule);
    assert.ok(rules.includes('unused-dependencies'), `expected unused-dependencies, got ${rules.join(', ')}`);
    assert.ok(dirtyReport.summary.errors >= 1);

    const missingConfig = await api.lintAsync(cleanDir, { config: join(root, 'missing.toml'), noConfig: false, cache: false });
    assert.ok(missingConfig.report == null);
    assert.ok(missingConfig.error && typeof missingConfig.error.kind === 'string');

    const missingPath = await api.lintAsync(join(root, 'missing'), cleanOptions);
    assert.ok(missingPath.report == null);
    assert.ok(missingPath.error && typeof missingPath.error.kind === 'string');
    assert.throws(() => api.lint(join(root, 'missing'), cleanOptions), (error) => typeof error.kind === 'string');

    for (const options of [{ typeAware: true }, { typeAware: false }, { noTypeAware: true }]) {
      const removed = await api.lintAsync(cleanDir, { ...cleanOptions, ...options });
      assert.ok(removed.report == null);
      assert.equal(removed.error.kind, 'usage');
      assert.match(removed.error.message, /type-aware analysis was removed in skif 0\.9\.0/);
      assert.throws(
        () => api.lint(cleanDir, { ...cleanOptions, ...options }),
        (error) => error.kind === 'usage' && /type-aware analysis was removed/.test(error.message),
      );
    }

    assert.equal(api.run(['--version']), 0);
    assert.equal(api.run(['--no-such-flag']), 2);

    const manifestPath = resolvePackage(`${upstream}/package.json`);
    const bin = join(dirname(manifestPath), 'bin', 'skif.js');
    const versionOutput = run(process.execPath, [bin, '--version'], { capture: true }).stdout;
    assert.ok(versionOutput.includes(version), versionOutput);

    const cliClean = run(process.execPath, [bin, '--no-config', '--no-cache', '--format', 'json', cleanDir], { capture: true });
    assert.equal(JSON.parse(cliClean.stdout).summary.errors, 0);
    const cliDirty = run(process.execPath, [bin, '--no-config', '--no-cache', '--format', 'json', dirtyDir], {
      capture: true,
      allowExitCodes: [1],
    });
    assert.ok(JSON.parse(cliDirty.stdout).diagnostics.some((diagnostic) => diagnostic.rule === 'unused-dependencies'));
    run(process.execPath, [bin, '--no-such-flag'], { capture: true, allowExitCodes: [2] });

    return {
      result: {
        bindingTarget: api.__napiBindingTarget,
        cleanSummary: cleanReport.summary,
        asyncMatches: true,
        dirtyRules: [...new Set(rules)].sort(),
        missingConfigError: missingConfig.error.kind,
        missingPathError: missingPath.error.kind,
        usageError: 'usage',
        cliVersion: true,
        cliClean: true,
        cliDirty: true,
        cliUsageExit: 2,
      },
      assets: [],
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
