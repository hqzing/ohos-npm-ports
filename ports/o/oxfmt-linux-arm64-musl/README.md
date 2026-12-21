# oxfmt-linux-arm64-musl

Upstream `@oxfmt/linux-arm64-musl` only ships the Linux arm64 musl N-API
binding of `oxfmt`. This port builds the pinned `oxc` source tag for the
current version with the container's OpenHarmony Rust host using the same
`allocator` feature as the upstream release, and republishes the binding as an
OpenHarmony arm64 package named `@ohos-npm-ports/oxfmt-linux-arm64-musl`.

The published package replaces the `linux`/`musl` platform metadata with
`os: ["openharmony"]` and `cpu: ["arm64"]`, and points `main` at
`oxfmt.openharmony-arm64.node`. Consumers should load this package directly or
alias it to the platform package name expected by their `oxfmt` loader.

On-device verification on signed HarmonyOS devices remains required; the packed
binding is signed by `npm-ports pack`, while container tests only prove loading
and formatter behavior in the CI runner environment.
