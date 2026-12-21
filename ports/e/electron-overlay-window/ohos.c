#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include <dlfcn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "overlay_window.h"
#include "window_manager/oh_display_manager.h"
#include "window_manager/oh_window_comm.h"

#define OW_OHOS_POLL_NS 50000000L

typedef int32_t (*get_all_main_window_info_fn)(
    WindowManager_MainWindowInfo** info_list,
    size_t* info_size);
typedef void (*release_all_main_window_info_fn)(
    WindowManager_MainWindowInfo* info_list);
typedef int32_t (*get_window_properties_fn)(
    int32_t window_id,
    WindowManager_WindowProperties* properties);
typedef int32_t (*get_all_window_layout_info_fn)(
    int64_t display_id,
    WindowManager_Rect** layout_list,
    size_t* layout_size);
typedef void (*release_all_window_layout_info_fn)(
    WindowManager_Rect* layout_list);
typedef int32_t (*show_window_fn)(int32_t window_id);
typedef int32_t (*set_window_bool_fn)(int32_t window_id, bool value);
typedef NativeDisplayManager_ErrorCode (*get_default_display_id_fn)(
    uint64_t* display_id);

struct ohos_window_manager_api {
  void* handle;
  bool loaded;
  get_all_main_window_info_fn get_all_main_window_info;
  release_all_main_window_info_fn release_all_main_window_info;
  get_window_properties_fn get_window_properties;
  get_all_window_layout_info_fn get_all_window_layout_info;
  release_all_window_layout_info_fn release_all_window_layout_info;
  show_window_fn show_window;
  set_window_bool_fn set_window_focusable;
  set_window_bool_fn set_window_touchable;
};

struct ohos_display_manager_api {
  void* handle;
  bool loaded;
  get_default_display_id_fn get_default_display_id;
};

struct ow_target_window {
  char* title;
  int32_t window_id;
  bool is_focused;
  bool is_fullscreen;
  bool has_bounds;
  struct ow_window_bounds bounds;
};

struct ow_overlay_window {
  int32_t window_id;
};

struct ohos_window_entry {
  int32_t window_id;
  bool showing;
  const char* label;
  bool has_properties;
  bool is_fullscreen;
  struct ow_window_bounds bounds;
  size_t layout_rank;
};

static struct ow_target_window target_info = {
  .title = NULL,
  .window_id = 0,
  .is_focused = false,
  .is_fullscreen = false,
  .has_bounds = false,
  .bounds = {0, 0, 0, 0}
};

static struct ow_overlay_window overlay_info = {
  .window_id = 0
};

static struct ohos_window_manager_api window_manager_api;
static struct ohos_display_manager_api display_manager_api;
static uv_once_t ohos_api_once = UV_ONCE_INIT;

#define LOAD_SYMBOL(handle, name, target) \
  do { \
    void* symbol = dlsym((handle), (name)); \
    if (symbol != NULL) { \
      memcpy(&(target), &symbol, sizeof(symbol)); \
    } \
  } while (0)

static void* open_first_library(const char* env_name, const char* const* defaults, size_t count) {
  const char* configured = getenv(env_name);
  if (configured != NULL && configured[0] != '\0') {
    void* handle = dlopen(configured, RTLD_NOW | RTLD_LOCAL);
    if (handle != NULL) return handle;
  }
  for (size_t i = 0; i < count; i++) {
    void* handle = dlopen(defaults[i], RTLD_NOW | RTLD_LOCAL);
    if (handle != NULL) return handle;
  }
  return NULL;
}

static void load_ohos_apis_once(void) {
  static const char* const window_manager_names[] = {
    "libnative_window_manager.so",
    "libnative_window_manager.z.so",
    "/system/lib64/libnative_window_manager.so",
    "/system/lib64/libnative_window_manager.z.so"
  };
  static const char* const display_manager_names[] = {
    "libnative_display_manager.so",
    "libnative_display_manager.z.so",
    "/system/lib64/libnative_display_manager.so",
    "/system/lib64/libnative_display_manager.z.so"
  };

  void* handle = open_first_library(
      "OHOS_WINDOW_MANAGER_LIBRARY",
      window_manager_names,
      sizeof(window_manager_names) / sizeof(window_manager_names[0]));
  if (handle != NULL) {
    window_manager_api.handle = handle;
    LOAD_SYMBOL(handle, "OH_WindowManager_GetAllMainWindowInfo",
                window_manager_api.get_all_main_window_info);
    LOAD_SYMBOL(handle, "OH_WindowManager_ReleaseAllMainWindowInfo",
                window_manager_api.release_all_main_window_info);
    LOAD_SYMBOL(handle, "OH_WindowManager_GetWindowProperties",
                window_manager_api.get_window_properties);
    LOAD_SYMBOL(handle, "OH_WindowManager_GetAllWindowLayoutInfoList",
                window_manager_api.get_all_window_layout_info);
    LOAD_SYMBOL(handle, "OH_WindowManager_ReleaseAllWindowLayoutInfoList",
                window_manager_api.release_all_window_layout_info);
    LOAD_SYMBOL(handle, "OH_WindowManager_ShowWindow",
                window_manager_api.show_window);
    LOAD_SYMBOL(handle, "OH_WindowManager_SetWindowFocusable",
                window_manager_api.set_window_focusable);
    LOAD_SYMBOL(handle, "OH_WindowManager_SetWindowTouchable",
                window_manager_api.set_window_touchable);
    window_manager_api.loaded =
        window_manager_api.get_all_main_window_info != NULL &&
        window_manager_api.release_all_main_window_info != NULL;
  }

  handle = open_first_library(
      "OHOS_DISPLAY_MANAGER_LIBRARY",
      display_manager_names,
      sizeof(display_manager_names) / sizeof(display_manager_names[0]));
  if (handle != NULL) {
    display_manager_api.handle = handle;
    LOAD_SYMBOL(handle, "OH_NativeDisplayManager_GetDefaultDisplayId",
                display_manager_api.get_default_display_id);
    display_manager_api.loaded =
        display_manager_api.get_default_display_id != NULL;
  }
}

static struct ohos_window_manager_api* window_manager(void) {
  uv_once(&ohos_api_once, load_ohos_apis_once);
  if (!window_manager_api.loaded) {
    return NULL;
  }
  return &window_manager_api;
}

static bool default_display_id(uint64_t* display_id) {
  uv_once(&ohos_api_once, load_ohos_apis_once);
  if (!display_manager_api.loaded) {
    return false;
  }
  uint64_t value = 0;
  if (display_manager_api.get_default_display_id(&value) != 0) {
    return false;
  }
  *display_id = value;
  return true;
}

static bool bounds_equal(
    const struct ow_window_bounds* left,
    const struct ow_window_bounds* right) {
  return left->x == right->x && left->y == right->y &&
      left->width == right->width && left->height == right->height;
}

static struct ow_window_bounds rect_to_bounds(WindowManager_Rect rect) {
  struct ow_window_bounds bounds = {
    .x = rect.posX,
    .y = rect.posY,
    .width = rect.width,
    .height = rect.height
  };
  return bounds;
}

static void apply_layout_ranks(
    struct ohos_window_manager_api* api,
    struct ohos_window_entry* entries,
    size_t count) {
  for (size_t i = 0; i < count; i++) {
    entries[i].layout_rank = (size_t)-1;
  }
  if (api->get_all_window_layout_info == NULL ||
      api->release_all_window_layout_info == NULL) {
    return;
  }

  uint64_t display_id = 0;
  if (!default_display_id(&display_id)) {
    display_id = 0;
  }
  WindowManager_Rect* layout_list = NULL;
  size_t layout_size = 0;
  int32_t result = api->get_all_window_layout_info(
      (int64_t)display_id, &layout_list, &layout_size);
  if (result != 0 || layout_list == NULL || layout_size == 0) {
    if (layout_list != NULL) {
      api->release_all_window_layout_info(layout_list);
    }
    return;
  }

  for (size_t i = 0; i < count; i++) {
    if (!entries[i].has_properties) continue;
    for (size_t j = 0; j < layout_size; j++) {
      WindowManager_Rect rect = layout_list[j];
      if (rect.posX == entries[i].bounds.x &&
          rect.posY == entries[i].bounds.y &&
          rect.width == entries[i].bounds.width &&
          rect.height == entries[i].bounds.height) {
        entries[i].layout_rank = j;
        break;
      }
    }
  }
  api->release_all_window_layout_info(layout_list);
}

static int select_active_index(
    const struct ohos_window_entry* entries,
    size_t count) {
  int active = -1;
  for (size_t i = 0; i < count; i++) {
    if (!entries[i].showing) continue;
    if (active < 0) {
      active = (int)i;
      continue;
    }
    if (entries[i].layout_rank < entries[active].layout_rank) {
      active = (int)i;
    }
  }
  return active;
}

static void emit_event(enum ow_event_type type) {
  struct ow_event event;
  memset(&event, 0, sizeof(event));
  event.type = type;
  ow_emit_event(&event);
}

static void emit_attach(
    const struct ohos_window_entry* entry) {
  struct ow_event event;
  memset(&event, 0, sizeof(event));
  event.type = OW_ATTACH;
  event.data.attach.has_access = -1;
  event.data.attach.is_fullscreen = -1;
  event.data.attach.bounds = entry->bounds;
  if (entry->is_fullscreen != target_info.is_fullscreen) {
    target_info.is_fullscreen = entry->is_fullscreen;
    event.data.attach.is_fullscreen = entry->is_fullscreen ? 1 : 0;
  }
  ow_emit_event(&event);
}

static void emit_moveresize(const struct ow_window_bounds* bounds) {
  struct ow_event event;
  memset(&event, 0, sizeof(event));
  event.type = OW_MOVERESIZE;
  event.data.moveresize.bounds = *bounds;
  ow_emit_event(&event);
}

static void emit_fullscreen(bool is_fullscreen) {
  struct ow_event event;
  memset(&event, 0, sizeof(event));
  event.type = OW_FULLSCREEN;
  event.data.fullscreen.is_fullscreen = is_fullscreen;
  ow_emit_event(&event);
}

static void poll_windows(void) {
  struct ohos_window_manager_api* api = window_manager();
  if (api == NULL) return;

  WindowManager_MainWindowInfo* window_list = NULL;
  size_t window_count = 0;
  int32_t result = api->get_all_main_window_info(&window_list, &window_count);
  if (result != 0 || window_list == NULL) {
    if (window_list != NULL) {
      api->release_all_main_window_info(window_list);
    }
    return;
  }

  struct ohos_window_entry* entries = NULL;
  if (window_count > 0) {
    entries = calloc(window_count, sizeof(*entries));
    if (entries == NULL) {
      api->release_all_main_window_info(window_list);
      return;
    }
  }

  for (size_t i = 0; i < window_count; i++) {
    entries[i].window_id = window_list[i].windowId;
    entries[i].showing = window_list[i].showing;
    entries[i].label = window_list[i].label != NULL ? window_list[i].label : "";
    if (api->get_window_properties != NULL) {
      WindowManager_WindowProperties properties;
      memset(&properties, 0, sizeof(properties));
      if (api->get_window_properties(entries[i].window_id, &properties) == 0) {
        entries[i].has_properties = true;
        entries[i].is_fullscreen = properties.isFullScreen;
        entries[i].bounds = rect_to_bounds(properties.windowRect);
      }
    }
  }
  apply_layout_ranks(api, entries, window_count);

  int target_index = -1;
  if (target_info.window_id != 0) {
    for (size_t i = 0; i < window_count; i++) {
      if (entries[i].window_id == target_info.window_id) {
        target_index = (int)i;
        break;
      }
    }
  }

  if (target_info.window_id != 0 && target_index < 0) {
    if (target_info.is_focused) {
      target_info.is_focused = false;
      emit_event(OW_BLUR);
    }
    emit_event(OW_DETACH);
    target_info.window_id = 0;
    target_info.is_focused = false;
    target_info.is_fullscreen = false;
    target_info.has_bounds = false;
  }

  if (target_info.window_id != 0 && target_index >= 0 &&
      !entries[target_index].showing && target_info.is_focused) {
    target_info.is_focused = false;
    emit_event(OW_BLUR);
  }

  bool just_attached = false;
  int active_index = select_active_index(entries, window_count);
  if (active_index >= 0) {
    int32_t active_id = entries[active_index].window_id;
    if (target_info.window_id == active_id) {
      if (!target_info.is_focused) {
        target_info.is_focused = true;
        emit_event(OW_FOCUS);
      }
    }
    else {
      if (target_info.window_id != 0 && target_info.is_focused) {
        target_info.is_focused = false;
        emit_event(OW_BLUR);
      }
      const char* title = target_info.title != NULL ? target_info.title : "";
      if (entries[active_index].has_properties &&
          strcmp(entries[active_index].label, title) == 0) {
        target_info.window_id = active_id;
        target_info.bounds = entries[active_index].bounds;
        target_info.has_bounds = true;
        target_info.is_focused = true;
        emit_attach(&entries[active_index]);
        emit_event(OW_FOCUS);
        target_index = active_index;
        just_attached = true;
      }
    }
  }

  if (!just_attached && target_info.window_id != 0 && target_index >= 0 &&
      entries[target_index].has_properties) {
    struct ow_window_bounds bounds = entries[target_index].bounds;
    if (!target_info.has_bounds || !bounds_equal(&target_info.bounds, &bounds)) {
      target_info.bounds = bounds;
      target_info.has_bounds = true;
      emit_moveresize(&bounds);
    }
    if (entries[target_index].is_fullscreen != target_info.is_fullscreen) {
      target_info.is_fullscreen = entries[target_index].is_fullscreen;
      emit_fullscreen(target_info.is_fullscreen);
    }
  }

  free(entries);
  api->release_all_main_window_info(window_list);
}

static void hook_thread(void* arg) {
  (void)arg;
  window_manager();
  for (;;) {
    poll_windows();
    struct timespec delay = {
      .tv_sec = 0,
      .tv_nsec = OW_OHOS_POLL_NS
    };
    nanosleep(&delay, NULL);
  }
}

void ow_ohos_raise_overlay(bool flush) {
  (void)flush;
  struct ohos_window_manager_api* api = window_manager();
  if (api == NULL || overlay_info.window_id == 0) return;
  if (api->show_window != NULL) {
    api->show_window(overlay_info.window_id);
  }
}

void ow_start_hook(char* target_window_title, void* overlay_window_id) {
  target_info.title = target_window_title;
  if (overlay_window_id != NULL) {
    memcpy(&overlay_info.window_id, overlay_window_id, sizeof(overlay_info.window_id));
  }
  uv_thread_create(&hook_tid, hook_thread, NULL);
}

void ow_activate_overlay(void) {
  struct ohos_window_manager_api* api = window_manager();
  if (api == NULL || overlay_info.window_id == 0) return;
  if (api->show_window != NULL) {
    api->show_window(overlay_info.window_id);
  }
  if (api->set_window_focusable != NULL) {
    api->set_window_focusable(overlay_info.window_id, true);
  }
  if (api->set_window_touchable != NULL) {
    api->set_window_touchable(overlay_info.window_id, true);
  }
}

void ow_focus_target(void) {
  struct ohos_window_manager_api* api = window_manager();
  if (api == NULL || target_info.window_id == 0) return;
  if (api->show_window != NULL) {
    api->show_window(target_info.window_id);
  }
}
