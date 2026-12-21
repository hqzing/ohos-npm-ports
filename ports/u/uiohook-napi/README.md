# uiohook-napi on OpenHarmony

Upstream ships X11, Windows, and macOS backends plus matching prebuilds, so it
cannot monitor or inject input on OpenHarmony. This port keeps the upstream
JavaScript API and desktop prebuilds unchanged and adds an OpenHarmony AArch64
prebuild at `prebuilds/openharmony-arm64/uiohook-napi.node`, which
`node-gyp-build` selects for `process.platform === 'openharmony'`.

The new backend loads `libohinput.so` from the multimodal Input Kit at runtime
and maps its key, mouse, and scroll axis event monitors into libuiohook events
and uiohook virtual key codes. `keyTap` and `keyToggle` use the Input Kit key
injection API. If the Input Kit library or its required symbols are missing,
the addon still loads and `start()` throws
`UIOHOOK_ERROR_OPENHARMONY_INPUT_UNAVAILABLE`; if key monitoring permission is
denied, `start()` throws `UIOHOOK_ERROR_OPENHARMONY_PERMISSION_DENIED`.

OpenHarmony requires `ohos.permission.INPUT_MONITORING` for key, mouse, and
axis monitoring, and mouse monitoring additionally requires a screen recording
scenario; the backend treats a missing mouse or scroll monitor as unavailable
while keeping required key monitoring. Event injection requires
`ohos.permission.CONTROL_DEVICE` or user authorization. Running the service in
the background without a focused window may also limit pointer location and
injection behavior.

On-device verification should confirm that a signed package loads through the
normal `require('uiohook-napi')` entry point, key and mouse events reach
`uIOhook` listeners with the expected key codes and modifier flags, `keyTap`
injects into a focused text field, and `stop()` releases all Input Kit
monitors.
