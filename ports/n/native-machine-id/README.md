# native-machine-id for OpenHarmony

This port builds `native-machine-id` from source for OpenHarmony AArch64 and
ships the N-API addon at `build/Release/native_machine_id.node`, the path used
by the upstream `dist/index.js` loader.

On OpenHarmony, `getMachineIdSync()` and `getMachineId()` resolve the ID in this
order:

1. `/var/lib/dbus/machine-id` and `/etc/machine-id`.
2. `/sys/class/dmi/id/product_uuid`, `/proc/device-tree/serial-number`, and
   `/sys/firmware/devicetree/base/serial-number`.
3. A persistent 32-character hexadecimal ID stored in the directory named by
   `OHOS_MACHINE_ID_DIR` (when it is an absolute writable directory, this
   explicit location takes priority), otherwise in
   `/data/storage/el2/base/files` or `$HOME`.

The persistent fallback is stored in `.native-machine-id` with mode 0600. It is
scoped to the application or user directory, not to the physical device, and
resets when that directory is cleared. Values that are absent or malformed
return `undefined`, matching the upstream API contract.

The conditional install script skips compilation on OpenHarmony because the
signed addon is bundled, while desktop installs continue to run `node-gyp
rebuild` from the published `binding.cc` and `binding.gyp`.
