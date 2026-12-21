'use strict';

const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

if (process.platform === 'openharmony') {
  process.exit(0);
}

const packageRoot = join(__dirname, '..');
const nodePreGyp = require.resolve('@mapbox/node-pre-gyp/bin/node-pre-gyp');
const result = spawnSync(process.execPath, [nodePreGyp, 'install', '--fallback-to-build'], {
  cwd: packageRoot,
  stdio: 'inherit',
});
if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
