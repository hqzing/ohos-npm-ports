/*
 * OpenHarmony native backend for selection-hook.
 *
 * Upstream selection-hook uses X11/Wayland and libevdev on Linux. OpenHarmony
 * exposes the system Pasteboard through libpasteboard/libudmf and global input
 * monitoring through libohinput, so this addon keeps the upstream N-API class
 * surface and adapts the platform behavior:
 *
 * - Selections and clipboard text use OH_Pasteboard via dlopen, with a local
 *   file-backed fallback when the Pasteboard service library is unavailable.
 * - Mouse and keyboard events use the OpenHarmony multimodal input monitors
 *   when libohinput is available and input permissions are granted.
 * - Key codes are translated from OHOS KeyCode values to Linux KEY_* values
 *   so the upstream Linux key conversion utility keeps producing MDN key names.
 */

#include <node_api.h>

#include <dlfcn.h>
#include <dirent.h>
#include <fcntl.h>
#include <linux/input.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <fstream>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "keyboard.h"

namespace {

constexpr int kInvalidCoordinate = -99999;
constexpr int kModifierShift = 0x01;
constexpr int kModifierCtrl = 0x02;
constexpr int kModifierAlt = 0x04;
constexpr int kModifierMeta = 0x08;
constexpr int kMethodClipboard = 99;
constexpr int kPositionNone = 0;
constexpr int kFilterDefault = 0;
constexpr int kFilterInclude = 1;
constexpr int kFilterExclude = 2;
constexpr int kNotifyLocal = 1;
constexpr int kNotifyRemote = 2;
constexpr int kKeyActionDown = 1;
constexpr int kKeyActionUp = 2;
constexpr int kMouseActionMove = 1;
constexpr int kMouseActionButtonDown = 2;
constexpr int kMouseActionButtonUp = 3;
constexpr int kAxisActionBegin = 1;
constexpr int kAxisActionUpdate = 2;
constexpr int kAxisTypeVertical = 1;
constexpr int kAxisTypeHorizontal = 2;
constexpr int kAxisEventScroll = 2;
constexpr size_t kMaxFallbackBytes = 16 * 1024 * 1024;

struct EventPayload {
  enum Kind {
    kSelection = 0,
    kMouse = 1,
    kKeyboard = 2,
  };

  Kind kind = kSelection;
  std::string action;
  std::string text;
  std::string program;
  std::string uni_key;
  int x = kInvalidCoordinate;
  int y = kInvalidCoordinate;
  int button = -1;
  int flag = 0;
  int method = kMethodClipboard;
  int pos_level = kPositionNone;
  int vk_code = 0;
  int flags = 0;
  bool sys = false;
};

struct HookInstance {
  napi_env env = nullptr;
  std::atomic<bool> running{false};
  std::atomic<bool> env_closing{false};
  napi_threadsafe_function tsfn = nullptr;
  std::mutex emit_mutex;

  std::thread watch_thread;
  std::mutex watch_mutex;
  std::condition_variable watch_cv;
  bool watch_wakeup = false;
  std::string last_text;

  std::atomic<bool> enable_mouse_move{false};
  std::atomic<bool> passive_mode{false};
  std::atomic<bool> clipboard_enabled{true};
  std::atomic<int> global_filter_mode{kFilterDefault};
  std::atomic<int> clipboard_mode{kFilterDefault};
  std::mutex config_mutex;
  std::vector<std::string> global_filter_list;
  std::vector<std::string> clipboard_filter_list;
  std::vector<std::string> fine_tuned_list;
  int fine_tuned_type = -1;

  std::mutex input_mutex;
  bool ctrl = false;
  bool shift = false;
  bool alt = false;
  bool super_key = false;
  bool key_monitor = false;
  bool mouse_monitor = false;
  bool axis_monitor = false;

  void* pasteboard = nullptr;
  void* observer = nullptr;
  bool subscribed = false;
  std::atomic<bool> observer_active{false};

  std::mutex cleanup_mutex;
  bool cleanup_hook_registered = false;
};

std::atomic<HookInstance*> g_active_hook{nullptr};
std::mutex g_input_mutex;
HookInstance* g_input_owner = nullptr;

std::string Lowercase(const std::string& value) {
  std::string result = value;
  std::transform(result.begin(), result.end(), result.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return result;
}

bool IsTrimmedEmpty(const std::string& text) {
  return std::all_of(text.cbegin(), text.cend(), [](unsigned char c) {
    return std::isspace(c) != 0;
  });
}

template <typename T>
T LoadSymbol(void* handle, const char* name) {
  static_assert(sizeof(T) == sizeof(void*), "function pointer size mismatch");
  void* symbol = dlsym(handle, name);
  T target = nullptr;
  if (symbol != nullptr) {
    std::memcpy(&target, &symbol, sizeof(target));
  }
  return target;
}

void* OpenAnyLibrary(const std::vector<const char*>& names) {
  for (const char* name : names) {
    if (name == nullptr || name[0] == '\0') continue;
    void* handle = dlopen(name, RTLD_NOW | RTLD_GLOBAL);
    if (handle != nullptr) return handle;
  }
  return nullptr;
}

using PasteboardNotify = void (*)(void*, int);
using PasteboardFinalize = void (*)(void*);

struct PasteboardApi {
  bool loaded = false;
  void* pasteboard_handle = nullptr;
  void* udmf_handle = nullptr;

  void* (*pasteboard_create)() = nullptr;
  void (*pasteboard_destroy)(void*) = nullptr;
  void* (*pasteboard_get_data)(void*, int*) = nullptr;
  int (*pasteboard_set_data)(void*, void*) = nullptr;
  int (*pasteboard_clear_data)(void*) = nullptr;
  bool (*pasteboard_has_type)(void*, const char*) = nullptr;
  int (*pasteboard_get_data_source)(void*, char*, unsigned int) = nullptr;
  int (*pasteboard_subscribe)(void*, int, const void*) = nullptr;
  int (*pasteboard_unsubscribe)(void*, int, const void*) = nullptr;

  void* (*observer_create)() = nullptr;
  int (*observer_destroy)(void*) = nullptr;
  int (*observer_set_data)(void*, void*, PasteboardNotify, PasteboardFinalize) = nullptr;

  void* (*data_create)() = nullptr;
  void (*data_destroy)(void*) = nullptr;
  int (*data_add_record)(void*, void*) = nullptr;
  int (*data_get_record_count)(void*) = nullptr;
  void* (*data_get_record)(void*, unsigned int) = nullptr;
  int (*data_get_primary_plain_text)(void*, void*) = nullptr;

  void* (*record_create)() = nullptr;
  void (*record_destroy)(void*) = nullptr;
  int (*record_add_plain_text)(void*, void*) = nullptr;
  int (*record_get_plain_text)(void*, void*) = nullptr;

  void* (*plain_create)() = nullptr;
  void (*plain_destroy)(void*) = nullptr;
  int (*plain_set_content)(void*, const char*) = nullptr;
  const char* (*plain_get_content)(void*) = nullptr;
};

PasteboardApi LoadPasteboardApi() {
  PasteboardApi api;
  std::vector<const char*> pasteboard_names;
  std::vector<const char*> udmf_names;
  const char* pasteboard_env = std::getenv("OHOS_PASTEBOARD_LIBRARY");
  const char* udmf_env = std::getenv("OHOS_UDMF_LIBRARY");
  if (pasteboard_env != nullptr && pasteboard_env[0] != '\0') pasteboard_names.push_back(pasteboard_env);
  pasteboard_names.insert(pasteboard_names.end(), {
      "libpasteboard.z.so",
      "libpasteboard.so",
      "/system/lib64/libpasteboard.z.so",
      "/system/lib64/libpasteboard.so",
  });
  if (udmf_env != nullptr && udmf_env[0] != '\0') udmf_names.push_back(udmf_env);
  udmf_names.insert(udmf_names.end(), {
      "libudmf.z.so",
      "libudmf.so",
      "/system/lib64/libudmf.z.so",
      "/system/lib64/libudmf.so",
  });

  api.pasteboard_handle = OpenAnyLibrary(pasteboard_names);
  api.udmf_handle = OpenAnyLibrary(udmf_names);
  if (api.pasteboard_handle == nullptr || api.udmf_handle == nullptr) {
    if (api.pasteboard_handle != nullptr) dlclose(api.pasteboard_handle);
    if (api.udmf_handle != nullptr) dlclose(api.udmf_handle);
    return api;
  }

  void* pb = api.pasteboard_handle;
  void* udmf = api.udmf_handle;
  api.pasteboard_create = LoadSymbol<decltype(api.pasteboard_create)>(pb, "OH_Pasteboard_Create");
  api.pasteboard_destroy = LoadSymbol<decltype(api.pasteboard_destroy)>(pb, "OH_Pasteboard_Destroy");
  api.pasteboard_get_data = LoadSymbol<decltype(api.pasteboard_get_data)>(pb, "OH_Pasteboard_GetData");
  api.pasteboard_set_data = LoadSymbol<decltype(api.pasteboard_set_data)>(pb, "OH_Pasteboard_SetData");
  api.pasteboard_clear_data = LoadSymbol<decltype(api.pasteboard_clear_data)>(pb, "OH_Pasteboard_ClearData");
  api.pasteboard_has_type = LoadSymbol<decltype(api.pasteboard_has_type)>(pb, "OH_Pasteboard_HasType");
  api.pasteboard_get_data_source = LoadSymbol<decltype(api.pasteboard_get_data_source)>(pb, "OH_Pasteboard_GetDataSource");
  api.pasteboard_subscribe = LoadSymbol<decltype(api.pasteboard_subscribe)>(pb, "OH_Pasteboard_Subscribe");
  api.pasteboard_unsubscribe = LoadSymbol<decltype(api.pasteboard_unsubscribe)>(pb, "OH_Pasteboard_Unsubscribe");
  api.observer_create = LoadSymbol<decltype(api.observer_create)>(pb, "OH_PasteboardObserver_Create");
  api.observer_destroy = LoadSymbol<decltype(api.observer_destroy)>(pb, "OH_PasteboardObserver_Destroy");
  api.observer_set_data = LoadSymbol<decltype(api.observer_set_data)>(pb, "OH_PasteboardObserver_SetData");

  api.data_create = LoadSymbol<decltype(api.data_create)>(udmf, "OH_UdmfData_Create");
  api.data_destroy = LoadSymbol<decltype(api.data_destroy)>(udmf, "OH_UdmfData_Destroy");
  api.data_add_record = LoadSymbol<decltype(api.data_add_record)>(udmf, "OH_UdmfData_AddRecord");
  api.data_get_record_count = LoadSymbol<decltype(api.data_get_record_count)>(udmf, "OH_UdmfData_GetRecordCount");
  api.data_get_record = LoadSymbol<decltype(api.data_get_record)>(udmf, "OH_UdmfData_GetRecord");
  api.data_get_primary_plain_text =
      LoadSymbol<decltype(api.data_get_primary_plain_text)>(udmf, "OH_UdmfData_GetPrimaryPlainText");
  api.record_create = LoadSymbol<decltype(api.record_create)>(udmf, "OH_UdmfRecord_Create");
  api.record_destroy = LoadSymbol<decltype(api.record_destroy)>(udmf, "OH_UdmfRecord_Destroy");
  api.record_add_plain_text = LoadSymbol<decltype(api.record_add_plain_text)>(udmf, "OH_UdmfRecord_AddPlainText");
  api.record_get_plain_text = LoadSymbol<decltype(api.record_get_plain_text)>(udmf, "OH_UdmfRecord_GetPlainText");
  api.plain_create = LoadSymbol<decltype(api.plain_create)>(udmf, "OH_UdsPlainText_Create");
  api.plain_destroy = LoadSymbol<decltype(api.plain_destroy)>(udmf, "OH_UdsPlainText_Destroy");
  api.plain_set_content = LoadSymbol<decltype(api.plain_set_content)>(udmf, "OH_UdsPlainText_SetContent");
  api.plain_get_content = LoadSymbol<decltype(api.plain_get_content)>(udmf, "OH_UdsPlainText_GetContent");

  bool complete =
      api.pasteboard_create != nullptr && api.pasteboard_destroy != nullptr && api.pasteboard_get_data != nullptr &&
      api.pasteboard_set_data != nullptr && api.pasteboard_subscribe != nullptr &&
      api.pasteboard_unsubscribe != nullptr && api.observer_create != nullptr && api.observer_destroy != nullptr &&
      api.observer_set_data != nullptr && api.data_create != nullptr && api.data_destroy != nullptr &&
      api.data_add_record != nullptr && api.data_get_record_count != nullptr && api.data_get_record != nullptr &&
      api.record_create != nullptr && api.record_destroy != nullptr && api.record_add_plain_text != nullptr &&
      api.record_get_plain_text != nullptr && api.plain_create != nullptr && api.plain_destroy != nullptr &&
      api.plain_set_content != nullptr && api.plain_get_content != nullptr;
  if (!complete) {
    dlclose(api.pasteboard_handle);
    dlclose(api.udmf_handle);
    api = PasteboardApi();
    return api;
  }
  api.loaded = true;
  return api;
}

PasteboardApi& GetPasteboardApi() {
  static PasteboardApi api = LoadPasteboardApi();
  return api;
}

struct InputApi {
  bool loaded = false;
  int (*add_key_monitor)(void (*)(const void*)) = nullptr;
  int (*remove_key_monitor)(void (*)(const void*)) = nullptr;
  int (*add_mouse_monitor)(void (*)(const void*)) = nullptr;
  int (*remove_mouse_monitor)(void (*)(const void*)) = nullptr;
  int (*add_axis_monitor)(void (*)(const void*)) = nullptr;
  int (*remove_axis_monitor)(void (*)(const void*)) = nullptr;
  int (*get_key_action)(const void*) = nullptr;
  int (*get_key_code)(const void*) = nullptr;
  int (*get_mouse_action)(const void*) = nullptr;
  int (*get_mouse_global_x)(const void*) = nullptr;
  int (*get_mouse_global_y)(const void*) = nullptr;
  int (*get_mouse_display_x)(const void*) = nullptr;
  int (*get_mouse_display_y)(const void*) = nullptr;
  int (*get_mouse_button)(const void*) = nullptr;
  int (*get_axis_action)(const void*, int*) = nullptr;
  int (*get_axis_type)(const void*, int*) = nullptr;
  int (*get_axis_display_x)(const void*, float*) = nullptr;
  int (*get_axis_display_y)(const void*, float*) = nullptr;
  int (*get_axis_global_x)(const void*, int*) = nullptr;
  int (*get_axis_global_y)(const void*, int*) = nullptr;
  int (*get_axis_value)(const void*, int, double*) = nullptr;
};

InputApi LoadInputApi() {
  InputApi api;
  std::vector<const char*> names;
  const char* configured = std::getenv("OHOS_INPUT_LIBRARY");
  if (configured != nullptr && configured[0] != '\0') names.push_back(configured);
  names.insert(names.end(), {
      "libohinput.so",
      "libohinput.z.so",
      "/system/lib64/libohinput.z.so",
      "/system/lib64/libohinput.so",
  });
  void* handle = OpenAnyLibrary(names);
  if (handle == nullptr) return api;

  api.add_key_monitor = LoadSymbol<decltype(api.add_key_monitor)>(handle, "OH_Input_AddKeyEventMonitor");
  api.remove_key_monitor = LoadSymbol<decltype(api.remove_key_monitor)>(handle, "OH_Input_RemoveKeyEventMonitor");
  api.add_mouse_monitor = LoadSymbol<decltype(api.add_mouse_monitor)>(handle, "OH_Input_AddMouseEventMonitor");
  api.remove_mouse_monitor = LoadSymbol<decltype(api.remove_mouse_monitor)>(handle, "OH_Input_RemoveMouseEventMonitor");
  api.add_axis_monitor = LoadSymbol<decltype(api.add_axis_monitor)>(handle, "OH_Input_AddAxisEventMonitorForAll");
  api.remove_axis_monitor =
      LoadSymbol<decltype(api.remove_axis_monitor)>(handle, "OH_Input_RemoveAxisEventMonitorForAll");
  api.get_key_action = LoadSymbol<decltype(api.get_key_action)>(handle, "OH_Input_GetKeyEventAction");
  api.get_key_code = LoadSymbol<decltype(api.get_key_code)>(handle, "OH_Input_GetKeyEventKeyCode");
  api.get_mouse_action = LoadSymbol<decltype(api.get_mouse_action)>(handle, "OH_Input_GetMouseEventAction");
  api.get_mouse_global_x = LoadSymbol<decltype(api.get_mouse_global_x)>(handle, "OH_Input_GetMouseEventGlobalX");
  api.get_mouse_global_y = LoadSymbol<decltype(api.get_mouse_global_y)>(handle, "OH_Input_GetMouseEventGlobalY");
  api.get_mouse_display_x = LoadSymbol<decltype(api.get_mouse_display_x)>(handle, "OH_Input_GetMouseEventDisplayX");
  api.get_mouse_display_y = LoadSymbol<decltype(api.get_mouse_display_y)>(handle, "OH_Input_GetMouseEventDisplayY");
  api.get_mouse_button = LoadSymbol<decltype(api.get_mouse_button)>(handle, "OH_Input_GetMouseEventButton");
  api.get_axis_action = LoadSymbol<decltype(api.get_axis_action)>(handle, "OH_Input_GetAxisEventAction");
  api.get_axis_type = LoadSymbol<decltype(api.get_axis_type)>(handle, "OH_Input_GetAxisEventType");
  api.get_axis_display_x = LoadSymbol<decltype(api.get_axis_display_x)>(handle, "OH_Input_GetAxisEventDisplayX");
  api.get_axis_display_y = LoadSymbol<decltype(api.get_axis_display_y)>(handle, "OH_Input_GetAxisEventDisplayY");
  api.get_axis_global_x = LoadSymbol<decltype(api.get_axis_global_x)>(handle, "OH_Input_GetAxisEventGlobalX");
  api.get_axis_global_y = LoadSymbol<decltype(api.get_axis_global_y)>(handle, "OH_Input_GetAxisEventGlobalY");
  api.get_axis_value = LoadSymbol<decltype(api.get_axis_value)>(handle, "OH_Input_GetAxisEventAxisValue");

  bool complete =
      api.add_key_monitor != nullptr && api.remove_key_monitor != nullptr && api.add_mouse_monitor != nullptr &&
      api.remove_mouse_monitor != nullptr && api.add_axis_monitor != nullptr &&
      api.remove_axis_monitor != nullptr && api.get_key_action != nullptr && api.get_key_code != nullptr &&
      api.get_mouse_action != nullptr && api.get_mouse_display_x != nullptr &&
      api.get_mouse_display_y != nullptr && api.get_mouse_button != nullptr &&
      api.get_axis_action != nullptr && api.get_axis_type != nullptr && api.get_axis_value != nullptr;
  if (!complete) {
    dlclose(handle);
    return InputApi();
  }
  api.loaded = true;
  return api;
}

InputApi& GetInputApi() {
  static InputApi api = LoadInputApi();
  return api;
}

std::string FallbackPath() {
  const char* configured = std::getenv("SELECTION_HOOK_CLIPBOARD_FILE");
  if (configured != nullptr && configured[0] != '\0') return configured;
  const char* runtime = std::getenv("XDG_RUNTIME_DIR");
  if (runtime != nullptr && runtime[0] != '\0') return std::string(runtime) + "/selection-hook-clipboard";
  return "/tmp/selection-hook-clipboard-" + std::to_string(static_cast<long long>(geteuid()));
}

bool ReadFallback(std::string& text) {
  text.clear();
  std::ifstream stream(FallbackPath(), std::ios::binary);
  if (!stream) return true;
  stream.seekg(0, std::ios::end);
  std::streamoff size = stream.tellg();
  if (size < 0 || static_cast<size_t>(size) > kMaxFallbackBytes) return false;
  stream.seekg(0, std::ios::beg);
  text.resize(static_cast<size_t>(size));
  if (size > 0) stream.read(&text[0], size);
  return stream.good() || stream.eof();
}

bool WriteFallback(const std::string& text) {
  static std::atomic<unsigned long> counter{0};
  std::string path = FallbackPath();
  std::string temporary = path + ".tmp." + std::to_string(static_cast<long long>(getpid())) + "." +
                          std::to_string(counter.fetch_add(1));
  {
    std::ofstream stream(temporary, std::ios::binary | std::ios::trunc);
    if (!stream) return false;
    stream.write(text.data(), static_cast<std::streamsize>(text.size()));
    stream.flush();
    if (!stream) {
      std::remove(temporary.c_str());
      return false;
    }
  }
  if (std::rename(temporary.c_str(), path.c_str()) != 0) {
    std::remove(temporary.c_str());
    return false;
  }
  return true;
}

bool ReadPasteboard(const PasteboardApi& api, std::string& text, std::string& source) {
  text.clear();
  source.clear();
  if (!api.loaded) return false;
  void* pasteboard = api.pasteboard_create();
  if (pasteboard == nullptr) return false;
  int status = 0;
  void* data = api.pasteboard_get_data(pasteboard, &status);
  if (data == nullptr) {
    api.pasteboard_destroy(pasteboard);
    return status == 0;
  }
  if (api.data_get_primary_plain_text != nullptr) {
    void* plain = api.plain_create();
    if (plain != nullptr) {
      if (api.data_get_primary_plain_text(data, plain) == 0) {
        const char* content = api.plain_get_content(plain);
        if (content != nullptr) text.assign(content);
      }
      api.plain_destroy(plain);
    }
  }
  if (text.empty()) {
    int count = api.data_get_record_count(data);
    for (int index = 0; index < count && text.empty(); ++index) {
      void* record = api.data_get_record(data, static_cast<unsigned int>(index));
      if (record == nullptr) continue;
      void* plain = api.plain_create();
      if (plain == nullptr) continue;
      if (api.record_get_plain_text(record, plain) == 0) {
        const char* content = api.plain_get_content(plain);
        if (content != nullptr) text.assign(content);
      }
      api.plain_destroy(plain);
    }
  }
  if (api.pasteboard_get_data_source != nullptr) {
    char buffer[128] = {0};
    if (api.pasteboard_get_data_source(pasteboard, buffer, static_cast<unsigned int>(sizeof(buffer))) == 0) {
      source.assign(buffer);
    }
  }
  api.data_destroy(data);
  api.pasteboard_destroy(pasteboard);
  return true;
}

bool WritePasteboard(const PasteboardApi& api, const std::string& text) {
  if (!api.loaded) return false;
  if (text.find('\0') != std::string::npos) return false;
  void* pasteboard = api.pasteboard_create();
  if (pasteboard == nullptr) return false;
  void* data = api.data_create();
  void* record = api.record_create();
  void* plain = api.plain_create();
  bool ok = false;
  if (data != nullptr && record != nullptr && plain != nullptr) {
    if (api.plain_set_content(plain, text.c_str()) == 0 &&
        api.record_add_plain_text(record, plain) == 0 &&
        api.data_add_record(data, record) == 0 &&
        api.pasteboard_set_data(pasteboard, data) == 0) {
      ok = true;
    }
  }
  if (plain != nullptr) api.plain_destroy(plain);
  if (record != nullptr) api.record_destroy(record);
  if (data != nullptr) api.data_destroy(data);
  api.pasteboard_destroy(pasteboard);
  return ok;
}

bool ReadCurrentClipboard(HookInstance* instance, std::string& text, std::string& source) {
  const PasteboardApi& api = GetPasteboardApi();
  if (api.loaded) return ReadPasteboard(api, text, source);
  source.clear();
  return ReadFallback(text);
}

bool IsInFilterList(const std::string& program_name, const std::vector<std::string>& filter_list) {
  if (filter_list.empty() || program_name.empty()) return false;
  std::string lower = Lowercase(program_name);
  for (const std::string& item : filter_list) {
    if (!item.empty() && lower.find(item) != std::string::npos) return true;
  }
  return false;
}

bool SelectionAllowed(HookInstance* instance, const std::string& program_name) {
  int mode = instance->global_filter_mode.load();
  if (mode == kFilterDefault) return true;
  std::vector<std::string> filter_list;
  {
    std::lock_guard<std::mutex> lock(instance->config_mutex);
    filter_list = instance->global_filter_list;
  }
  if (mode == kFilterInclude) {
    if (program_name.empty()) return false;
    return IsInFilterList(program_name, filter_list);
  }
  if (mode == kFilterExclude) {
    return !IsInFilterList(program_name, filter_list);
  }
  return true;
}

napi_value Undefined(napi_env env) {
  napi_value value = nullptr;
  napi_get_undefined(env, &value);
  return value;
}

void ThrowTypeError(napi_env env, const char* message) {
  napi_throw_type_error(env, nullptr, message);
}

void ThrowError(napi_env env, const char* message) {
  napi_throw_error(env, nullptr, message);
}

bool GetString(napi_env env, napi_value value, std::string& output) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) return false;
  std::string buffer(length + 1, '\0');
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, value, &buffer[0], buffer.size(), &copied) != napi_ok) return false;
  buffer.resize(copied);
  output = std::move(buffer);
  return true;
}

bool IsType(napi_env env, napi_value value, napi_valuetype expected) {
  napi_valuetype actual = napi_undefined;
  return napi_typeof(env, value, &actual) == napi_ok && actual == expected;
}

bool IsArray(napi_env env, napi_value value) {
  bool is_array = false;
  return napi_is_array(env, value, &is_array) == napi_ok && is_array;
}

bool ReadStringArray(napi_env env, napi_value value, std::vector<std::string>& output) {
  bool is_array = false;
  if (napi_is_array(env, value, &is_array) != napi_ok || !is_array) return false;
  uint32_t length = 0;
  if (napi_get_array_length(env, value, &length) != napi_ok) return false;
  output.clear();
  for (uint32_t index = 0; index < length; ++index) {
    napi_value item = nullptr;
    if (napi_get_element(env, value, index, &item) != napi_ok) continue;
    if (!IsType(env, item, napi_string)) continue;
    std::string text;
    if (GetString(env, item, text)) output.push_back(Lowercase(text));
  }
  return true;
}

bool SetString(napi_env env, napi_value object, const char* name, const std::string& value) {
  napi_value text = nullptr;
  if (napi_create_string_utf8(env, value.data(), value.size(), &text) != napi_ok) return false;
  return napi_set_named_property(env, object, name, text) == napi_ok;
}

bool SetNumber(napi_env env, napi_value object, const char* name, int value) {
  napi_value number = nullptr;
  if (napi_create_int32(env, value, &number) != napi_ok) return false;
  return napi_set_named_property(env, object, name, number) == napi_ok;
}

bool SetBoolean(napi_env env, napi_value object, const char* name, bool value) {
  napi_value boolean = nullptr;
  if (napi_get_boolean(env, value, &boolean) != napi_ok) return false;
  return napi_set_named_property(env, object, name, boolean) == napi_ok;
}

napi_value MakeSelectionObject(napi_env env, const std::string& text, const std::string& program_name) {
  napi_value object = nullptr;
  if (napi_create_object(env, &object) != napi_ok) return nullptr;
  SetString(env, object, "type", "text-selection");
  SetString(env, object, "text", text);
  SetString(env, object, "programName", program_name);
  SetNumber(env, object, "method", kMethodClipboard);
  SetNumber(env, object, "posLevel", kPositionNone);
  SetNumber(env, object, "startTopX", kInvalidCoordinate);
  SetNumber(env, object, "startTopY", kInvalidCoordinate);
  SetNumber(env, object, "startBottomX", kInvalidCoordinate);
  SetNumber(env, object, "startBottomY", kInvalidCoordinate);
  SetNumber(env, object, "endTopX", kInvalidCoordinate);
  SetNumber(env, object, "endTopY", kInvalidCoordinate);
  SetNumber(env, object, "endBottomX", kInvalidCoordinate);
  SetNumber(env, object, "endBottomY", kInvalidCoordinate);
  SetNumber(env, object, "mouseStartX", kInvalidCoordinate);
  SetNumber(env, object, "mouseStartY", kInvalidCoordinate);
  SetNumber(env, object, "mouseEndX", kInvalidCoordinate);
  SetNumber(env, object, "mouseEndY", kInvalidCoordinate);
  return object;
}

void DeletePayload(EventPayload* payload) {
  delete payload;
}

void EmitPayload(HookInstance* instance, EventPayload* payload) {
  if (!instance->running.load()) {
    DeletePayload(payload);
    return;
  }
  std::lock_guard<std::mutex> lock(instance->emit_mutex);
  if (!instance->running.load() || instance->tsfn == nullptr) {
    DeletePayload(payload);
    return;
  }
  napi_status status = napi_call_threadsafe_function(instance->tsfn, payload, napi_tsfn_nonblocking);
  if (status != napi_ok) DeletePayload(payload);
}

void EmitSelection(HookInstance* instance, const std::string& text, const std::string& program_name) {
  EventPayload* payload = new EventPayload();
  payload->kind = EventPayload::kSelection;
  payload->text = text;
  payload->program = program_name;
  payload->method = kMethodClipboard;
  payload->pos_level = kPositionNone;
  EmitPayload(instance, payload);
}

void PollClipboard(HookInstance* instance) {
  std::string text;
  std::string source;
  if (!ReadCurrentClipboard(instance, text, source)) return;
  if (text == instance->last_text) return;
  instance->last_text = text;
  if (IsTrimmedEmpty(text)) return;
  if (instance->passive_mode.load()) return;
  if (!SelectionAllowed(instance, source)) return;
  EmitSelection(instance, text, source);
}

void WatcherLoop(HookInstance* instance) {
  while (instance->running.load()) {
    {
      std::unique_lock<std::mutex> lock(instance->watch_mutex);
      instance->watch_cv.wait_for(lock, std::chrono::milliseconds(40), [instance] {
        return !instance->running.load() || instance->watch_wakeup;
      });
      instance->watch_wakeup = false;
    }
    if (!instance->running.load()) break;
    PollClipboard(instance);
  }
}

void PasteboardNotifyCallback(void* context, int) {
  HookInstance* instance = static_cast<HookInstance*>(context);
  if (instance == nullptr || !instance->running.load() || !instance->observer_active.load()) return;
  {
    std::lock_guard<std::mutex> lock(instance->watch_mutex);
    instance->watch_wakeup = true;
  }
  instance->watch_cv.notify_one();
}

void SubscribePasteboard(HookInstance* instance) {
  PasteboardApi& api = GetPasteboardApi();
  if (!api.loaded) return;
  void* pasteboard = api.pasteboard_create();
  if (pasteboard == nullptr) return;
  void* observer = api.observer_create();
  if (observer == nullptr) {
    api.pasteboard_destroy(pasteboard);
    return;
  }
  instance->observer_active.store(true);
  if (api.observer_set_data(observer, instance, &PasteboardNotifyCallback, nullptr) != 0 ||
      api.pasteboard_subscribe(pasteboard, kNotifyLocal, observer) != 0) {
    instance->observer_active.store(false);
    api.observer_destroy(observer);
    api.pasteboard_destroy(pasteboard);
    return;
  }
  api.pasteboard_subscribe(pasteboard, kNotifyRemote, observer);
  instance->pasteboard = pasteboard;
  instance->observer = observer;
  instance->subscribed = true;
}

void UnsubscribePasteboard(HookInstance* instance) {
  if (!instance->subscribed) return;
  PasteboardApi& api = GetPasteboardApi();
  instance->observer_active.store(false);
  if (api.loaded && instance->pasteboard != nullptr && instance->observer != nullptr) {
    api.pasteboard_unsubscribe(instance->pasteboard, kNotifyLocal, instance->observer);
    api.pasteboard_unsubscribe(instance->pasteboard, kNotifyRemote, instance->observer);
  }
  if (api.loaded && instance->observer != nullptr) api.observer_destroy(instance->observer);
  if (api.loaded && instance->pasteboard != nullptr) api.pasteboard_destroy(instance->pasteboard);
  instance->pasteboard = nullptr;
  instance->observer = nullptr;
  instance->subscribed = false;
}

int MapOhosKeyCode(int code) {
  switch (code) {
    case 2000: return KEY_0;
    case 2001: return KEY_1;
    case 2002: return KEY_2;
    case 2003: return KEY_3;
    case 2004: return KEY_4;
    case 2005: return KEY_5;
    case 2006: return KEY_6;
    case 2007: return KEY_7;
    case 2008: return KEY_8;
    case 2009: return KEY_9;
    case 2012: return KEY_UP;
    case 2013: return KEY_DOWN;
    case 2014: return KEY_LEFT;
    case 2015: return KEY_RIGHT;
    case 2017: return KEY_A;
    case 2018: return KEY_B;
    case 2019: return KEY_C;
    case 2020: return KEY_D;
    case 2021: return KEY_E;
    case 2022: return KEY_F;
    case 2023: return KEY_G;
    case 2024: return KEY_H;
    case 2025: return KEY_I;
    case 2026: return KEY_J;
    case 2027: return KEY_K;
    case 2028: return KEY_L;
    case 2029: return KEY_M;
    case 2030: return KEY_N;
    case 2031: return KEY_O;
    case 2032: return KEY_P;
    case 2033: return KEY_Q;
    case 2034: return KEY_R;
    case 2035: return KEY_S;
    case 2036: return KEY_T;
    case 2037: return KEY_U;
    case 2038: return KEY_V;
    case 2039: return KEY_W;
    case 2040: return KEY_X;
    case 2041: return KEY_Y;
    case 2042: return KEY_Z;
    case 2043: return KEY_COMMA;
    case 2044: return KEY_DOT;
    case 2045: return KEY_LEFTALT;
    case 2046: return KEY_RIGHTALT;
    case 2047: return KEY_LEFTSHIFT;
    case 2048: return KEY_RIGHTSHIFT;
    case 2049: return KEY_TAB;
    case 2050: return KEY_SPACE;
    case 2054: return KEY_ENTER;
    case 2055: return KEY_BACKSPACE;
    case 2056: return KEY_GRAVE;
    case 2057: return KEY_MINUS;
    case 2058: return KEY_EQUAL;
    case 2059: return KEY_LEFTBRACE;
    case 2060: return KEY_RIGHTBRACE;
    case 2061: return KEY_BACKSLASH;
    case 2062: return KEY_SEMICOLON;
    case 2063: return KEY_APOSTROPHE;
    case 2064: return KEY_SLASH;
    case 2067: return KEY_COMPOSE;
    case 2068: return KEY_PAGEUP;
    case 2069: return KEY_PAGEDOWN;
    case 2070: return KEY_ESC;
    case 2071: return KEY_DELETE;
    case 2072: return KEY_LEFTCTRL;
    case 2073: return KEY_RIGHTCTRL;
    case 2074: return KEY_CAPSLOCK;
    case 2075: return KEY_SCROLLLOCK;
    case 2076: return KEY_LEFTMETA;
    case 2077: return KEY_RIGHTMETA;
    case 2079: return KEY_SYSRQ;
    case 2080: return KEY_PAUSE;
    case 2081: return KEY_HOME;
    case 2082: return KEY_END;
    case 2083: return KEY_INSERT;
    case 2090: return KEY_F1;
    case 2091: return KEY_F2;
    case 2092: return KEY_F3;
    case 2093: return KEY_F4;
    case 2094: return KEY_F5;
    case 2095: return KEY_F6;
    case 2096: return KEY_F7;
    case 2097: return KEY_F8;
    case 2098: return KEY_F9;
    case 2099: return KEY_F10;
    case 2100: return KEY_F11;
    case 2101: return KEY_F12;
    case 2102: return KEY_NUMLOCK;
    case 2103: return KEY_KP0;
    case 2104: return KEY_KP1;
    case 2105: return KEY_KP2;
    case 2106: return KEY_KP3;
    case 2107: return KEY_KP4;
    case 2108: return KEY_KP5;
    case 2109: return KEY_KP6;
    case 2110: return KEY_KP7;
    case 2111: return KEY_KP8;
    case 2112: return KEY_KP9;
    case 2113: return KEY_KPSLASH;
    case 2114: return KEY_KPASTERISK;
    case 2115: return KEY_KPMINUS;
    case 2116: return KEY_KPPLUS;
    case 2117: return KEY_KPDOT;
    case 2118: return KEY_KPCOMMA;
    case 2119: return KEY_KPENTER;
    case 2120: return KEY_KPEQUAL;
    case 10: return KEY_PLAYPAUSE;
    case 11: return KEY_STOPCD;
    case 12: return KEY_NEXTSONG;
    case 13: return KEY_PREVIOUSSONG;
    case 16: return KEY_VOLUMEUP;
    case 17: return KEY_VOLUMEDOWN;
    case 22: return KEY_MUTE;
    default: return 0;
  }
}

int ModifierFlags(const HookInstance* instance) {
  int flags = 0;
  if (instance->shift) flags |= kModifierShift;
  if (instance->ctrl) flags |= kModifierCtrl;
  if (instance->alt) flags |= kModifierAlt;
  if (instance->super_key) flags |= kModifierMeta;
  return flags;
}

void UpdateModifiers(HookInstance* instance, int key_code, bool pressed) {
  switch (key_code) {
    case KEY_LEFTCTRL:
    case KEY_RIGHTCTRL:
      instance->ctrl = pressed;
      break;
    case KEY_LEFTSHIFT:
    case KEY_RIGHTSHIFT:
      instance->shift = pressed;
      break;
    case KEY_LEFTALT:
    case KEY_RIGHTALT:
      instance->alt = pressed;
      break;
    case KEY_LEFTMETA:
    case KEY_RIGHTMETA:
      instance->super_key = pressed;
      break;
    default:
      break;
  }
}

int MapMouseButton(int button) {
  switch (button) {
    case 0: return 0;
    case 1: return 1;
    case 2: return 2;
    case 3: return 4;
    case 4: return 3;
    case -1: return -1;
    default: return 99;
  }
}

void OnKeyEvent(const void* event) {
  HookInstance* instance = g_active_hook.load();
  if (instance == nullptr || !instance->running.load()) return;
  const InputApi& api = GetInputApi();
  if (api.get_key_action == nullptr || api.get_key_code == nullptr) return;
  int action = api.get_key_action(event);
  if (action != kKeyActionDown && action != kKeyActionUp) return;
  bool pressed = action == kKeyActionDown;
  int key_code = MapOhosKeyCode(api.get_key_code(event));
  int flags = 0;
  {
    std::lock_guard<std::mutex> lock(instance->input_mutex);
    UpdateModifiers(instance, key_code, pressed);
    flags = ModifierFlags(instance);
  }
  EventPayload* payload = new EventPayload();
  payload->kind = EventPayload::kKeyboard;
  payload->action = pressed ? "key-down" : "key-up";
  payload->uni_key = convertKeyCodeToUniKey(static_cast<unsigned int>(key_code), static_cast<unsigned int>(flags));
  payload->vk_code = key_code;
  payload->flags = flags;
  payload->sys = (flags & (kModifierCtrl | kModifierAlt | kModifierMeta)) != 0;
  EmitPayload(instance, payload);
}

void OnMouseEvent(const void* event) {
  HookInstance* instance = g_active_hook.load();
  if (instance == nullptr || !instance->running.load()) return;
  const InputApi& api = GetInputApi();
  if (api.get_mouse_action == nullptr) return;
  int action = api.get_mouse_action(event);
  std::string action_name;
  if (action == kMouseActionMove) {
    if (!instance->enable_mouse_move.load()) return;
    action_name = "mouse-move";
  } else if (action == kMouseActionButtonDown) {
    action_name = "mouse-down";
  } else if (action == kMouseActionButtonUp) {
    action_name = "mouse-up";
  } else {
    return;
  }
  int x = kInvalidCoordinate;
  int y = kInvalidCoordinate;
  bool coordinates = false;
  if (api.get_mouse_global_x != nullptr && api.get_mouse_global_y != nullptr) {
    int global_x = api.get_mouse_global_x(event);
    int global_y = api.get_mouse_global_y(event);
    if (global_x != -1 || global_y != -1) {
      x = global_x;
      y = global_y;
      coordinates = true;
    }
  }
  if (!coordinates && api.get_mouse_display_x != nullptr && api.get_mouse_display_y != nullptr) {
    int display_x = api.get_mouse_display_x(event);
    int display_y = api.get_mouse_display_y(event);
    if (display_x != -1 || display_y != -1) {
      x = display_x;
      y = display_y;
    }
  }
  int button = -1;
  if (api.get_mouse_button != nullptr) button = MapMouseButton(api.get_mouse_button(event));
  EventPayload* payload = new EventPayload();
  payload->kind = EventPayload::kMouse;
  payload->action = action_name;
  payload->x = x;
  payload->y = y;
  payload->button = button;
  payload->flag = 0;
  EmitPayload(instance, payload);
}

void OnAxisEvent(const void* event) {
  HookInstance* instance = g_active_hook.load();
  if (instance == nullptr || !instance->running.load()) return;
  const InputApi& api = GetInputApi();
  if (api.get_axis_action == nullptr || api.get_axis_type == nullptr || api.get_axis_value == nullptr) return;
  int event_type = 0;
  if (api.get_axis_type(event, &event_type) != 0 || event_type != kAxisEventScroll) return;
  int action = 0;
  if (api.get_axis_action(event, &action) != 0) return;
  if (action != kAxisActionBegin && action != kAxisActionUpdate) return;
  double vertical = 0.0;
  double horizontal = 0.0;
  api.get_axis_value(event, kAxisTypeVertical, &vertical);
  api.get_axis_value(event, kAxisTypeHorizontal, &horizontal);
  int button = 0;
  double value = vertical;
  if (vertical == 0.0) {
    button = 1;
    value = horizontal;
  }
  if (value == 0.0) return;
  int x = kInvalidCoordinate;
  int y = kInvalidCoordinate;
  bool coordinates = false;
  if (api.get_axis_global_x != nullptr && api.get_axis_global_y != nullptr) {
    int global_x = 0;
    int global_y = 0;
    if (api.get_axis_global_x(event, &global_x) == 0 && api.get_axis_global_y(event, &global_y) == 0) {
      x = global_x;
      y = global_y;
      coordinates = true;
    }
  }
  if (!coordinates && api.get_axis_display_x != nullptr && api.get_axis_display_y != nullptr) {
    float display_x = 0.0f;
    float display_y = 0.0f;
    if (api.get_axis_display_x(event, &display_x) == 0 && api.get_axis_display_y(event, &display_y) == 0) {
      x = static_cast<int>(display_x);
      y = static_cast<int>(display_y);
    }
  }
  EventPayload* payload = new EventPayload();
  payload->kind = EventPayload::kMouse;
  payload->action = "mouse-wheel";
  payload->x = x;
  payload->y = y;
  payload->button = button;
  payload->flag = value > 0.0 ? 1 : -1;
  EmitPayload(instance, payload);
}

void RegisterInputMonitors(HookInstance* instance) {
  const InputApi& api = GetInputApi();
  if (!api.loaded) return;
  std::lock_guard<std::mutex> lock(g_input_mutex);
  if (g_input_owner != nullptr) return;
  g_active_hook.store(instance);
  g_input_owner = instance;
  if (api.add_key_monitor(&OnKeyEvent) == 0) instance->key_monitor = true;
  if (api.add_mouse_monitor(&OnMouseEvent) == 0) instance->mouse_monitor = true;
  if (api.add_axis_monitor(&OnAxisEvent) == 0) instance->axis_monitor = true;
  if (!instance->key_monitor && !instance->mouse_monitor && !instance->axis_monitor) {
    g_input_owner = nullptr;
    g_active_hook.store(nullptr);
  }
}

void UnregisterInputMonitors(HookInstance* instance) {
  std::lock_guard<std::mutex> lock(g_input_mutex);
  if (g_input_owner != instance) return;
  const InputApi& api = GetInputApi();
  if (instance->key_monitor && api.remove_key_monitor != nullptr) api.remove_key_monitor(&OnKeyEvent);
  if (instance->mouse_monitor && api.remove_mouse_monitor != nullptr) api.remove_mouse_monitor(&OnMouseEvent);
  if (instance->axis_monitor && api.remove_axis_monitor != nullptr) api.remove_axis_monitor(&OnAxisEvent);
  instance->key_monitor = false;
  instance->mouse_monitor = false;
  instance->axis_monitor = false;
  g_input_owner = nullptr;
  g_active_hook.store(nullptr);
}

void EnvCleanup(void* data);

void ShutdownInstance(HookInstance* instance, bool env_closing) {
  instance->running.store(false);
  {
    std::lock_guard<std::mutex> lock(instance->watch_mutex);
    instance->watch_wakeup = true;
  }
  instance->watch_cv.notify_all();
  if (instance->watch_thread.joinable()) {
    if (std::this_thread::get_id() == instance->watch_thread.get_id()) {
      instance->watch_thread.detach();
    } else {
      instance->watch_thread.join();
    }
  }
  UnsubscribePasteboard(instance);
  UnregisterInputMonitors(instance);

  napi_threadsafe_function function = nullptr;
  {
    std::lock_guard<std::mutex> lock(instance->emit_mutex);
    function = instance->tsfn;
    instance->tsfn = nullptr;
  }
  if (function != nullptr) {
    napi_release_threadsafe_function(function, env_closing ? napi_tsfn_abort : napi_tsfn_release);
  }

  bool remove_hook = false;
  {
    std::lock_guard<std::mutex> lock(instance->cleanup_mutex);
    if (instance->cleanup_hook_registered) {
      instance->cleanup_hook_registered = false;
      if (!env_closing && instance->env != nullptr) remove_hook = true;
    }
  }
  if (remove_hook) napi_remove_env_cleanup_hook(instance->env, EnvCleanup, instance);
}

void CallJs(napi_env env, napi_value js_callback, void*, void* data) {
  EventPayload* payload = static_cast<EventPayload*>(data);
  if (payload == nullptr) return;
  if (env == nullptr || js_callback == nullptr) {
    DeletePayload(payload);
    return;
  }
  napi_value object = nullptr;
  if (payload->kind == EventPayload::kSelection) {
    object = MakeSelectionObject(env, payload->text, payload->program);
  } else if (payload->kind == EventPayload::kMouse) {
    if (napi_create_object(env, &object) == napi_ok) {
      SetString(env, object, "type", "mouse-event");
      SetString(env, object, "action", payload->action);
      SetNumber(env, object, "x", payload->x);
      SetNumber(env, object, "y", payload->y);
      SetNumber(env, object, "button", payload->button);
      SetNumber(env, object, "flag", payload->flag);
    }
  } else {
    if (napi_create_object(env, &object) == napi_ok) {
      SetString(env, object, "type", "keyboard-event");
      SetString(env, object, "action", payload->action);
      SetString(env, object, "uniKey", payload->uni_key);
      SetNumber(env, object, "vkCode", payload->vk_code);
      SetBoolean(env, object, "sys", payload->sys);
      SetNumber(env, object, "flags", payload->flags);
    }
  }
  if (object != nullptr) {
    napi_value undefined = Undefined(env);
    napi_value result = nullptr;
    napi_status status = napi_call_function(env, undefined, js_callback, 1, &object, &result);
    if (status == napi_pending_exception) {
      napi_value exception = nullptr;
      napi_get_and_clear_last_exception(env, &exception);
    }
  }
  DeletePayload(payload);
}

void Finalize(napi_env, void* data, void*) {
  HookInstance* instance = static_cast<HookInstance*>(data);
  if (instance == nullptr) return;
  ShutdownInstance(instance, instance->env_closing.load());
  delete instance;
}

void EnvCleanup(void* data) {
  HookInstance* instance = static_cast<HookInstance*>(data);
  if (instance == nullptr) return;
  instance->env_closing.store(true);
  ShutdownInstance(instance, true);
}

bool GetInstance(napi_env env, napi_callback_info info, HookInstance** output) {
  napi_value this_arg = nullptr;
  if (napi_get_cb_info(env, info, nullptr, nullptr, &this_arg, nullptr) != napi_ok || this_arg == nullptr) {
    ThrowError(env, "Invalid TextSelectionHook instance");
    return false;
  }
  void* data = nullptr;
  if (napi_unwrap(env, this_arg, &data) != napi_ok || data == nullptr) {
    ThrowError(env, "Invalid TextSelectionHook instance");
    return false;
  }
  *output = static_cast<HookInstance*>(data);
  return true;
}

napi_value Constructor(napi_env env, napi_callback_info info) {
  napi_value this_arg = nullptr;
  size_t argc = 0;
  if (napi_get_cb_info(env, info, &argc, nullptr, &this_arg, nullptr) != napi_ok || this_arg == nullptr) {
    ThrowError(env, "Failed to construct TextSelectionHook");
    return nullptr;
  }
  HookInstance* instance = new HookInstance();
  instance->env = env;
  if (napi_wrap(env, this_arg, instance, Finalize, nullptr, nullptr) != napi_ok) {
    delete instance;
    ThrowError(env, "Failed to initialize TextSelectionHook");
    return nullptr;
  }
  return this_arg;
}

napi_value Start(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  size_t argc = 1;
  napi_value args[1] = {nullptr};
  napi_value this_arg = nullptr;
  if (napi_get_cb_info(env, info, &argc, args, &this_arg, nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc < 1 || !IsType(env, args[0], napi_function)) {
    ThrowTypeError(env, "Function expected as first argument");
    return nullptr;
  }
  if (instance->running.load()) {
    ThrowError(env, "Text selection hook is already running");
    return nullptr;
  }
  {
    std::lock_guard<std::mutex> lock(instance->emit_mutex);
    if (instance->tsfn != nullptr) {
      ThrowError(env, "ThreadSafeFunction objects are not clean");
      return nullptr;
    }
  }
  napi_value resource_name = nullptr;
  if (napi_create_string_utf8(env, "selection-hook", NAPI_AUTO_LENGTH, &resource_name) != napi_ok) {
    ThrowError(env, "Failed to create callback resource");
    return nullptr;
  }
  napi_threadsafe_function function = nullptr;
  if (napi_create_threadsafe_function(
          env, args[0], nullptr, resource_name, 0, 1, nullptr, nullptr, nullptr, CallJs, &function) != napi_ok ||
      function == nullptr) {
    ThrowError(env, "Failed to create callback");
    return nullptr;
  }
  {
    std::lock_guard<std::mutex> lock(instance->emit_mutex);
    instance->tsfn = function;
  }
  instance->running.store(true);

  bool registered = false;
  {
    std::lock_guard<std::mutex> lock(instance->cleanup_mutex);
    if (instance->cleanup_hook_registered ||
        napi_add_env_cleanup_hook(env, EnvCleanup, instance) == napi_ok) {
      instance->cleanup_hook_registered = true;
      registered = true;
    }
  }
  if (!registered) {
    ShutdownInstance(instance, false);
    ThrowError(env, "Failed to register environment cleanup hook");
    return nullptr;
  }

  std::string text;
  std::string source;
  if (ReadCurrentClipboard(instance, text, source)) {
    instance->last_text = text;
  } else {
    instance->last_text.clear();
  }
  SubscribePasteboard(instance);
  try {
    instance->watch_thread = std::thread(WatcherLoop, instance);
  } catch (const std::exception&) {
    ShutdownInstance(instance, false);
    ThrowError(env, "Failed to start selection watcher");
    return nullptr;
  }
  RegisterInputMonitors(instance);
  return Undefined(env);
}

napi_value Stop(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  ShutdownInstance(instance, false);
  return Undefined(env);
}

napi_value EnableMouseMoveEvent(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  instance->enable_mouse_move.store(true);
  return Undefined(env);
}

napi_value DisableMouseMoveEvent(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  instance->enable_mouse_move.store(false);
  return Undefined(env);
}

napi_value EnableClipboard(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  instance->clipboard_enabled.store(true);
  return Undefined(env);
}

napi_value DisableClipboard(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  instance->clipboard_enabled.store(false);
  return Undefined(env);
}

napi_value SetClipboardMode(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  size_t argc = 2;
  napi_value args[2] = {nullptr, nullptr};
  napi_value this_arg = nullptr;
  if (napi_get_cb_info(env, info, &argc, args, &this_arg, nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc >= 1 && IsType(env, args[0], napi_number)) {
    int32_t mode = 0;
    if (napi_get_value_int32(env, args[0], &mode) == napi_ok) instance->clipboard_mode.store(mode);
  }
  if (argc >= 2 && IsArray(env, args[1])) {
    std::vector<std::string> values;
    if (ReadStringArray(env, args[1], values)) {
      std::lock_guard<std::mutex> lock(instance->config_mutex);
      instance->clipboard_filter_list = std::move(values);
    }
  }
  return Undefined(env);
}

napi_value SetGlobalFilterMode(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  size_t argc = 2;
  napi_value args[2] = {nullptr, nullptr};
  napi_value this_arg = nullptr;
  if (napi_get_cb_info(env, info, &argc, args, &this_arg, nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc < 2 || !IsType(env, args[0], napi_number) || !IsArray(env, args[1])) {
    ThrowTypeError(env, "Number and Array expected as arguments");
    return nullptr;
  }
  int32_t mode = 0;
  if (napi_get_value_int32(env, args[0], &mode) != napi_ok) {
    ThrowTypeError(env, "Number and Array expected as arguments");
    return nullptr;
  }
  std::vector<std::string> values;
  if (!ReadStringArray(env, args[1], values)) {
    ThrowTypeError(env, "Number and Array expected as arguments");
    return nullptr;
  }
  {
    std::lock_guard<std::mutex> lock(instance->config_mutex);
    instance->global_filter_mode.store(mode);
    instance->global_filter_list = std::move(values);
  }
  return Undefined(env);
}

napi_value SetFineTunedList(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  size_t argc = 2;
  napi_value args[2] = {nullptr, nullptr};
  napi_value this_arg = nullptr;
  if (napi_get_cb_info(env, info, &argc, args, &this_arg, nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc >= 1 && IsType(env, args[0], napi_number)) {
    int32_t list_type = 0;
    if (napi_get_value_int32(env, args[0], &list_type) == napi_ok) instance->fine_tuned_type = list_type;
  }
  if (argc >= 2 && IsArray(env, args[1])) {
    std::vector<std::string> values;
    if (ReadStringArray(env, args[1], values)) {
      std::lock_guard<std::mutex> lock(instance->config_mutex);
      instance->fine_tuned_list = std::move(values);
    }
  }
  return Undefined(env);
}

napi_value SetSelectionPassiveMode(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  size_t argc = 1;
  napi_value args[1] = {nullptr};
  napi_value this_arg = nullptr;
  if (napi_get_cb_info(env, info, &argc, args, &this_arg, nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc < 1 || !IsType(env, args[0], napi_boolean)) {
    ThrowTypeError(env, "Boolean expected as argument");
    return nullptr;
  }
  bool value = false;
  if (napi_get_value_bool(env, args[0], &value) != napi_ok) {
    ThrowTypeError(env, "Boolean expected as argument");
    return nullptr;
  }
  instance->passive_mode.store(value);
  return Undefined(env);
}

napi_value GetCurrentSelection(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  napi_value null_value = nullptr;
  napi_get_null(env, &null_value);
  if (!instance->running.load()) return null_value;
  std::string text;
  std::string source;
  if (!ReadCurrentClipboard(instance, text, source) || IsTrimmedEmpty(text)) return null_value;
  if (!SelectionAllowed(instance, source)) return null_value;
  napi_value object = MakeSelectionObject(env, text, source);
  return object != nullptr ? object : null_value;
}

napi_value WriteToClipboard(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  size_t argc = 1;
  napi_value args[1] = {nullptr};
  napi_value this_arg = nullptr;
  if (napi_get_cb_info(env, info, &argc, args, &this_arg, nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc < 1 || !IsType(env, args[0], napi_string)) {
    ThrowTypeError(env, "String expected as argument");
    return nullptr;
  }
  std::string text;
  if (!GetString(env, args[0], text)) {
    ThrowTypeError(env, "String expected as argument");
    return nullptr;
  }
  PasteboardApi& api = GetPasteboardApi();
  bool written = api.loaded ? WritePasteboard(api, text) : WriteFallback(text);
  napi_value result = nullptr;
  napi_get_boolean(env, written, &result);
  return result;
}

napi_value ReadFromClipboard(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  std::string text;
  std::string source;
  if (!ReadCurrentClipboard(instance, text, source) || text.empty()) {
    napi_value null_value = nullptr;
    napi_get_null(env, &null_value);
    return null_value;
  }
  napi_value result = nullptr;
  napi_create_string_utf8(env, text.data(), text.size(), &result);
  return result;
}

bool HasInputDeviceAccess() {
  if (geteuid() == 0) return true;
  if (GetInputApi().loaded) return true;
  DIR* directory = opendir("/dev/input");
  if (directory == nullptr) return false;
  bool accessible = false;
  for (dirent* entry = readdir(directory); entry != nullptr; entry = readdir(directory)) {
    if (std::strncmp(entry->d_name, "event", 5) != 0) continue;
    std::string path = std::string("/dev/input/") + entry->d_name;
    int fd = open(path.c_str(), O_RDONLY | O_NONBLOCK);
    if (fd >= 0) {
      close(fd);
      accessible = true;
      break;
    }
  }
  closedir(directory);
  return accessible;
}

napi_value LinuxGetEnvInfo(napi_env env, napi_callback_info info) {
  HookInstance* instance = nullptr;
  if (!GetInstance(env, info, &instance)) return nullptr;
  napi_value object = nullptr;
  if (napi_create_object(env, &object) != napi_ok) return nullptr;
  SetNumber(env, object, "displayProtocol", 0);
  SetNumber(env, object, "compositorType", 0);
  SetBoolean(env, object, "hasInputDeviceAccess", HasInputDeviceAccess());
  SetBoolean(env, object, "isRoot", geteuid() == 0);
  return object;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"start", nullptr, Start, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"stop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"enableMouseMoveEvent", nullptr, EnableMouseMoveEvent, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"disableMouseMoveEvent", nullptr, DisableMouseMoveEvent, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"enableClipboard", nullptr, EnableClipboard, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"disableClipboard", nullptr, DisableClipboard, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setClipboardMode", nullptr, SetClipboardMode, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setGlobalFilterMode", nullptr, SetGlobalFilterMode, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setFineTunedList", nullptr, SetFineTunedList, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setSelectionPassiveMode", nullptr, SetSelectionPassiveMode, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"getCurrentSelection", nullptr, GetCurrentSelection, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"writeToClipboard", nullptr, WriteToClipboard, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"readFromClipboard", nullptr, ReadFromClipboard, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"linuxGetEnvInfo", nullptr, LinuxGetEnvInfo, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_value constructor = nullptr;
  if (napi_define_class(env,
                        "TextSelectionHook",
                        NAPI_AUTO_LENGTH,
                        Constructor,
                        nullptr,
                        sizeof(properties) / sizeof(properties[0]),
                        properties,
                        &constructor) != napi_ok) {
    ThrowError(env, "Failed to define TextSelectionHook");
    return exports;
  }
  napi_set_named_property(env, exports, "TextSelectionHook", constructor);
  return exports;
}

}  // namespace

NAPI_MODULE_INIT() {
  return Init(env, exports);
}
