# libassimp OpenHarmony notes

Upstream publishes Node-API binaries only for macOS arm64, Linux x64, and
Windows x64, while the npm tarball also ships a complete portable WebAssembly
backend. On OpenHarmony arm64 this port routes `backend: 'auto'` directly to the
bundled WebAssembly backend so the Node entry does not probe for a missing
native package or emit a fallback warning. Desktop platforms retain upstream
native selection, and explicit `backend: 'native'` requests still fail with
`BACKEND_UNAVAILABLE` when no matching native addon is installed.

The bundled WebAssembly artifact runs in the Node.js runtime and is used for
all conversions in the installed-package tests when no native addon is
available. Verify on-device sandbox and signature requirements before release.
