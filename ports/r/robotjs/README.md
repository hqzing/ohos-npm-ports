# robotjs on OpenHarmony

Upstream ships X11/XTest Linux sources and desktop prebuilds. This port keeps
the upstream JavaScript API and desktop prebuilds unchanged and adds a
source-built AArch64 N-API prebuild at
`prebuilds/openharmony-arm64/node.napi.node`, which `node-gyp-build` selects
for `process.platform === 'openharmony'`.

The OpenHarmony backend dynamically loads `libohinput.so` for mouse movement,
button clicks, wheel scrolling, and key injection through the multimodal
Input Kit NDK, and dynamically loads `libnative_display_manager.so` plus the
Image Kit pixelmap library for display enumeration and screen capture. When
those service libraries or permissions are unavailable, the addon still loads
and image/bitmap APIs keep working; screen queries report zero dimensions,
display/capture calls fail with the upstream errors, and input calls are
no-ops. BMP load/save and all bitmap search helpers work on OpenHarmony; PNG
support remains disabled by default as in upstream's Linux build.

OpenHarmony requires `ohos.permission.CUSTOM_SCREEN_CAPTURE` for
`CaptureScreenPixelmap`, and input injection requires
`ohos.permission.CONTROL_DEVICE` or user authorization. Single-character key
mapping and `typeString` cover printable ASCII on a US layout; non-ASCII
`unicodeTap` values are not injectable through the Input Kit key event API.

On-device verification should confirm that the signed package loads through
`require('robotjs')`, `getScreenSize()` matches the active display,
`screen.capture()` returns readable pixels, mouse and key injection reaches a
focused application, and `getDisplays()` reports multiple displays when
connected.
