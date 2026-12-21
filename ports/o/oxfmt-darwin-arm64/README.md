# oxfmt-darwin-arm64

Upstream `@oxfmt/darwin-arm64` only ships the macOS arm64 N-API prebuild of
oxfmt. This port builds the matching pinned oxc source tag with the OpenHarmony
Rust host and republishes it as an OpenHarmony arm64 package whose published
binding replaces the macOS Mach-O binary.

The upstream 0.28.0 oxfmt loader already selects an `oxfmt.openharmony-arm64.node`
binding on OpenHarmony and looks for an `@oxfmt/openharmony-arm64` platform
package, so OpenHarmony consumers should load this platform package directly or
alias it to the package name expected by their loader.

On-device verification on signed HarmonyOS devices remains required; the packed
addon is signed by `npm-ports pack`, but container tests only prove loading and
formatter behavior in the CI runner environment.
