# audio-speaker

OpenHarmony port of `@audio/speaker`.

- The published npm tarball contains JS only, so native sources are restored from a pinned upstream commit before applying the OpenHarmony patch.
- The package ships `prebuilds/openharmony-arm64/audio-speaker.node`, an N-API addon that loads `libohaudio.so` dynamically at runtime.
- Playback uses OHAudio when the library and audio service are available; headless environments fall back to a paced null sink so the miniaudio backend still loads and drains its ring buffer.
- Device enumeration uses the OHAudio routing manager; explicit missing devices raise `ENODEVICE`, and built-in speaker/earpiece devices use `OH_AudioRenderer_SetDefaultOutputDevice` because OHAudio exposes no arbitrary per-stream output selector.
- Functional tests cover the installed addon, ring-buffer pacing, capture, supported bit depths, device selection errors, async iteration, writable stream, and the null backend. Actual audible output and routing require verification on an OpenHarmony device.
