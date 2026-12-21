# vencord-venmic

OpenHarmony port of `@vencord/venmic`.

- Upstream's Linux addon links PipeWire and PulseAudio at build time; neither service exists on OpenHarmony, so the port ships a source-built OpenHarmony arm64 N-API addon at `prebuilds/venmic-addon-openharmony-arm64/node-napi-v7.node`.
- The addon keeps the upstream `PatchBay` API and `pkg-prebuilds` loader while loading `libohaudio.so` dynamically, so it still loads on headless hosts.
- `PatchBay.hasPipeWire()` returns `false` because OpenHarmony does not run PipeWire; `list()` maps live OHAudio routing-manager devices to PipeWire-style node property maps and returns an empty array when OHAudio is unavailable.
- `link()`, `unlink()`, and `unmute()` preserve the upstream argument validation and track the active routing options; per-application PipeWire routing has no OpenHarmony equivalent, and system playback capture remains the host application's responsibility.
- Functional tests cover the installed package layout, loader resolution, addon loading, OHAudio symbol wiring, headless fallback, and `PatchBay` API validation; real device enumeration and system audio capture require verification on an OpenHarmony device.
