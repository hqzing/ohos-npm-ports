# webbluetooth OpenHarmony port

- The OpenHarmony arm64 N-API binding is built from the matching upstream Rust source tag and published as the `@webbluetooth/webbluetooth-openharmony-arm64` optional dependency alias.
- Bluetooth power and adapter enumeration use `OH_Bluetooth_GetBluetoothSwitchState` from `libbluetooth_ndk.so` when the OpenHarmony NDK library is available, while headless environments keep the upstream btleplug fallback.
- GATT scanning and device connections still rely on the upstream btleplug Linux backend and therefore need a reachable D-Bus/BlueZ service; validate real radio behavior on an OpenHarmony device with the Bluetooth stack enabled.
