# steamworks-ffi-node

This port keeps the upstream JavaScript API and ships a source-built Koffi native FFI binding for OpenHarmony ARM64 in the `openharmony-arm64` slot package. The main package aliases that slot as `@koromix/koffi-openharmony-arm64`, so Koffi loads it without changing application code.

On OpenHarmony, place the Steamworks SDK redistributable at `steamworks_sdk/redistributable_bin/openharmonyarm64/libsteam_api.so` (or under a custom SDK root configured with `setSdkPath()`). Valve's license does not allow bundling the Steamworks redistributables.
