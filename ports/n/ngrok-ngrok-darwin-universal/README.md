# ngrok-ngrok-darwin-universal

Upstream `@ngrok/ngrok-darwin-universal` only ships the macOS universal N-API
prebuild for `@ngrok/ngrok`. This port builds the pinned `ngrok-javascript`
v1.8.1 source tag with the OpenHarmony Rust host and republishes it as an
OpenHarmony arm64 package whose published binding replaces the macOS universal
binary.

The upstream `@ngrok/ngrok` JavaScript loader has no OpenHarmony branch yet, so
OpenHarmony consumers should load this platform package directly or override
the loader until upstream accepts an OpenHarmony target.

On-device verification on signed HarmonyOS devices remains required; the packed
addon is signed by `npm-ports pack`, but container tests only prove loading and
API behavior in the CI runner environment.
