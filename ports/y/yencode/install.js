'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const addon = join(__dirname, 'build', 'Release', 'yencode.node');

// OpenHarmony consumers use the AArch64 addon built from source by this port.
// Other platforms keep upstream behavior and compile binding.gyp on install.
if (process.platform === 'openharmony') {
  if (process.arch !== 'arm64' || !existsSync(addon)) {
    console.error(`Missing OpenHarmony arm64 addon: ${addon}`);
    process.exit(1);
  }
  process.exit(0);
}

const nodeGyp = process.env.npm_config_node_gyp;
const result = nodeGyp
  ? spawnSync(process.execPath, [nodeGyp, 'rebuild'], { cwd: __dirname, stdio: 'inherit' })
  : spawnSync('node-gyp', ['rebuild'], {
    cwd: __dirname,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
if (result.error) throw result.error;
process.exit(result.status === null ? 1 : result.status);
