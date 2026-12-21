# tarojs-parse-css-to-stylesheet-darwin-universal

Upstream `@tarojs/parse-css-to-stylesheet-darwin-universal` only ships the
macOS universal N-API prebuild of `@tarojs/parse-css-to-stylesheet`. This port
builds the pinned upstream source tag with the OpenHarmony Rust host and
republishes it as an OpenHarmony arm64 package whose published binding
replaces the macOS universal binary.

The upstream `@tarojs/parse-css-to-stylesheet` loader loads the separate
OpenHarmony slot from the sibling port, so OpenHarmony consumers of this
platform package load the binding directly or through their own override.

On-device verification on signed HarmonyOS devices remains required; container
tests only prove loading and parser behavior in the CI runner environment.
