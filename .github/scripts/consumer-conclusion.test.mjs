import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conclusionFailures } from './consumer-conclusion.mjs';
import { consumerTargets, targetDefinitions } from './consumer-targets.mjs';

const environment = (targets = consumerTargets) => ({
  DETECT: 'success',
  APPROVAL: 'skipped',
  BUILD: 'success',
  BUILD_MATRIX: '["ports/b/bufferutil"]',
  FETCH: 'skipped',
  FETCH_MATRIX: '[]',
  GENERIC_ENABLED: 'true',
  INSTALL_HOST: targets.some((target) => target !== 'openharmony-arm64') ? 'success' : 'skipped',
  INSTALL_OHOS: 'success',
  CONSUMER_ENABLED: 'true',
  CONSUMER_TARGETS: JSON.stringify(targets),
  ...Object.fromEntries(Object.entries(targetDefinitions).map(([target, { result }]) => [result, targets.includes(target) ? 'success' : 'skipped'])),
});

test('conclusion accepts every enabled platform', () => {
  assert.deepEqual(conclusionFailures(environment()), []);
});

test('conclusion accepts disabled Windows and macOS jobs as skipped', () => {
  const env = environment(['linux-arm64', 'linux-x64', 'openharmony-arm64']);
  env.WINDOWS = 'skipped';
  env.DARWIN_ARM64 = 'skipped';
  assert.deepEqual(conclusionFailures(env), []);
});

test('conclusion accepts an OpenHarmony-only install matrix', () => {
  const env = environment(['openharmony-arm64']);
  for (const { result } of Object.values(targetDefinitions)) {
    if (result !== 'OPENHARMONY') env[result] = 'skipped';
  }
  assert.deepEqual(conclusionFailures(env), []);
});

test('conclusion rejects missing enabled jobs and unexpected disabled jobs', () => {
  const missing = environment(['linux-arm64', 'linux-x64', 'openharmony-arm64']);
  missing.LINUX_X64 = 'skipped';
  missing.WINDOWS = 'skipped';
  missing.DARWIN_ARM64 = 'skipped';
  assert.ok(conclusionFailures(missing).some((message) => message.startsWith('linux-x64:')));
  const unexpected = environment(['linux-arm64', 'linux-x64', 'openharmony-arm64']);
  unexpected.WINDOWS = 'success';
  unexpected.DARWIN_ARM64 = 'skipped';
  assert.ok(conclusionFailures(unexpected).some((message) => message.startsWith('win32-x64:')));
});

test('conclusion still rejects build and enabled OpenHarmony failures', () => {
  const env = environment();
  env.BUILD = 'failure';
  env.OPENHARMONY = 'failure';
  const failures = conclusionFailures(env);
  assert.ok(failures.includes('build: failure'));
  assert.ok(failures.some((message) => message.startsWith('openharmony-arm64:')));
});
