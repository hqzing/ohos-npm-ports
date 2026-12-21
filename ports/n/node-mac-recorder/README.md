# node-mac-recorder OpenHarmony port

Upstream `node-mac-recorder` is a macOS-only Objective-C++ addon built on
ScreenCaptureKit, AVFoundation, CoreGraphics and AppKit. This port keeps the
macOS loader branches, native sources, binding.gyp and install script intact,
and adds OpenHarmony support that does not compile or load the macOS addon.

## OpenHarmony backend

- `index.js`, `window-selector.js`, `recorder-worker.js` and
  `electron-safe-index.js` select `openharmony-backend.js` when
  `process.platform === 'openharmony'`.
- `install.js` exits successfully on OpenHarmony and skips the Xcode/node-gyp
  build, so the tarball installs without native compilation.
- `openharmony-media.node` is a source-built AArch64 N-API bridge that loads
  `libnative_display_manager.so`, `libohaudio.so` and
  `libnative_avscreen_capture.so` with `dlopen`. It is optional at runtime so
  the package still loads on headless build hosts.
- Display discovery uses the OpenHarmony display manager when available and
  falls back to framebuffer/DRM mode data from sysfs. Audio device enumeration
  uses OHAudio routing descriptors. Camera and USB iPhone capture devices are
  reported as empty because those Apple capture services are unavailable.
- `getWindows()` exposes a deterministic desktop window model that can be
  overridden with `OHOS_RECORDER_WINDOWS`; displays can be overridden with
  `OHOS_RECORDER_DISPLAYS`. Window/screen selection, previews, PNG thumbnails,
  cursor/keyboard/scroll/text tracking, permissions and status APIs are
  implemented in JavaScript with the same binding contract as upstream.
- Screen recording uses `OH_AVScreenCapture` file recording when the OpenHarmony
  media service is available. Native recording muxes audio into the main MP4
  output and does not create separate camera or audio companion files; those
  option combinations return an explicit failure. In headless environments
  without the media service, setting `OHOS_RECORDER_HEADLESS_CAPTURE=1` enables
  explicit synthetic QuickTime fixture recording for consumer and CI tests.

## On-device verification

Container tests load the installed package, confirm the OpenHarmony loader is
selected without loading the macOS addon, validate the media bridge ELF and
exports, exercise display/window/device queries, PNG thumbnails, window and
screen selection, cursor/keyboard/scroll/text capture files, recording
lifecycle and pause/resume events using the explicit headless fixture mode,
and verify install-time script behavior. Real screen capture, privacy prompts,
OHAudio routing and microphone/system-audio behavior require verification on an
OpenHarmony device with the media services available.
