# @zaber/motion on OpenHarmony

The desktop native binding and its `node-pre-gyp` install hook are replaced on OpenHarmony by the platform-independent WebAssembly core already shipped in the upstream package. The main API loads that core synchronously from `dist/binding/wasm/zaber-motion-core.wasm` through `dist/lib/gateway/bindings.ohos.js`, and the install hook exits without downloading native binaries on OpenHarmony while desktop platforms keep using the upstream native binding.
