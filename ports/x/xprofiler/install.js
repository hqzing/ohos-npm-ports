'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const packageRoot = join(__dirname, '..');

if (process.platform === 'openharmony') {
  const prebuilt = join(packageRoot, 'prebuilds', 'openharmony-arm64', 'xprofiler.node');
  if (!existsSync(prebuilt)) {
    throw new Error(`Missing OpenHarmony xprofiler binding: ${prebuilt}`);
  }
  process.exit(0);
}

const preGyp = require.resolve('@mapbox/node-pre-gyp/bin/node-pre-gyp', {
  paths: [packageRoot],
});
const result = spawnSync(process.execPath, [preGyp, 'rebuild', '--jobs=max'], {
  cwd: packageRoot,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
