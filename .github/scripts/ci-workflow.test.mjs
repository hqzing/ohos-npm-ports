import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const job = (name) => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `Missing job: ${name}`);
  const end = workflow.slice(start + 1).search(/\n  [a-z][a-z-]*:\n/);
  return workflow.slice(start, end >= 0 ? start + 1 + end : undefined);
};
const step = (name, from = workflow) => {
  const start = from.indexOf(`      - name: ${name}`);
  assert.ok(start >= 0, `Missing step: ${name}`);
  const end = from.indexOf('\n      - ', start + 1);
  return from.slice(start, end > 0 ? end : undefined);
};

test('all container users select the renamed public image', () => {
  for (const file of [
    '.github/workflows/ci.yml',
    '.github/workflows/build-docker-image.yml',
    '.github/actions/install-matrix/action.yml',
    '.github/scripts/ai-repair.mjs',
    'docs/zh-CN/contributor/contributing.md',
  ]) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /ohos-node\/ohos-npm-ports-ci-runner/, file);
    assert.doesNotMatch(source, /ohos-npm-ports\/ci-runner/, file);
  }
});

test('ci-runner includes an independent Pi Coding Agent installation', () => {
  const dockerfile = readFileSync('docker/Dockerfile', 'utf8');
  assert.match(dockerfile, /node_version=v26\.15\.1/);
  assert.match(dockerfile, /@earendil-works\/pi-coding-agent@1\.12\.0/);
  assert.match(dockerfile, /\/opt\/pi-coding-agent\/bin\/pi/);
  assert.match(dockerfile, /PI_OFFLINE=1 \/opt\/pi-coding-agent\/bin\/pi --version/);
  assert.doesNotMatch(dockerfile, /deepseek-harness/);
});

test('ci-runner inherits the time service stub from dockerharmony main', () => {
  const dockerfile = readFileSync('docker/Dockerfile', 'utf8');
  assert.match(dockerfile, /^FROM ghcr\.io\/hqzing\/dockerharmony:main$/m);
  assert.doesNotMatch(dockerfile, /time_service|OH_TimeService/);
});

test('OpenHarmony Node downloads use the migrated repository', () => {
  assert.match(workflow, /https:\/\/github\.com\/ohos-node\/ohos-node\/releases\/download\//);
  assert.doesNotMatch(workflow, /github\.com\/hqzing\/ohos-node/);
});

test('temporary publishing and artifact upload apply to every build event', () => {
  for (const name of ['Validate publish through temporary Verdaccio', 'Upload exact pre-release packages']) {
    assert.doesNotMatch(step(name), /if: github.event_name/);
  }
});

test('the build step uses the image toolchain without refreshing Homebrew', () => {
  const build = step('Build', job('build'));
  assert.doesNotMatch(build, /HOMEBREW|brew (update|upgrade)|brew --prefix rust/);
  assert.match(build, /cli\/npm-ports package "\$\{\{ matrix\.dir \}\}"/);
  assert.doesNotMatch(build, /python_bin|PYTHON|setup-ci-runner|brew (install|upgrade)/);
  assert.doesNotMatch(workflow, /HOMEBREW_NO_INSTALL_UPGRADE/);
  const installMatrix = readFileSync('.github/actions/install-matrix/action.yml', 'utf8');
  assert.doesNotMatch(installMatrix, /HOMEBREW_NO_INSTALL_UPGRADE/);
});

test('consumer jobs use the image-provided defaults', () => {
  const installMatrix = readFileSync('.github/actions/install-matrix/action.yml', 'utf8');
  const publishValidation = readFileSync('cli/validate-publish.mjs', 'utf8');
  assert.doesNotMatch(workflow, /HOMEBREW_NO_AUTO_UPDATE|setup-ci-runner\.sh|ci-time-service-compat\.sh/);
  assert.doesNotMatch(installMatrix, /HOMEBREW_NO_AUTO_UPDATE|setup-ci-runner\.sh/);
  assert.doesNotMatch(publishValidation, /ci-time-service-compat\.sh|LD_LIBRARY_PATH/);
});

test('ports that need a build and ports fetched from npm run in separate matrices', () => {
  assert.match(job('build'), /matrix:\n\s+dir: \$\{\{ fromJson\(needs\.detect-changes\.outputs\.build-matrix\) \}\}/);
  assert.match(job('build'), /outputs\.build-matrix != '\[\]'/);
  const fetch = job('fetch');
  assert.match(fetch, /matrix:\n\s+dir: \$\{\{ fromJson\(needs\.detect-changes\.outputs\.fetch-matrix\) \}\}/);
  assert.match(fetch, /outputs\.fetch-matrix != '\[\]'/);
  assert.match(fetch, /needs: \[detect-changes, external-build-approval\]/);
  assert.doesNotMatch(fetch, /container:|secrets\.|NPM_TOKEN|npm-ports publish/);
  assert.match(step('Download the published tarballs', fetch), /fetch-published\.mjs "\$\{\{ matrix\.dir \}\}"/);
  assert.match(step('Upload published packages', fetch), /name: \$\{\{ steps\.published\.outputs\.artifact-name \}\}/);
});

test('consumers start only after successful build and fetch, behind the same first-time contributor approval', () => {
  const gate = job('artifacts');
  assert.match(gate, /needs: \[detect-changes, external-build-approval, build, fetch\]/);
  assert.match(gate, /external-build-approval\.result == 'success' \|\| needs\.external-build-approval\.result == 'skipped'/);
  assert.match(gate, /needs\.build\.result == 'success' \|\| needs\.detect-changes\.outputs\.build-matrix == '\[\]'/);
  assert.match(gate, /needs\.fetch\.result == 'success' \|\| needs\.detect-changes\.outputs\.fetch-matrix == '\[\]'/);
  assert.doesNotMatch(gate, /needs\.build\.result == 'failure'/);
  assert.doesNotMatch(gate, /needs\.fetch\.result == 'failure'/);
  const consumers = [...workflow.matchAll(/^  (consumer-[a-z0-9-]+):\n/gm)].map((match) => match[1]);
  assert.equal(consumers.length, 7);
  for (const name of consumers) {
    const body = job(name);
    assert.match(body, /needs: \[detect-changes, artifacts\]/, name);
    assert.match(body, /needs\.artifacts\.result == 'success'/, name);
    assert.doesNotMatch(body, /needs\.build\b/, name);
  }
});

test('the replayed run clears both matrices', () => {
  const detect = step('Find changed NPMBUILD ports');
  assert.match(detect, /echo 'build-matrix=\[\]'/);
  assert.match(detect, /echo 'fetch-matrix=\[\]'/);
  assert.match(detect, /REGISTRY_CHECK: 'true'/);
});

test('the build job never publishes and never sees the npm token', () => {
  const build = job('build');
  assert.doesNotMatch(build, /NPM_TOKEN|npm-ports publish|name: Publish/);
  assert.doesNotMatch(workflow, /build-and-publish/);
});

test('publish runs after a successful conclusion even when ancestors are skipped', () => {
  const publish = job('publish');
  assert.match(publish, /needs: \[detect-changes, conclusion\]/);
  assert.match(publish, /needs\.conclusion\.result == 'success'/);
  assert.match(publish, /always\(\)/);
  assert.match(publish, /github\.event_name == 'push'/);
  assert.match(publish, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publish, /needs\.detect-changes\.outputs\.publish != '\[\]'/);
});

test('publish uploads the tarballs verified in this run, in dependency order', () => {
  const publish = job('publish');
  assert.match(publish, /download-artifact@v8/);
  assert.match(publish, /pattern: port-\*/);
  assert.doesNotMatch(publish, /run-id:/);
  const command = step('Publish verified tarballs', publish);
  assert.match(command, /outputs\.publish-order/);
  assert.match(command, /args=\(--skip-existing --expect-sha "\$GITHUB_SHA"\)/);
  assert.match(command, /cli\/npm-ports publish "\$dir" "\$\{args\[@\]\}"/);
  assert.match(command, /args\+=\(--dry-run\)/);
  assert.match(command, /artifact_source="\.port-artifacts\/port-\$\(basename "\$dir"\)"/);
  assert.match(command, /if \[ ! -d "\$artifact_source" \]; then/);
  assert.match(command, /artifact_source="\.port-artifacts"/);
  assert.match(command, /No versions are missing from npm/);
});

test('publish uses Trusted Publishing without npm credentials', () => {
  const publish = job('publish');
  assert.match(publish, /environment: production/);
  assert.match(publish, /contents: read/);
  assert.match(publish, /actions: read/);
  assert.match(publish, /id-token: write/);
  assert.doesNotMatch(publish, /Write npm credentials|NPM_TOKEN|NODE_AUTH_TOKEN|NPM_CONFIG_USERCONFIG|_authToken/);
  assert.doesNotMatch(workflow, /secrets\.NPM_TOKEN/);
});

test('conclusion does not wait for publish, so pull requests can require it', () => {
  assert.doesNotMatch(job('conclusion'), /- publish\b/);
});

test('the publish list is judged against npm on pushes only', () => {
  const detect = step('Find changed NPMBUILD ports');
  assert.match(detect, /PUBLISH_CHECK: \$\{\{ github\.event_name == 'push' && 'true' \|\| 'false' \}\}/);
});

test('only pull_request runs share a concurrency group', () => {
  const block = workflow.slice(workflow.indexOf('\nconcurrency:'), workflow.indexOf('\njobs:'));
  assert.match(block, /github\.run_id/);
  assert.match(block, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.doesNotMatch(block, /github\.ref\b/);
});

test('tool versions are exact', () => {
  const versions = JSON.parse(readFileSync('cli/tool-versions.json', 'utf8'));
  assert.ok(Object.keys(versions).length > 0);
  for (const [name, version] of Object.entries(versions)) assert.match(version, /^\d+\.\d+\.\d+$/, name);
});

test('all framework and infrastructure tests run in the detect job', () => {
  assert.match(step('Test framework and infrastructure', job('detect-changes')), /node --test test\/\*\.test\.mjs \.github\/scripts\/\*\.test\.mjs/);
});

test('workflow and infrastructure files are in both push and pull_request paths', () => {
  const blocks = [
    workflow.slice(workflow.indexOf('  push:'), workflow.indexOf('  pull_request:')),
    workflow.slice(workflow.indexOf('  pull_request:'), workflow.indexOf('\npermissions:')),
  ];
  for (const block of blocks) {
    assert.ok(block.includes('".github/workflows/ci.yml"'));
    for (const directory of ['.github/scripts', 'cli', 'test']) assert.ok(block.includes(`"${directory}/**"`), directory);
  }
});
