import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  assertPortPaths,
  assertTargetVersion,
  collectFailureContext,
  singlePortDirectory,
  stageRepair,
} from '../.github/scripts/ai-repair.mjs';

const workflow = readFileSync('.github/workflows/ai-repair.yml', 'utf8');
const script = readFileSync('.github/scripts/ai-repair.mjs', 'utf8');

test('AI repair accepts exactly one port including a version-line slot', () => {
  assert.equal(singlePortDirectory([
    'ports/b/bufferutil/NPMBUILD',
    'ports/b/bufferutil/patches/0001-update-package-json.patch',
  ]), 'ports/b/bufferutil');
  assert.equal(singlePortDirectory(['ports/l/lightningcss@1.32/NPMBUILD']), 'ports/l/lightningcss@1.32');
  assert.throws(() => singlePortDirectory([
    'ports/b/bufferutil/NPMBUILD',
    'ports/s/sharp/NPMBUILD',
  ]), /exactly one/);
  assert.throws(() => singlePortDirectory(['.github/workflows/ci.yml']), /one port/);
  assert.throws(() => singlePortDirectory([]), /no changed files/);
});

test('AI repair uses one label for automated and same-repository human PRs', () => {
  assert.match(workflow, /contains\(github\.event\.pull_request\.labels\.\*\.name, 'request-ai-repair'\)/);
  assert.doesNotMatch(workflow, /request-ai-bump|request-ai-port-repair/);
  const prepare = script.slice(script.indexOf('function prepare'), script.indexOf('function promptFor'));
  assert.doesNotMatch(prepare, /pr\.user\.type|requestLabelForBranch/);
  const prompt = script.slice(script.indexOf('function promptFor'), script.indexOf('function repair'));
  assert.match(prompt, /Repair a pull request for an npm package/);
});

test('AI repair accepts any source file inside the selected port only', () => {
  assert.doesNotThrow(() => assertPortPaths([
    'ports/b/bufferutil/NPMBUILD',
    'ports/b/bufferutil/patches/new.patch',
    'ports/b/bufferutil/test.mjs',
    'ports/b/bufferutil/ohos/helper.cjs',
  ], 'ports/b/bufferutil'));
  assert.throws(() => assertPortPaths(['cli/build.mjs'], 'ports/b/bufferutil'), /outside/);
  assert.throws(() => assertPortPaths(['ports/b/bufferutil-other/file'], 'ports/b/bufferutil'), /outside/);
});

test('staging keeps tracked and declared source files and removes build outputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'ai-repair-stage-'));
  const previous = process.cwd();
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    write('ports/b/bufferutil/NPMBUILD', 'version="4.0.9"\n');
    write('ports/b/bufferutil/patches/0001-update-package-json.patch', 'old patch\n');
    git('add', '.');
    git('commit', '-qm', 'initial');

    write('ports/b/bufferutil/NPMBUILD', 'version="4.1.0"\n');
    write('report/new-files/ports/b/bufferutil/patches/0002-openharmony.patch', '@@ -1 +1 @@\n \tcontext\n-\told\n+\tnew\n');
    write('report/new-files/ports/b/bufferutil/test.mjs', 'console.log("test");\n');
    write('report/new-files/ports/b/bufferutil/ohos/helper.cjs', 'module.exports = {};\n');
    write('ports/b/bufferutil/bufferutil-4.1.0/package.json', '{}\n');
    write('ports/b/bufferutil/package/package.json', '{}\n');
    write('ports/b/bufferutil/bufferutil-4.1.0.tar.gz', 'archive\n');
    write('ports/b/bufferutil/artifacts/ignored.tgz', 'artifact\n');

    process.chdir(root);
    stageRepair(
      { portDirectory: 'ports/b/bufferutil' },
      { AI_REPAIR_REPORT_DIR: join(root, 'report'), GITHUB_WORKSPACE: root },
    );
    assert.deepEqual(git('diff', '--cached', '--name-only').split('\n'), [
      'ports/b/bufferutil/NPMBUILD',
      'ports/b/bufferutil/ohos/helper.cjs',
      'ports/b/bufferutil/patches/0002-openharmony.patch',
      'ports/b/bufferutil/test.mjs',
    ]);
    assert.deepEqual(git('status', '--porcelain', '--', 'ports/b/bufferutil').split('\n'), [
      'M  ports/b/bufferutil/NPMBUILD',
      'A  ports/b/bufferutil/ohos/helper.cjs',
      'A  ports/b/bufferutil/patches/0002-openharmony.patch',
      'A  ports/b/bufferutil/test.mjs',
    ]);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test('staging removes nested Git build repositories without removing staged sources', () => {
  const root = mkdtempSync(join(tmpdir(), 'ai-repair-nested-repo-'));
  const previous = process.cwd();
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    mkdirSync(dirname(join(root, 'ports/b/bufferutil/NPMBUILD')), { recursive: true });
    writeFileSync(join(root, 'ports/b/bufferutil/NPMBUILD'), 'version="4.0.9"\n');
    git('add', '.');
    git('commit', '-qm', 'initial');
    writeFileSync(join(root, 'ports/b/bufferutil/NPMBUILD'), 'version="4.1.0"\n');
    const nested = join(root, 'ports/b/bufferutil/build/src');
    mkdirSync(nested, { recursive: true });
    execFileSync('git', ['init', '-q', nested]);
    writeFileSync(join(nested, 'build-output.txt'), 'generated\n');

    process.chdir(root);
    stageRepair(
      { portDirectory: 'ports/b/bufferutil' },
      { AI_REPAIR_REPORT_DIR: join(root, 'report'), GITHUB_WORKSPACE: root },
    );
    assert.deepEqual(git('diff', '--cached', '--name-only').split('\n'), ['ports/b/bufferutil/NPMBUILD']);
    assert.throws(() => execFileSync('test', ['-e', nested]), /Command failed/);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test('AI repair cannot fix a bump by restoring the old version', () => {
  assert.doesNotThrow(() => assertTargetVersion({ version: '4.1.0' }, { version: '4.1.0' }));
  assert.throws(() => assertTargetVersion({ version: '4.1.0' }, { version: '4.0.9' }), /target version/);
});

test('AI repair collects logs from the latest completed failure', () => {
  const state = { repository: 'example/ports', headSha: 'abc123' };
  const execute = (command, args) => {
    assert.equal(command, 'gh');
    const endpoint = args.at(-1);
    if (endpoint.includes('/actions/runs?')) return JSON.stringify({ workflow_runs: [
      { id: 12, name: 'CI', status: 'in_progress', conclusion: null },
      { id: 10, name: 'CI', status: 'completed', conclusion: 'failure', html_url: 'run-url' },
      { id: 9, name: 'CI', status: 'completed', conclusion: 'failure', html_url: 'older-run-url' },
    ] });
    if (endpoint.includes('/actions/runs/10/jobs')) return JSON.stringify([{ jobs: [
      { id: 42, name: 'consumer (ports/d/demo, openharmony-arm64)', conclusion: 'failure', html_url: 'job-url' },
      { id: 43, name: 'conclusion', conclusion: 'failure', html_url: 'summary-url' },
    ] }]);
    if (endpoint.endsWith('/actions/jobs/42/logs')) {
      assert.ok(args.includes('--allow-escape-sequences'));
      return '\u001b[31mAssertionError\u001b[0m: consumer failed';
    }
    throw new Error(`Unexpected request: ${endpoint}`);
  };
  const context = collectFailureContext(state, execute);
  assert.match(context, /run-url/);
  assert.match(context, /consumer \(ports\/d\/demo, openharmony-arm64\)/);
  assert.match(context, /AssertionError: consumer failed/);
  assert.doesNotMatch(context, /older-run-url|summary-url|\u001b/);
  assert.equal(collectFailureContext(state, () => JSON.stringify({ workflow_runs: [
    { id: 11, name: 'CI', status: 'completed', conclusion: 'success' },
  ] })), '');
});

test('AI repair reuses pre-rebase failure logs when the current SHA has no completed CI', () => {
  const state = { repository: 'example/ports', headSha: 'new-sha', headRef: 'automation/port-demo' };
  const execute = (command, args) => {
    assert.equal(command, 'gh');
    const endpoint = args.at(-1);
    if (endpoint.includes('head_sha=new-sha')) return JSON.stringify({ workflow_runs: [
      { id: 12, name: 'CI', status: 'in_progress', conclusion: null },
    ] });
    if (endpoint.includes('branch=automation%2Fport-demo')) return JSON.stringify({ workflow_runs: [
      { id: 10, name: 'CI', status: 'completed', conclusion: 'failure', html_url: 'pre-rebase-run' },
    ] });
    if (endpoint.includes('/actions/runs/10/jobs')) return JSON.stringify([{ jobs: [
      { id: 42, name: 'consumer (ports/d/demo, win32-x64)', conclusion: 'failure', html_url: 'job-url' },
    ] }]);
    if (endpoint.endsWith('/actions/jobs/42/logs')) return 'AssertionError: desktop consumer failed';
    throw new Error(`Unexpected request: ${endpoint}`);
  };
  const context = collectFailureContext(state, execute);
  assert.match(context, /pre-rebase-run/);
  assert.match(context, /AssertionError: desktop consumer failed/);
});

test('AI repair is a label-triggered same-repository workflow without status labels', () => {
  assert.match(workflow, /types: \[labeled\]/);
  assert.match(workflow, /contains\(github\.event\.pull_request\.labels\.\*\.name, 'request-ai-repair'\)/);
  assert.match(workflow, /head\.repo\.full_name == github\.repository/);
  assert.doesNotMatch(workflow, /pull_request_target|workflow_run/);
  assert.doesNotMatch(workflow, /ai-running|ai-success|ai-failed/);
  assert.match(workflow, /group: ai-repair-pr-/);
});

test('AI credentials are scoped to their respective steps', () => {
  const repair = workflow.slice(workflow.indexOf('- name: Repair the port'), workflow.indexOf('- name: Independently verify'));
  const publish = workflow.slice(workflow.indexOf('- name: Amend and push'));
  assert.match(repair, /DEEPSEEK_API_KEY/);
  assert.doesNotMatch(repair, /GH_TOKEN|app-token/);
  assert.match(publish, /GH_TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}/);
  assert.doesNotMatch(publish, /DEEPSEEK_API_KEY/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /persist-credentials: false/);
});

test('AI label removal uses a dedicated limited App token', () => {
  const tokenStep = workflow.slice(workflow.indexOf('id: label-token'), workflow.indexOf('- name: Validate'));
  assert.match(tokenStep, /permission-contents: read/);
  assert.match(tokenStep, /permission-pull-requests: write/);
  assert.doesNotMatch(tokenStep, /permission-contents: write/);
  const prepare = workflow.slice(workflow.indexOf('- name: Validate'), workflow.indexOf('- name: Repair the port'));
  assert.match(prepare, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(prepare, /LABEL_TOKEN: \$\{\{ steps\.label-token\.outputs\.token \}\}/);
  assert.match(script, /GH_TOKEN: env\.LABEL_TOKEN/);
  assert.ok(workflow.indexOf('id: app-token') > workflow.indexOf('- name: Independently verify'));
});

test('AI failure reports use a fresh limited App token', () => {
  const tokenStep = workflow.slice(workflow.indexOf('id: report-token'), workflow.indexOf('- name: Report a failed repair'));
  assert.match(tokenStep, /if: always\(\) && failure\(\)/);
  assert.match(tokenStep, /permission-contents: read/);
  assert.match(tokenStep, /permission-pull-requests: write/);
  assert.doesNotMatch(tokenStep, /permission-contents: write/);
  const report = workflow.slice(workflow.indexOf('- name: Report a failed repair'));
  assert.match(report, /GH_TOKEN: \$\{\{ steps\.report-token\.outputs\.token \}\}/);
  assert.doesNotMatch(report, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.ok(workflow.indexOf('id: report-token') > workflow.indexOf('- name: Amend and push'));
});

test('publishing applies the verified patch in a fresh clone', () => {
  assert.match(script, /'clone', '--depth', '2', '--branch', state\.headRef/);
  assert.match(script, /'apply', '--index', '--whitespace=error-all', state\.patch/);
  assert.match(script, /core\.whitespace=blank-at-eol,blank-at-eof,-space-before-tab/);
  assert.match(script, /force-with-lease=refs\/heads\/\$\{state\.headRef\}:\$\{state\.headSha\}/);
  const publish = script.slice(script.indexOf('function publish'), script.indexOf('function finalize'));
  assert.match(publish, /user\.name=ohos-npm-ports-automation\[bot\]/);
  assert.match(publish, /user\.email=351004333\+ohos-npm-ports-automation\[bot\]@users\.noreply\.github\.com/);
  assert.doesNotMatch(publish, /AI_REPAIR_PUSH_TOKEN|DEEPSEEK_API_KEY|user\.name=github-actions\[bot\]/);
});

test('AI prompt forbids trailing whitespace in generated patches', () => {
  const prompt = script.slice(script.indexOf('function promptFor'), script.indexOf('function repair'));
  assert.match(prompt, /must be free of trailing whitespace/);
  assert.match(prompt, /an added blank line must contain only "\+"/);
  assert.match(prompt, /must not be written as "\+ " \(a plus sign followed by a space\)/);
  assert.match(prompt, /Do not introduce blank lines at the end of any file/);
  assert.match(prompt, /final hunk must end with its last content line/);
  assert.match(prompt, /git diff --cached --check/);
  assert.match(prompt, /concise English report/);
});

test('AI containers configure PATH and use the documented npm-ports command', () => {
  const prompt = script.slice(script.indexOf('function promptFor'), script.indexOf('function repair'));
  const repair = script.slice(script.indexOf('function repair'), script.indexOf('function stageRepair'));
  const verify = script.slice(script.indexOf('function verify'), script.indexOf('function comment'));
  const docker = script.slice(script.indexOf('function dockerArguments'), script.indexOf('function prepare'));
  assert.match(docker, /GITHUB_SHA=\$\{state\.headSha\}/);
  assert.match(prompt, /npm-ports lint \$\{state\.portDirectory\}/);
  assert.match(prompt, /npm-ports package \$\{state\.portDirectory\}/);
  assert.match(prompt, /npm-ports pack \$\{state\.portDirectory\} --no-build/);
  assert.match(prompt, /npm-ports test \$\{state\.portDirectory\} --no-build/);
  assert.doesNotMatch(prompt, /cli\/npm-ports/);
  assert.match(repair, /export PATH="\/workspace\/cli:\/opt\/pi-coding-agent\/bin:\$PATH"/);
  assert.match(verify, /export PATH="\/workspace\/cli:\$PATH"/);
  assert.match(verify, /npm-ports lint "\$1" && npm-ports package "\$1" && npm-ports pack "\$1" --no-build && npm-ports test "\$1" --no-build/);
});

test('AI repair uses the independent Pi Coding Agent CLI', () => {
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

test('AI restores report ownership before the host reads it', () => {
  const repair = script.slice(script.indexOf('function repair'), script.indexOf('function stageRepair'));
  const docker = repair.indexOf("run('docker'");
  const restore = repair.indexOf('restoreOwnership(env);', docker);
  const read = repair.indexOf('readIfPresent(reportPath)', docker);
  assert.ok(docker >= 0 && restore > docker && read > restore);
  assert.match(repair, /finally \{\s*restoreOwnership\(env\);/);
});
