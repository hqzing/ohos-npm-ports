# @quicknode/sdk OpenHarmony port

Upstream `@quicknode/sdk` publishes prebuilt native addons for desktop
platforms only, but its generated napi-rs loader already checks
`process.platform === 'openharmony'` and probes
`./index.openharmony-arm64.node` first. This port builds the upstream Rust
N-API cdylib from the source commit recorded in the npm package's `gitHead`
using the container's `aarch64-unknown-linux-ohos` Rust host, strips it, and
ships `index.openharmony-arm64.node` in the main package.

Development scripts that reference unpublished source and dev-only tooling are
removed from the published manifest, while the existing desktop optional
platform packages remain pinned to the upstream version.

## On-device verification

Container tests cover installed-package loading of the bundled OpenHarmony
binding, the CJS and ESM entry points, admin and RPC client behavior against a
local mock HTTP server, typed error mapping, offline payment wallet/template
APIs, and error validation. Signed-device loading and real Quicknode API access
still require separate on-device verification.
