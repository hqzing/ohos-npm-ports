# indutny-mac-screen-share OpenHarmony port

Port notes and limitations for OpenHarmony.

- Upstream's macOS ScreenCaptureKit prebuilds are preserved for macOS consumers.
- On OpenHarmony arm64 this port ships a native N-API addon that uses the OpenHarmony AVScreenCapture C API (`libnative_avscreen_capture.so`) with the RGBA original stream, converts frames to NV12, and implements the upstream `Stream` callbacks and `stop()` contract.
- Capture requires the OpenHarmony screen capture runtime and user consent. When the runtime is unavailable, `isSupported` is false and `Stream` keeps the upstream fallback error behavior.
- On-device verification should confirm the system consent dialog, frame delivery to `onFrame`, and `onStop` after stopping from the system UI.
