'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
const addon = join(root, 'build', 'Release', 'native_machine_id.node');

if (process.platform === 'openharmony') {
  if (!existsSync(addon)) {
    console.error(`native-machine-id: missing bundled OpenHarmony addon: ${addon}`);
    process.exit(1);
  }
  process.exit(0);
}

const candidates = [];
if (process.env.npm_config_node_gyp) {
  candidates.push(process.env.npm_config_node_gyp);
}
if (process.env.npm_execpath) {
  const npmRoot = dirname(dirname(process.env.npm_execpath));
  candidates.push(join(npmRoot, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'));
}

let result;
for (const candidate of candidates) {
  if (!candidate || !existsSync(candidate)) continue;
  result = spawnSync(process.execPath, [candidate, 'rebuild'], {
    cwd: root,
    stdio: 'inherit',
  });
  break;
}
if (!result) {
  result = spawnSync('node-gyp', ['rebuild'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}
if (result.error) throw result.error;
process.exit(result.status ?? 1);
