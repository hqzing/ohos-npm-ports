# windows-foreground-love OpenHarmony port

Upstream exposes `allowSetForegroundWindow(pid?)` as a Windows
`AllowSetForegroundWindow` wrapper and returns `false` on other platforms.
This port preserves the Windows loader branch and adds a source-built
OpenHarmony arm64 N-API addon selected when `process.platform === 'openharmony'`.

## Foreground bridge

OpenHarmony window focus is managed by the ArkTS UI host rather than a
standalone Node.js process. The OpenHarmony foreground love bridge therefore
sends each synchronous call from the addon to a host in the application runtime
over a local stream socket:

- `OHOS_FOREGROUND_LOVE_BRIDGE=127.0.0.1:<port>` (default `127.0.0.1:31778`)
  connects to an IPv4 loopback TCP server.
- `OHOS_FOREGROUND_LOVE_BRIDGE=/path/to/socket` or
  `OHOS_FOREGROUND_LOVE_BRIDGE=unix:///path/to/socket` connects to a UNIX domain
  socket.

Non-loopback TCP hosts and unsupported endpoint syntax are rejected. A missing
or failing host produces an `ERR_OHOS_FOREGROUND_LOVE_BRIDGE` error from the
native addon; the upstream JavaScript wrapper catches it, logs it, and returns
`false`. `pid` is always encoded as an integer, with `0` (or an omitted or
`undefined` argument) meaning all processes.

Each request is one newline-terminated UTF-8 JSON object, and the host replies
with one newline-terminated JSON object:

```json
{"version":1,"operation":"allowSetForegroundWindow","pid":1234}
{"ok":true,"allowed":true}
```

A host can return `{"ok":true,"allowed":false}` when the activation request is
declined, or `{"ok":false,"error":"reason"}` on a host-side failure. The ArkTS
host is responsible for translating the request into the appropriate
OpenHarmony window foreground or focus operation for the target process, and
for checking any required system permissions such as `ohos.permission.CONTROL_DEVICE`
on PC devices.

## On-device verification

Container tests install the packed package, verify the AArch64 addon and loader
selection, and exercise the complete bridge protocol including allowed and
declined requests, rejection errors, invalid responses, endpoint validation,
argument validation, ESM interop, and a separate Node process. They do not prove
that an ArkTS host is present or that another application window receives
foreground focus; on a device, start the host, set
`OHOS_FOREGROUND_LOVE_BRIDGE` if it does not use the default loopback port, and
verify foreground activation for a real target process.
