'use strict';

const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.platform === 'openharmony') {
  const prebuilt = join(
    __dirname,
    '..',
    'prebuilds',
    `${process.platform}-${process.arch}`,
    'mongodb_crypt_library_version.node'
  );
  if (!existsSync(prebuilt)) {
    console.error(`Missing OpenHarmony prebuilt binding: ${prebuilt}`);
    process.exit(1);
  }
  process.exit(0);
}

const nodeGyp = process.env.npm_config_node_gyp;
const result = nodeGyp
  ? spawnSync(process.execPath, [nodeGyp, 'rebuild'], { stdio: 'inherit' })
  : spawnSync('node-gyp', ['rebuild'], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
