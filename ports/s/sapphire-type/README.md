# @sapphire/type OpenHarmony port

The OpenHarmony arm64 `type.node` addon is compiled from the bundled `lib/type.cc`
source with the LLVM 22 toolchain and published in `prebuild/openharmony-arm64/`.
On desktop platforms the unchanged node-pre-gyp loader and install hook continue
to fetch the matching prebuilt asset from the upstream GitHub release, with
source compilation as the node-pre-gyp fallback.

Device sandbox behavior, code-signing validation, and production workloads still
need verification on real OpenHarmony hardware.
