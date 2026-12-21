'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const packageDir = __dirname;
const prebuilt = join(packageDir, 'build', 'Release', 'os_dns_native.node');

if (process.platform === 'openharmony' && existsSync(prebuilt)) {
  process.exit(0);
}

const command = process.platform === 'win32' ? 'node-gyp.cmd' : 'node-gyp';
const result = spawnSync(command, ['rebuild'], {
  cwd: packageDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
