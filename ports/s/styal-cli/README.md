# styal CLI on OpenHarmony

This port keeps the upstream `@styal/cli` launcher and adds an
`@ohos-npm-ports/styal-cli-openharmony-arm64` runtime slot for OpenHarmony arm64.
The slot contains a Node SEA executable built on the OpenHarmony Node runtime from the
upstream server bundle, the upstream web client, an OpenHarmony resource monitor, and
OpenHarmony builds of the runtime native modules (`ffi-rs`, `fff`, `node-pty`, keyring).

The slot layout follows the upstream platform package (`styal`, `client/`,
`resource-monitor/openharmony-arm64/`, and bundled `node_modules/`), and the launcher
resolves the slot package when `process.platform` is `openharmony`.

`styal update` and background `styal service` management keep the upstream platform
archive list, which has no OpenHarmony entry. Use `styal serve --no-browser` and manage
the process with the host supervisor instead.
