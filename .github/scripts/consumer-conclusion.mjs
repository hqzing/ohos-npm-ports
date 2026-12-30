import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { consumerTargets, parseConsumerTargets, targetDefinitions } from './consumer-targets.mjs';

export function conclusionFailures(env) {
  const failures = [];
  const targets = env.CONSUMER_TARGETS ? parseConsumerTargets(env.CONSUMER_TARGETS) : consumerTargets;
  const require = (condition, message) => { if (!condition) failures.push(message); };
  require(env.DETECT === 'success', `detect-changes: ${env.DETECT}`);
  require(['success', 'skipped'].includes(env.APPROVAL), `external approval: ${env.APPROVAL}`);
  if (env.BUILD_MATRIX && env.BUILD_MATRIX !== '[]') require(env.BUILD === 'success', `build: ${env.BUILD}`);
  else require(['success', 'skipped'].includes(env.BUILD), `build: ${env.BUILD}`);
  if (env.FETCH_MATRIX && env.FETCH_MATRIX !== '[]') require(env.FETCH === 'success', `fetch: ${env.FETCH}`);
  else require(['success', 'skipped'].includes(env.FETCH), `fetch: ${env.FETCH}`);
  if (env.GENERIC_ENABLED === 'true') {
    const desktop = targets.some((target) => target !== 'openharmony-arm64');
    require(env.INSTALL_HOST === (desktop ? 'success' : 'skipped'), `generic desktop install: ${env.INSTALL_HOST}`);
    require(env.INSTALL_OHOS === 'success', `generic OpenHarmony install: ${env.INSTALL_OHOS}`);
  }
  if (env.CONSUMER_ENABLED === 'true') {
    for (const [target, definition] of Object.entries(targetDefinitions)) {
      const expected = targets.includes(target) ? 'success' : 'skipped';
      require(env[definition.result] === expected, `${target}: ${env[definition.result]}, expected ${expected}`);
    }
  }
  return failures;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = conclusionFailures(process.env);
  if (failures.length) throw new Error(failures.join('; '));
  console.log('All required build and consumer checks passed');
}
