import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@fallow-cli/fallow-node';
const portPackage = '@ohos-npm-ports/fallow-cli-fallow-node';
const nativeBinary = 'fallow-node.openharmony-arm64.node';
const bindingFunctions = [
  'analyze',
  'audit',
  'guard',
  'impactClosure',
  'inspect',
  'project',
  'security',
  'similarCode',
];

function writeFixture(root, relativePath, content) {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'fallow-cli-fallow-node-test-'));
  writeFixture(
    root,
    'package.json',
    `${JSON.stringify({ name: 'fallow-node-consumer', version: '1.0.0', main: 'src/main.ts' }, null, 2)}\n`,
  );
  writeFixture(
    root,
    '.fallowrc.json',
    `${JSON.stringify({ boundaries: { preset: 'layered' } }, null, 2)}\n`,
  );
  writeFixture(
    root,
    'src/main.ts',
    `import { usedThing } from './application/service';
import './cycle-a';
import './domain/model';

export function run() {
  if (process.env.FEATURE_ALPHA) {
    console.log('flag on');
  }
  return usedThing();
}

run();
`,
  );
  writeFixture(
    root,
    'src/application/service.ts',
    `export function usedThing() {
  return 'ok';
}

export const unusedThing = 42;

export function complexPath(input: number) {
  if (input > 10) {
    if (input % 2 === 0) {
      return 'a';
    }
    return 'b';
  }
  if (input > 5) {
    return 'c';
  }
  return 'd';
}
`,
  );
  writeFixture(
    root,
    'src/domain/model.ts',
    `import { usedThing } from '../application/service';

export const domainValue = usedThing();
`,
  );
  writeFixture(
    root,
    'src/cycle-a.ts',
    `import { cycleB } from './cycle-b';

export const cycleA = cycleB + 1;
`,
  );
  writeFixture(
    root,
    'src/cycle-b.ts',
    `import { cycleA } from './cycle-a';

export const cycleB = cycleA + 1;
`,
  );
  const cloneBody = `  let total = 0;
  for (const item of items) {
    if (item > 10) {
      total += item * 2;
    } else if (item > 5) {
      total += item + 3;
    } else {
      total += item - 1;
    }
  }
  return total;
}
`;
  writeFixture(
    root,
    'src/dup-one.ts',
    `export function duplicatedOne(items: number[]) {\n${cloneBody}`,
  );
  writeFixture(
    root,
    'src/dup-two.ts',
    `export function duplicatedTwo(items: number[]) {\n${cloneBody}`,
  );
  return root;
}

function normalizePath(file) {
  const resolved = realpathSync(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function findingsFor(report, rule) {
  return report.findings.filter((item) => item.rule === rule);
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const packageRoot = realpathSync(dirname(resolvePackage(upstream)));
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'loader.js');

  const binding = requirePackage(upstream);
  for (const name of bindingFunctions) {
    assert.equal(typeof binding[name], 'function', `missing CommonJS export: ${name}`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed');
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepack'), 'prepack must be removed');
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const localBinding = join(packageRoot, nativeBinary);
    assert.ok(existsSync(localBinding), 'missing bundled OpenHarmony native binding');
    const stat = statSync(localBinding);
    assert.ok(stat.isFile() && stat.size > 0, 'OpenHarmony binding must be a non-empty regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(localBinding).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony binding must be ELF');
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loaded = process.report.getReport().sharedObjects.map((file) => normalizePath(file));
    assert.ok(loaded.includes(normalizePath(localBinding)), 'bundled OpenHarmony binding was not loaded');
  }

  const esmScript = `
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fallow, {
  analyze,
  audit,
  guard,
  impactClosure,
  inspect,
  project,
  security,
  similarCode,
} from '${upstream}';
const require = createRequire(process.cwd() + '/package.json');
const required = require('${upstream}');
const named = { analyze, audit, guard, impactClosure, inspect, project, security, similarCode };
assert.equal(fallow, required);
for (const [name, value] of Object.entries(required)) {
  if (typeof value !== 'function') continue;
  assert.equal(typeof value, 'function');
  assert.equal(named[name], value, 'ESM export ' + name + ' must match CommonJS export');
}
for (const name of ${JSON.stringify(bindingFunctions)}) {
  assert.equal(typeof named[name], 'function', 'missing ESM export: ' + name);
}
process.stdout.write(JSON.stringify({ esm: true }));
`;
  const esmOutput = run(process.execPath, ['--input-type=module', '-e', esmScript], {
    cwd: projectDir,
    capture: true,
  });
  assert.deepEqual(JSON.parse(esmOutput.stdout), { esm: true });

  const invalid = binding.analyze({ kind: 'duplication', root: projectDir, minOccurrences: 1 });
  assert.ok(invalid instanceof Promise, 'invalid options must return a rejected promise');
  await assert.rejects(invalid, /minOccurrences must be at least 2/);

  const root = createFixture();
  try {
    const deadCode = await binding.analyze({ kind: 'dead-code', root, noCache: true, explain: true });
    assert.equal(deadCode.kind, 'dead-code');
    assert.ok(deadCode._meta);
    assert.ok(
      findingsFor(deadCode, 'unused-export').some((item) => item.details.export_name === 'unusedThing'),
      'analyze dead-code must report the unused export',
    );

    const duplication = await binding.analyze({
      kind: 'duplication',
      root,
      mode: 'exact',
      minTokens: 10,
      minLines: 3,
    });
    const cloneFindings = findingsFor(duplication, 'code-duplication');
    assert.ok(cloneFindings.length >= 1, 'analyze duplication must report the clone group');
    const duplicateFiles = cloneFindings
      .flatMap((group) => group.details.instances.map((instance) => instance.file.replaceAll('\\', '/')))
      .sort();
    assert.ok(duplicateFiles.includes('src/dup-one.ts'));
    assert.ok(duplicateFiles.includes('src/dup-two.ts'));

    const flags = await binding.analyze({ kind: 'flags', root, top: 1 });
    assert.equal(flags.kind, 'feature-flags');
    assert.equal(flags.total_flags, 1);
    assert.equal(flags.feature_flags.length, 1);
    assert.equal(flags.feature_flags[0].flag_name, 'FEATURE_ALPHA');

    const architecture = await binding.analyze({ kind: 'architecture', root });
    assert.equal(architecture.kind, 'architecture');
    assert.equal(architecture.summary.circular_dependencies, 1);
    assert.equal(architecture.summary.boundary_violations, 1);
    assert.equal(findingsFor(architecture, 'unused-export').length, 0);

    const cycles = await binding.analyze({ kind: 'architecture', root, onlyRules: ['cycles'] });
    assert.equal(cycles.summary.circular_dependencies, 1);
    assert.equal(cycles.summary.total_findings, 1);

    const boundaries = await binding.analyze({ kind: 'architecture', root, onlyRules: ['boundaries'] });
    assert.equal(boundaries.summary.boundary_violations, 1);
    assert.equal(boundaries.summary.total_findings, 1);

    const complexity = await binding.analyze({
      kind: 'health',
      root,
      complexity: true,
      score: true,
      maxCyclomatic: 1,
      sort: 'cyclomatic',
    });
    assert.ok(complexity.findings.length >= 1);
    assert.ok(complexity.health_score);

    const health = await binding.analyze({
      kind: 'health',
      root,
      score: true,
      targets: true,
      effort: 'low',
      ownership: true,
      ownershipEmails: 'handle',
    });
    assert.ok(health.health_score);

    let structuredError;
    try {
      await binding.analyze({ kind: 'dead-code', root: join(root, 'missing-root') });
    } catch (error) {
      structuredError = error;
    }
    assert.ok(structuredError, 'missing root must reject');
    assert.equal(structuredError.name, 'FallowError');
    assert.equal(structuredError.exitCode, 2);
    assert.equal(structuredError.code, 'FALLOW_INVALID_ROOT');
    assert.equal(structuredError.context, 'analysis.root');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        exports: bindingFunctions.length,
        esm: true,
        deadCode: deadCode.kind,
        unusedExport: true,
        duplicateGroups: cloneFindings.length >= 1,
        featureFlag: flags.feature_flags[0].flag_name,
        architecture: architecture.kind,
        cycles: cycles.summary.circular_dependencies,
        boundaries: boundaries.summary.boundary_violations,
        complexity: complexity.findings.length >= 1,
        health: typeof health.health_score === 'number' || typeof health.health_score === 'object',
        errorCode: structuredError.code,
      },
      assets: [],
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
