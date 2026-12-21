# vscode-sqlite3 OpenHarmony port

The package ships an OpenHarmony arm64 N-API addon compiled from the bundled
SQLite amalgamation and installed at `build/Release/vscode-sqlite3.node`, the
fixed path used by the upstream loader. The manifest disables npm's implicit
`node-gyp rebuild`, removes build-only dependencies and scripts, and publishes
only the runtime entry points and the addon, so installation performs no
compilation or binary downloads. Desktop consumers should continue using the
upstream `@vscode/sqlite3` package because this artifact does not bundle
desktop prebuilds.

The build runs the complete upstream Mocha suite against the compiled addon.
Consumer tests cover CRUD, prepared statements, blobs, Unicode text,
transactions, JSON, math, FTS4/FTS5, RTree, error handling, and file
persistence. Signed-artifact loading and runtime behavior on commercial
HarmonyOS devices still require separate on-device verification.
