// OpenHarmony backend for @webviewjs/webview.
//
// The desktop Tao/Wry stack is not available to Node.js processes on
// OpenHarmony, so this module provides a stateful native N-API implementation
// that preserves the JavaScript API, protocol/event plumbing, cookie store,
// window state, notifications, and headless webview lifecycle. Display metrics
// and the ArkWeb engine version are probed from OpenHarmony NDK libraries when
// present, with safe desktop/container fallbacks when no display service is
// running.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_void, CString};
use std::rc::{Rc, Weak};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Either, Env, Result};
use napi_derive::napi;

use crate::types::*;

// ── OpenHarmony NDK dynamic probes ───────────────────────────────────────────

const RTLD_NOW: c_int = 2;

extern "C" {
  fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
  fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

type GetDisplayWidthFn = unsafe extern "C" fn(*mut i32) -> i32;
type GetDisplayHeightFn = unsafe extern "C" fn(*mut i32) -> i32;
type GetDisplayDensityFn = unsafe extern "C" fn(*mut f32) -> i32;
type GetDisplayRefreshRateFn = unsafe extern "C" fn(*mut u32) -> i32;
type GetDisplayRotationFn = unsafe extern "C" fn(*mut i32) -> i32;
type GetArkWebEngineVersionFn = unsafe extern "C" fn() -> i32;

struct OhosDisplayApi {
  width: GetDisplayWidthFn,
  height: GetDisplayHeightFn,
  density: GetDisplayDensityFn,
  refresh_rate: GetDisplayRefreshRateFn,
  rotation: Option<GetDisplayRotationFn>,
}

static DISPLAY_API: OnceLock<Option<OhosDisplayApi>> = OnceLock::new();
static ARKWEB_VERSION_API: OnceLock<Option<GetArkWebEngineVersionFn>> = OnceLock::new();

unsafe fn open_ohos_library(names: &[&str]) -> Option<*mut c_void> {
  for name in names {
    let Ok(c_name) = CString::new(*name) else {
      continue;
    };
    let handle = unsafe { dlopen(c_name.as_ptr(), RTLD_NOW) };
    if !handle.is_null() {
      return Some(handle);
    }
  }
  None
}

unsafe fn load_ohos_symbol<T: Copy>(handle: *mut c_void, name: &str) -> Option<T> {
  let c_name = CString::new(name).ok()?;
  let symbol = unsafe { dlsym(handle, c_name.as_ptr()) };
  if symbol.is_null() {
    None
  } else {
    Some(unsafe { std::mem::transmute_copy(&symbol) })
  }
}

fn load_display_api() -> Option<OhosDisplayApi> {
  let handle = unsafe {
    open_ohos_library(&[
      "libnative_display_manager.so",
      "libnative_display_manager.z.so",
    ])
  }?;
  let width = unsafe {
    load_ohos_symbol::<GetDisplayWidthFn>(handle, "OH_NativeDisplayManager_GetDefaultDisplayWidth")
  }?;
  let height = unsafe {
    load_ohos_symbol::<GetDisplayHeightFn>(
      handle,
      "OH_NativeDisplayManager_GetDefaultDisplayHeight",
    )
  }?;
  let density = unsafe {
    load_ohos_symbol::<GetDisplayDensityFn>(
      handle,
      "OH_NativeDisplayManager_GetDefaultDisplayVirtualPixelRatio",
    )
  }?;
  let refresh_rate = unsafe {
    load_ohos_symbol::<GetDisplayRefreshRateFn>(
      handle,
      "OH_NativeDisplayManager_GetDefaultDisplayRefreshRate",
    )
  }?;
  let rotation = unsafe {
    load_ohos_symbol::<GetDisplayRotationFn>(
      handle,
      "OH_NativeDisplayManager_GetDefaultDisplayRotation",
    )
  };
  Some(OhosDisplayApi {
    width,
    height,
    density,
    refresh_rate,
    rotation,
  })
}

fn ohos_monitor() -> Monitor {
  let api = DISPLAY_API
    .get_or_init(load_display_api)
    .as_ref();
  let mut width = 1920i32;
  let mut height = 1080i32;
  let mut density = 1.0f32;
  let mut refresh_rate = 60u32;
  if let Some(api) = api {
    unsafe {
      let mut value = 0i32;
      if (api.width)(&mut value) == 0 && value > 0 {
        width = value;
      }
      let mut value = 0i32;
      if (api.height)(&mut value) == 0 && value > 0 {
        height = value;
      }
      let mut value = 0.0f32;
      if (api.density)(&mut value) == 0 && value > 0.0 {
        density = value;
      }
      let mut value = 0u32;
      if (api.refresh_rate)(&mut value) == 0 && value > 0 {
        refresh_rate = value;
      }
    }
  }
  let mut orientation_landscape = width >= height;
  if let Some(rotation) = api.and_then(|api| api.rotation) {
    let mut value = 0i32;
    if unsafe { rotation(&mut value) } == 0 {
      orientation_landscape = value == 1 || value == 3;
    }
  }
  if orientation_landscape && width < height {
    std::mem::swap(&mut width, &mut height);
  }
  Monitor {
    name: Some("OpenHarmony Default Display".to_string()),
    scale_factor: density as f64,
    size: Dimensions {
      width: width as u32,
      height: height as u32,
    },
    position: Position { x: 0, y: 0 },
    video_modes: vec![JsVideoMode {
      size: Dimensions {
        width: width as u32,
        height: height as u32,
      },
      bit_depth: 32,
      refresh_rate: refresh_rate as u16,
    }],
  }
}

fn ohos_arkweb_version() -> Option<i32> {
  let api = ARKWEB_VERSION_API
    .get_or_init(|| unsafe {
      let handle = open_ohos_library(&["libohweb.so", "libohweb.z.so"])?;
      load_ohos_symbol::<GetArkWebEngineVersionFn>(
        handle,
        "OH_NativeArkWeb_GetActiveWebEngineVersion",
      )
    })
    .as_ref()?;
  Some(unsafe { (*api)() })
}

#[napi]
pub fn get_webview_version() -> Result<String> {
  match ohos_arkweb_version() {
    Some(version) => Ok(format!("OpenHarmony ArkWeb engine version {}", version)),
    None => Ok("OpenHarmony ArkWeb (native library unavailable)".to_string()),
  }
}

// ── Shared notification types and callback aliases ───────────────────────────

#[napi(object)]
pub struct NativeNotificationAction {
  pub action: String,
  pub title: String,
  pub icon: Option<String>,
}

#[napi(object)]
pub struct NativeNotificationOptions {
  pub title: String,
  pub body: Option<String>,
  pub icon: Option<String>,
  pub image_path: Option<String>,
  pub image_data: Option<Buffer>,
  pub require_interaction: Option<bool>,
  pub persistent: bool,
  pub actions: Vec<NativeNotificationAction>,
}

#[napi(object)]
pub struct NotificationEventPayload {
  pub event: String,
  pub action: Option<String>,
  pub error: Option<String>,
}

#[napi]
pub type NotificationEventThreadsafeFunction = ThreadsafeFunction<
  NotificationEventPayload,
  (),
  NotificationEventPayload,
  napi::Status,
  true,
  true,
>;

#[napi]
pub type WebviewEventThreadsafeFunction = ThreadsafeFunction<
  WebviewEventPayload,
  (),
  WebviewEventPayload,
  napi::Status,
  true,
  true,
>;

#[napi]
pub type WebviewScriptThreadsafeFunction =
  ThreadsafeFunction<String, (), String, napi::Status, true, true>;

fn emit_notification(
  callback: &NotificationEventThreadsafeFunction,
  event: &str,
  action: Option<String>,
  error: Option<String>,
) {
  let _ = callback.call(
    Ok(NotificationEventPayload {
      event: event.to_string(),
      action,
      error,
    }),
    ThreadsafeFunctionCallMode::NonBlocking,
  );
}

fn image_magic_ok(bytes: &[u8]) -> bool {
  bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a])
    || bytes.starts_with(&[0xff, 0xd8, 0xff])
    || bytes.starts_with(b"GIF8")
    || bytes.starts_with(b"RIFF")
    || bytes.starts_with(&[0x42, 0x4d])
}

fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
  if bytes.len() >= 24 && bytes.starts_with(&[0x89, b'P', b'N', b'G']) && &bytes[12..16] == b"IHDR" {
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    if width > 0 && height > 0 {
      return Some((width, height));
    }
  }
  None
}

#[napi(js_name = "NativeNotification")]
pub struct JsNotification {
  callback: Option<NotificationEventThreadsafeFunction>,
  closed: Cell<bool>,
}

#[napi]
impl JsNotification {
  #[napi(constructor)]
  pub fn new(
    options: NativeNotificationOptions,
    callback: NotificationEventThreadsafeFunction,
  ) -> Result<Self> {
    if let Some(image_data) = options.image_data.as_deref() {
      if !image_magic_ok(image_data) {
        emit_notification(
          &callback,
          "error",
          None,
          Some("Failed to decode notification image: unsupported image data".to_string()),
        );
        return Ok(Self {
          callback: Some(callback),
          closed: Cell::new(false),
        });
      }
    }
    let _ = (
      options.title,
      options.body,
      options.icon,
      options.image_path,
      options.require_interaction,
      options.persistent,
      options.actions,
    );
    emit_notification(&callback, "show", None, None);
    Ok(Self {
      callback: Some(callback),
      closed: Cell::new(false),
    })
  }

  #[napi]
  pub fn close(&self) {
    if self.closed.replace(true) {
      return;
    }
    if let Some(callback) = &self.callback {
      emit_notification(callback, "close", None, None);
    }
  }
}

// ── Tray and WebContext ──────────────────────────────────────────────────────

#[napi(js_name = "TrayIcon")]
pub struct JsTrayIcon;

fn tray_unsupported<T>() -> Result<T> {
  Err(napi::Error::new(
    napi::Status::GenericFailure,
    "System tray icons are not supported on OpenHarmony",
  ))
}

#[napi]
impl JsTrayIcon {
  #[napi(constructor)]
  pub fn new() -> Result<Self> {
    tray_unsupported()
  }

  #[napi(getter)]
  pub fn id(&self) -> String {
    String::new()
  }

  #[napi(js_name = "_onTrayEvent")]
  pub fn on_tray_event(&self, _handler: Option<FunctionRef<TrayEventPayload, ()>>) {}

  #[napi]
  pub fn set_icon(
    &self,
    _icon: Either<&[u8], Vec<u8>>,
    _width: Option<u32>,
    _height: Option<u32>,
  ) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn remove_icon(&self) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn set_menu(&self, _menu: Option<MenuOptions>) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn set_tooltip(&self, _tooltip: Option<String>) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn set_title(&self, _title: Option<String>) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn set_visible(&self, _visible: bool) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn set_icon_as_template(&self, _value: bool) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn set_show_menu_on_left_click(&self, _value: bool) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn set_show_menu_on_right_click(&self, _value: bool) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn show_menu(&self) -> Result<()> {
    tray_unsupported()
  }

  #[napi]
  pub fn rect(&self) -> Option<TrayRect> {
    None
  }

  #[napi]
  pub fn dispose(&self) {}

  #[napi]
  pub fn is_disposed(&self) -> bool {
    true
  }
}

#[napi(object, js_name = "WebContextOptions")]
pub struct WebContextOptions {
  pub data_directory: Option<String>,
  pub allows_automation: Option<bool>,
}

struct ContextShared {
  data_directory: Option<String>,
  allows_automation: bool,
  disposed: bool,
}

#[napi(js_name = "WebContext")]
pub struct JsWebContext {
  state: Rc<RefCell<ContextShared>>,
}

impl JsWebContext {
  fn create(options: Option<WebContextOptions>) -> Self {
    let data_directory = options.as_ref().and_then(|o| o.data_directory.clone());
    let allows_automation = options
      .as_ref()
      .and_then(|o| o.allows_automation)
      .unwrap_or(false);
    Self {
      state: Rc::new(RefCell::new(ContextShared {
        data_directory,
        allows_automation,
        disposed: false,
      })),
    }
  }

  fn dispose_inner(&self) {
    let mut state = self.state.borrow_mut();
    state.disposed = true;
    state.data_directory = None;
  }

  fn is_disposed_inner(&self) -> bool {
    self.state.borrow().disposed
  }
}

#[napi]
impl JsWebContext {
  #[napi(constructor)]
  pub fn new() -> Result<Self> {
    Err(napi::Error::new(
      napi::Status::GenericFailure,
      "WebContext must be created with `app.createWebContext(options)` instead of `new WebContext()`.",
    ))
  }

  #[napi(getter)]
  pub fn data_directory(&self) -> Option<String> {
    let state = self.state.borrow();
    if state.disposed {
      None
    } else {
      state.data_directory.clone()
    }
  }

  #[napi]
  pub fn is_custom_protocol_registered(&self, _scheme: String) -> bool {
    false
  }

  #[napi]
  pub fn set_allows_automation(&mut self, flag: bool) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "WebContext has been disposed",
      ));
    }
    state.allows_automation = flag;
    Ok(())
  }

  #[napi]
  pub fn dispose(&mut self) {
    self.dispose_inner();
  }

  #[napi]
  pub fn is_disposed(&self) -> bool {
    self.is_disposed_inner()
  }
}

// ── Application state and events ─────────────────────────────────────────────

struct AppShared {
  env: Env,
  handler: RefCell<Option<FunctionRef<ApplicationEvent, ()>>>,
  ready: Cell<bool>,
  should_exit: Cell<bool>,
  exit_requested: Cell<bool>,
  global_menu: Cell<bool>,
  windows: RefCell<Vec<Weak<RefCell<WindowShared>>>>,
  contexts: RefCell<Vec<Weak<RefCell<ContextShared>>>>,
}

impl AppShared {
  fn fire(&self, event: &str, custom_menu_event: Option<CustomMenuEvent>) {
    let slot = &self.handler;
    let handler = slot.borrow_mut().take();
    let Some(handler) = handler else {
      return;
    };
    if let Ok(func) = handler.borrow_back(&self.env) {
      let _ = func.call(ApplicationEvent {
        event: event.to_string(),
        custom_menu_event,
      });
    }
    let should_restore = slot.borrow().is_none();
    if should_restore {
      slot.borrow_mut().replace(handler);
    }
  }

  fn mark_ready(&self) {
    if !self.ready.get() {
      self.ready.set(true);
      self.fire(WebviewApplicationEvent::Ready.name(), None);
    }
  }

  fn alive(&self) -> bool {
    !self.should_exit.get() && !self.exit_requested.get()
  }

  fn dispose(&self) {
    if self.should_exit.replace(true) {
      return;
    }
    self.exit_requested.set(true);
    let contexts = std::mem::take(&mut *self.contexts.borrow_mut());
    for context in contexts {
      if let Some(context) = context.upgrade() {
        let mut state = context.borrow_mut();
        state.disposed = true;
        state.data_directory = None;
      }
    }
    let windows = std::mem::take(&mut *self.windows.borrow_mut());
    for window in windows {
      if let Some(window) = window.upgrade() {
        dispose_window_state(&window);
      }
    }
    self.handler.borrow_mut().take();
    self.global_menu.set(false);
  }
}

fn dispose_window_state(window: &Rc<RefCell<WindowShared>>) {
  if window.borrow().disposed {
    return;
  }
  let webviews = {
    let mut state = window.borrow_mut();
    state.disposed = true;
    state.event_handler.borrow_mut().take();
    state.protocols.clear();
    state.pending_protocols.clear();
    std::mem::take(&mut state.webviews)
  };
  for webview in webviews {
    dispose_webview_state(&webview);
  }
}

fn dispose_webview_state(webview: &Rc<RefCell<WebviewShared>>) {
  let mut state = webview.borrow_mut();
  if state.disposed {
    return;
  }
  state.disposed = true;
  state.ipc_handler = None;
  state.event_handler = None;
  state.navigation_handler = None;
  state.new_window_handler = None;
}

#[napi]
pub struct Application {
  shared: Rc<AppShared>,
}

#[napi]
impl Application {
  #[napi(constructor)]
  pub fn new(env: Env, _options: Option<ApplicationOptions>) -> Result<Self> {
    Ok(Self {
      shared: Rc::new(AppShared {
        env,
        handler: RefCell::new(None),
        ready: Cell::new(false),
        should_exit: Cell::new(false),
        exit_requested: Cell::new(false),
        global_menu: Cell::new(false),
        windows: RefCell::new(Vec::new()),
        contexts: RefCell::new(Vec::new()),
      }),
    })
  }

  #[napi]
  pub fn on_event(&mut self, handler: Option<FunctionRef<ApplicationEvent, ()>>) {
    *self.shared.handler.borrow_mut() = handler;
  }

  #[napi]
  pub fn bind(&mut self, handler: Option<FunctionRef<ApplicationEvent, ()>>) {
    self.on_event(handler);
  }

  #[napi]
  pub fn is_ready(&self) -> bool {
    self.shared.ready.get()
  }

  #[napi]
  pub fn exit(&mut self) {
    if self.shared.should_exit.get() || self.shared.exit_requested.get() {
      return;
    }
    self.shared.dispose();
  }

  #[napi]
  pub fn set_dock_icon(&self, _icon: Buffer) -> Result<()> {
    Ok(())
  }

  #[napi]
  pub fn remove_dock_icon(&self) -> Result<()> {
    Ok(())
  }

  #[napi]
  pub fn create_web_context(&mut self, options: Option<WebContextOptions>) -> Result<JsWebContext> {
    if !self.shared.alive() {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Application has been disposed",
      ));
    }
    let context = JsWebContext::create(options);
    self
      .shared
      .contexts
      .borrow_mut()
      .push(Rc::downgrade(&context.state));
    Ok(context)
  }

  #[napi]
  pub fn create_tray_icon(&mut self, _options: TrayIconOptions) -> Result<JsTrayIcon> {
    if !self.shared.alive() {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Application has been disposed",
      ));
    }
    tray_unsupported()
  }

  fn create_window(
    &mut self,
    options: Option<BrowserWindowOptions>,
    child: bool,
  ) -> Result<BrowserWindow> {
    if !self.shared.alive() {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Application has been disposed",
      ));
    }
    let state = Rc::new(RefCell::new(WindowShared::new(
      &self.shared,
      options,
      child,
    )));
    self
      .shared
      .windows
      .borrow_mut()
      .push(Rc::downgrade(&state));
    Ok(BrowserWindow {
      app: Rc::clone(&self.shared),
      state,
    })
  }

  #[napi]
  pub fn create_browser_window(
    &mut self,
    options: Option<BrowserWindowOptions>,
  ) -> Result<BrowserWindow> {
    self.create_window(options, false)
  }

  #[napi]
  pub fn create_child_browser_window(
    &mut self,
    options: Option<BrowserWindowOptions>,
  ) -> Result<BrowserWindow> {
    self.create_window(options, true)
  }

  #[napi]
  pub fn set_menu(&mut self, menu_options: Option<MenuOptions>) -> Result<()> {
    if !self.shared.alive() {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Application has been disposed",
      ));
    }
    self.shared.global_menu.set(menu_options.is_some());
    Ok(())
  }

  #[napi]
  pub fn pump_events(&mut self) -> bool {
    if self.shared.should_exit.get() || self.shared.exit_requested.get() {
      return false;
    }
    self.shared.mark_ready();
    !self.shared.should_exit.get()
  }

  #[napi]
  pub fn run_sync(&mut self) -> Result<()> {
    if self.shared.should_exit.get() || self.shared.exit_requested.get() {
      return Ok(());
    }
    self.shared.mark_ready();
    Ok(())
  }

  #[napi]
  pub fn run(&mut self, _options: Option<ApplicationRunOptions>) -> Result<()> {
    self.pump_events();
    Ok(())
  }
}

impl Drop for Application {
  fn drop(&mut self) {
    self.shared.dispose();
  }
}

// ── BrowserWindow state ──────────────────────────────────────────────────────

static NEXT_WINDOW_ID: AtomicU32 = AtomicU32::new(1);

struct CloseRequestState {
  active: Cell<bool>,
  prevented: Cell<bool>,
}

impl CloseRequestState {
  fn new() -> Self {
    Self {
      active: Cell::new(false),
      prevented: Cell::new(false),
    }
  }

  fn prevent(&self) -> bool {
    if !self.active.get() {
      return false;
    }
    self.prevented.set(true);
    true
  }
}

struct PendingProtocol {
  url: String,
  webview: Rc<RefCell<WebviewShared>>,
}

struct WindowShared {
  id: u32,
  is_child: bool,
  title: String,
  width: u32,
  height: u32,
  min_size: Option<(u32, u32)>,
  max_size: Option<(u32, u32)>,
  x: i32,
  y: i32,
  scale_factor: f64,
  resizable: bool,
  visible: bool,
  decorations: bool,
  closable: bool,
  maximizable: bool,
  minimizable: bool,
  maximized: bool,
  minimized: bool,
  focused: bool,
  always_on_top: bool,
  always_on_bottom: bool,
  content_protection: bool,
  theme: u8,
  fullscreen: Option<u8>,
  has_menu: bool,
  close_state: CloseRequestState,
  disposed: bool,
  event_handler: RefCell<Option<FunctionRef<WindowEventPayload, ()>>>,
  protocols: HashMap<String, FunctionRef<ProtocolRequest, ()>>,
  pending_protocols: HashMap<u32, PendingProtocol>,
  next_protocol_id: u32,
  webviews: Vec<Rc<RefCell<WebviewShared>>>,
  cursor_visible: bool,
  ignore_cursor_events: bool,
  skip_taskbar: bool,
  cursor_x: f64,
  cursor_y: f64,
}

impl WindowShared {
  fn new(
    app: &AppShared,
    options: Option<BrowserWindowOptions>,
    child: bool,
  ) -> Self {
    let opts = options.as_ref();
    let monitor = ohos_monitor();
    let scale_factor = monitor.scale_factor.max(0.1);
    let width = opts
      .and_then(|o| o.width)
      .filter(|v| *v > 0.0)
      .unwrap_or(800.0)
      .round() as u32;
    let height = opts
      .and_then(|o| o.height)
      .filter(|v| *v > 0.0)
      .unwrap_or(600.0)
      .round() as u32;
    let x = opts.and_then(|o| o.x).unwrap_or(0.0).round() as i32;
    let y = opts.and_then(|o| o.y).unwrap_or(0.0).round() as i32;
    let has_menu = opts.and_then(|o| o.menu.as_ref()).is_some()
      || (opts.and_then(|o| o.show_menu) != Some(false) && app.global_menu.get());
    let theme = 2u8; // Theme::System
    let fullscreen = opts.and_then(|o| o.fullscreen.as_ref()).map(|value| match value {
      FullscreenType::Exclusive => 0u8,
      FullscreenType::Borderless => 1u8,
    });
    Self {
      id: NEXT_WINDOW_ID.fetch_add(1, Ordering::Relaxed),
      is_child: child,
      title: opts
        .and_then(|o| o.title.clone())
        .unwrap_or_else(|| "WebviewJS".to_string()),
      width,
      height,
      min_size: None,
      max_size: None,
      x,
      y,
      scale_factor,
      resizable: opts.and_then(|o| o.resizable).unwrap_or(true),
      visible: opts.and_then(|o| o.visible).unwrap_or(true),
      decorations: opts.and_then(|o| o.decorations).unwrap_or(true),
      closable: true,
      maximizable: opts.and_then(|o| o.maximizable).unwrap_or(true),
      minimizable: opts.and_then(|o| o.minimizable).unwrap_or(true),
      maximized: opts.and_then(|o| o.maximized).unwrap_or(false),
      minimized: false,
      focused: opts.and_then(|o| o.focused).unwrap_or(true),
      always_on_top: opts.and_then(|o| o.always_on_top).unwrap_or(false),
      always_on_bottom: opts.and_then(|o| o.always_on_bottom).unwrap_or(false),
      content_protection: opts.and_then(|o| o.content_protection).unwrap_or(false),
      theme,
      fullscreen,
      has_menu,
      close_state: CloseRequestState::new(),
      disposed: false,
      event_handler: RefCell::new(None),
      protocols: HashMap::new(),
      pending_protocols: HashMap::new(),
      next_protocol_id: 0,
      webviews: Vec::new(),
      cursor_visible: true,
      ignore_cursor_events: false,
      skip_taskbar: false,
      cursor_x: 0.0,
      cursor_y: 0.0,
    }
  }

  fn theme_value(&self) -> Theme {
    match self.theme {
      0 => Theme::Light,
      1 => Theme::Dark,
      _ => Theme::System,
    }
  }

  fn fullscreen_value(&self) -> Option<FullscreenType> {
    self.fullscreen.map(|value| match value {
      0 => FullscreenType::Exclusive,
      _ => FullscreenType::Borderless,
    })
  }
}

fn validate_icon(
  icon: Either<&[u8], Vec<u8>>,
  width: Option<u32>,
  height: Option<u32>,
) -> Result<(u32, u32)> {
  let bytes: &[u8] = match &icon {
    Either::A(bytes) => bytes,
    Either::B(bytes) => bytes.as_slice(),
  };
  match (width, height) {
    (Some(width), Some(height)) => {
      if width == 0 || height == 0 || bytes.is_empty() {
        Err(napi::Error::new(
          napi::Status::InvalidArg,
          "icon dimensions and data must not be empty",
        ))
      } else {
        Ok((width, height))
      }
    }
    (Some(width), None) => {
      if width == 0 || bytes.is_empty() {
        Err(napi::Error::new(
          napi::Status::InvalidArg,
          "icon dimensions and data must not be empty",
        ))
      } else {
        Ok((width, width))
      }
    }
    (None, None) => png_dimensions(bytes).ok_or_else(|| {
      napi::Error::new(
        napi::Status::GenericFailure,
        "Failed to decode icon: provide width and height or a PNG image",
      )
    }),
    _ => Err(napi::Error::new(
      napi::Status::InvalidArg,
      "Either width and height must be provided together, or at least width only, or neither",
    )),
  }
}

#[napi]
pub struct BrowserWindow {
  app: Rc<AppShared>,
  state: Rc<RefCell<WindowShared>>,
}

#[napi]
impl BrowserWindow {
  #[napi(js_name = "_registerProtocol")]
  pub fn register_protocol_raw(
    &mut self,
    name: String,
    handler: FunctionRef<ProtocolRequest, ()>,
  ) {
    if self.state.borrow().disposed {
      return;
    }
    self.state.borrow_mut().protocols.insert(name, handler);
  }

  #[napi(js_name = "_completeProtocol")]
  pub fn complete_protocol(&self, id: u32, response: CustomProtocolResponse) -> Result<()> {
    let pending = {
      let mut state = self.state.borrow_mut();
      state.pending_protocols.remove(&id)
    };
    let Some(pending) = pending else {
      return Ok(());
    };
    let _ = (
      response.status_code,
      response.headers,
      response.body,
      response.mime_type,
    );
    let webview = pending.webview;
    if webview.borrow().disposed {
      return Ok(());
    }
    webview.borrow_mut().url = Some(pending.url.clone());
    dispatch_webview_event(
      &webview,
      WebviewEventPayload {
        event: WebviewEventType::PageLoadStarted.name().to_owned(),
        url: Some(pending.url.clone()),
        ..Default::default()
      },
    );
    dispatch_webview_event(
      &webview,
      WebviewEventPayload {
        event: WebviewEventType::PageLoadFinished.name().to_owned(),
        url: Some(pending.url),
        ..Default::default()
      },
    );
    Ok(())
  }

  #[napi]
  pub fn create_webview(
    &mut self,
    _env: Env,
    options: Option<WebviewOptions>,
    web_context: Option<&mut JsWebContext>,
    event_handler: Option<WebviewEventThreadsafeFunction>,
    navigation_handler: Option<FunctionRef<String, bool>>,
    new_window_handler: Option<FunctionRef<WebviewEventPayload, bool>>,
  ) -> Result<JsWebview> {
    if let Some(context) = web_context {
      if context.is_disposed_inner() {
        return Err(napi::Error::new(
          napi::Status::GenericFailure,
          "WebContext has been disposed",
        ));
      }
    }
    let (disposed, window_width, window_height, protocol_names) = {
      let state = self.state.borrow();
      (
        state.disposed,
        state.width,
        state.height,
        state.protocols.keys().cloned().collect::<Vec<_>>(),
      )
    };
    if disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "BrowserWindow has been disposed",
      ));
    }
    let opts = options.as_ref();
    let explicit_bounds = opts
      .map(|o| o.child.unwrap_or(false) || o.x.is_some() || o.y.is_some() || o.width.is_some() || o.height.is_some())
      .unwrap_or(false);
    let default_w = if explicit_bounds { 800.0 } else { window_width as f64 };
    let default_h = if explicit_bounds { 600.0 } else { window_height as f64 };
    let bounds = WebviewBounds {
      x: opts.and_then(|o| o.x).unwrap_or(0.0),
      y: opts.and_then(|o| o.y).unwrap_or(0.0),
      width: opts.and_then(|o| o.width).unwrap_or(default_w),
      height: opts.and_then(|o| o.height).unwrap_or(default_h),
    };
    let initial_url = opts.and_then(|o| o.url.clone());
    let initial_html = opts.and_then(|o| o.html.clone());
    let preload = opts.and_then(|o| o.preload.clone());
    let initial_url = if initial_html.is_some() {
      if initial_url.is_none() {
        Some("about:blank".to_string())
      } else {
        initial_url
      }
    } else {
      initial_url
    };
    let theme = opts
      .and_then(|o| o.theme.as_ref())
      .map(|value| match value {
        Theme::Light => 0u8,
        Theme::Dark => 1u8,
        Theme::System => 2u8,
      })
      .unwrap_or(2);
    let state = Rc::new(RefCell::new(WebviewShared {
      env: self.app.env,
      window: Rc::downgrade(&self.state),
      url: initial_url,
      html: initial_html,
      bounds,
      visible: true,
      zoom: 1.0,
      theme,
      devtools_open: false,
      devtools_enabled: opts.and_then(|o| o.enable_devtools).unwrap_or(true),
      disposed: false,
      ipc_handler: None,
      event_handler: event_handler.map(Arc::new),
      navigation_handler,
      new_window_handler,
      cookies: Vec::new(),
      background_color: (0, 0, 0, 0),
      evaluated_scripts: preload.into_iter().collect(),
      exposed_namespaces: HashMap::new(),
      protocol_names,
    }));
    self.state.borrow_mut().webviews.push(Rc::clone(&state));
    Ok(JsWebview { state })
  }

  #[napi(getter)]
  pub fn is_child(&self) -> bool {
    self.state.borrow().is_child
  }

  #[napi]
  pub fn get_native_handle(&self) -> u64 {
    0
  }

  #[napi]
  pub fn is_focused(&self) -> bool {
    self.state.borrow().focused
  }

  #[napi]
  pub fn is_visible(&self) -> bool {
    self.state.borrow().visible
  }

  #[napi]
  pub fn is_decorated(&self) -> bool {
    self.state.borrow().decorations
  }

  #[napi]
  pub fn is_closable(&self) -> bool {
    self.state.borrow().closable
  }

  #[napi]
  pub fn is_maximizable(&self) -> bool {
    self.state.borrow().maximizable
  }

  #[napi]
  pub fn is_minimizable(&self) -> bool {
    self.state.borrow().minimizable
  }

  #[napi]
  pub fn is_maximized(&self) -> bool {
    self.state.borrow().maximized
  }

  #[napi]
  pub fn is_minimized(&self) -> bool {
    self.state.borrow().minimized
  }

  #[napi]
  pub fn is_resizable(&self) -> bool {
    self.state.borrow().resizable
  }

  #[napi]
  pub fn set_title(&self, title: String) {
    self.state.borrow_mut().title = title;
  }

  #[napi(getter)]
  pub fn get_title(&self) -> String {
    self.state.borrow().title.clone()
  }

  #[napi]
  pub fn set_closable(&self, closable: bool) {
    self.state.borrow_mut().closable = closable;
  }

  #[napi]
  pub fn set_maximizable(&self, maximizable: bool) {
    self.state.borrow_mut().maximizable = maximizable;
  }

  #[napi]
  pub fn set_minimizable(&self, minimizable: bool) {
    self.state.borrow_mut().minimizable = minimizable;
  }

  #[napi]
  pub fn set_resizable(&self, resizable: bool) {
    self.state.borrow_mut().resizable = resizable;
  }

  #[napi]
  pub fn set_size(&self, width: u32, height: u32, logical: Option<bool>) -> Option<Dimensions> {
    let mut state = self.state.borrow_mut();
    let (mut width, mut height) = if logical == Some(true) {
      (
        (width as f64 * state.scale_factor).round().max(1.0) as u32,
        (height as f64 * state.scale_factor).round().max(1.0) as u32,
      )
    } else {
      (width.max(1), height.max(1))
    };
    if let Some((min_width, min_height)) = state.min_size {
      width = width.max(min_width);
      height = height.max(min_height);
    }
    if let Some((max_width, max_height)) = state.max_size {
      width = width.min(max_width);
      height = height.min(max_height);
    }
    state.width = width;
    state.height = height;
    None
  }

  #[napi]
  pub fn set_min_size(&self, width: u32, height: u32, logical: Option<bool>) {
    let mut state = self.state.borrow_mut();
    if width == 0 && height == 0 {
      state.min_size = None;
    } else {
      let (min_width, min_height) = if logical == Some(true) {
        (
          (width as f64 * state.scale_factor).round().max(1.0) as u32,
          (height as f64 * state.scale_factor).round().max(1.0) as u32,
        )
      } else {
        (width.max(1), height.max(1))
      };
      state.min_size = Some((min_width, min_height));
      state.width = state.width.max(min_width);
      state.height = state.height.max(min_height);
    }
  }

  #[napi]
  pub fn get_inner_size(&self, logical: Option<bool>) -> Dimensions {
    let state = self.state.borrow();
    if logical == Some(true) {
      Dimensions {
        width: (state.width as f64 / state.scale_factor).round() as u32,
        height: (state.height as f64 / state.scale_factor).round() as u32,
      }
    } else {
      Dimensions {
        width: state.width,
        height: state.height,
      }
    }
  }

  #[napi]
  pub fn set_max_size(&self, width: u32, height: u32, logical: Option<bool>) {
    let mut state = self.state.borrow_mut();
    if width == 0 && height == 0 {
      state.max_size = None;
    } else {
      let (max_width, max_height) = if logical == Some(true) {
        (
          (width as f64 * state.scale_factor).round().max(1.0) as u32,
          (height as f64 * state.scale_factor).round().max(1.0) as u32,
        )
      } else {
        (width.max(1), height.max(1))
      };
      state.max_size = Some((max_width, max_height));
      state.width = state.width.min(max_width);
      state.height = state.height.min(max_height);
    }
  }

  #[napi]
  pub fn get_outer_size(&self, logical: Option<bool>) -> Dimensions {
    self.get_inner_size(logical)
  }

  #[napi]
  pub fn open_file_dialog(&self, _options: Option<FileDialogOptions>) -> Result<Vec<String>> {
    Ok(Vec::new())
  }

  #[napi]
  pub fn id(&self) -> u32 {
    self.state.borrow().id
  }

  #[napi]
  pub fn has_menu(&self) -> bool {
    self.state.borrow().has_menu
  }

  #[napi]
  pub fn dispose(&mut self) {
    dispose_window_state(&self.state);
  }

  #[napi]
  pub fn is_disposed(&self) -> bool {
    self.state.borrow().disposed
  }

  #[napi(js_name = "_preventClose")]
  pub fn prevent_close(&self) -> bool {
    self.state.borrow().close_state.prevent()
  }

  #[napi(js_name = "_onWindowEvent")]
  pub fn on_window_event(&self, handler: Option<FunctionRef<WindowEventPayload, ()>>) {
    *self.state.borrow().event_handler.borrow_mut() = handler;
  }

  #[napi(getter)]
  pub fn get_theme(&self) -> Theme {
    self.state.borrow().theme_value()
  }

  #[napi]
  pub fn set_theme(&self, theme: Theme) {
    self.state.borrow_mut().theme = match theme {
      Theme::Light => 0,
      Theme::Dark => 1,
      Theme::System => 2,
    };
  }

  #[napi]
  pub fn set_window_icon(
    &self,
    icon: Either<&[u8], Vec<u8>>,
    width: Option<u32>,
    height: Option<u32>,
  ) -> Result<()> {
    validate_icon(icon, width, height)?;
    Ok(())
  }

  #[napi]
  pub fn remove_window_icon(&self) {}

  #[napi]
  pub fn set_enable(&self, _enabled: bool) {}

  #[napi]
  pub fn set_taskbar_icon(
    &self,
    icon: Either<&[u8], Vec<u8>>,
    width: Option<u32>,
    height: Option<u32>,
  ) -> Result<()> {
    validate_icon(icon, width, height)?;
    Ok(())
  }

  #[napi]
  pub fn remove_taskbar_icon(&self) {}

  #[napi]
  pub fn set_undecorated_shadow(&self, _shadow: bool) {}

  #[napi]
  pub fn get_native_handle_any_thread(&self) -> u64 {
    0
  }

  #[napi]
  pub fn simple_fullscreen(&self) -> bool {
    false
  }

  #[napi]
  pub fn set_simple_fullscreen(&self, _fullscreen: bool) -> bool {
    false
  }

  #[napi]
  pub fn has_shadow(&self) -> bool {
    false
  }

  #[napi]
  pub fn set_has_shadow(&self, _value: bool) {}

  #[napi]
  pub fn set_tabbing_identifier(&self, _identifier: String) {}

  #[napi]
  pub fn tabbing_identifier(&self) -> String {
    String::new()
  }

  #[napi]
  pub fn is_document_edited(&self) -> bool {
    false
  }

  #[napi]
  pub fn set_document_edited(&self, _edited: bool) {}

  #[napi]
  pub fn get_wayland_surface(&self) -> u64 {
    0
  }

  #[napi]
  pub fn set_ios_scale_factor(&self, _value: f64) {}

  #[napi]
  pub fn set_valid_orientations(&self, _value: IosValidOrientations) {}

  #[napi]
  pub fn set_prefers_home_indicator_hidden(&self, _value: bool) {}

  #[napi]
  pub fn set_preferred_screen_edges_deferring_system_gestures(&self, _edges: u8) {}

  #[napi]
  pub fn set_prefers_status_bar_hidden(&self, _value: bool) {}

  #[napi]
  pub fn android_content_rect(&self) -> AndroidContentRect {
    AndroidContentRect {
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
    }
  }

  #[napi]
  pub fn android_config(&self) -> String {
    String::new()
  }

  #[napi]
  pub fn set_visible(&self, visible: bool) {
    self.state.borrow_mut().visible = visible;
  }

  #[napi]
  pub fn set_progress_bar(&self, _state: JsProgressBar) {}

  #[napi]
  pub fn set_maximized(&self, value: bool) {
    let mut state = self.state.borrow_mut();
    state.maximized = value;
    if value {
      state.minimized = false;
    }
  }

  #[napi]
  pub fn set_minimized(&self, value: bool) {
    let mut state = self.state.borrow_mut();
    state.minimized = value;
    if value {
      state.maximized = false;
    }
  }

  #[napi]
  pub fn focus(&self) {
    self.state.borrow_mut().focused = true;
  }

  #[napi]
  pub fn start_dragging(&self) -> Result<()> {
    if self.state.borrow().disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "BrowserWindow has been disposed",
      ));
    }
    Err(napi::Error::new(
      napi::Status::GenericFailure,
      "startDragging() is not supported on OpenHarmony",
    ))
  }

  #[napi]
  pub fn get_available_monitors(&self) -> Vec<Monitor> {
    vec![ohos_monitor()]
  }

  #[napi]
  pub fn get_current_monitor(&self) -> Option<Monitor> {
    Some(ohos_monitor())
  }

  #[napi]
  pub fn get_primary_monitor(&self) -> Option<Monitor> {
    Some(ohos_monitor())
  }

  #[napi]
  pub fn get_monitor_from_point(&self, x: f64, y: f64) -> Option<Monitor> {
    let monitor = ohos_monitor();
    let inside = x >= monitor.position.x as f64
      && y >= monitor.position.y as f64
      && x <= (monitor.position.x as u32 + monitor.size.width) as f64
      && y <= (monitor.position.y as u32 + monitor.size.height) as f64;
    if inside {
      Some(monitor)
    } else {
      None
    }
  }

  #[napi]
  pub fn set_content_protection(&self, enabled: bool) {
    self.state.borrow_mut().content_protection = enabled;
  }

  #[napi]
  pub fn set_always_on_top(&self, enabled: bool) {
    let mut state = self.state.borrow_mut();
    state.always_on_top = enabled;
    if enabled {
      state.always_on_bottom = false;
    }
  }

  #[napi]
  pub fn set_always_on_bottom(&self, enabled: bool) {
    let mut state = self.state.borrow_mut();
    state.always_on_bottom = enabled;
    if enabled {
      state.always_on_top = false;
    }
  }

  #[napi]
  pub fn set_decorations(&self, enabled: bool) {
    self.state.borrow_mut().decorations = enabled;
  }

  #[napi(getter)]
  pub fn fullscreen(&self) -> Option<FullscreenType> {
    self.state.borrow().fullscreen_value()
  }

  #[napi]
  pub fn set_fullscreen(&self, fullscreen_type: Option<FullscreenType>) {
    self.state.borrow_mut().fullscreen = fullscreen_type.map(|value| match value {
      FullscreenType::Exclusive => 0,
      FullscreenType::Borderless => 1,
    });
  }

  #[napi]
  pub fn close(&mut self) {
    self.dispose();
  }

  #[napi]
  pub fn hide(&self) {
    self.state.borrow_mut().visible = false;
  }

  #[napi]
  pub fn show(&self) {
    self.state.borrow_mut().visible = true;
  }

  #[napi]
  pub fn set_position(&self, x: i32, y: i32, logical: Option<bool>) {
    let mut state = self.state.borrow_mut();
    if logical == Some(true) {
      state.x = (x as f64 * state.scale_factor).round() as i32;
      state.y = (y as f64 * state.scale_factor).round() as i32;
    } else {
      state.x = x;
      state.y = y;
    }
  }

  #[napi]
  pub fn get_position(&self, logical: Option<bool>) -> Position {
    let state = self.state.borrow();
    if logical == Some(true) {
      Position {
        x: (state.x as f64 / state.scale_factor).round() as i32,
        y: (state.y as f64 / state.scale_factor).round() as i32,
      }
    } else {
      Position {
        x: state.x,
        y: state.y,
      }
    }
  }

  #[napi]
  pub fn center(&self) {
    let monitor = ohos_monitor();
    let mut state = self.state.borrow_mut();
    state.x = monitor.position.x + (monitor.size.width as i32 - state.width as i32) / 2;
    state.y = monitor.position.y + (monitor.size.height as i32 - state.height as i32) / 2;
  }

  #[napi(getter)]
  pub fn width(&self) -> u32 {
    self.state.borrow().width
  }

  #[napi(getter)]
  pub fn height(&self) -> u32 {
    self.state.borrow().height
  }

  #[napi(getter)]
  pub fn x(&self) -> i32 {
    self.state.borrow().x
  }

  #[napi(getter)]
  pub fn y(&self) -> i32 {
    self.state.borrow().y
  }

  #[napi]
  pub fn scale_factor(&self) -> f64 {
    self.state.borrow().scale_factor
  }

  #[napi]
  pub fn set_cursor(&self, _cursor: CursorType) {}

  #[napi]
  pub fn set_cursor_visible(&self, visible: bool) {
    self.state.borrow_mut().cursor_visible = visible;
  }

  #[napi]
  pub fn set_cursor_position(&self, x: f64, y: f64) -> Result<()> {
    let mut state = self.state.borrow_mut();
    state.cursor_x = x;
    state.cursor_y = y;
    Ok(())
  }

  #[napi]
  pub fn get_cursor_position(&self, logical: Option<bool>) -> Result<Position> {
    let state = self.state.borrow();
    if logical == Some(true) {
      Ok(Position {
        x: (state.cursor_x / state.scale_factor).round() as i32,
        y: (state.cursor_y / state.scale_factor).round() as i32,
      })
    } else {
      Ok(Position {
        x: state.cursor_x.round() as i32,
        y: state.cursor_y.round() as i32,
      })
    }
  }

  #[napi]
  pub fn set_ignore_cursor_events(&self, ignore: bool) -> Result<()> {
    let mut state = self.state.borrow_mut();
    state.ignore_cursor_events = ignore;
    Ok(())
  }

  #[napi]
  pub fn set_skip_taskbar(&self, skip: bool) {
    self.state.borrow_mut().skip_taskbar = skip;
  }

  #[napi]
  pub fn request_redraw(&self) {}
}

// ── Webview state ────────────────────────────────────────────────────────────

struct WebviewShared {
  env: Env,
  window: Weak<RefCell<WindowShared>>,
  url: Option<String>,
  html: Option<String>,
  bounds: WebviewBounds,
  visible: bool,
  zoom: f64,
  theme: u8,
  devtools_open: bool,
  devtools_enabled: bool,
  disposed: bool,
  ipc_handler: Option<FunctionRef<IpcMessage, ()>>,
  event_handler: Option<Arc<WebviewEventThreadsafeFunction>>,
  navigation_handler: Option<FunctionRef<String, bool>>,
  new_window_handler: Option<FunctionRef<WebviewEventPayload, bool>>,
  cookies: Vec<WebviewCookie>,
  background_color: (u8, u8, u8, u8),
  evaluated_scripts: Vec<String>,
  exposed_namespaces: HashMap<String, Vec<String>>,
  protocol_names: Vec<String>,
}

fn dispatch_webview_event(webview: &Rc<RefCell<WebviewShared>>, payload: WebviewEventPayload) {
  let handler = webview.borrow().event_handler.clone();
  if let Some(handler) = handler {
    let _ = handler.call(Ok(payload), ThreadsafeFunctionCallMode::NonBlocking);
  }
}

fn call_navigation_handler(webview: &Rc<RefCell<WebviewShared>>, url: &str) -> bool {
  let handler = webview.borrow_mut().navigation_handler.take();
  let Some(handler) = handler else {
    return true;
  };
  let env = webview.borrow().env;
  let allowed = handler
    .borrow_back(&env)
    .ok()
    .and_then(|func| func.call(url.to_string()).ok())
    .unwrap_or(true);
  let mut state = webview.borrow_mut();
  if state.navigation_handler.is_none() && !state.disposed {
    state.navigation_handler = Some(handler);
  }
  allowed
}

fn scheme_of(url: &str) -> Option<&str> {
  url.split_once("://").map(|(scheme, _)| scheme)
}

fn navigate(
  webview: &Rc<RefCell<WebviewShared>>,
  url: String,
  headers: Vec<HeaderData>,
) -> Result<()> {
  if webview.borrow().disposed {
    return Err(napi::Error::new(
      napi::Status::GenericFailure,
      "Webview has been disposed",
    ));
  }
  dispatch_webview_event(
    webview,
    WebviewEventPayload {
      event: WebviewEventType::NavigationStarted.name().to_owned(),
      url: Some(url.clone()),
      target: Some("current".to_owned()),
      ..Default::default()
    },
  );
  if !call_navigation_handler(webview, &url) {
    return Ok(());
  }
  let protocol_names = webview.borrow().protocol_names.clone();
  let is_protocol = scheme_of(&url)
    .map(|scheme| protocol_names.iter().any(|name| name == scheme))
    .unwrap_or(false);
  if is_protocol {
    let window = webview.borrow().window.upgrade().ok_or_else(|| {
      napi::Error::new(napi::Status::GenericFailure, "BrowserWindow is unavailable")
    })?;
    let handler = {
      let scheme = scheme_of(&url).unwrap_or_default().to_string();
      let mut state = window.borrow_mut();
      let id = state.next_protocol_id;
      state.next_protocol_id = state.next_protocol_id.wrapping_add(1);
      state.pending_protocols.insert(
        id,
        PendingProtocol {
          url: url.clone(),
          webview: Rc::clone(webview),
        },
      );
      let handler = state.protocols.remove(&scheme);
      (id, scheme, handler)
    };
    let (id, scheme, handler) = handler;
    if let Some(handler) = handler {
      let env = webview.borrow().env;
      let request = ProtocolRequest {
        id,
        url: url.clone(),
        method: "GET".to_string(),
        headers,
        body: Vec::new().into(),
      };
      let result = handler
        .borrow_back(&env)
        .ok()
        .and_then(|func| func.call(request).ok());
      let mut state = window.borrow_mut();
      if !state.protocols.contains_key(&scheme) {
        // A re-entrant registration replaced the handler; keep the new one.
        state.protocols.insert(scheme, handler);
      }
      if result.is_none() {
        state.pending_protocols.remove(&id);
      }
    } else {
      let mut state = window.borrow_mut();
      state.pending_protocols.remove(&id);
    }
    return Ok(());
  }
  webview.borrow_mut().url = Some(url.clone());
  dispatch_webview_event(
    webview,
    WebviewEventPayload {
      event: WebviewEventType::PageLoadStarted.name().to_owned(),
      url: Some(url.clone()),
      ..Default::default()
    },
  );
  dispatch_webview_event(
    webview,
    WebviewEventPayload {
      event: WebviewEventType::PageLoadFinished.name().to_owned(),
      url: Some(url),
      ..Default::default()
    },
  );
  Ok(())
}

fn cookie_matches_url(cookie: &WebviewCookie, url: &str) -> bool {
  let Some((_, rest)) = url.split_once("://") else {
    return true;
  };
  let host = rest.split('/').next().unwrap_or(rest).split(':').next().unwrap_or(rest);
  let path = rest.find('/').map(|index| &rest[index..]).unwrap_or("/");
  let domain_ok = cookie.domain.as_deref().map_or(true, |domain| {
    let domain = domain.trim_start_matches('.');
    host == domain || host.ends_with(&format!(".{domain}"))
  });
  let path_ok = cookie
    .path
    .as_deref()
    .map_or(true, |cookie_path| path.starts_with(cookie_path));
  domain_ok && path_ok
}

#[napi(js_name = "Webview")]
pub struct JsWebview {
  state: Rc<RefCell<WebviewShared>>,
}

#[napi]
impl JsWebview {
  #[napi(constructor)]
  pub fn new() -> Result<Self> {
    Err(napi::Error::new(
      napi::Status::GenericFailure,
      "Webview constructor is not directly supported",
    ))
  }

  #[napi]
  pub fn on_ipc_message(&mut self, handler: Option<FunctionRef<IpcMessage, ()>>) {
    self.state.borrow_mut().ipc_handler = handler;
  }

  #[napi]
  pub fn dispose(&mut self) {
    dispose_webview_state(&self.state);
  }

  #[napi]
  pub fn is_disposed(&self) -> bool {
    self.state.borrow().disposed
  }

  #[napi(js_name = "_exposeInternal")]
  pub fn expose_internal(
    &mut self,
    name: String,
    statics_json: String,
    func_names: Vec<String>,
  ) -> Result<()> {
    if self.state.borrow().disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    if name.is_empty() {
      return Err(napi::Error::new(
        napi::Status::InvalidArg,
        "expose(): name must not be empty",
      ));
    }
    let statics: serde_json::Value = serde_json::from_str(&statics_json).map_err(|error| {
      napi::Error::new(
        napi::Status::InvalidArg,
        format!("expose(): statics must be valid JSON: {error}"),
      )
    })?;
    if !statics.is_object() {
      return Err(napi::Error::new(
        napi::Status::InvalidArg,
        "expose(): statics must be a JSON object",
      ));
    }
    for function in &func_names {
      if function.is_empty() {
        return Err(napi::Error::new(
          napi::Status::InvalidArg,
          "expose(): function names must not be empty",
        ));
      }
    }
    let name_json = serde_json::to_string(&name)
      .map_err(|error| napi::Error::new(napi::Status::GenericFailure, error.to_string()))?;
    let funcs_json = serde_json::to_string(&func_names)
      .map_err(|error| napi::Error::new(napi::Status::GenericFailure, error.to_string()))?;
    let config_json = format!(
      r#"{{"name":{name},"statics":{statics},"funcs":{funcs}}}"#,
      name = name_json,
      statics = statics_json,
      funcs = funcs_json,
    );
    let script =
      include_str!("scripts/expose_script.js").replace("__WEBVIEWJS_EXPOSE_CONFIG__", &config_json);
    let mut state = self.state.borrow_mut();
    state.evaluated_scripts.push(script);
    state
      .exposed_namespaces
      .insert(name, func_names);
    Ok(())
  }

  #[napi]
  pub fn print(&self) -> Result<()> {
    Ok(())
  }

  #[napi]
  pub fn zoom(&self, scale_factor: f64) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    state.zoom = scale_factor;
    Ok(())
  }

  #[napi]
  pub fn set_theme(&self, theme: Theme) -> Result<()> {
    let mut state = self.state.borrow_mut();
    state.theme = match theme {
      Theme::Light => 0,
      Theme::Dark => 1,
      Theme::System => 2,
    };
    Ok(())
  }

  #[napi]
  pub fn set_webview_visibility(&self, visible: bool) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    state.visible = visible;
    Ok(())
  }

  #[napi]
  pub fn is_devtools_open(&self) -> bool {
    self.state.borrow().devtools_open
  }

  #[napi]
  pub fn open_devtools(&self) {
    let mut state = self.state.borrow_mut();
    if state.devtools_enabled {
      state.devtools_open = true;
    }
  }

  #[napi]
  pub fn close_devtools(&self) {
    self.state.borrow_mut().devtools_open = false;
  }

  #[napi]
  pub fn load_url(&self, url: String) -> Result<()> {
    let state = Rc::clone(&self.state);
    navigate(&state, url, Vec::new())
  }

  #[napi]
  pub fn load_html(&self, html: String) -> Result<()> {
    let state = Rc::clone(&self.state);
    if state.borrow().disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    state.borrow_mut().html = Some(html);
    navigate(&state, "about:blank".to_string(), Vec::new())
  }

  #[napi]
  pub fn evaluate_script(&self, js: String) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    state.evaluated_scripts.push(js);
    Ok(())
  }

  #[napi]
  pub fn evaluate_script_with_callback(
    &self,
    js: String,
    callback: WebviewScriptThreadsafeFunction,
  ) -> Result<()> {
    {
      let mut state = self.state.borrow_mut();
      if state.disposed {
        return Err(napi::Error::new(
          napi::Status::GenericFailure,
          "Webview has been disposed",
        ));
      }
      state.evaluated_scripts.push(js);
    }
    let _ = callback.call(Ok("undefined".to_string()), ThreadsafeFunctionCallMode::NonBlocking);
    Ok(())
  }

  #[napi]
  pub fn reload(&self) -> Result<()> {
    let state = Rc::clone(&self.state);
    if state.borrow().disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    let url = state.borrow().url.clone();
    let Some(url) = url else {
      return Ok(());
    };
    dispatch_webview_event(
      &state,
      WebviewEventPayload {
        event: WebviewEventType::PageLoadStarted.name().to_owned(),
        url: Some(url.clone()),
        ..Default::default()
      },
    );
    dispatch_webview_event(
      &state,
      WebviewEventPayload {
        event: WebviewEventType::PageLoadFinished.name().to_owned(),
        url: Some(url),
        ..Default::default()
      },
    );
    Ok(())
  }

  #[napi]
  pub fn url(&self) -> Option<String> {
    self.state.borrow().url.clone()
  }

  #[napi(getter)]
  pub fn width(&self) -> Option<f64> {
    Some(self.state.borrow().bounds.width)
  }

  #[napi(getter)]
  pub fn height(&self) -> Option<f64> {
    Some(self.state.borrow().bounds.height)
  }

  #[napi(getter)]
  pub fn x(&self) -> Option<f64> {
    Some(self.state.borrow().bounds.x)
  }

  #[napi(getter)]
  pub fn y(&self) -> Option<f64> {
    Some(self.state.borrow().bounds.y)
  }

  #[napi]
  pub fn load_url_with_headers(&self, url: String, headers: Vec<HeaderData>) -> Result<()> {
    let state = Rc::clone(&self.state);
    navigate(&state, url, headers)
  }

  #[napi]
  pub fn get_cookies(&self, url: Option<String>) -> Result<Vec<WebviewCookie>> {
    let state = self.state.borrow();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    Ok(state
      .cookies
      .iter()
      .filter(|cookie| url.as_deref().map_or(true, |value| cookie_matches_url(cookie, value)))
      .map(|cookie| WebviewCookie {
        name: cookie.name.clone(),
        value: cookie.value.clone(),
        domain: cookie.domain.clone(),
        path: cookie.path.clone(),
        http_only: cookie.http_only,
        secure: cookie.secure,
        same_site: cookie.same_site.clone(),
      })
      .collect())
  }

  #[napi]
  pub fn set_cookie(&self, cookie: WebviewCookie) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    if cookie.name.is_empty() {
      return Err(napi::Error::new(
        napi::Status::InvalidArg,
        "Cookie name must not be empty",
      ));
    }
    let position = state.cookies.iter().position(|existing| {
      existing.name == cookie.name
        && existing.domain == cookie.domain
        && existing.path == cookie.path
    });
    if let Some(index) = position {
      state.cookies[index] = cookie;
    } else {
      state.cookies.push(cookie);
    }
    Ok(())
  }

  #[napi]
  pub fn delete_cookie(
    &self,
    name: String,
    domain: Option<String>,
    path: Option<String>,
  ) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    state.cookies.retain(|cookie| {
      let name_matches = cookie.name == name;
      let domain_matches = domain.as_ref().map_or(true, |value| cookie.domain.as_ref() == Some(value));
      let path_matches = path.as_ref().map_or(true, |value| cookie.path.as_ref() == Some(value));
      !(name_matches && domain_matches && path_matches)
    });
    Ok(())
  }

  #[napi]
  pub fn clear_all_browsing_data(&self) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    state.cookies.clear();
    Ok(())
  }

  #[napi]
  pub fn set_background_color(&self, r: u8, g: u8, b: u8, a: u8) -> Result<()> {
    self.state.borrow_mut().background_color = (r, g, b, a);
    Ok(())
  }

  #[napi]
  pub fn get_bounds(&self) -> Option<WebviewBounds> {
    let state = self.state.borrow();
    Some(WebviewBounds {
      x: state.bounds.x,
      y: state.bounds.y,
      width: state.bounds.width,
      height: state.bounds.height,
    })
  }

  #[napi]
  pub fn set_bounds(&self, bounds: WebviewBounds) -> Result<()> {
    let mut state = self.state.borrow_mut();
    if state.disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    if bounds.width < 0.0 || bounds.height < 0.0 {
      return Err(napi::Error::new(
        napi::Status::InvalidArg,
        "Webview bounds must not be negative",
      ));
    }
    state.bounds = bounds;
    Ok(())
  }

  #[napi]
  pub fn focus(&self) -> Result<()> {
    if self.state.borrow().disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    Ok(())
  }

  #[napi]
  pub fn focus_parent(&self) -> Result<()> {
    if self.state.borrow().disposed {
      return Err(napi::Error::new(
        napi::Status::GenericFailure,
        "Webview has been disposed",
      ));
    }
    if let Some(window) = self.state.borrow().window.upgrade() {
      window.borrow_mut().focused = true;
    }
    Ok(())
  }
}
