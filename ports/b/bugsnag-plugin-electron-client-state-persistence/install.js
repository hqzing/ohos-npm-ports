'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const packageDir = __dirname;
const prebuilt = join(
  packageDir,
  'prebuilds',
  'openharmony-arm64',
  'bugsnag_pecsp_bindings.node'
);

// OpenHarmony consumers use the source-built N-API addon shipped in the
// package. Desktop consumers keep upstream behavior by compiling binding.gyp
// during installation.
if (process.platform === 'openharmony') {
  if (!existsSync(prebuilt)) {
    console.error(`Missing OpenHarmony prebuilt binding: ${prebuilt}`);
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
