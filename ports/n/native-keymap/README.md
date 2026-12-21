# native-keymap on OpenHarmony

This port replaces upstream's desktop keyboard backends with an OpenHarmony
backend built for AArch64. It uses the multimodal input device NDK
(`libohinput.so`) at runtime to monitor keyboard attach and detach events for
`onDidChangeKeyboardLayout`, and it provides a deterministic US QWERTY mapping
for `getKeyMap()`, `getCurrentKeyboardLayout()`, and `getKeyboardLayouts()`
because the OpenHarmony Input Kit exposes physical key codes and keyboard
types but not the character table of the active keyboard layout.

OpenHarmony has no X11 or Wayland server, so the optional backend argument is
ignored and `getKeyboardBackends()` returns `undefined`. If `libohinput.so` is
unavailable or older than API 13, the addon still loads and serves the built-in
mapping while hotplug notifications are disabled.

On-device checks should confirm that the addon loads from
`build/Release/keymapping.node`, key pairs match the device's US layout, and
attaching or detaching a physical keyboard invokes an
`onDidChangeKeyboardLayout` callback.
