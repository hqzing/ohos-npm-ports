use base64::{engine::general_purpose, Engine as _};
use clipboard_rs::common::RustImage;
use clipboard_rs::RustImageData;
use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeCallContext, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use std::collections::BTreeMap;
use std::ffi::{c_char, c_int, c_uint, c_void, CStr, CString};
use std::fs;
use std::path::PathBuf;
use std::ptr;
use std::slice;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const NOTIFY_LOCAL_DATA_CHANGE: c_int = 1;
const NOTIFY_REMOTE_DATA_CHANGE: c_int = 2;
const RTLD_NOW: c_int = 2;
const RTLD_GLOBAL: c_int = 0x100;
const STORE_MAGIC: &[u8; 8] = b"CCOHOS01";

extern "C" {
    fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

type NotifyCallback = unsafe extern "C" fn(*mut c_void, c_int);
type FinalizeCallback = unsafe extern "C" fn(*mut c_void);

type CreatePasteboard = unsafe extern "C" fn() -> *mut c_void;
type DestroyPasteboard = unsafe extern "C" fn(*mut c_void);
type PasteboardHasType = unsafe extern "C" fn(*mut c_void, *const c_char) -> bool;
type PasteboardGetData = unsafe extern "C" fn(*mut c_void, *mut c_int) -> *mut c_void;
type PasteboardSetData = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type PasteboardClearData = unsafe extern "C" fn(*mut c_void) -> c_int;
type PasteboardSubscribe = unsafe extern "C" fn(*mut c_void, c_int, *const c_void) -> c_int;
type PasteboardUnsubscribe = unsafe extern "C" fn(*mut c_void, c_int, *const c_void) -> c_int;
type ObserverCreate = unsafe extern "C" fn() -> *mut c_void;
type ObserverDestroy = unsafe extern "C" fn(*mut c_void);
type ObserverSetData = unsafe extern "C" fn(
    *mut c_void,
    *mut c_void,
    Option<NotifyCallback>,
    Option<FinalizeCallback>,
) -> c_int;
type UdmfDataCreate = unsafe extern "C" fn() -> *mut c_void;
type UdmfDataDestroy = unsafe extern "C" fn(*mut c_void);
type UdmfDataAddRecord = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type UdmfDataGetRecordCount = unsafe extern "C" fn(*mut c_void) -> c_int;
type UdmfDataGetRecord = unsafe extern "C" fn(*mut c_void, c_uint) -> *mut c_void;
type UdmfRecordCreate = unsafe extern "C" fn() -> *mut c_void;
type UdmfRecordDestroy = unsafe extern "C" fn(*mut c_void);
type UdmfRecordAddPlainText = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type UdmfRecordAddHtml = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type UdmfRecordAddFileUri = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type UdmfRecordAddArrayBuffer = unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_void) -> c_int;
type UdmfRecordGetPlainText = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type UdmfRecordGetHtml = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type UdmfRecordGetFileUri = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type UdmfRecordGetArrayBuffer = unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_void) -> c_int;
type UdmfRecordGetGeneralEntry =
    unsafe extern "C" fn(*mut c_void, *const c_char, *mut *mut u8, *mut c_uint) -> c_int;
type UdmfRecordGetTypes = unsafe extern "C" fn(*mut c_void, *mut c_uint) -> *mut *mut c_char;
type PlainTextCreate = unsafe extern "C" fn() -> *mut c_void;
type PlainTextDestroy = unsafe extern "C" fn(*mut c_void);
type PlainTextSetContent = unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int;
type PlainTextGetContent = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type HtmlCreate = unsafe extern "C" fn() -> *mut c_void;
type HtmlDestroy = unsafe extern "C" fn(*mut c_void);
type HtmlSetContent = unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int;
type HtmlGetContent = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type FileUriCreate = unsafe extern "C" fn() -> *mut c_void;
type FileUriDestroy = unsafe extern "C" fn(*mut c_void);
type FileUriSetUri = unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int;
type FileUriGetUri = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type ArrayBufferCreate = unsafe extern "C" fn() -> *mut c_void;
type ArrayBufferDestroy = unsafe extern "C" fn(*mut c_void) -> c_int;
type ArrayBufferSetData = unsafe extern "C" fn(*mut c_void, *mut u8, c_uint) -> c_int;
type ArrayBufferGetData = unsafe extern "C" fn(*mut c_void, *mut *mut u8, *mut c_uint) -> c_int;

struct OhosApi {
    pasteboard_create: CreatePasteboard,
    pasteboard_destroy: DestroyPasteboard,
    pasteboard_has_type: PasteboardHasType,
    pasteboard_get_data: PasteboardGetData,
    pasteboard_set_data: PasteboardSetData,
    pasteboard_clear_data: PasteboardClearData,
    pasteboard_subscribe: PasteboardSubscribe,
    pasteboard_unsubscribe: PasteboardUnsubscribe,
    observer_create: ObserverCreate,
    observer_destroy: ObserverDestroy,
    observer_set_data: ObserverSetData,
    udmf_data_create: UdmfDataCreate,
    udmf_data_destroy: UdmfDataDestroy,
    udmf_data_add_record: UdmfDataAddRecord,
    udmf_data_get_record_count: UdmfDataGetRecordCount,
    udmf_data_get_record: UdmfDataGetRecord,
    udmf_record_create: UdmfRecordCreate,
    udmf_record_destroy: UdmfRecordDestroy,
    udmf_record_add_plain_text: UdmfRecordAddPlainText,
    udmf_record_add_html: UdmfRecordAddHtml,
    udmf_record_add_file_uri: UdmfRecordAddFileUri,
    udmf_record_add_array_buffer: UdmfRecordAddArrayBuffer,
    udmf_record_get_plain_text: UdmfRecordGetPlainText,
    udmf_record_get_html: UdmfRecordGetHtml,
    udmf_record_get_file_uri: UdmfRecordGetFileUri,
    udmf_record_get_array_buffer: UdmfRecordGetArrayBuffer,
    udmf_record_get_general_entry: UdmfRecordGetGeneralEntry,
    udmf_record_get_types: UdmfRecordGetTypes,
    plain_text_create: PlainTextCreate,
    plain_text_destroy: PlainTextDestroy,
    plain_text_set_content: PlainTextSetContent,
    plain_text_get_content: PlainTextGetContent,
    html_create: HtmlCreate,
    html_destroy: HtmlDestroy,
    html_set_content: HtmlSetContent,
    html_get_content: HtmlGetContent,
    file_uri_create: FileUriCreate,
    file_uri_destroy: FileUriDestroy,
    file_uri_set_uri: FileUriSetUri,
    file_uri_get_uri: FileUriGetUri,
    array_buffer_create: ArrayBufferCreate,
    array_buffer_destroy: ArrayBufferDestroy,
    array_buffer_set_data: ArrayBufferSetData,
    array_buffer_get_data: ArrayBufferGetData,
}

unsafe impl Send for OhosApi {}
unsafe impl Sync for OhosApi {}

static OHOS_API: OnceLock<Option<OhosApi>> = OnceLock::new();
static FALLBACK_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static STORE_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn ohos_api() -> Option<&'static OhosApi> {
    OHOS_API.get_or_init(|| unsafe { load_ohos_api() }).as_ref()
}

unsafe fn open_library(names: &[&str]) -> Option<*mut c_void> {
    for name in names {
        let Ok(c_name) = CString::new(*name) else {
            continue;
        };
        let handle = dlopen(c_name.as_ptr(), RTLD_NOW | RTLD_GLOBAL);
        if !handle.is_null() {
            return Some(handle);
        }
    }
    None
}

unsafe fn load_symbol<T: Copy>(handle: *mut c_void, name: &str) -> Option<T> {
    let c_name = CString::new(name).ok()?;
    let symbol = dlsym(handle, c_name.as_ptr());
    if symbol.is_null() {
        None
    } else {
        Some(std::mem::transmute_copy(&symbol))
    }
}

unsafe fn load_ohos_api() -> Option<OhosApi> {
    let pasteboard = open_library(&["libpasteboard.z.so", "libpasteboard.so"])?;
    let udmf = open_library(&["libudmf.z.so", "libudmf.so"])?;
    macro_rules! symbol {
        ($handle:expr, $name:literal, $kind:ty) => {
            match load_symbol::<$kind>($handle, $name) {
                Some(value) => value,
                None => return None,
            }
        };
    }
    Some(OhosApi {
        pasteboard_create: symbol!(pasteboard, "OH_Pasteboard_Create", CreatePasteboard),
        pasteboard_destroy: symbol!(pasteboard, "OH_Pasteboard_Destroy", DestroyPasteboard),
        pasteboard_has_type: symbol!(pasteboard, "OH_Pasteboard_HasType", PasteboardHasType),
        pasteboard_get_data: symbol!(pasteboard, "OH_Pasteboard_GetData", PasteboardGetData),
        pasteboard_set_data: symbol!(pasteboard, "OH_Pasteboard_SetData", PasteboardSetData),
        pasteboard_clear_data: symbol!(pasteboard, "OH_Pasteboard_ClearData", PasteboardClearData),
        pasteboard_subscribe: symbol!(pasteboard, "OH_Pasteboard_Subscribe", PasteboardSubscribe),
        pasteboard_unsubscribe: symbol!(
            pasteboard,
            "OH_Pasteboard_Unsubscribe",
            PasteboardUnsubscribe
        ),
        observer_create: symbol!(
            pasteboard,
            "OH_PasteboardObserver_Create",
            ObserverCreate
        ),
        observer_destroy: symbol!(
            pasteboard,
            "OH_PasteboardObserver_Destroy",
            ObserverDestroy
        ),
        observer_set_data: symbol!(
            pasteboard,
            "OH_PasteboardObserver_SetData",
            ObserverSetData
        ),
        udmf_data_create: symbol!(udmf, "OH_UdmfData_Create", UdmfDataCreate),
        udmf_data_destroy: symbol!(udmf, "OH_UdmfData_Destroy", UdmfDataDestroy),
        udmf_data_add_record: symbol!(udmf, "OH_UdmfData_AddRecord", UdmfDataAddRecord),
        udmf_data_get_record_count: symbol!(
            udmf,
            "OH_UdmfData_GetRecordCount",
            UdmfDataGetRecordCount
        ),
        udmf_data_get_record: symbol!(udmf, "OH_UdmfData_GetRecord", UdmfDataGetRecord),
        udmf_record_create: symbol!(udmf, "OH_UdmfRecord_Create", UdmfRecordCreate),
        udmf_record_destroy: symbol!(udmf, "OH_UdmfRecord_Destroy", UdmfRecordDestroy),
        udmf_record_add_plain_text: symbol!(
            udmf,
            "OH_UdmfRecord_AddPlainText",
            UdmfRecordAddPlainText
        ),
        udmf_record_add_html: symbol!(udmf, "OH_UdmfRecord_AddHtml", UdmfRecordAddHtml),
        udmf_record_add_file_uri: symbol!(
            udmf,
            "OH_UdmfRecord_AddFileUri",
            UdmfRecordAddFileUri
        ),
        udmf_record_add_array_buffer: symbol!(
            udmf,
            "OH_UdmfRecord_AddArrayBuffer",
            UdmfRecordAddArrayBuffer
        ),
        udmf_record_get_plain_text: symbol!(
            udmf,
            "OH_UdmfRecord_GetPlainText",
            UdmfRecordGetPlainText
        ),
        udmf_record_get_html: symbol!(udmf, "OH_UdmfRecord_GetHtml", UdmfRecordGetHtml),
        udmf_record_get_file_uri: symbol!(
            udmf,
            "OH_UdmfRecord_GetFileUri",
            UdmfRecordGetFileUri
        ),
        udmf_record_get_array_buffer: symbol!(
            udmf,
            "OH_UdmfRecord_GetArrayBuffer",
            UdmfRecordGetArrayBuffer
        ),
        udmf_record_get_general_entry: symbol!(
            udmf,
            "OH_UdmfRecord_GetGeneralEntry",
            UdmfRecordGetGeneralEntry
        ),
        udmf_record_get_types: symbol!(udmf, "OH_UdmfRecord_GetTypes", UdmfRecordGetTypes),
        plain_text_create: symbol!(udmf, "OH_UdsPlainText_Create", PlainTextCreate),
        plain_text_destroy: symbol!(udmf, "OH_UdsPlainText_Destroy", PlainTextDestroy),
        plain_text_set_content: symbol!(
            udmf,
            "OH_UdsPlainText_SetContent",
            PlainTextSetContent
        ),
        plain_text_get_content: symbol!(
            udmf,
            "OH_UdsPlainText_GetContent",
            PlainTextGetContent
        ),
        html_create: symbol!(udmf, "OH_UdsHtml_Create", HtmlCreate),
        html_destroy: symbol!(udmf, "OH_UdsHtml_Destroy", HtmlDestroy),
        html_set_content: symbol!(udmf, "OH_UdsHtml_SetContent", HtmlSetContent),
        html_get_content: symbol!(udmf, "OH_UdsHtml_GetContent", HtmlGetContent),
        file_uri_create: symbol!(udmf, "OH_UdsFileUri_Create", FileUriCreate),
        file_uri_destroy: symbol!(udmf, "OH_UdsFileUri_Destroy", FileUriDestroy),
        file_uri_set_uri: symbol!(udmf, "OH_UdsFileUri_SetFileUri", FileUriSetUri),
        file_uri_get_uri: symbol!(udmf, "OH_UdsFileUri_GetFileUri", FileUriGetUri),
        array_buffer_create: symbol!(udmf, "OH_UdsArrayBuffer_Create", ArrayBufferCreate),
        array_buffer_destroy: symbol!(udmf, "OH_UdsArrayBuffer_Destroy", ArrayBufferDestroy),
        array_buffer_set_data: symbol!(udmf, "OH_UdsArrayBuffer_SetData", ArrayBufferSetData),
        array_buffer_get_data: symbol!(udmf, "OH_UdsArrayBuffer_GetData", ArrayBufferGetData),
    })
}

#[derive(Clone, Default)]
struct ClipboardState {
    version: u64,
    entries: BTreeMap<String, Vec<u8>>,
}

fn store_path() -> PathBuf {
    if let Some(path) = std::env::var_os("CROSSCOPY_CLIPBOARD_FILE") {
        return PathBuf::from(path);
    }
    std::env::temp_dir().join("crosscopy-clipboard-openharmony.bin")
}

fn put_u32(output: &mut Vec<u8>, value: u32) {
    output.extend_from_slice(&value.to_le_bytes());
}

fn put_u64(output: &mut Vec<u8>, value: u64) {
    output.extend_from_slice(&value.to_le_bytes());
}

fn take_u32(input: &[u8], offset: &mut usize) -> std::result::Result<u32, String> {
    let end = offset.checked_add(4).ok_or("clipboard store offset overflow")?;
    let bytes = input
        .get(*offset..end)
        .ok_or("clipboard store is truncated")?;
    *offset = end;
    Ok(u32::from_le_bytes(bytes.try_into().unwrap()))
}

fn take_u64(input: &[u8], offset: &mut usize) -> std::result::Result<u64, String> {
    let end = offset.checked_add(8).ok_or("clipboard store offset overflow")?;
    let bytes = input
        .get(*offset..end)
        .ok_or("clipboard store is truncated")?;
    *offset = end;
    Ok(u64::from_le_bytes(bytes.try_into().unwrap()))
}

fn serialize_state(state: &ClipboardState) -> Vec<u8> {
    let mut output = Vec::new();
    output.extend_from_slice(STORE_MAGIC);
    put_u64(&mut output, state.version);
    put_u32(&mut output, state.entries.len() as u32);
    for (key, value) in &state.entries {
        put_u32(&mut output, key.len() as u32);
        output.extend_from_slice(key.as_bytes());
        put_u64(&mut output, value.len() as u64);
        output.extend_from_slice(value);
    }
    output
}

fn parse_state(input: &[u8]) -> std::result::Result<ClipboardState, String> {
    if input.len() < STORE_MAGIC.len() || &input[..STORE_MAGIC.len()] != STORE_MAGIC {
        return Err("clipboard store has an invalid header".to_string());
    }
    let mut offset = STORE_MAGIC.len();
    let version = take_u64(input, &mut offset)?;
    let count = take_u32(input, &mut offset)? as usize;
    let mut entries = BTreeMap::new();
    for _ in 0..count {
        let key_len = take_u32(input, &mut offset)? as usize;
        let key_end = offset
            .checked_add(key_len)
            .ok_or("clipboard store key length overflow")?;
        let key_bytes = input
            .get(offset..key_end)
            .ok_or("clipboard store key is truncated")?;
        offset = key_end;
        let key = String::from_utf8(key_bytes.to_vec())
            .map_err(|_| "clipboard store key is not UTF-8".to_string())?;
        let value_len = take_u64(input, &mut offset)? as usize;
        let value_end = offset
            .checked_add(value_len)
            .ok_or("clipboard store value length overflow")?;
        let value = input
            .get(offset..value_end)
            .ok_or("clipboard store value is truncated")?
            .to_vec();
        offset = value_end;
        entries.insert(key, value);
    }
    if offset != input.len() {
        return Err("clipboard store has trailing bytes".to_string());
    }
    Ok(ClipboardState { version, entries })
}

fn read_fallback_state() -> std::result::Result<ClipboardState, String> {
    match fs::read(store_path()) {
        Ok(bytes) => parse_state(&bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(ClipboardState::default()),
        Err(error) => Err(format!("failed to read clipboard store: {error}")),
    }
}

fn write_fallback_state(entries: BTreeMap<String, Vec<u8>>) -> std::result::Result<(), String> {
    let lock = FALLBACK_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock
        .lock()
        .map_err(|_| "clipboard store lock is poisoned".to_string())?;
    let current = read_fallback_state()?;
    let state = ClipboardState {
        version: current.version.wrapping_add(1).max(1),
        entries,
    };
    let bytes = serialize_state(&state);
    let path = store_path();
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("failed to create clipboard store directory: {error}"))?;
        }
    }
    let sequence = STORE_TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
    let temporary = path.with_extension(format!("tmp.{}.{sequence}", std::process::id()));
    fs::write(&temporary, bytes)
        .map_err(|error| format!("failed to write clipboard store: {error}"))?;
    if let Err(error) = fs::rename(&temporary, &path) {
        let _ = fs::remove_file(&temporary);
        return Err(format!("failed to replace clipboard store: {error}"));
    }
    Ok(())
}

fn fallback_version() -> std::result::Result<u64, String> {
    Ok(read_fallback_state()?.version)
}

unsafe fn c_string(pointer: *const c_char) -> Option<String> {
    if pointer.is_null() {
        None
    } else {
        Some(CStr::from_ptr(pointer).to_string_lossy().into_owned())
    }
}

unsafe fn create_pasteboard(api: &OhosApi) -> std::result::Result<*mut c_void, String> {
    let pasteboard = (api.pasteboard_create)();
    if pasteboard.is_null() {
        Err("OH_Pasteboard_Create returned null".to_string())
    } else {
        Ok(pasteboard)
    }
}

unsafe fn read_array_buffer(
    api: &OhosApi,
    record: *mut c_void,
    type_name: &str,
) -> Option<Vec<u8>> {
    let c_type = CString::new(type_name).ok()?;
    let buffer = (api.array_buffer_create)();
    if buffer.is_null() {
        return None;
    }
    let mut result = None;
    let rc = (api.udmf_record_get_array_buffer)(record, c_type.as_ptr(), buffer);
    if rc == 0 {
        let mut data: *mut u8 = ptr::null_mut();
        let mut len: c_uint = 0;
        if (api.array_buffer_get_data)(buffer, &mut data, &mut len) == 0 && !data.is_null() {
            result = Some(slice::from_raw_parts(data, len as usize).to_vec());
        }
    }
    let _ = (api.array_buffer_destroy)(buffer);
    result
}

unsafe fn read_general_entry(
    api: &OhosApi,
    record: *mut c_void,
    type_name: &str,
) -> Option<Vec<u8>> {
    let c_type = CString::new(type_name).ok()?;
    let mut data: *mut u8 = ptr::null_mut();
    let mut len: c_uint = 0;
    if (api.udmf_record_get_general_entry)(record, c_type.as_ptr(), &mut data, &mut len) == 0
        && !data.is_null()
    {
        Some(slice::from_raw_parts(data, len as usize).to_vec())
    } else {
        None
    }
}

unsafe fn read_ohos_state(api: &OhosApi) -> std::result::Result<ClipboardState, String> {
    let pasteboard = create_pasteboard(api)?;
    let mut status: c_int = 0;
    let data = (api.pasteboard_get_data)(pasteboard, &mut status);
    if data.is_null() {
        (api.pasteboard_destroy)(pasteboard);
        if status == 0 {
            return Ok(ClipboardState::default());
        }
        return Err(format!("OH_Pasteboard_GetData failed with status {status}"));
    }
    let mut state = ClipboardState::default();
    let mut files: Vec<String> = Vec::new();
    let record_count = (api.udmf_data_get_record_count)(data).max(0) as c_uint;
    for index in 0..record_count {
        let record = (api.udmf_data_get_record)(data, index);
        if record.is_null() {
            continue;
        }
        let plain = (api.plain_text_create)();
        if !plain.is_null() {
            if (api.udmf_record_get_plain_text)(record, plain) == 0 {
                if let Some(content) = c_string((api.plain_text_get_content)(plain)) {
                    state
                        .entries
                        .entry("text/plain".to_string())
                        .or_insert_with(|| content.into_bytes());
                }
            }
            (api.plain_text_destroy)(plain);
        }
        let html = (api.html_create)();
        if !html.is_null() {
            if (api.udmf_record_get_html)(record, html) == 0 {
                if let Some(content) = c_string((api.html_get_content)(html)) {
                    state
                        .entries
                        .entry("text/html".to_string())
                        .or_insert_with(|| content.into_bytes());
                }
            }
            (api.html_destroy)(html);
        }
        let file = (api.file_uri_create)();
        if !file.is_null() {
            if (api.udmf_record_get_file_uri)(record, file) == 0 {
                if let Some(uri) = c_string((api.file_uri_get_uri)(file)) {
                    if !uri.is_empty() {
                        files.push(uri);
                    }
                }
            }
            (api.file_uri_destroy)(file);
        }
        let mut type_count: c_uint = 0;
        let types = (api.udmf_record_get_types)(record, &mut type_count);
        if !types.is_null() {
            for type_index in 0..type_count {
                let type_pointer = *types.add(type_index as usize);
                let Some(type_name) = c_string(type_pointer) else {
                    continue;
                };
                if type_name.is_empty()
                    || matches!(
                        type_name.as_str(),
                        "general.plain-text"
                            | "general.html"
                            | "general.file-uri"
                            | "general.file"
                            | "general.text"
                            | "general.hyperlink"
                            | "pixelMap"
                    )
                {
                    continue;
                }
                let key = match type_name.as_str() {
                    "general.png" => "image/png",
                    other => other,
                };
                if let Some(bytes) = read_array_buffer(api, record, &type_name)
                    .or_else(|| read_general_entry(api, record, &type_name))
                {
                    state
                        .entries
                        .entry(key.to_string())
                        .or_insert(bytes);
                }
            }
        }
    }
    if !files.is_empty() {
        state
            .entries
            .insert("text/uri-list".to_string(), files.join("\n").into_bytes());
    }
    (api.udmf_data_destroy)(data);
    (api.pasteboard_destroy)(pasteboard);
    Ok(state)
}

unsafe fn add_array_buffer_entry(
    api: &OhosApi,
    record: *mut c_void,
    type_name: &str,
    bytes: &[u8],
) -> std::result::Result<(), String> {
    let c_type =
        CString::new(type_name).map_err(|_| format!("format contains a NUL byte: {type_name}"))?;
    let len = u32::try_from(bytes.len()).map_err(|_| "clipboard entry is too large".to_string())?;
    let buffer = (api.array_buffer_create)();
    if buffer.is_null() {
        return Err("OH_UdsArrayBuffer_Create returned null".to_string());
    }
    let mut data = if bytes.is_empty() {
        vec![0u8]
    } else {
        bytes.to_vec()
    };
    let result = if (api.array_buffer_set_data)(buffer, data.as_mut_ptr(), len) != 0 {
        Err("OH_UdsArrayBuffer_SetData failed".to_string())
    } else if (api.udmf_record_add_array_buffer)(record, c_type.as_ptr(), buffer) != 0 {
        Err("OH_UdmfRecord_AddArrayBuffer failed".to_string())
    } else {
        Ok(())
    };
    let _ = (api.array_buffer_destroy)(buffer);
    result
}

unsafe fn add_file_record(
    api: &OhosApi,
    data: *mut c_void,
    uri: &str,
) -> std::result::Result<(), String> {
    let c_uri = CString::new(uri).map_err(|_| "file URI contains a NUL byte".to_string())?;
    let file = (api.file_uri_create)();
    if file.is_null() {
        return Err("OH_UdsFileUri_Create returned null".to_string());
    }
    let mut result = Err("OH_UdmfRecord_Create returned null".to_string());
    if (api.file_uri_set_uri)(file, c_uri.as_ptr()) == 0 {
        let record = (api.udmf_record_create)();
        if !record.is_null() {
            if (api.udmf_record_add_file_uri)(record, file) == 0 {
                if (api.udmf_data_add_record)(data, record) == 0 {
                    result = Ok(());
                } else {
                    result = Err("OH_UdmfData_AddRecord failed for file URI".to_string());
                }
            } else {
                result = Err("OH_UdmfRecord_AddFileUri failed".to_string());
            }
            (api.udmf_record_destroy)(record);
        }
    } else {
        result = Err("OH_UdsFileUri_SetFileUri failed".to_string());
    }
    (api.file_uri_destroy)(file);
    result
}

unsafe fn write_ohos_state(api: &OhosApi, state: &ClipboardState) -> std::result::Result<(), String> {
    let pasteboard = create_pasteboard(api)?;
    let data = (api.udmf_data_create)();
    if data.is_null() {
        (api.pasteboard_destroy)(pasteboard);
        return Err("OH_UdmfData_Create returned null".to_string());
    }
    let record = (api.udmf_record_create)();
    if record.is_null() {
        (api.udmf_data_destroy)(data);
        (api.pasteboard_destroy)(pasteboard);
        return Err("OH_UdmfRecord_Create returned null".to_string());
    }
    let mut record_has_data = false;
    let mut added_records = false;
    let result: std::result::Result<(), String> = (|| {
        for (key, value) in &state.entries {
            match key.as_str() {
                "text/plain" => {
                    let text = String::from_utf8_lossy(value).into_owned();
                    let c_text = CString::new(text)
                        .map_err(|_| "text contains a NUL byte".to_string())?;
                    let plain = (api.plain_text_create)();
                    if plain.is_null() {
                        return Err("OH_UdsPlainText_Create returned null".to_string());
                    }
                    let rc = (api.plain_text_set_content)(plain, c_text.as_ptr());
                    let added = if rc == 0 {
                        (api.udmf_record_add_plain_text)(record, plain)
                    } else {
                        rc
                    };
                    (api.plain_text_destroy)(plain);
                    if added != 0 {
                        return Err("failed to add plain text to UDMF record".to_string());
                    }
                    record_has_data = true;
                }
                "text/html" => {
                    let html = String::from_utf8_lossy(value).into_owned();
                    let c_html = CString::new(html)
                        .map_err(|_| "HTML contains a NUL byte".to_string())?;
                    let uds = (api.html_create)();
                    if uds.is_null() {
                        return Err("OH_UdsHtml_Create returned null".to_string());
                    }
                    let rc = (api.html_set_content)(uds, c_html.as_ptr());
                    let added = if rc == 0 {
                        (api.udmf_record_add_html)(record, uds)
                    } else {
                        rc
                    };
                    (api.html_destroy)(uds);
                    if added != 0 {
                        return Err("failed to add HTML to UDMF record".to_string());
                    }
                    record_has_data = true;
                }
                "text/uri-list" => {
                    let text = String::from_utf8_lossy(value);
                    for uri in text.lines().filter(|line| !line.is_empty()) {
                        add_file_record(api, data, uri)?;
                        added_records = true;
                    }
                }
                "image/png" => {
                    add_array_buffer_entry(api, record, "general.png", value)?;
                    record_has_data = true;
                }
                other => {
                    add_array_buffer_entry(api, record, other, value)?;
                    record_has_data = true;
                }
            }
        }
        if record_has_data {
            if (api.udmf_data_add_record)(data, record) != 0 {
                return Err("OH_UdmfData_AddRecord failed".to_string());
            }
            added_records = true;
        }
        let rc = if added_records {
            (api.pasteboard_set_data)(pasteboard, data)
        } else {
            (api.pasteboard_clear_data)(pasteboard)
        };
        if rc != 0 {
            return Err(format!("OH_Pasteboard write failed with status {rc}"));
        }
        Ok(())
    })();
    (api.udmf_record_destroy)(record);
    (api.udmf_data_destroy)(data);
    (api.pasteboard_destroy)(pasteboard);
    result
}

unsafe fn clear_ohos_state(api: &OhosApi) -> std::result::Result<(), String> {
    let pasteboard = create_pasteboard(api)?;
    let rc = (api.pasteboard_clear_data)(pasteboard);
    (api.pasteboard_destroy)(pasteboard);
    if rc == 0 {
        Ok(())
    } else {
        Err(format!("OH_Pasteboard_ClearData failed with status {rc}"))
    }
}

fn read_state() -> std::result::Result<ClipboardState, String> {
    match ohos_api() {
        Some(api) => unsafe { read_ohos_state(api) },
        None => read_fallback_state(),
    }
}

fn write_entries(entries: BTreeMap<String, Vec<u8>>) -> std::result::Result<(), String> {
    match ohos_api() {
        Some(api) => unsafe {
            write_ohos_state(
                api,
                &ClipboardState {
                    version: 0,
                    entries,
                },
            )
        },
        None => write_fallback_state(entries),
    }
}

fn write_single_entry(format: &str, value: Vec<u8>) -> std::result::Result<(), String> {
    if format.is_empty() {
        return Err("clipboard format must not be empty".to_string());
    }
    let mut entries = BTreeMap::new();
    entries.insert(format.to_string(), value);
    write_entries(entries)
}

fn get_entry(format: &str) -> std::result::Result<Option<Vec<u8>>, String> {
    Ok(read_state()?.entries.get(format).cloned())
}

fn normalize_png(bytes: &[u8]) -> std::result::Result<Vec<u8>, String> {
    let image = RustImageData::from_bytes(bytes).map_err(|error| error.to_string())?;
    let png = image.to_png().map_err(|error| error.to_string())?;
    Ok(png.get_bytes().to_vec())
}

fn image_binary() -> std::result::Result<Vec<u8>, String> {
    let bytes = get_entry("image/png")?.ok_or_else(|| "No image data found".to_string())?;
    normalize_png(&bytes)
}

fn set_image_bytes(bytes: Vec<u8>) -> std::result::Result<(), String> {
    let png = normalize_png(&bytes)?;
    write_single_entry("image/png", png)
}

fn cb_err(error: impl std::fmt::Display) -> Error {
    Error::new(Status::GenericFailure, error.to_string())
}

#[napi]
pub fn available_formats() -> Result<Vec<String>> {
    let state = read_state().map_err(cb_err)?;
    Ok(state.entries.keys().cloned().collect())
}

#[napi]
pub fn has_text() -> Result<bool> {
    Ok(read_state()
        .map_err(cb_err)?
        .entries
        .contains_key("text/plain"))
}

#[napi]
pub async fn get_text() -> Result<String> {
    let value = get_entry("text/plain").map_err(cb_err)?;
    Ok(value
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default())
}

#[napi]
pub async fn set_text(text: String) -> Result<()> {
    write_single_entry("text/plain", text.into_bytes()).map_err(cb_err)
}

#[napi]
pub fn has_html() -> Result<bool> {
    Ok(read_state()
        .map_err(cb_err)?
        .entries
        .contains_key("text/html"))
}

#[napi]
pub async fn get_html() -> Result<String> {
    let value = get_entry("text/html").map_err(cb_err)?;
    Ok(value
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default())
}

#[napi]
pub async fn set_html(html: String) -> Result<()> {
    write_single_entry("text/html", html.into_bytes()).map_err(cb_err)
}

#[napi]
pub fn has_rtf() -> Result<bool> {
    Ok(read_state()
        .map_err(cb_err)?
        .entries
        .contains_key("text/rtf"))
}

#[napi]
pub async fn get_rtf() -> Result<String> {
    let value = get_entry("text/rtf").map_err(cb_err)?;
    Ok(value
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default())
}

#[napi]
pub async fn set_rtf(rtf: String) -> Result<()> {
    write_single_entry("text/rtf", rtf.into_bytes()).map_err(cb_err)
}

#[napi]
pub fn has_image() -> Result<bool> {
    if let Some(api) = ohos_api() {
        unsafe {
            let pasteboard = create_pasteboard(api).map_err(cb_err)?;
            let c_type = CString::new("pixelMap").unwrap();
            let has = (api.pasteboard_has_type)(pasteboard, c_type.as_ptr());
            (api.pasteboard_destroy)(pasteboard);
            if has {
                return Ok(true);
            }
        }
    }
    Ok(read_state()
        .map_err(cb_err)?
        .entries
        .contains_key("image/png"))
}

#[napi]
pub async fn get_image_binary() -> Result<Vec<u8>> {
    image_binary().map_err(cb_err)
}

#[napi]
pub async fn get_image_base64() -> Result<String> {
    let bytes = image_binary().map_err(cb_err)?;
    Ok(general_purpose::STANDARD_NO_PAD.encode(bytes))
}

#[napi]
pub async fn set_image_binary(image_bytes: Vec<u8>) -> Result<()> {
    set_image_bytes(image_bytes).map_err(cb_err)
}

#[napi]
pub async fn set_image_base64(base64_str: String) -> Result<()> {
    let decoded = general_purpose::STANDARD_NO_PAD
        .decode(base64_str)
        .map_err(cb_err)?;
    set_image_bytes(decoded).map_err(cb_err)
}

#[napi]
pub fn has_files() -> Result<bool> {
    Ok(read_state()
        .map_err(cb_err)?
        .entries
        .contains_key("text/uri-list"))
}

#[napi]
pub async fn get_files() -> Result<Vec<String>> {
    let value = get_entry("text/uri-list").map_err(cb_err)?;
    Ok(value
        .map(|bytes| {
            String::from_utf8_lossy(&bytes)
                .lines()
                .filter(|line| !line.is_empty())
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default())
}

#[napi]
pub async fn set_files(files: Vec<String>) -> Result<()> {
    let uris = files
        .into_iter()
        .map(|file| {
            if file.starts_with("file://") {
                file
            } else {
                format!("file://{file}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    write_single_entry("text/uri-list", uris.into_bytes()).map_err(cb_err)
}

#[napi]
pub async fn get_buffer(format: String) -> Result<Vec<u8>> {
    get_entry(&format)
        .map_err(cb_err)?
        .ok_or_else(|| Error::new(Status::GenericFailure, format!("No data found for format {format}")))
}

#[napi]
pub async fn set_buffer(format: String, buffer: Vec<u8>) -> Result<()> {
    write_single_entry(&format, buffer).map_err(cb_err)
}

#[napi]
pub async fn clear() -> Result<()> {
    match ohos_api() {
        Some(api) => unsafe { clear_ohos_state(api) }.map_err(cb_err),
        None => write_fallback_state(BTreeMap::new()).map_err(cb_err),
    }
}

struct OhosObserverContext {
    on_change: Arc<dyn Fn() + Send + Sync>,
    active: Arc<AtomicBool>,
}

unsafe extern "C" fn pasteboard_notify(context: *mut c_void, _notify_type: c_int) {
    if context.is_null() {
        return;
    }
    let observer = &*(context as *const OhosObserverContext);
    if observer.active.load(Ordering::SeqCst) {
        (observer.on_change)();
    }
}

unsafe extern "C" fn pasteboard_finalize(context: *mut c_void) {
    if !context.is_null() {
        drop(Box::from_raw(context as *mut OhosObserverContext));
    }
}

struct OhosWatcherState {
    pasteboard: *mut c_void,
    observer: *mut c_void,
    active: Arc<AtomicBool>,
}

impl OhosWatcherState {
    fn stop(&mut self, api: &OhosApi) {
        self.active.store(false, Ordering::SeqCst);
        unsafe {
            let _ = (api.pasteboard_unsubscribe)(
                self.pasteboard,
                NOTIFY_LOCAL_DATA_CHANGE,
                self.observer,
            );
            let _ = (api.pasteboard_unsubscribe)(
                self.pasteboard,
                NOTIFY_REMOTE_DATA_CHANGE,
                self.observer,
            );
            (api.observer_destroy)(self.observer);
            (api.pasteboard_destroy)(self.pasteboard);
        }
    }
}

struct FallbackWatcherState {
    active: Arc<AtomicBool>,
    thread_id: thread::ThreadId,
    handle: Option<JoinHandle<()>>,
}

impl FallbackWatcherState {
    fn stop(&mut self) {
        self.active.store(false, Ordering::SeqCst);
        if thread::current().id() != self.thread_id {
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }
}

enum WatcherBackend {
    Ohos(Mutex<Option<OhosWatcherState>>),
    Fallback(Mutex<Option<FallbackWatcherState>>),
}

struct WatcherHandle {
    running: AtomicBool,
    backend: WatcherBackend,
}

fn start_ohos_watcher(
    api: &'static OhosApi,
    on_change: Arc<dyn Fn() + Send + Sync>,
) -> std::result::Result<WatcherHandle, String> {
    unsafe {
        let pasteboard = create_pasteboard(api)?;
        let observer = (api.observer_create)();
        if observer.is_null() {
            (api.pasteboard_destroy)(pasteboard);
            return Err("OH_PasteboardObserver_Create returned null".to_string());
        }
        let active = Arc::new(AtomicBool::new(true));
        let context = Box::into_raw(Box::new(OhosObserverContext {
            on_change,
            active: active.clone(),
        }));
        let set_rc = (api.observer_set_data)(
            observer,
            context as *mut c_void,
            Some(pasteboard_notify),
            Some(pasteboard_finalize),
        );
        if set_rc != 0 {
            drop(Box::from_raw(context));
            (api.observer_destroy)(observer);
            (api.pasteboard_destroy)(pasteboard);
            return Err(format!(
                "OH_PasteboardObserver_SetData failed with status {set_rc}"
            ));
        }
        let local_rc = (api.pasteboard_subscribe)(
            pasteboard,
            NOTIFY_LOCAL_DATA_CHANGE,
            observer,
        );
        if local_rc != 0 {
            (api.observer_destroy)(observer);
            (api.pasteboard_destroy)(pasteboard);
            return Err(format!(
                "OH_Pasteboard_Subscribe failed with status {local_rc}"
            ));
        }
        let _ = (api.pasteboard_subscribe)(
            pasteboard,
            NOTIFY_REMOTE_DATA_CHANGE,
            observer,
        );
        Ok(WatcherHandle {
            running: AtomicBool::new(true),
            backend: WatcherBackend::Ohos(Mutex::new(Some(OhosWatcherState {
                pasteboard,
                observer,
                active,
            }))),
        })
    }
}

fn start_fallback_watcher(
    on_change: Arc<dyn Fn() + Send + Sync>,
) -> std::result::Result<WatcherHandle, String> {
    let active = Arc::new(AtomicBool::new(true));
    let thread_active = active.clone();
    let mut last_version = fallback_version().unwrap_or(0);
    let handle = thread::spawn(move || {
        while thread_active.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(50));
            if !thread_active.load(Ordering::SeqCst) {
                break;
            }
            let version = match fallback_version() {
                Ok(value) => value,
                Err(_) => continue,
            };
            if version != last_version {
                last_version = version;
                if thread_active.load(Ordering::SeqCst) {
                    on_change();
                }
            }
        }
    });
    let thread_id = handle.thread().id();
    Ok(WatcherHandle {
        running: AtomicBool::new(true),
        backend: WatcherBackend::Fallback(Mutex::new(Some(FallbackWatcherState {
            active,
            thread_id,
            handle: Some(handle),
        }))),
    })
}

#[napi]
pub struct ClipboardWatcherJs {
    handle: Arc<WatcherHandle>,
}

#[napi]
impl ClipboardWatcherJs {
    #[napi]
    pub fn stop(&self) -> Result<()> {
        if !self.handle.running.swap(false, Ordering::SeqCst) {
            return Ok(());
        }
        match &self.handle.backend {
            WatcherBackend::Ohos(state) => {
                let mut guard = state
                    .lock()
                    .map_err(|_| cb_err("OpenHarmony clipboard watcher lock is poisoned"))?;
                if let Some(mut watcher) = guard.take() {
                    if let Some(api) = ohos_api() {
                        watcher.stop(api);
                    }
                }
            }
            WatcherBackend::Fallback(state) => {
                let mut guard = state
                    .lock()
                    .map_err(|_| cb_err("clipboard watcher lock is poisoned"))?;
                if let Some(mut watcher) = guard.take() {
                    watcher.stop();
                }
            }
        }
        Ok(())
    }

    #[napi(getter)]
    pub fn is_running(&self) -> bool {
        self.handle.running.load(Ordering::SeqCst)
    }
}

#[napi(ts_return_type = "ClipboardWatcherJs")]
pub fn start_watch(
    #[napi(ts_arg_type = "() => void")] callback: Function<(), ()>,
) -> Result<ClipboardWatcherJs> {
    let threadsafe = callback
        .build_threadsafe_function()
        .build_callback(|_ctx: ThreadsafeCallContext<()>| Ok::<Vec<()>, napi::Error>(vec![]))?;
    let on_change: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        let _ = threadsafe.call((), ThreadsafeFunctionCallMode::NonBlocking);
    });
    let handle = match ohos_api() {
        Some(api) => start_ohos_watcher(api, on_change).map_err(cb_err)?,
        None => start_fallback_watcher(on_change).map_err(cb_err)?,
    };
    Ok(ClipboardWatcherJs {
        handle: Arc::new(handle),
    })
}
