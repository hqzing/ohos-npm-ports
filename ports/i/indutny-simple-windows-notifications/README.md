# indutny-simple-windows-notifications OpenHarmony port

Upstream ships a WinRT toast notification addon for Windows. This port keeps
the Windows prebuilds and loader branch unchanged, and adds a source-built
OpenHarmony arm64 N-API binding that is selected on `openharmony`.

## Notification bridge

OpenHarmony Notification Kit publishing is available to ArkTS application
components, not to a standalone Node.js process. The OpenHarmony binding
therefore forwards each synchronous public API call to a notification host in
the application's ArkTS runtime over a local stream socket:

- `OHOS_NOTIFICATION_BRIDGE=127.0.0.1:<port>` (default `127.0.0.1:31777`)
  connects to an IPv4 loopback TCP server.
- `OHOS_NOTIFICATION_BRIDGE=/path/to/socket` or
  `OHOS_NOTIFICATION_BRIDGE=unix:///path/to/socket` connects to a UNIX domain
  socket.

Non-loopback TCP hosts and unsupported endpoint syntax are rejected. A missing
or failing host produces an `ERR_OHOS_NOTIFICATION_BRIDGE` error and never a
silent success.

Each request is one newline-terminated UTF-8 JSON object. The host replies with
one newline-terminated JSON object containing `"ok": true`, or
`"ok": false` with an `"error"` string:

```json
{"version":1,"operation":"show","appId":"org.indutny.test","toastXml":"<toast/>","tag":"tag","group":"group","expiresOnReboot":false}
{"ok":true}
```

Supported `operation` values are `show` (`appId`, `toastXml`, `tag`, `group`,
`expiresOnReboot`), `remove` (`appId`, `tag`, `group`), `clearAll` (`appId`),
and `sendDummyKeystroke`. The ArkTS host translates `show` to
`notificationManager.publish`, `remove` to `notificationManager.cancel` (or
the matching tag/group mapping), `clearAll` to
`notificationManager.cancelAll`, and may handle `sendDummyKeystroke` by
foregrounding the application. The host is responsible for checking
notification permission and mapping WinRT toast XML to a HarmonyOS
notification request.

## On-device verification

Container tests load the installed package, verify the signed AArch64 addon,
and exercise the complete bridge protocol against a local test host. They do
not prove that an ArkTS host is present or that a notification appears in the
HarmonyOS notification center. On a device, start the host, set
`OHOS_NOTIFICATION_BRIDGE` if it does not use the default loopback port, and
verify `show`, `remove`, and `clearAll` against the live Notification Kit.
