'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const packageRoot = join(__dirname, '..');

if (process.platform === 'openharmony') {
  const prebuilt = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'pprof.node');
  if (!existsSync(prebuilt)) {
    throw new Error(`Missing OpenHarmony pprof binding: ${prebuilt}`);
  }
  process.exit(0);
}

const result = spawnSync('node-gyp', ['rebuild'], {
  cwd: packageRoot,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
