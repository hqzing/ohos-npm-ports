'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync, statSync } = require('node:fs');
const { join } = require('node:path');

const prebuilt = join(__dirname, 'build', 'Release', 'vscode-policy-watcher.node');

// OpenHarmony consumers use the source-built addon packaged with the port.
// Other platforms keep the upstream node-gyp build behavior on install.
if (process.platform === 'openharmony') {
  if (!existsSync(prebuilt) || !statSync(prebuilt).isFile() || statSync(prebuilt).size === 0) {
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
if (result.error) {
  throw result.error;
}
process.exit(result.status === null ? 1 : result.status);
