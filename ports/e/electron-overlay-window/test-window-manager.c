#define _GNU_SOURCE
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "window_manager/oh_display_manager.h"
#include "window_manager/oh_window_comm.h"

#define TEST_MAX_WINDOWS 16

struct test_window {
  int32_t id;
  bool showing;
  WindowManager_Rect rect;
  bool fullscreen;
  char label[256];
  uint64_t display_id;
};

static struct test_window test_windows[TEST_MAX_WINDOWS];
static size_t test_window_count;
static uint64_t test_display_id;

static void log_call(const char* format, ...) {
  const char* path = getenv("OW_TEST_LOG");
  if (path == NULL || path[0] == '\0') return;
  FILE* file = fopen(path, "a");
  if (file == NULL) return;
  va_list args;
  va_start(args, format);
  vfprintf(file, format, args);
  va_end(args);
  fputc('\n', file);
  fclose(file);
}

static void load_state(void) {
  test_window_count = 0;
  test_display_id = 0;
  const char* path = getenv("OW_TEST_STATE");
  if (path == NULL || path[0] == '\0') return;
  FILE* file = fopen(path, "r");
  if (file == NULL) return;
  char line[512];
  while (fgets(line, sizeof(line), file) != NULL) {
    size_t length = strlen(line);
    while (length > 0 && (line[length - 1] == '\n' || line[length - 1] == '\r')) {
      line[--length] = '\0';
    }
    if (strncmp(line, "display ", 8) == 0) {
      unsigned long long value = 0;
      if (sscanf(line + 8, "%llu", &value) == 1) {
        test_display_id = (uint64_t)value;
      }
      continue;
    }
    if (strncmp(line, "window ", 7) == 0 && test_window_count < TEST_MAX_WINDOWS) {
      int id = 0;
      int showing = 0;
      int x = 0;
      int y = 0;
      int width = 0;
      int height = 0;
      int fullscreen = 0;
      char label[256] = "";
      int parsed = sscanf(
          line + 7, "%d %d %d %d %d %d %d %255[^\n]",
          &id, &showing, &x, &y, &width, &height, &fullscreen, label);
      if (parsed < 7) continue;
      struct test_window* window = &test_windows[test_window_count++];
      memset(window, 0, sizeof(*window));
      window->id = id;
      window->showing = showing != 0;
      window->rect.posX = x;
      window->rect.posY = y;
      window->rect.width = (uint32_t)width;
      window->rect.height = (uint32_t)height;
      window->fullscreen = fullscreen != 0;
      strncpy(window->label, label, sizeof(window->label) - 1);
      window->display_id = test_display_id;
    }
  }
  fclose(file);
}

int32_t OH_WindowManager_GetAllMainWindowInfo(
    WindowManager_MainWindowInfo** info_list,
    size_t* info_size) {
  log_call("get_all_main");
  load_state();
  if (info_list == NULL || info_size == NULL) return 401;
  *info_list = NULL;
  *info_size = 0;
  if (test_window_count == 0) return 0;

  size_t bytes = sizeof(size_t) + test_window_count * sizeof(WindowManager_MainWindowInfo);
  size_t* allocation = calloc(1, bytes);
  if (allocation == NULL) return 1300003;
  *allocation = test_window_count;
  WindowManager_MainWindowInfo* list =
      (WindowManager_MainWindowInfo*)((char*)allocation + sizeof(size_t));
  for (size_t i = 0; i < test_window_count; i++) {
    list[i].displayId = test_windows[i].display_id;
    list[i].windowId = test_windows[i].id;
    list[i].showing = test_windows[i].showing;
    list[i].label = strdup(test_windows[i].label);
  }
  *info_list = list;
  *info_size = test_window_count;
  return 0;
}

void OH_WindowManager_ReleaseAllMainWindowInfo(
  WindowManager_MainWindowInfo* info_list) {
  if (info_list == NULL) return;
  size_t* allocation = (size_t*)((char*)info_list - sizeof(size_t));
  size_t count = *allocation;
  for (size_t i = 0; i < count; i++) {
    free((void*)info_list[i].label);
  }
  free(allocation);
}

int32_t OH_WindowManager_GetWindowProperties(
    int32_t window_id,
    WindowManager_WindowProperties* properties) {
  log_call("get_properties:%d", window_id);
  load_state();
  if (properties == NULL) return 401;
  memset(properties, 0, sizeof(*properties));
  for (size_t i = 0; i < test_window_count; i++) {
    if (test_windows[i].id != window_id) continue;
    properties->windowRect = test_windows[i].rect;
    properties->drawableRect = test_windows[i].rect;
    properties->type = WINDOW_MANAGER_WINDOW_TYPE_MAIN;
    properties->isFullScreen = test_windows[i].fullscreen;
    properties->isLayoutFullScreen = test_windows[i].fullscreen;
    properties->focusable = true;
    properties->touchable = true;
    properties->id = (uint32_t)window_id;
    properties->displayId = (uint32_t)test_windows[i].display_id;
    return 0;
  }
  return INVALID_WINDOW_ID;
}

int32_t OH_WindowManager_GetAllWindowLayoutInfoList(
    int64_t display_id,
    WindowManager_Rect** layout_list,
    size_t* layout_size) {
  log_call("get_layout:%lld", (long long)display_id);
  load_state();
  if (layout_list == NULL || layout_size == NULL) return 401;
  *layout_list = NULL;
  *layout_size = 0;
  if (test_window_count == 0) return 0;
  WindowManager_Rect* list = calloc(test_window_count, sizeof(*list));
  if (list == NULL) return 1300003;
  for (size_t i = 0; i < test_window_count; i++) {
    list[i] = test_windows[i].rect;
  }
  *layout_list = list;
  *layout_size = test_window_count;
  return 0;
}

void OH_WindowManager_ReleaseAllWindowLayoutInfoList(
    WindowManager_Rect* layout_list) {
  free(layout_list);
}

int32_t OH_WindowManager_IsWindowShown(int32_t window_id, bool* is_show) {
  log_call("is_shown:%d", window_id);
  load_state();
  if (is_show == NULL) return 401;
  *is_show = false;
  for (size_t i = 0; i < test_window_count; i++) {
    if (test_windows[i].id == window_id) {
      *is_show = true;
      return 0;
    }
  }
  return INVALID_WINDOW_ID;
}

int32_t OH_WindowManager_ShowWindow(int32_t window_id) {
  log_call("show:%d", window_id);
  return 0;
}

int32_t OH_WindowManager_SetWindowFocusable(int32_t window_id, bool focusable) {
  log_call("focusable:%d:%d", window_id, focusable ? 1 : 0);
  return 0;
}

int32_t OH_WindowManager_SetWindowTouchable(int32_t window_id, bool touchable) {
  log_call("touchable:%d:%d", window_id, touchable ? 1 : 0);
  return 0;
}

NativeDisplayManager_ErrorCode OH_NativeDisplayManager_GetDefaultDisplayId(
    uint64_t* display_id) {
  log_call("display");
  load_state();
  if (display_id == NULL) return DISPLAY_MANAGER_ERROR_INVALID_PARAM;
  *display_id = test_display_id;
  return DISPLAY_MANAGER_OK;
}
