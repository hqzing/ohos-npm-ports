'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.platform === 'openharmony') {
  if (process.arch !== 'arm64') {
    console.error(`Unsupported OpenHarmony architecture: ${process.arch}`);
    process.exit(1);
  }
  const binding = path.join(__dirname, 'lib', 'binding', 'openharmony-arm64', 'duckdb.node');
  if (!fs.existsSync(binding)) {
    console.error(`Missing bundled OpenHarmony DuckDB binding: ${binding}`);
    process.exit(1);
  }
  process.exit(0);
}

const nodePreGyp = require.resolve('@mapbox/node-pre-gyp/bin/node-pre-gyp');
const result = spawnSync(process.execPath, [nodePreGyp, 'install', '--fallback-to-build'], {
  cwd: __dirname,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status === null ? 1 : result.status);
