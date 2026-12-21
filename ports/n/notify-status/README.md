# notify-status on OpenHarmony

The main package keeps the upstream JavaScript API and adds an OpenHarmony
arm64 N-API addon built from the matching `notify-status` source tag. The
upstream generated loader already probes
`./notify-status.openharmony-arm64.node`, so only the JS entry condition needs
to route OpenHarmony through `binding.cjs`.

## Backend

- Authorization is queried with the public NotificationKit NDK function
  `OH_Notification_IsNotificationEnabled()` loaded from `libohnotification.so`.
  A `true` result maps to `granted` and `false` maps to `denied`.
- The public NDK does not expose system Do Not Disturb state, so
  `doNotDisturb` is reported as `false` following the upstream best-effort
  contract.
- If `libohnotification.so` is unavailable on the host, the addon remains
  loadable and reports `authorization: 'unsupported'` with
  `reason: 'unsupportedPlatform'`.
- Desktop optional prebuilt packages for macOS and Windows remain declared and
  unchanged.

## Verification

On-device verification should check that `getNotificationStatus()` reflects the
system notification switch for the calling application while the addon loads
from the installed package.
