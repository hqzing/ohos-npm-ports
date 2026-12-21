# @kevaundray/lean-pq on OpenHarmony

The package is repackaged with an OpenHarmony arm64 N-API addon built from
the matching `bindings-v*` source tag, selected by the upstream loader's
`process.platform === 'openharmony'` branch. Desktop platforms continue to
use the upstream optional platform packages.

## OpenHarmony adaptation

- The addon is built with the container's `aarch64-unknown-linux-ohos` Rust
  host and the repository's committed proved assembly; LLVM 22 supplies the
  `llvm-objcopy` needed by the assembly build script.
- OpenHarmony uses its libc allocator instead of jemalloc because jemalloc's
  thread-exit TSD cleanup crashes in `tcache_destroy` on OpenHarmony.
- Development scripts and the npm provenance flag are removed from the
  manifest; verification scripts are no longer needed by consumers.

## On-device verification

Container verification covers loading the packaged addon and the XMSS,
SPHINCS, VRF, cache, and aggregation APIs in installed-package tests.
Commercial HarmonyOS devices still require separate on-device checks for
ELF code-signing behavior and sandbox limits.
