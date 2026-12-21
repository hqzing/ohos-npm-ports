'use strict';

const { spawnSync } = require('child_process');

// OpenHarmony consumers use the source-built addon shipped under prebuilds/.
// Other platforms keep upstream behavior by compiling binding.gyp on install.
if (process.platform !== 'openharmony') {
	const result = spawnSync('node-gyp', ['rebuild'], {
		stdio: 'inherit',
		shell: process.platform === 'win32',
	});
	if (result.error) {
		throw result.error;
	}
	process.exit(result.status === null ? 1 : result.status);
}
