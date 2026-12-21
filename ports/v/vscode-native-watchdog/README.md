# vscode-native-watchdog OpenHarmony port

This port compiles the upstream N-API watchdog addon from the bundled C++
sources for OpenHarmony arm64 and ships it at `build/Release/watchdog.node`,
which the unchanged upstream `index.js` loader resolves. The manifest disables
npm's implicit `node-gyp rebuild` and publishes only the runtime entry points
and addon, so installation does not compile or download binaries. Desktop
consumers should continue using the upstream `@vscode/native-watchdog` package
because this artifact does not bundle desktop addons.
