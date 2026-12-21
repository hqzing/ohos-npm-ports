'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

// Prefer the packaged prebuild for the current platform and architecture. This
// covers OpenHarmony without any download or compilation during installation.
const prebuilt = join(__dirname, 'prebuilds', `${process.platform}-${process.arch}`, 'binding.node');
if (existsSync(prebuilt)) {
  process.exit(0);
}

if (process.platform === 'openharmony') {
  throw new Error(`Missing OpenHarmony zstd-napi binding: ${prebuilt}`);
}

// Preserve upstream installation behavior on platforms without a bundled
// prebuild: download the matching release binary, otherwise build from source.
const prebuildInstall = spawnSync('prebuild-install', ['-r', 'napi'], {
  cwd: __dirname,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (!prebuildInstall.error && prebuildInstall.status === 0) {
  process.exit(0);
}

const rebuild = spawnSync('node-gyp', ['rebuild'], {
  cwd: __dirname,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (rebuild.error) {
  throw rebuild.error;
}
process.exit(rebuild.status ?? 1);
