# @tauri-apps/cli-cef OpenHarmony port

The native Node-API binding is built from the pinned upstream source commit for
OpenHarmony arm64 and published as the optional platform package
`@ohos-npm-ports/tauri-apps-cli-cef-openharmony-arm64`. The main package loader
resolves that package on OpenHarmony and keeps the upstream platform packages
for other systems.

CEF binary-distribution bundling for OpenHarmony applications is not covered by
this port; verify Tauri app builds and signing on an OpenHarmony device.
