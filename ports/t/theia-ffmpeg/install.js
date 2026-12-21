'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const packageDir = __dirname;
const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'ffmpeg.node');

// OpenHarmony consumers use the source-built N-API addon shipped in the
// package. Other platforms keep upstream behavior by compiling binding.gyp.
if (process.platform === 'openharmony') {
  if (!existsSync(prebuild)) {
    console.error(`Missing OpenHarmony prebuilt binding: ${prebuild}`);
    process.exit(1);
  }
  process.exit(0);
}

const nodeGyp = process.env.npm_config_node_gyp;
const result = nodeGyp
  ? spawnSync(process.execPath, [nodeGyp, 'rebuild'], {
      cwd: packageDir,
      stdio: 'inherit',
    })
  : spawnSync(process.platform === 'win32' ? 'node-gyp.cmd' : 'node-gyp', ['rebuild'], {
      cwd: packageDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
