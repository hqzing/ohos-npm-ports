# electron-overlay-window OpenHarmony port

Upstream `electron-overlay-window` provides an Electron overlay controller with
native backends for Windows, X11 and macOS. This port preserves the upstream
JavaScript API and desktop prebuilds, and adds a source-built OpenHarmony arm64
N-API addon under `prebuilds/openharmony-arm64/`.

Upstream 5.0.1 ships prebuilds for `darwin-arm64`, `darwin-x64`, `linux-x64` and
`win32-x64` but not `linux-arm64`. The port disables install-time `node-gyp`
compilation via `install.js` and `gypfile: false` and relies on its bundled
prebuilds, so installation on `linux-arm64` completes without libxcb
development headers; loading the native addon there still requires a matching
prebuild or a manual source build.

## OpenHarmony backend

The addon loads `libnative_window_manager.so` and
`libnative_display_manager.so` dynamically, so it still loads when the libraries
are unavailable. `OHOS_WINDOW_MANAGER_LIBRARY` and
`OHOS_DISPLAY_MANAGER_LIBRARY` can override the library paths for custom
environments and tests.

It polls `OH_WindowManager_GetAllMainWindowInfo` every 50 ms, orders foreground
candidates with `OH_WindowManager_GetAllWindowLayoutInfoList` for the default
display from `OH_NativeDisplayManager_GetDefaultDisplayId`, and reads bounds and
fullscreen state with `OH_WindowManager_GetWindowProperties`. Matching target
windows by label produce the upstream attach, focus, blur, detach, fullscreen
and moveresize events. The overlay window handle buffer is treated as a
little-endian 32-bit OpenHarmony window ID in its first four bytes.

`activateOverlay`, `focusTarget` and the focus-event raise path call
`OH_WindowManager_ShowWindow`, `OH_WindowManager_SetWindowFocusable` and
`OH_WindowManager_SetWindowTouchable` as a best-effort adaptation because the
OpenHarmony native NDK exposes no public window focus or stacking-order call.
Screenshot capture remains unsupported, matching upstream non-Windows builds.
The Electron peer dependency is marked optional so installation does not fetch
an Electron runtime that is absent on OpenHarmony.

## On-device verification

Container tests load the installed package, verify the packaged AArch64 ELF and
WindowManager/DisplayManager symbols, and drive the native event loop through a
test WindowManager library to check attach, focus, blur, detach, moveresize,
fullscreen, DIP bounds conversion, tracking mode and missing-library fallback.
On-device verification should confirm real window discovery (including any
required `ohos.permission.CUSTOM_SCREEN_CAPTURE` permission), overlay stacking
and focus behavior, and loading of the signed packed artifact on OpenHarmony
hardware.
