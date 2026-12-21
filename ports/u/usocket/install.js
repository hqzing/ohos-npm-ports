'use strict';

var existsSync = require('fs').existsSync;
var join = require('path').join;
var spawnSync = require('child_process').spawnSync;

var packageDir = __dirname;
var prebuilt = join(packageDir, 'prebuilds', process.platform + '-' + process.arch, 'uwrap.node');

// OpenHarmony and any other platform with a bundled prebuild should not
// compile during installation. Other platforms keep upstream's node-gyp build.
if (!existsSync(prebuilt)) {
	var nodeGyp = require.resolve('node-gyp/bin/node-gyp.js');
	var result = spawnSync(process.execPath, [nodeGyp, 'rebuild'], {
		cwd: packageDir,
		stdio: 'inherit'
	});
	if (result.error)
		throw result.error;
	if (result.status !== 0)
		process.exit(result.status === null ? 1 : result.status);
}
