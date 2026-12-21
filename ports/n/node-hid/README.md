# node-hid on OpenHarmony

This port ships an AArch64 OpenHarmony N-API addon built from upstream sources
at `prebuilds/HID_hidraw-openharmony-arm64/node-napi-v4.node`. The upstream
`nodehid.js` loader is extended so `process.platform === 'openharmony'` selects
this `HID_hidraw` prebuild and rejects the desktop-only `libusb` driver type on
OpenHarmony. Desktop prebuilds from the upstream npm tarball are kept unchanged,
and install-time compilation/download scripts are removed.

The addon uses an OpenHarmony hidapi backend that does not link `libudev`,
which OpenHarmony does not provide. It provides two paths behind the normal
hidapi API:

- Host-side OpenHarmony HID/USB DDK access through `libhid.z.so` and
  `libusb_ndk.z.so`, loaded with `dlopen` so the module still loads when the
  DDK libraries or the `ohos.permission.ACCESS_DDK_HID` /
  `ohos.permission.ACCESS_DDK_USB` permissions are unavailable. Devices found
  through the DDK use `ohosddk:<deviceId>:<interfaceNumber>` paths.
- A direct sysfs/hidraw fallback that scans `/sys/class/hidraw`, reads
  `uevent` and `report_descriptor`, and opens `/dev/hidrawN`.

The HID DDK `GetReport` call reports success without a received byte count, so
feature and input report reads return the requested buffer length. On a device,
verify `HID.devices()` lists attached USB HID devices, opening a device by path
or VID/PID works, `getReportDescriptor()`/`getCollections()` return the device
descriptor, input reports arrive through `HID` and `HIDAsync`, and
feature/output reports can be sent. `setDriverType('libusb')` is intentionally
unsupported on OpenHarmony.
