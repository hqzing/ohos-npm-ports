# appium-ios-tuntap

This port compiles the native N-API TUN/TAP and OpenSSL tunnel-forwarder addon from the published upstream sources for OpenHarmony AArch64 and ships it in the `node-gyp-build` prebuild layout (`prebuilds/openharmony-arm64/appium-ios-tuntap.node`) alongside the verified desktop prebuilds.

OpenHarmony adaptations include selecting the Linux backend during `node-gyp` builds, defining `__MUSL__` for OpenHarmony's musl headers so the Linux netlink headers compile, mapping the `openharmony` platform id to the Linux `iproute2` configuration backend, and resolving the package root under the scoped `@ohos-npm-ports/` publish name used by npm overrides.

Creating a TUN interface and configuring addresses or routes still requires the relevant `/dev/net/tun` device node, root privileges, and the `ip` command at runtime; those privileged operations and actual device tunneling require verification on a HarmonyOS/OpenHarmony device.
