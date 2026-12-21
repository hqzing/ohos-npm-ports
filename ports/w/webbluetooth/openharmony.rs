use std::ffi::{c_char, c_int, c_void, CString};
use std::ptr;
use std::sync::OnceLock;

const RTLD_NOW: c_int = 2;
const BLUETOOTH_STATE_ON: c_int = 2;
const BLUETOOTH_STATE_BLE_ON: c_int = 5;

type GetBluetoothSwitchState = unsafe extern "C" fn(*mut c_int) -> c_int;

struct BluetoothNdk {
    _handle: *mut c_void,
    get_switch_state: GetBluetoothSwitchState,
}

// The handle is kept open for the lifetime of the process and the function
// pointer is immutable, so sharing the loaded library is safe.
unsafe impl Send for BluetoothNdk {}
unsafe impl Sync for BluetoothNdk {}

extern "C" {
    fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

static NDK: OnceLock<Option<BluetoothNdk>> = OnceLock::new();

unsafe fn load_ndk() -> Option<BluetoothNdk> {
    let mut handle = ptr::null_mut();
    for name in ["libbluetooth_ndk.so", "libbluetooth_ndk.z.so"] {
        let Ok(c_name) = CString::new(name) else {
            continue;
        };
        handle = dlopen(c_name.as_ptr(), RTLD_NOW);
        if !handle.is_null() {
            break;
        }
    }
    if handle.is_null() {
        return None;
    }
    let symbol_name = CString::new("OH_Bluetooth_GetBluetoothSwitchState").ok()?;
    let symbol = dlsym(handle, symbol_name.as_ptr());
    if symbol.is_null() {
        return None;
    }
    let get_switch_state: GetBluetoothSwitchState = std::mem::transmute(symbol);
    Some(BluetoothNdk {
        _handle: handle,
        get_switch_state,
    })
}

fn ndk() -> Option<&'static BluetoothNdk> {
    NDK.get_or_init(|| unsafe { load_ndk() }).as_ref()
}

fn switch_state() -> Option<c_int> {
    let ndk = ndk()?;
    let mut state: c_int = -1;
    let result = unsafe { (ndk.get_switch_state)(&mut state) };
    if result == 0 {
        Some(state)
    } else {
        None
    }
}

fn is_enabled(state: c_int) -> bool {
    matches!(state, BLUETOOTH_STATE_ON | BLUETOOTH_STATE_BLE_ON)
}

/// Returns the current OpenHarmony Bluetooth enabled state when the public
/// Bluetooth NDK is present on the device. The addon remains loadable on
/// headless containers where the NDK library is not installed.
pub fn availability() -> Option<bool> {
    switch_state().map(is_enabled)
}

/// Describes the single logical Bluetooth adapter exposed by OpenHarmony.
/// The public NDK only exposes switch state, not the controller address, so a
/// stable placeholder address is returned, matching the opaque address format
/// used by the upstream adapter listing on other platforms.
pub fn adapter_info() -> Option<(String, bool)> {
    let state = switch_state()?;
    Some(("00:00:00:00:00:00".to_string(), is_enabled(state)))
}
