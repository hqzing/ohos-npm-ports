'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const prebuilt = join(__dirname, 'prebuilds', 'openharmony-arm64', 'addon.node');

// OpenHarmony consumers use the source-built N-API addon shipped in the
// package. Other platforms keep the upstream source-build behavior.
if (process.platform === 'openharmony') {
  if (!existsSync(prebuilt)) {
    console.error(`Missing OpenHarmony native addon: ${prebuilt}`);
    process.exit(1);
  }
  process.exit(0);
}

const command = process.platform === 'win32' ? 'node-gyp.cmd' : 'node-gyp';
const result = spawnSync(command, ['rebuild'], {
  cwd: __dirname,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.error) throw result.error;
process.exit(result.status === null ? 1 : result.status);
