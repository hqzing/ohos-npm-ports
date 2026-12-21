'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const prebuildDirectory = join(__dirname, 'prebuilds', 'openharmony-arm64');
const addons = ['can.node', 'can_signals.node'];

// OpenHarmony consumers use the source-built addons shipped under prebuilds/.
// Other platforms keep the upstream node-gyp rebuild behavior.
if (process.platform === 'openharmony') {
	if (process.arch !== 'arm64') {
		console.error(`Unsupported OpenHarmony architecture: ${process.arch}`);
		process.exit(1);
	}
	for (const addon of addons) {
		const file = join(prebuildDirectory, addon);
		if (!existsSync(file)) {
			console.error(`Missing OpenHarmony native addon: ${file}`);
			process.exit(1);
		}
	}
	process.exit(0);
}

const result = spawnSync(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'), 'rebuild'], {
	cwd: __dirname,
	stdio: 'inherit',
});
if (result.error) {
	throw result.error;
}
process.exit(result.status === null ? 1 : result.status);
