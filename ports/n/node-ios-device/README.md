# node-ios-device on OpenHarmony

Upstream builds an N-API addon only on macOS because it links Apple's private `MobileDevice.framework` and CoreFoundation. On OpenHarmony this port keeps the upstream public API, classes, types, and CLI, removes the macOS-only build inputs, and replaces the native binding with a built-in JavaScript usbmuxd protocol backend.

## OpenHarmony backend

- `list()` queries a local usbmuxd daemon with the plist protocol and merges duplicate USB/Network entries for the same UDID.
- `watch()` polls usbmuxd and emits `change` events when devices connect, disconnect, or change interfaces.
- `forward()` opens a port relay through usbmuxd for USB-connected devices and emits `data` and `end` events like upstream.
- `install()` validates the arguments and app bundle through the upstream API entry point, then reports `ERR_IOS_DEVICE_INSTALL_UNSUPPORTED` because installing an iOS app needs Apple MobileDevice.framework plus the paired lockdown/installation_proxy/TLS services that are not available on OpenHarmony.

The backend locates usbmuxd through `NODE_IOS_DEVICE_USBMUXD` or the standard libusbmuxd variable `USBMUXD_SOCKET_ADDRESS` (`UNIX:/path` or `host:port`). Without configuration it tries `/var/run/usbmuxd`, `/run/usbmuxd`, and `127.0.0.1:27015`. `NODE_IOS_DEVICE_POLL_INTERVAL_MS` configures the watch polling interval (default 1000 ms).

Device detail fields beyond `udid` and `interfaces` are populated from usbmuxd `Properties` when the daemon provides them and otherwise remain empty strings.

## Verification

Run `npm-ports test ports/n/node-ios-device --no-build` to execute the installed-package functional tests against a mock usbmuxd daemon that speaks the real plist wire protocol, covering listing, interface merging, watching, port forwarding, CLI behavior, and the explicit unsupported install error. Real iOS hardware behavior still requires on-device verification with a usbmuxd-enabled OpenHarmony host.
