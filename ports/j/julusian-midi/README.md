# OpenHarmony notes

The native addon is built against the OpenHarmony OHMIDI native API and
replaces the Linux ALSA backend with a UMP-translating OHMIDI backend. The
addon resolves `libohmidi.so` at runtime so it still loads, with zero ports, on
systems that do not provide the API 24 MIDI service.

OHMIDI does not provide virtual MIDI ports, so `openVirtualPort()` reports a
warning and does not create a port. The upstream desktop prebuilds are kept
unchanged for other platforms.

Build-time verification exercises the backend against a mock OHMIDI library;
physical USB/BLE MIDI device behavior still requires on-device verification.
