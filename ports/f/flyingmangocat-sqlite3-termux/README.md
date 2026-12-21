# @flyingmangocat/sqlite3-termux on OpenHarmony

The port keeps the fork's SQLITE_TRANSIENT binding fix and replaces the
`node-pre-gyp` install-time download with a bundled `prebuilds/` layout loaded
by `node-gyp-build`. The OpenHarmony arm64 N-API addon is built from the
bundled SQLite amalgamation with the container's AArch64 OHOS clang toolchain;
the verified upstream node-sqlite3 5.1.6 N-API v6 desktop prebuilds are shipped
alongside it so installation performs no compilation or binary downloads.

The build verifies loader resolution, the AArch64 ELF target, and the complete
upstream Mocha suite. Consumer tests cover CRUD, prepared statements, blobs,
Unicode text, transactions, JSON, math, FTS4/FTS5, RTree, error handling, and
file persistence. Signed-artifact loading and runtime behavior on commercial
HarmonyOS devices still require separate on-device verification.
