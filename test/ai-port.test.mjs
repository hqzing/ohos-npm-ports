import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  applyVerifiedPatch,
  assertPortIdentity,
  assertPortPaths,
  openPortPrs,
  stagePort,
} from '../.github/scripts/ai-port.mjs';

const workflow = readFileSync('.github/workflows/ai-port.yml', 'utf8');
const script = readFileSync('.github/scripts/ai-port.mjs', 'utf8');

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'ai-port-test-'));
  const report = mkdtempSync(join(tmpdir(), 'ai-port-report-'));
  const previous = process.cwd();
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const writeReport = (path, text) => {
    mkdirSync(dirname(join(report, path)), { recursive: true });
    writeFileSync(join(report, path), text);
  };
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  write('README.md', 'base\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  process.chdir(root);
  t.after(() => {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
    rmSync(report, { recursive: true, force: true });
  });
  return { root, report, git, write, writeReport };
}

test('AI port accepts only files inside the selected new port', () => {
  assert.doesNotThrow(() => assertPortPaths([
    'ports/i/is-number/NPMBUILD',
    'ports/i/is-number/test.mjs',
    'ports/i/is-number/patches/0001-openharmony.patch',
  ], 'ports/i/is-number'));
  assert.throws(() => assertPortPaths(['cli/build.mjs'], 'ports/i/is-number'), /outside/);
  assert.throws(() => assertPortPaths(['ports/i/is-number-other/file'], 'ports/i/is-number'), /outside/);
});

test('AI port preserves the requested package identity and version', () => {
  const expected = {
    relative: 'ports/i/is-number',
    pkgname: 'is-number',
    upstream: 'is-number',
    version: '7.0.0',
  };
  assert.doesNotThrow(() => assertPortIdentity(expected, { ...expected }));
  assert.throws(() => assertPortIdentity(expected, { ...expected, version: '6.0.0' }), /version/);
  assert.throws(() => assertPortIdentity(expected, { ...expected, upstream: 'another-package' }), /upstream/);
});

test('staging uses declared final sources and discards build outputs', (t) => {
  const { root, report, git, write, writeReport } = repository(t);
  writeReport('new-files/ports/i/is-number/NPMBUILD', 'pkgname="is-number"\n');
  writeReport('new-files/ports/i/is-number/test.mjs', 'export default function test() {}\n');
  writeReport('new-files/ports/i/is-number/patches/0001-openharmony.patch', 'patch\n');
  write('ports/i/is-number/build/output.tgz', 'artifact\n');
  write('ports/i/is-number/undeclared.tmp', 'temporary\n');
  stagePort(
    { portDirectory: 'ports/i/is-number' },
    { AI_PORT_REPORT_DIR: report, GITHUB_WORKSPACE: root },
  );
  assert.deepEqual(git('diff', '--cached', '--name-only').split('\n'), [
    'ports/i/is-number/NPMBUILD',
    'ports/i/is-number/patches/0001-openharmony.patch',
    'ports/i/is-number/test.mjs',
  ]);
  assert.deepEqual(git('status', '--porcelain').split('\n'), [
    'A  ports/i/is-number/NPMBUILD',
    'A  ports/i/is-number/patches/0001-openharmony.patch',
    'A  ports/i/is-number/test.mjs',
  ]);
});

test('staging still rejects trailing whitespace', (t) => {
  const { root, report, writeReport } = repository(t);
  writeReport('new-files/ports/i/is-number/NPMBUILD', 'pkgname="is-number"\n');
  writeReport('new-files/ports/i/is-number/test.mjs', 'export default function test() {} \n');
  assert.throws(() => stagePort(
    { portDirectory: 'ports/i/is-number' },
    { AI_PORT_REPORT_DIR: report, GITHUB_WORKSPACE: root },
  ), /diff --cached --check/);
});

test('staging rejects untracked files outside the selected port', (t) => {
  const { root, report, write, writeReport } = repository(t);
  writeReport('new-files/ports/i/is-number/NPMBUILD', 'pkgname="is-number"\n');
  writeReport('new-files/ports/i/is-number/test.mjs', 'export default function test() {}\n');
  write('outside.txt', 'not allowed\n');
  assert.throws(() => stagePort(
    { portDirectory: 'ports/i/is-number' },
    { AI_PORT_REPORT_DIR: report, GITHUB_WORKSPACE: root },
  ), /outside/);
});

test('duplicate detection checks open PR files in the target port', () => {
  const state = { repository: 'example/ports', base: 'main', portDirectory: 'ports/i/is-number' };
  const prs = openPortPrs(state, (command, args) => {
    assert.equal(command, 'gh');
    assert.ok(args.includes('--base'));
    return JSON.stringify([
      { number: 1, files: [{ path: 'ports/i/is-number/NPMBUILD' }] },
      { number: 2, files: [{ path: 'ports/i/is-number-other/NPMBUILD' }] },
    ]);
  });
  assert.deepEqual(prs.map(({ number }) => number), [1]);
});

test('AI port preflight rejects ineligible packages before skeleton creation or AI work', () => {
  const prepare = script.slice(script.indexOf('async function prepare'), script.indexOf('function promptFor'));
  const duplicate = prepare.indexOf('assertNewUpstream(root, upstream)');
  const eligibility = prepare.indexOf('checkPortEligibility(upstream)');
  const create = prepare.indexOf('createPort(root, upstream');
  assert.ok(duplicate >= 0 && eligibility > duplicate && create > eligibility);
  assert.match(prepare, /version: eligibility\.version/);
  assert.match(prepare, /eligibility,/);
  assert.doesNotMatch(prepare, /downloads|weekly/i);
  const prompt = script.slice(script.indexOf('function promptFor'), script.indexOf('function portWithAI'));
  assert.doesNotMatch(prompt, /weeklyDownloads|publishedAt|downloads/i);
});

test('AI port is a maintainer-dispatched workflow with isolated credentials', () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /package:[\s\S]*required: true/);
  assert.doesNotMatch(workflow, /pull_request:|pull_request_target|workflow_run/);
  assert.match(workflow, /group: ai-port-\$\{\{ inputs\.package \}\}/);
  assert.match(workflow, /persist-credentials: false/);
  const ai = workflow.slice(workflow.indexOf('- name: Port the package'), workflow.indexOf('- name: Independently verify'));
  assert.match(ai, /DEEPSEEK_API_KEY/);
  assert.doesNotMatch(ai, /GH_TOKEN|app-token/);
  assert.ok(workflow.indexOf('- name: Independently verify') < workflow.indexOf('actions/create-github-app-token'));
  assert.match(script, /collaborators\/\$\{encodeURIComponent\(env\.GITHUB_ACTOR\)\}\/permission/);
});

test('AI port publishes only verified sources in a fresh clone without force push', () => {
  const publish = script.slice(script.indexOf('function publish'), script.indexOf('function finalize'));
  assert.match(publish, /state\.verified/);
  assert.match(publish, /state\.portTree/);
  assert.match(publish, /'clone', '--depth', '1', '--branch', state\.base/);
  assert.match(publish, /applyVerifiedPatch\(state, clone\)/);
  assert.doesNotMatch(publish, /state\.headSha/);
  assert.match(publish, /user\.name=ohos-npm-ports-automation\[bot\]/);
  assert.doesNotMatch(publish, /force-with-lease|--force|DEEPSEEK_API_KEY/);
  assert.match(workflow, /GH_TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}/);
});

test('publishing replays the verified port onto an advanced base', (t) => {
  const { root, report, git, write, writeReport } = repository(t);
  writeReport('new-files/ports/i/is-number/NPMBUILD', 'pkgname="is-number"\n');
  writeReport('new-files/ports/i/is-number/test.mjs', 'export default function test() {}\n');
  writeReport('new-files/ports/i/is-number/patches/0001-openharmony.patch', '@@ -1 +1 @@\n \tcontext\n-\told\n+\tnew\n');
  stagePort(
    { portDirectory: 'ports/i/is-number' },
    { AI_PORT_REPORT_DIR: report, GITHUB_WORKSPACE: root },
  );
  const patch = join(report, 'port.patch');
  git('diff', '--cached', '--binary', '--full-index', `--output=${patch}`, 'HEAD', '--', 'ports/i/is-number');
  const portTree = git('write-tree', '--prefix=ports/i/is-number/');
  write('README.md', 'newer base\n');
  git('commit', '-qm', 'advance main', '--', 'README.md');
  const clone = mkdtempSync(join(tmpdir(), 'ai-port-clone-'));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  execFileSync('git', ['clone', '-q', root, clone]);
  applyVerifiedPatch({ portDirectory: 'ports/i/is-number', portTree, patch }, clone);
  assert.equal(readFileSync(join(clone, 'README.md'), 'utf8'), 'newer base\n');
  assert.deepEqual(
    execFileSync('git', ['-C', clone, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim().split('\n'),
    ['ports/i/is-number/NPMBUILD', 'ports/i/is-number/patches/0001-openharmony.patch', 'ports/i/is-number/test.mjs'],
  );
  const mismatchedClone = mkdtempSync(join(tmpdir(), 'ai-port-mismatched-clone-'));
  t.after(() => rmSync(mismatchedClone, { recursive: true, force: true }));
  execFileSync('git', ['clone', '-q', root, mismatchedClone]);
  assert.throws(
    () => applyVerifiedPatch({ portDirectory: 'ports/i/is-number', portTree: '0'.repeat(40), patch }, mismatchedClone),
    /does not match the verified port source tree/,
  );
});

test('independent verification cannot change the staged source tree', () => {
  const verify = script.slice(script.indexOf('function verify'), script.indexOf('function publish'));
  const staged = verify.indexOf('stagePort(state, env)');
  const tree = verify.indexOf("const tree = output('git', ['write-tree'])");
  const docker = verify.indexOf("run('docker'");
  const head = verify.indexOf("output('git', ['rev-parse', 'HEAD']) !== state.headSha", docker);
  const changed = verify.indexOf("output('git', ['write-tree']) !== tree", docker);
  assert.ok(staged >= 0 && tree > staged && docker > tree && head > docker && changed > head);
  assert.match(verify, /verified: true, tree, portTree, patch/);
});

test('failure reporting works before the state file exists', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ai-port-finalize-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'error.txt'), 'Required Actions secret is not configured: APP_ID\n');
  const summary = join(root, 'summary.md');
  const { finalize } = await import('../.github/scripts/ai-port.mjs');
  finalize({
    AI_PORT_STATE: join(root, 'missing-state.json'),
    AI_PORT_REPORT_DIR: root,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'example/ports',
    GITHUB_RUN_ID: '42',
  });
  const text = readFileSync(summary, 'utf8');
  assert.match(text, /AI port incomplete/);
  assert.match(text, /Required Actions secret/);
  assert.match(text, /actions\/runs\/42/);
});

test('AI port prompt forbids trailing whitespace in generated patches', () => {
  const prompt = script.slice(script.indexOf('function promptFor'), script.indexOf('function portWithAI'));
  assert.match(prompt, /must be free of trailing whitespace/);
  assert.match(prompt, /an added blank line must contain only "\+"/);
  assert.match(prompt, /must not be written as "\+ " \(a plus sign followed by a space\)/);
  assert.match(prompt, /Do not introduce blank lines at the end of any file/);
  assert.match(prompt, /final hunk must end with its last content line/);
  assert.match(prompt, /git diff --cached --check/);
});

test('AI prompt and independent verification require real port checks', () => {
  const prompt = script.slice(script.indexOf('function promptFor'), script.indexOf('function portWithAI'));
  const verify = script.slice(script.indexOf('function verify'), script.indexOf('function publish'));
  for (const command of ['lint', 'package', 'pack', 'test']) assert.match(prompt, new RegExp(`npm-ports ${command}`));
  assert.match(prompt, /\/report\/new-files\/\$\{state\.portDirectory\}/);
  assert.match(prompt, /concise English summary/);
  assert.match(prompt, /at most 5 bullet points/);
  assert.match(prompt, /no headings/);
  assert.doesNotMatch(prompt, /cli\/npm-ports/);
  assert.match(verify, /npm-ports lint "\$1" && npm-ports package "\$1" && npm-ports pack "\$1" --no-build && npm-ports test "\$1" --no-build/);
  assert.doesNotMatch(script, /'pr', 'comment'/);
});

test('AI port uses the independent Pi Coding Agent CLI', () => {
  assert.match(script, /\/opt\/pi-coding-agent\/bin\/pi/);
  assert.match(script, /--provider deepseek/);
  assert.match(script, /--model deepseek-flash/);
  assert.match(script, /--thinking high/);
  for (const flag of ['--no-session', '--no-extensions', '--no-mcp', '--no-skills', '--no-context-files', '--no-approve']) {
    assert.ok(script.includes(flag));
  }
  assert.match(script, /PI_OFFLINE=1/);
  assert.doesNotMatch(script, /deepseek-harness|\.dsh|dsh --profile/);
});

test('AI-generated PR content uses the English template', () => {
  const publish = script.slice(script.indexOf('function publish'), script.indexOf('function finalize'));
  assert.match(publish, /## Summary/);
  assert.match(publish, /## Checklist/);
  assert.match(publish, /## PR Type/);
  assert.match(publish, /View AI port workflow/);
  const template = readFileSync('.github/PULL_REQUEST_TEMPLATE.md', 'utf8');
  assert.match(template, /## Summary/);
  assert.match(template, /## Checklist/);
  assert.match(template, /## PR Type/);
});
