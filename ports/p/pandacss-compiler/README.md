# pandacss-compiler

OpenHarmony arm64 port of `@pandacss/compiler`. The native Rust N-API binding is built
from the matching upstream `@pandacss/compiler` source tag with the container's
`aarch64-unknown-linux-ohos` Rust toolchain and shipped as
`compiler.openharmony-arm64.node` in the main package. The published loader probes that
package-local binding first on OpenHarmony, while desktop platforms continue to use the
upstream optional platform packages.

Container installed-package tests cover binding loading, extraction, and CSS emission;
device-level sandbox and signing behavior still needs separate on-device verification.
