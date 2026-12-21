# paymoapp-electron-shutdown-handler OpenHarmony port

Upstream `@paymoapp/electron-shutdown-handler` is a Windows-only Electron
shutdown helper that hooks the window procedure for `WM_QUERYENDSESSION` and
uses `ShutdownBlockReasonCreate` to delay system shutdown. This port keeps the
Windows loader branch and prebuilds unchanged, and adds a source-built
OpenHarmony arm64 N-API addon selected on `openharmony`.

## OpenHarmony backend

The OpenHarmony addon keeps the upstream JavaScript API and native helper
exports. When a shutdown listener is installed, it subscribes to the
OpenHarmony CommonEvent `usual.event.SHUTDOWN` through `libohcommonevent.so`
using `OH_CommonEvent_CreateSubscribeInfo`, `OH_CommonEvent_CreateSubscriber`,
`OH_CommonEvent_Subscribe`, and `OH_CommonEvent_AbortCommonEvent` /
`OH_CommonEvent_FinishCommonEvent` for ordered events when shutdown is blocked.
The library is loaded dynamically so the addon still loads in environments
where the common event service library is not present.

As a POSIX fallback for service-manager shutdown notifications, the addon also
watches `SIGTERM`, `SIGINT`, and `SIGHUP` with libuv while the hook is
installed. A signal invokes the JavaScript shutdown listener; when shutdown is
not blocked, the signal is re-raised with the default disposition after the
listener runs. Calling `blockShutdown(reason)` suppresses signal termination,
and `releaseShutdown()` clears the block. Set `OHOS_COMMONEVENT_LIBRARY` to
override the `libohcommonevent.so` path.

## On-device verification

Container tests load the installed package, verify the packaged OpenHarmony
addon is selected, validate argument errors and AArch64 ELF contents, and
exercise shutdown event delivery, blocking, release, and unblocked signal
termination in child processes. Subscribing to the real device CommonEvent
service and observing an actual system shutdown still require on-device
verification in the target OpenHarmony environment.
