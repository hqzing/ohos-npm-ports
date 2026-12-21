# paymoapp-active-window OpenHarmony port

Upstream `@paymoapp/active-window` is a native addon for Windows, macOS and
X11 Linux. This port preserves all upstream desktop prebuilds and the dual
CommonJS/ESM JavaScript API, and adds a source-built OpenHarmony arm64 N-API
addon selected on `openharmony` through `node-gyp-build`.

## OpenHarmony backend

The addon loads `libnative_window_manager.so` and
`libnative_display_manager.so` with `dlopen` and uses
`OH_WindowManager_GetAllMainWindowInfo` and
`OH_WindowManager_GetAllWindowLayoutInfoList` when available. It maps the
foreground main window to its process through `/proc`, matching the task label
against process names and command lines. Subscriptions use a polling worker
thread that delivers window changes to JavaScript through a Node-API
thread-safe function, and cleanup joins the worker and aborts active callbacks.

The OpenHarmony window manager NDK exposes a main-window task label but no
separate window title or application-icon resource lookup, so `title` and
`application` use the task label or resolved process name, and `icon` remains
the documented empty-string placeholder when no icon is available. When no
window service or foreground window is reachable, `getActiveWindow()` throws
the same `Failed to get active window` error as the upstream Linux backend.

## On-device verification

Container tests load the installed package through CJS and ESM, verify that the
packaged OpenHarmony prebuild is selected, validate argument errors and
AArch64 ELF contents, check initialization and permission reporting, exercise
subscription and unsubscription callbacks, and verify a clean child process.
Resolving real foreground task labels, process paths and active-window changes
still requires on-device verification on the target OpenHarmony environment.
