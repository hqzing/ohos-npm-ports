# @jitsi/robotjs on OpenHarmony

Upstream `@jitsi/robotjs` ships prebuilt N-API bindings only for desktop
platforms and builds the Linux binding against X11/XTest. This port keeps the
upstream JavaScript API, typings, loader, and desktop prebuilds, and adds an
OpenHarmony AArch64 prebuild at
`prebuilds/openharmony-arm64/@jitsi+robotjs.node` for `node-gyp-build`.

## OpenHarmony backend

- Mouse movement, buttons, scrolling, pointer queries, and keyboard events use
  the multimodal Input Kit NDK (`libohinput.so`) through `dlopen`. Injection
  requires `ohos.permission.CONTROL_DEVICE` or user authorization; without the
  library or permission, injection is a no-op as on upstream desktop failure
  paths.
- Display size and screen capture use the Display Manager NDK
  (`libnative_display_manager.so`) and PixelMap NDK (`libpixelmap.so`).
  Captures convert the returned PixelMap formats (BGRA_8888, RGBA_8888,
  RGB_888 and RGB_565) into robotjs BGRX bitmaps and honor the PixelMap row
  stride. Screen capture requires `ohos.permission.CUSTOM_SCREEN_CAPTURE`.
- Key names and ASCII characters are mapped to OpenHarmony key codes using a
  US keyboard layout, including Shift handling for uppercase and shifted
  punctuation. `unicodeTap()` and `typeString()` support ASCII only because
  Input Kit injects physical key events; non-ASCII input throws an explicit
  error instead of silently dropping characters.
- If the OpenHarmony service libraries are unavailable, the addon still loads;
  `getScreenSize()` reports `0x0`, screen capture throws, and input injection
  calls have no effect.

## On-device verification

Verify on an OpenHarmony device that a signed package loads through
`require('@jitsi/robotjs')`, screen size and capture return real pixels,
`getPixelColor()` matches captured pixels, and `moveMouse()`, `mouseClick()`,
`keyTap()`, and `typeString()` affect a focused application. Grant the screen
capture and input injection permissions before running those checks.
