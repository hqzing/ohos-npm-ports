# vscode-spdlog OpenHarmony port

The package ships an OpenHarmony arm64 native addon compiled from the bundled
spdlog sources at `build/Release/spdlog.node`, which the upstream `bindings`
loader resolves without changes. The manifest disables npm's implicit
`node-gyp rebuild` and publishes only the runtime entry points and the addon,
so installation does not compile or download binaries. Desktop consumers should
continue using the upstream `@vscode/spdlog` package because this artifact does
not bundle desktop prebuilds.
