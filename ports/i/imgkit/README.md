# imgkit on OpenHarmony

The Node loader is patched to recognize `openharmony` as a supported platform name and to fall through to the bundled `wasm/image-turbo.wasi.cjs` build when no native addon is present. The WASI runtime dependency is pinned so its peer dependency matches the `@emnapi` alpha used to build the WebAssembly artifact.

## Limitations

- OpenHarmony uses the upstream pure-Rust WebAssembly backend: HEIC/HEIF decoding, lossy WebP encoding, and shrink-on-load are unavailable.
- WebAssembly async calls run through the synchronous shim, so `timeoutMs` is rejected and work executes on the calling thread.
- `imgkit-build` remains the upstream Bun single-file helper and does not package a native OpenHarmony addon.

## On-device verification

Verify that `require('imgkit').codecBackend()` reports `backend: 'pure-rust'` with `wasm: true`, then exercise PNG, JPEG, and WebP conversion plus resize, crop, hashing, tensor, composite, and EXIF operations in the target Node runtime.
