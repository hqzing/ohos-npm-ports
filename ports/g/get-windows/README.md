# get-windows OpenHarmony port

OpenHarmony arm64 port of `get-windows`. The package keeps the public
`activeWindow`, `activeWindowSync`, `openWindows`, and `openWindowsSync` API
and routes `process.platform === 'openharmony'` to a packaged N-API addon.

## OpenHarmony adaptations

- Selects `lib/openharmony.js` on OpenHarmony instead of the Linux X11 or
  desktop branches.
- Builds `prebuilds/openharmony-arm64/node-get-windows.node` from source
  against the Node headers. The addon dynamically loads the OpenHarmony
  `libnative_window_manager.so` and `libnative_display_manager.so` NDK
  libraries, calls `OH_WindowManager_GetAllMainWindowInfo`,
  `OH_WindowManager_GetWindowProperties`, and the window-layout fallback, and
  releases every NDK allocation.
- Resolves window task labels to processes through `/proc`, reporting the
  process id, executable path, and resident memory usage. Window geometry uses
  `WindowManager_WindowProperties::windowRect`.
- Returns results with `platform: 'openharmony'` and the shared `get-windows`
  result fields. OpenHarmony's NDK does not expose a separate window title,
  owner pid, bundle id, or browser URL, so the task label is used for `title`
  and `owner.name`, and missing desktop-only fields are omitted.
- Removes upstream install scripts, node-pre-gyp metadata, and build-only
  dependencies so installation never triggers a Windows or node-gyp build on
  OpenHarmony.

## Headless fixture

For container and headless verification, `OHOS_GET_WINDOWS_FIXTURE` can point
to a line-oriented fixture file that replaces the NDK query while keeping the
real result and `/proc` resolution pipeline:

```text
display_id 7
window 101 7 1 node
rect 101 10 20 800 600
layout 7 10 20 800 600
```

`window <id> <displayId> <showing 0|1> <label>`, `rect <id> <x> <y> <width>
<height>`, and `layout <displayId> <x> <y> <width> <height>` describe main
windows, their properties, and the stacking order. Without the variable, the
addon returns `undefined` or an empty array when the OpenHarmony window service
is unavailable.

## On-device verification

Verify live window enumeration and real process ownership in the target
HarmonyOS desktop session with signed artifacts produced by `npm-ports pack`.
