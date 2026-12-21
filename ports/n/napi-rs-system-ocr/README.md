# OpenHarmony port notes

Upstream 1.2.0 implements `recognize` only for macOS VisionKit and Windows Media OCR, and its npm package ships no OpenHarmony binding. This port builds a native AArch64 OpenHarmony addon from the matching upstream source tag using the pure-Rust `ocrs` engine and embeds verified `ocrs` ONNX detection and recognition models, so the installed package needs no runtime model files or downloads.

The upstream generated loader already probes `./system-ocr.linux-arm64-ohos.node` on OpenHarmony arm64 before optional platform packages, so the binding is shipped directly in the main package.

Limitations on OpenHarmony:

- The embedded model recognizes Latin-script text. `preferredLangs` and `accuracy` are accepted for API compatibility but do not change recognition behavior.
- `confidence` is reported as `1.0`, matching the upstream Windows convention.
- Image paths and image byte buffers are decoded with the Rust `image` crate (PNG, JPEG, GIF, BMP, TIFF, and WebP). Transparent pixels are composited onto white before recognition.
- Recognition uses the upstream line reading order and emits normalized top-left-origin bounding boxes.
