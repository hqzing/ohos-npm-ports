use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::fs;
use std::path::Path;
use std::ptr;
use std::sync::OnceLock;

use crate::common::{
  api::{empty_entity, empty_icon, Api},
  result::Result,
  x_win_struct::{
    icon_info::IconInfo, usage_info::UsageInfo, window_info::WindowInfo,
    window_position::WindowPosition,
  },
};

const RTLD_NOW: c_int = 2;
const RTLD_GLOBAL: c_int = 0x100;

extern "C" {
  fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
  fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct WindowManagerRect {
  pos_x: i32,
  pos_y: i32,
  width: u32,
  height: u32,
}

impl WindowManagerRect {
  fn to_position(self, is_full_screen: bool) -> WindowPosition {
    WindowPosition {
      x: self.pos_x,
      y: self.pos_y,
      width: self.width as i32,
      height: self.height as i32,
      is_full_screen,
    }
  }
}

#[repr(C)]
struct WindowManagerMainWindowInfo {
  display_id: u64,
  window_id: i32,
  showing: bool,
  label: *const c_char,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct WindowManagerWindowProperties {
  window_rect: WindowManagerRect,
  drawable_rect: WindowManagerRect,
  window_type: i32,
  is_full_screen: bool,
  is_layout_full_screen: bool,
  focusable: bool,
  touchable: bool,
  brightness: f32,
  is_keep_screen_on: bool,
  is_privacy_mode: bool,
  is_transparent: bool,
  id: u32,
  display_id: u32,
}

type GetAllMainWindowInfoFn =
  unsafe extern "C" fn(*mut *mut WindowManagerMainWindowInfo, *mut usize) -> i32;
type ReleaseAllMainWindowInfoFn = unsafe extern "C" fn(*mut WindowManagerMainWindowInfo);
type GetWindowPropertiesFn =
  unsafe extern "C" fn(i32, *mut WindowManagerWindowProperties) -> i32;
type GetAllWindowLayoutInfoListFn =
  unsafe extern "C" fn(i64, *mut *mut WindowManagerRect, *mut usize) -> i32;
type ReleaseAllWindowLayoutInfoListFn = unsafe extern "C" fn(*mut WindowManagerRect);
type GetDefaultDisplayIdFn = unsafe extern "C" fn(*mut u64) -> i32;

struct MainWindowFns {
  get_all: GetAllMainWindowInfoFn,
  release_all: ReleaseAllMainWindowInfoFn,
}

struct LayoutWindowFns {
  get_all: GetAllWindowLayoutInfoListFn,
  release_all: ReleaseAllWindowLayoutInfoListFn,
}

struct OhosWindowManagerApi {
  main_windows: Option<MainWindowFns>,
  layout_windows: Option<LayoutWindowFns>,
  get_properties: Option<GetWindowPropertiesFn>,
}

struct OhosDisplayManagerApi {
  get_default_display_id: GetDefaultDisplayIdFn,
}

struct WindowRecord {
  window_id: u32,
  showing: bool,
  label: String,
  position: WindowPosition,
  display_id: u64,
}

struct ProcessCandidate {
  process_id: u32,
  path: String,
  exec_name: String,
}

static WINDOW_MANAGER_API: OnceLock<Option<OhosWindowManagerApi>> = OnceLock::new();
static DISPLAY_MANAGER_API: OnceLock<Option<OhosDisplayManagerApi>> = OnceLock::new();

unsafe fn open_library(names: &[&str]) -> Option<*mut c_void> {
  for name in names {
    let Ok(c_name) = CString::new(*name) else {
      continue;
    };
    let handle = unsafe { dlopen(c_name.as_ptr(), RTLD_NOW | RTLD_GLOBAL) };
    if !handle.is_null() {
      return Some(handle);
    }
  }
  None
}

unsafe fn load_symbol<T: Copy>(handle: *mut c_void, name: &str) -> Option<T> {
  let c_name = CString::new(name).ok()?;
  let symbol = unsafe { dlsym(handle, c_name.as_ptr()) };
  if symbol.is_null() {
    None
  } else {
    Some(unsafe { std::mem::transmute_copy(&symbol) })
  }
}

unsafe fn load_window_manager_api() -> Option<OhosWindowManagerApi> {
  let handle = unsafe {
    open_library(&[
      "libnative_window_manager.so",
      "libnative_window_manager.z.so",
    ])
  }?;

  let get_all_main = unsafe {
    load_symbol::<GetAllMainWindowInfoFn>(handle, "OH_WindowManager_GetAllMainWindowInfo")
  };
  let release_all_main = unsafe {
    load_symbol::<ReleaseAllMainWindowInfoFn>(
      handle,
      "OH_WindowManager_ReleaseAllMainWindowInfo",
    )
  };
  let get_properties =
    unsafe { load_symbol::<GetWindowPropertiesFn>(handle, "OH_WindowManager_GetWindowProperties") };
  let get_all_layout = unsafe {
    load_symbol::<GetAllWindowLayoutInfoListFn>(
      handle,
      "OH_WindowManager_GetAllWindowLayoutInfoList",
    )
  };
  let release_all_layout = unsafe {
    load_symbol::<ReleaseAllWindowLayoutInfoListFn>(
      handle,
      "OH_WindowManager_ReleaseAllWindowLayoutInfoList",
    )
  };

  let main_windows = match (get_all_main, release_all_main) {
    (Some(get_all), Some(release_all)) => Some(MainWindowFns { get_all, release_all }),
    _ => None,
  };
  let layout_windows = match (get_all_layout, release_all_layout) {
    (Some(get_all), Some(release_all)) => Some(LayoutWindowFns { get_all, release_all }),
    _ => None,
  };
  if main_windows.is_none() && layout_windows.is_none() {
    return None;
  }

  Some(OhosWindowManagerApi {
    main_windows,
    layout_windows,
    get_properties,
  })
}

unsafe fn load_display_manager_api() -> Option<OhosDisplayManagerApi> {
  let handle = unsafe {
    open_library(&[
      "libnative_display_manager.so",
      "libnative_display_manager.z.so",
    ])
  }?;
  let get_default_display_id = unsafe {
    load_symbol::<GetDefaultDisplayIdFn>(handle, "OH_NativeDisplayManager_GetDefaultDisplayId")
  }?;
  Some(OhosDisplayManagerApi {
    get_default_display_id,
  })
}

fn window_manager_api() -> Option<&'static OhosWindowManagerApi> {
  WINDOW_MANAGER_API
    .get_or_init(|| unsafe { load_window_manager_api() })
    .as_ref()
}

fn default_display_id() -> Option<u64> {
  let api = DISPLAY_MANAGER_API
    .get_or_init(|| unsafe { load_display_manager_api() })
    .as_ref()?;
  let mut display_id = 0u64;
  let result = unsafe { (api.get_default_display_id)(&mut display_id) };
  if result == 0 {
    Some(display_id)
  } else {
    None
  }
}

unsafe fn label_string(pointer: *const c_char) -> Option<String> {
  if pointer.is_null() {
    None
  } else {
    Some(unsafe { CStr::from_ptr(pointer) }.to_string_lossy().into_owned())
  }
}

fn query_layout_records(
  api: &OhosWindowManagerApi,
  preferred_display_id: u64,
) -> Vec<WindowRecord> {
  let Some(layout) = api.layout_windows.as_ref() else {
    return Vec::new();
  };
  let display_id = default_display_id().unwrap_or(preferred_display_id);
  let mut list: *mut WindowManagerRect = ptr::null_mut();
  let mut size: usize = 0;
  let result = unsafe { (layout.get_all)(display_id as i64, &mut list, &mut size) };
  if result != 0 || list.is_null() || size == 0 {
    if !list.is_null() {
      unsafe { (layout.release_all)(list) };
    }
    return Vec::new();
  }

  let mut records = Vec::with_capacity(size);
  for index in 0..size {
    let rect = unsafe { *list.add(index) };
    records.push(WindowRecord {
      // Layout rectangles do not expose a window id; use the stacking index
      // as a stable synthetic id when only this fallback is available.
      window_id: (index + 1) as u32,
      showing: index == 0,
      label: String::new(),
      position: rect.to_position(false),
      display_id,
    });
  }
  unsafe { (layout.release_all)(list) };
  records
}

fn reorder_records_by_layout(api: &OhosWindowManagerApi, records: &mut [WindowRecord]) {
  if records.is_empty() || api.layout_windows.is_none() {
    return;
  }
  let preferred_display_id = default_display_id()
    .or_else(|| records.first().map(|record| record.display_id))
    .unwrap_or(0);
  let layout_records = query_layout_records(api, preferred_display_id);
  if layout_records.is_empty() {
    return;
  }
  let order = layout_records
    .iter()
    .map(|record| record.position.clone())
    .collect::<Vec<_>>();
  records.sort_by_key(|record| {
    order
      .iter()
      .position(|position| {
        position.x == record.position.x
          && position.y == record.position.y
          && position.width == record.position.width
          && position.height == record.position.height
      })
      .unwrap_or(usize::MAX)
  });
}

fn query_session_records(api: &OhosWindowManagerApi) -> Vec<WindowRecord> {
  let Some(main) = api.main_windows.as_ref() else {
    return Vec::new();
  };
  let mut list: *mut WindowManagerMainWindowInfo = ptr::null_mut();
  let mut size: usize = 0;
  let result = unsafe { (main.get_all)(&mut list, &mut size) };
  if result != 0 || list.is_null() || size == 0 {
    if !list.is_null() {
      unsafe { (main.release_all)(list) };
    }
    return Vec::new();
  }

  let mut records = Vec::with_capacity(size);
  for index in 0..size {
    let info = unsafe { &*list.add(index) };
    if info.window_id <= 0 {
      continue;
    }
    let label = unsafe { label_string(info.label) }.unwrap_or_default();
    let mut position = WindowPosition {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      is_full_screen: false,
    };
    if let Some(get_properties) = api.get_properties {
      let mut properties = WindowManagerWindowProperties::default();
      let properties_result = unsafe { get_properties(info.window_id, &mut properties) };
      if properties_result == 0 {
        position = properties
          .window_rect
          .to_position(properties.is_full_screen);
      }
    }
    records.push(WindowRecord {
      window_id: info.window_id as u32,
      showing: info.showing,
      label,
      position,
      display_id: info.display_id,
    });
  }
  unsafe { (main.release_all)(list) };
  reorder_records_by_layout(api, &mut records);
  records
}

fn query_window_records() -> Vec<WindowRecord> {
  let Some(api) = window_manager_api() else {
    return Vec::new();
  };
  let records = query_session_records(api);
  if !records.is_empty() {
    return records;
  }
  query_layout_records(api, default_display_id().unwrap_or(0))
}

fn normalize_process_name(name: &str) -> String {
  name
    .chars()
    .filter(|character| character.is_ascii_alphanumeric())
    .flat_map(|character| character.to_lowercase())
    .collect()
}

fn process_executable(pid: u32) -> (String, String) {
  let path = fs::read_link(format!("/proc/{pid}/exe"))
    .map(|value| value.to_string_lossy().into_owned())
    .unwrap_or_default();
  let exec_name = Path::new(&path)
    .file_name()
    .map(|value| value.to_string_lossy().into_owned())
    .unwrap_or_default();
  (path, exec_name)
}

fn process_comm(pid: u32) -> String {
  fs::read_to_string(format!("/proc/{pid}/comm"))
    .map(|value| value.trim().to_string())
    .unwrap_or_default()
}

fn process_cmdline_name(pid: u32) -> String {
  let Ok(bytes) = fs::read(format!("/proc/{pid}/cmdline")) else {
    return String::new();
  };
  let first = bytes
    .split(|byte| *byte == 0)
    .next()
    .unwrap_or_default();
  if first.is_empty() {
    return String::new();
  }
  let command = String::from_utf8_lossy(first);
  Path::new(command.as_ref())
    .file_name()
    .map(|value| value.to_string_lossy().into_owned())
    .unwrap_or_default()
}

fn find_process(label: &str) -> Option<ProcessCandidate> {
  let target = normalize_process_name(label);
  if target.is_empty() {
    return None;
  }
  let mut pids = fs::read_dir("/proc")
    .ok()?
    .flatten()
    .filter_map(|entry| entry.file_name().to_string_lossy().parse::<u32>().ok())
    .collect::<Vec<_>>();
  pids.sort_unstable();

  let mut partial_match = None;
  for pid in pids {
    let comm = process_comm(pid);
    let (path, exec_name) = process_executable(pid);
    let cmdline_name = process_cmdline_name(pid);
    let comm_key = normalize_process_name(&comm);
    let exec_key = normalize_process_name(&exec_name);
    let cmdline_key = normalize_process_name(&cmdline_name);
    let exact = target == comm_key || target == exec_key || target == cmdline_key;
    if exact {
      return Some(ProcessCandidate {
        process_id: pid,
        path,
        exec_name: if exec_name.is_empty() {
          if comm.is_empty() {
            label.to_string()
          } else {
            comm
          }
        } else {
          exec_name
        },
      });
    }
    if partial_match.is_none()
      && !exec_key.is_empty()
      && (target.contains(&exec_key) || exec_key.contains(&target))
    {
      partial_match = Some(ProcessCandidate {
        process_id: pid,
        path,
        exec_name,
      });
    }
  }
  partial_match
}

fn process_memory_usage(pid: u32) -> u32 {
  if pid == 0 {
    return 0;
  }
  fs::read_to_string(format!("/proc/{pid}/statm"))
    .ok()
    .and_then(|content| {
      content
        .split_whitespace()
        .next()
        .and_then(|value| value.parse::<u32>().ok())
    })
    .unwrap_or(0)
}

fn record_to_window_info(record: &WindowRecord) -> WindowInfo {
  let mut window_info: WindowInfo = empty_entity();
  window_info.id = record.window_id;
  window_info.title = record.label.clone();
  window_info.position = record.position.clone();
  if !record.label.is_empty() {
    window_info.info.name = record.label.clone();
    window_info.info.exec_name = record.label.clone();
    if let Some(process) = find_process(&record.label) {
      window_info.info.process_id = process.process_id;
      window_info.info.path = process.path;
      window_info.info.exec_name = process.exec_name;
      window_info.usage = UsageInfo {
        memory: process_memory_usage(process.process_id),
      };
    }
  }
  window_info
}

fn active_window_from_records(records: &[WindowRecord]) -> WindowInfo {
  records
    .iter()
    .find(|record| record.showing)
    .or_else(|| records.first())
    .map(record_to_window_info)
    .unwrap_or_else(empty_entity)
}

pub struct OhosApi {}

impl Api for OhosApi {
  fn get_active_window(&self) -> Result<WindowInfo> {
    let records = query_window_records();
    Ok(active_window_from_records(&records))
  }

  fn get_open_windows(&self) -> Result<Vec<WindowInfo>> {
    let records = query_window_records();
    Ok(records.iter().map(record_to_window_info).collect())
  }

  fn get_app_icon(&self, _window_info: &WindowInfo) -> Result<IconInfo> {
    Ok(empty_icon())
  }

  fn get_browser_url(&self, _window_info: &WindowInfo) -> Result<String> {
    Ok(String::from(
      "URL recovery not supported on OpenHarmony distribution!",
    ))
  }
}

pub fn init_platform_api() -> impl Api {
  OhosApi {}
}

#[cfg(test)]
mod tests {
  use super::*;

  fn record(window_id: u32, showing: bool, label: &str) -> WindowRecord {
    WindowRecord {
      window_id,
      showing,
      label: label.to_string(),
      position: WindowPosition {
        x: 10,
        y: 20,
        width: 300,
        height: 200,
        is_full_screen: false,
      },
      display_id: 0,
    }
  }

  #[test]
  fn converts_window_manager_rect_to_position() {
    let rect = WindowManagerRect {
      pos_x: -8,
      pos_y: 12,
      width: 420,
      height: 300,
    };
    let position = rect.to_position(true);
    assert_eq!(position.x, -8);
    assert_eq!(position.y, 12);
    assert_eq!(position.width, 420);
    assert_eq!(position.height, 300);
    assert!(position.is_full_screen);
  }

  #[test]
  fn selects_foreground_record_for_active_window() {
    let records = vec![
      record(1, false, "background"),
      record(2, true, "foreground"),
    ];
    let active = active_window_from_records(&records);
    assert_eq!(active.id, 2);
    assert_eq!(active.os, "openharmony");
    assert_eq!(active.title, "foreground");
    assert_eq!(active.position.x, 10);
  }

  #[test]
  fn returns_empty_entity_without_windows() {
    let active = active_window_from_records(&[]);
    assert_eq!(active.id, 0);
    assert_eq!(active.os, "openharmony");
    assert_eq!(active.title, "");
  }

  #[test]
  fn normalizes_process_labels() {
    assert_eq!(normalize_process_name("My App 2"), "myapp2");
    assert_eq!(normalize_process_name(""), "");
  }
}
