'use strict';

const { readdirSync } = require('node:fs');
const { join } = require('node:path');

const platformDir = join(__dirname, 'prebuilds', `${process.platform}-${process.arch}`);
let hasPrebuild = false;
try {
  hasPrebuild = readdirSync(platformDir).some((file) => file.endsWith('.node'));
} catch {
  hasPrebuild = false;
}

if (process.platform === 'openharmony') {
  if (!hasPrebuild) {
    console.error(`electron-overlay-window: missing OpenHarmony prebuild in ${platformDir}`);
    process.exit(1);
  }
  process.exit(0);
}

if (!hasPrebuild) {
  console.warn(
    `electron-overlay-window: no prebuilt native addon for ${process.platform}-${process.arch}; ` +
    'installation will continue without a native binding',
  );
}
process.exit(0);
