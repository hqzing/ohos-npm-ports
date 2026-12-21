use std::ffi::{c_char, c_int, c_void, CString};
use std::ptr;
use std::sync::OnceLock;

use crate::status::{Authorization, NotificationStatus, Reason};

const RTLD_NOW: c_int = 2;

type IsNotificationEnabled = unsafe extern "C" fn() -> bool;

struct NotificationNdk {
    _handle: *mut c_void,
    is_notification_enabled: IsNotificationEnabled,
}

// The dlopen handle stays open for the lifetime of the process and the resolved
// symbol is immutable, so sharing the loaded NDK is safe.
unsafe impl Send for NotificationNdk {}
unsafe impl Sync for NotificationNdk {}

unsafe extern "C" {
    fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

static NDK: OnceLock<Option<NotificationNdk>> = OnceLock::new();

fn load_ndk() -> Option<NotificationNdk> {
    let mut handle = ptr::null_mut();
    for name in ["libohnotification.so", "libohnotification.z.so"] {
        let Ok(c_name) = CString::new(name) else {
            continue;
        };
        handle = unsafe { dlopen(c_name.as_ptr(), RTLD_NOW) };
        if !handle.is_null() {
            break;
        }
    }
    if handle.is_null() {
        return None;
    }
    let symbol_name = CString::new("OH_Notification_IsNotificationEnabled").ok()?;
    let symbol = unsafe { dlsym(handle, symbol_name.as_ptr()) };
    if symbol.is_null() {
        return None;
    }
    // SAFETY: The symbol is the documented NotificationKit C API with this signature.
    let is_notification_enabled: IsNotificationEnabled = unsafe { std::mem::transmute(symbol) };
    Some(NotificationNdk {
        _handle: handle,
        is_notification_enabled,
    })
}

fn ndk() -> Option<&'static NotificationNdk> {
    NDK.get_or_init(load_ndk).as_ref()
}

fn status_from_enabled(enabled: bool) -> NotificationStatus {
    NotificationStatus {
        authorization: if enabled {
            Authorization::Granted
        } else {
            Authorization::Denied
        },
        do_not_disturb: false,
        platform: "openharmony".to_string(),
        reason: None,
    }
}

/// Queries the OpenHarmony NotificationKit NDK for this application's
/// notification authorization. The public NDK does not expose Do Not Disturb
/// state, so `do_not_disturb` stays false (matching the best-effort contract of
/// the other platforms). When the system NDK library is unavailable the branch
/// reports `unsupportedPlatform` instead of failing package load.
pub fn query() -> NotificationStatus {
    match ndk() {
        Some(ndk) => {
            // SAFETY: The resolved symbol matches the header's bool(void) API.
            let enabled = unsafe { (ndk.is_notification_enabled)() };
            status_from_enabled(enabled)
        }
        None => NotificationStatus::unsupported("openharmony", Reason::UnsupportedPlatform),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_enabled_state_to_authorization() {
        let granted = status_from_enabled(true);
        assert_eq!(granted.authorization, Authorization::Granted);
        assert_eq!(granted.platform, "openharmony");
        assert_eq!(granted.reason, None);
        assert!(!granted.do_not_disturb);

        let denied = status_from_enabled(false);
        assert_eq!(denied.authorization, Authorization::Denied);
        assert_eq!(denied.platform, "openharmony");
        assert_eq!(denied.reason, None);
        assert!(!denied.do_not_disturb);
    }
}
