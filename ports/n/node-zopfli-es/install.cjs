'use strict';

const { spawnSync } = require('node:child_process');
const { statSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

// OpenHarmony consumes the AArch64 binding built during packaging instead of
// compiling a fresh N-API addon inside every consumer installation.
if (process.platform === 'openharmony' && process.arch === 'arm64') {
  const binding = path.join(__dirname, 'binding', 'zopfli.node');
  let size = 0;
  try {
    size = statSync(binding).size;
  } catch {
    size = 0;
  }
  if (size <= 0) {
    console.error(`node-zopfli-es: missing prebuilt OpenHarmony arm64 binding at ${binding}`);
    process.exit(1);
  }
  process.exit(0);
}

let nodeGyp;
try {
  nodeGyp = require.resolve('node-gyp/bin/node-gyp.js');
} catch (error) {
  console.error(`node-zopfli-es: node-gyp is required to build the addon on ${process.platform}/${process.arch}`);
  throw error;
}

const result = spawnSync(process.execPath, [nodeGyp, 'rebuild'], {
  cwd: root,
  stdio: 'inherit',
});

if (result.error) throw result.error;
if (result.status !== 0) {
  console.error(`node-zopfli-es: node-gyp rebuild failed with status ${result.status ?? result.signal}`);
  process.exit(result.status ?? 1);
}
