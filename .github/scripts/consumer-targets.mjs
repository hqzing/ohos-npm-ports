import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const targetDefinitions = {
  'win32-x64': { platform: 'win32', arch: 'x64', runner: 'windows-2025', result: 'WINDOWS' },
  'linux-arm64': { platform: 'linux', arch: 'arm64', runner: 'ubuntu-24.04-arm', result: 'LINUX_ARM64' },
  'linux-x64': { platform: 'linux', arch: 'x64', runner: 'ubuntu-24.04', result: 'LINUX_X64' },
  'darwin-arm64': { platform: 'darwin', arch: 'arm64', runner: 'macos-15', result: 'DARWIN_ARM64' },
  'openharmony-arm64': { platform: 'openharmony', arch: 'arm64', runner: 'ubuntu-24.04-arm', result: 'OPENHARMONY' },
};

export function parseConsumerTargets(input) {
  const targets = typeof input === 'string' ? JSON.parse(input) : input;
  assert.ok(Array.isArray(targets) && targets.length > 0, 'Consumer targets must be a nonempty JSON array');
  assert.equal(new Set(targets).size, targets.length, 'Duplicate consumer target');
  for (const target of targets) assert.ok(Object.hasOwn(targetDefinitions, target), `Unknown consumer target: ${target}`);
  assert.ok(targets.includes('openharmony-arm64'), 'The openharmony-arm64 consumer target is required');
  return [...targets];
}

const configured = process.env.CONSUMER_TARGETS
  ?? JSON.parse(readFileSync(new URL('../consumer-targets.json', import.meta.url), 'utf8'));
export const consumerTargets = parseConsumerTargets(configured);

export function consumerInstallMatrix(targets = consumerTargets) {
  return targets.filter((target) => target !== 'openharmony-arm64').map((target) => {
    const { platform, arch, runner } = targetDefinitions[target];
    return { platform, arch, runner };
  });
}
