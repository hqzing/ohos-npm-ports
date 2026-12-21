# winusb-driver-generator OpenHarmony port

Upstream `winusb-driver-generator` is a Windows-only native N-API addon that
uses libwdi to generate and install a WinUSB INF driver. This port keeps the
upstream JavaScript API (`listDriverlessDevices`, `hasDriver`, and `associate`)
and adds a source-built OpenHarmony arm64 N-API addon selected when
`process.platform === 'openharmony'`.

## OpenHarmony device enumeration

OpenHarmony does not expose the Windows Driver Store or WinUSB. The
OpenHarmony addon therefore enumerates USB devices from sysfs, which is used by
the OpenHarmony kernel USB stack. By default it scans `/sys/bus/usb/devices`;
`$OHOS_USB_DEVICES_DIR` can provide a colon-separated list of alternative
sysfs-like directories and an empty value disables scanning.

Each device directory with readable hex `idVendor` and `idProduct` files is
considered unless it is a root hub, has `bDeviceClass` 0x09 (USB hub), has a
kernel driver bound to the device or any of its interfaces, or matches an
installed association record. Returned entries keep the upstream shape:

- `vid` and `pid`: numeric USB vendor and product IDs.
- `hid`: hardware ID in the form `USB\VID_XXXX&PID_YYYY`.
- `did`: hardware ID plus the device serial number when readable, otherwise
  the sysfs device name.

## OpenHarmony driver associations

WinUSB is a Windows kernel driver and cannot be installed on OpenHarmony. As
the platform-appropriate equivalent, `associate(vendorId, productId,
description)` publishes a persistent OpenHarmony USB driver association record
instead of loading a Windows INF. Records are stored as JSON files named
`<vid-hex>_<pid-hex>.json`, for example `0a5c_2764.json`.

Association directories are searched in this order:

- `$OHOS_USB_DRIVER_DIR`: colon-separated list of directories; when set it
  replaces the default list, and an empty value disables records.
- `$XDG_DATA_HOME/ohos/usb-drivers`
- `$HOME/.local/share/ohos/usb-drivers`
- `/system/etc/ohos/usb-drivers`
- `/etc/ohos/usb-drivers`

`associate()` writes to the first configured directory, creating it
recursively, and atomically replaces an existing record for the same VID/PID.
Devices whose VID/PID has an association record are treated as having a driver,
so they are omitted from `listDriverlessDevices()` and `hasDriver()` reflects
the association. Argument validation and `hasDriver()` preserve upstream
behavior. Applications that need to communicate with the device on
OpenHarmony should use the OpenHarmony USB DDK APIs after associating it.

## On-device verification

Container tests load the installed package, verify the signed AArch64 addon is
selected by the loader, and exercise sysfs enumeration, hub/root-hub filtering,
bound-driver detection, association persistence, search order, JSON escaping,
argument validation, default XDG/HOME locations, and cross-process behavior
using temporary fixtures. Verifying real USB hardware and the OpenHarmony USB
DDK permission model still requires the target OpenHarmony device.
