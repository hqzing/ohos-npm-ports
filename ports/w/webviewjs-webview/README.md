# `@ohos-npm-ports/webviewjs-webview`

This port provides the `@webviewjs/webview` JavaScript API for Node.js on OpenHarmony arm64 with a source-built N-API addon (`webview.openharmony-arm64.node`).

## OpenHarmony backend

- The desktop Tao/Wry GUI stack is not available to ordinary Node.js processes on OpenHarmony, so the addon uses a stateful headless backend instead of Linux GTK/WebKitGTK or desktop prebuilt binaries.
- Application lifecycle, window state and geometry, contexts, webviews, navigation handlers and events, custom protocol request/response plumbing, cookie storage, expose/IPC registration, notifications, monitors, and the `webview` CLI are implemented; application windows are not rendered as ArkUI surfaces.
- Display metrics are queried from `libnative_display_manager.so` and the ArkWeb version from `libohweb.so` with `dlopen` when those OpenHarmony NDK libraries are available at runtime; display queries fall back to a virtual 1920x1080 display when no display service is reachable.
- System tray icons and native window dragging report unsupported errors, and platform-specific Windows/macOS/iOS/Android runtime extensions follow the upstream neutral values on OpenHarmony.
- The generated napi-rs loader already probes `./webview.openharmony-arm64.node` for `process.platform === 'openharmony'`, so the addon is bundled in the main package and desktop optional dependencies remain preserved for non-OpenHarmony consumers.

## On-device verification

Install the packed port tarball on an OpenHarmony arm64 host and run the consumer `test.mjs` to verify the installed package manifest, native loader selection, CLI, application/window/webview APIs, event delivery, custom protocol handling, cookies, expose validation, notifications, and disposal behavior. Full on-device GUI rendering is out of scope because this port is a headless compatibility backend.
