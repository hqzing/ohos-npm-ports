# zerob13-nativekit

OpenHarmony arm64 port of `@zerob13/nativekit` 0.6.3.

## OpenHarmony adaptations

- Builds the N-API 8 addon from source with an OpenHarmony platform tail instead of the Linux XCB/GIO tail.
- Queries main windows through the dynamically loaded OpenHarmony
  `OH_WindowManager_*` and `OH_NativeDisplayManager_*` NDK APIs when available,
  and returns empty snapshots in headless environments without the service.
- Maintains the shared overlay lifecycle and validates PNG/JPEG frame and
  toolbar data natively; native floating-panel rendering is owned by ArkUI and
  is not exposed to a plain Node-API addon.
- Keeps the upstream desktop prebuilds and adds
  `prebuilds/openharmony-arm64/node.napi.armv8.node` for `node-gyp-build`.

## On-device verification

Validate real window enumeration and overlay integration in the target
HarmonyOS desktop session with signed artifacts produced by `npm-ports pack`.
