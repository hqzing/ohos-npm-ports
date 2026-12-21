# onnxruntime-node on OpenHarmony

- Builds ONNX Runtime and its N-API binding from the matching upstream source tag for OpenHarmony arm64 and installs them at the loader's `bin/napi-v6/openharmony/arm64/` path.
- The OpenHarmony build is CPU-only and disables traditional ML ops, RTTI, telemetry, KleidiAI, and SVE; CUDA, TensorRT, DirectML, CoreML, and WebGPU providers are not built.
- Upstream prebuilt desktop binaries are preserved, and the package manifest declares `openharmony` in `os` so npm installs it without a platform override.
- The installed-package tests cover native backend discovery, model creation from buffers and files, metadata inspection, repeated inference, invalid-model rejection, and AArch64 ELF layout.
- On a real OpenHarmony device, verify signed `.node` loading and inference behavior; container verification does not cover device code-signing enforcement or production sandbox behavior.
