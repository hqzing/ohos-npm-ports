#include <node_api.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include <unistd.h>

namespace {

struct WindowManagerRect {
  int32_t pos_x = 0;
  int32_t pos_y = 0;
  uint32_t width = 0;
  uint32_t height = 0;
};

struct MainWindowInfo {
  uint64_t display_id = 0;
  int32_t window_id = 0;
  bool showing = false;
  const char* label = nullptr;
};

using GetAllMainWindowInfoFn =
    int32_t (*)(MainWindowInfo** info_list, size_t* main_window_info_size);
using ReleaseAllMainWindowInfoFn = void (*)(MainWindowInfo* info_list);
using GetAllWindowLayoutInfoListFn =
    int32_t (*)(int64_t display_id, WindowManagerRect** window_layout_info_list,
                size_t* window_layout_info_size);
using ReleaseAllWindowLayoutInfoListFn = void (*)(WindowManagerRect* list);
using GetDefaultDisplayIdFn = int32_t (*)(uint64_t* display_id);

struct WindowManagerApi {
  void* handle = nullptr;
  GetAllMainWindowInfoFn get_all_main = nullptr;
  ReleaseAllMainWindowInfoFn release_all_main = nullptr;
  GetAllWindowLayoutInfoListFn get_all_layout = nullptr;
  ReleaseAllWindowLayoutInfoListFn release_all_layout = nullptr;
};

struct DisplayManagerApi {
  void* handle = nullptr;
  GetDefaultDisplayIdFn get_default_display_id = nullptr;
};

struct WindowInfo {
  std::string title;
  std::string application;
  std::string path;
  int32_t pid = -1;
  std::string icon;
};

struct WindowRecord {
  int32_t window_id = 0;
  uint64_t display_id = 0;
  bool showing = false;
  std::string label;
};

struct ProcessInfo {
  int32_t pid = -1;
  std::string path;
  std::string name;
};

std::mutex g_mutex;
std::unordered_map<unsigned int, napi_threadsafe_function> g_watches;
std::atomic<unsigned int> g_next_watch_id{1};
std::thread* g_watch_thread = nullptr;
std::atomic<bool> g_thread_should_exit{false};

template <typename Function>
Function LoadSymbol(void* handle, const char* name) {
  void* symbol = dlsym(handle, name);
  if (symbol == nullptr) return nullptr;
  Function function = nullptr;
  std::memcpy(&function, &symbol, sizeof(function));
  return function;
}

void* OpenFirstLibrary(const char* const* names, size_t count) {
  for (size_t index = 0; index < count; ++index) {
    void* handle = dlopen(names[index], RTLD_NOW | RTLD_LOCAL);
    if (handle != nullptr) return handle;
  }
  return nullptr;
}

const WindowManagerApi& GetWindowManagerApi() {
  static const WindowManagerApi api = []() {
    static const char* const libraries[] = {
        "libnative_window_manager.so",
        "libnative_window_manager.z.so",
        "/system/lib64/libnative_window_manager.so",
    };
    WindowManagerApi result;
    result.handle = OpenFirstLibrary(libraries, 3);
    if (result.handle == nullptr) return result;
    result.get_all_main = LoadSymbol<GetAllMainWindowInfoFn>(
        result.handle, "OH_WindowManager_GetAllMainWindowInfo");
    result.release_all_main = LoadSymbol<ReleaseAllMainWindowInfoFn>(
        result.handle, "OH_WindowManager_ReleaseAllMainWindowInfo");
    result.get_all_layout = LoadSymbol<GetAllWindowLayoutInfoListFn>(
        result.handle, "OH_WindowManager_GetAllWindowLayoutInfoList");
    result.release_all_layout = LoadSymbol<ReleaseAllWindowLayoutInfoListFn>(
        result.handle, "OH_WindowManager_ReleaseAllWindowLayoutInfoList");
    if (result.get_all_main == nullptr || result.release_all_main == nullptr) {
      result.get_all_main = nullptr;
      result.release_all_main = nullptr;
    }
    if (result.get_all_layout == nullptr ||
        result.release_all_layout == nullptr) {
      result.get_all_layout = nullptr;
      result.release_all_layout = nullptr;
    }
    return result;
  }();
  return api;
}

const DisplayManagerApi& GetDisplayManagerApi() {
  static const DisplayManagerApi api = []() {
    static const char* const libraries[] = {
        "libnative_display_manager.so",
        "libnative_display_manager.z.so",
        "/system/lib64/libnative_display_manager.so",
    };
    DisplayManagerApi result;
    result.handle = OpenFirstLibrary(libraries, 3);
    if (result.handle == nullptr) return result;
    result.get_default_display_id = LoadSymbol<GetDefaultDisplayIdFn>(
        result.handle, "OH_NativeDisplayManager_GetDefaultDisplayId");
    return result;
  }();
  return api;
}

int64_t DefaultDisplayId() {
  const DisplayManagerApi& api = GetDisplayManagerApi();
  if (api.get_default_display_id == nullptr) return 0;
  uint64_t display_id = 0;
  if (api.get_default_display_id(&display_id) != 0) return 0;
  return static_cast<int64_t>(display_id);
}

std::optional<WindowRecord> QueryActiveWindowRecord() {
  const WindowManagerApi& api = GetWindowManagerApi();
  if (api.get_all_main != nullptr && api.release_all_main != nullptr) {
    MainWindowInfo* list = nullptr;
    size_t size = 0;
    const int32_t status = api.get_all_main(&list, &size);
    std::optional<WindowRecord> selected;
    if (status == 0 && list != nullptr) {
      for (size_t index = 0; index < size; ++index) {
        const MainWindowInfo& info = list[index];
        if (!info.showing || info.window_id <= 0) continue;
        WindowRecord record;
        record.window_id = info.window_id;
        record.display_id = info.display_id;
        record.showing = info.showing;
        if (info.label != nullptr) record.label = info.label;
        selected = std::move(record);
        break;
      }
      api.release_all_main(list);
    }
    if (selected.has_value()) return selected;
  }
  if (api.get_all_layout != nullptr && api.release_all_layout != nullptr) {
    WindowManagerRect* list = nullptr;
    size_t size = 0;
    const int64_t display_id = DefaultDisplayId();
    const int32_t status = api.get_all_layout(display_id, &list, &size);
    const bool has_visible_window =
        status == 0 && list != nullptr && size > 0;
    if (list != nullptr) api.release_all_layout(list);
    if (has_visible_window) {
      WindowRecord record;
      record.display_id = static_cast<uint64_t>(display_id);
      record.showing = true;
      return record;
    }
  }
  return std::nullopt;
}

std::string ReadTextFile(const std::string& path, size_t limit = 4096) {
  const int descriptor = open(path.c_str(), O_RDONLY);
  if (descriptor < 0) return {};
  std::string result;
  char buffer[256];
  while (result.size() < limit) {
    const ssize_t count = read(descriptor, buffer, sizeof(buffer));
    if (count <= 0) break;
    result.append(buffer, static_cast<size_t>(count));
    if (result.find('\0') != std::string::npos) break;
  }
  close(descriptor);
  const size_t end = result.find_first_of(std::string("\0\n\r", 3));
  if (end != std::string::npos) result.resize(end);
  while (!result.empty() &&
         std::isspace(static_cast<unsigned char>(result.back()))) {
    result.pop_back();
  }
  return result;
}

std::string ReadFirstArgument(const std::string& path) {
  const int descriptor = open(path.c_str(), O_RDONLY);
  if (descriptor < 0) return {};
  std::string result;
  char buffer[256];
  while (result.size() < 4096) {
    const ssize_t count = read(descriptor, buffer, sizeof(buffer));
    if (count <= 0) break;
    const size_t start = result.size();
    result.append(buffer, static_cast<size_t>(count));
    const size_t terminator = result.find('\0', start);
    if (terminator != std::string::npos) {
      result.resize(terminator);
      break;
    }
  }
  close(descriptor);
  return result;
}

std::string ReadExecutablePath(int32_t pid) {
  const std::string path = "/proc/" + std::to_string(pid) + "/exe";
  char buffer[4096];
  const ssize_t length =
      readlink(path.c_str(), buffer, sizeof(buffer) - 1);
  if (length <= 0) return {};
  std::string result(buffer, static_cast<size_t>(length));
  static const std::string deleted_suffix = " (deleted)";
  if (result.size() > deleted_suffix.size() &&
      result.compare(result.size() - deleted_suffix.size(),
                     deleted_suffix.size(), deleted_suffix) == 0) {
    result.resize(result.size() - deleted_suffix.size());
  }
  return result;
}

std::string NormalizeProcessName(const std::string& value) {
  std::string result;
  result.reserve(value.size());
  for (unsigned char character : value) {
    if (std::isalnum(character)) {
      result.push_back(static_cast<char>(std::tolower(character)));
    }
  }
  return result;
}

std::string FileBasename(const std::string& path) {
  const size_t slash = path.find_last_of('/');
  return slash == std::string::npos ? path : path.substr(slash + 1);
}

std::optional<ProcessInfo> FindProcess(const std::string& label) {
  const std::string target = NormalizeProcessName(label);
  if (target.empty()) return std::nullopt;
  DIR* directory = opendir("/proc");
  if (directory == nullptr) return std::nullopt;
  std::vector<int32_t> pids;
  while (dirent* entry = readdir(directory)) {
    const std::string name = entry->d_name;
    if (name.empty()) continue;
    bool numeric = true;
    for (unsigned char character : name) {
      if (!std::isdigit(character)) {
        numeric = false;
        break;
      }
    }
    if (!numeric) continue;
    const long value = std::strtol(name.c_str(), nullptr, 10);
    if (value > 0 && value <= INT32_MAX) {
      pids.push_back(static_cast<int32_t>(value));
    }
  }
  closedir(directory);
  std::sort(pids.begin(), pids.end());
  std::optional<ProcessInfo> partial;
  for (int32_t pid : pids) {
    const std::string base = "/proc/" + std::to_string(pid);
    const std::string comm = ReadTextFile(base + "/comm");
    const std::string executable = ReadExecutablePath(pid);
    const std::string executable_name = FileBasename(executable);
    const std::string command = ReadFirstArgument(base + "/cmdline");
    const std::string command_name = FileBasename(command);
    const std::string candidates[] = {
        NormalizeProcessName(comm),
        NormalizeProcessName(executable_name),
        NormalizeProcessName(command_name),
    };
    for (const std::string& candidate : candidates) {
      if (!candidate.empty() && candidate == target) {
        std::string name = executable_name;
        if (name.empty()) name = command_name;
        if (name.empty()) name = comm;
        if (name.empty()) name = label;
        std::string path = executable;
        if (path.empty()) path = command;
        return ProcessInfo{pid, path, name};
      }
    }
    if (!partial.has_value()) {
      const std::string executable_key =
          NormalizeProcessName(executable_name);
      const std::string command_key = NormalizeProcessName(command_name);
      for (const std::string& key : {executable_key, command_key}) {
        if (key.size() >= 2 &&
            (target.find(key) != std::string::npos ||
             key.find(target) != std::string::npos)) {
          std::string name = executable_name;
          if (name.empty()) name = command_name;
          if (name.empty()) name = comm;
          if (name.empty()) name = label;
          std::string path = executable;
          if (path.empty()) path = command;
          partial = ProcessInfo{pid, path, name};
          break;
        }
      }
    }
  }
  return partial;
}

std::optional<WindowInfo> GetActiveWindowInfo() {
  const std::optional<WindowRecord> record = QueryActiveWindowRecord();
  if (!record.has_value()) return std::nullopt;
  WindowInfo info;
  // OpenHarmony's native WindowManager shows the main window task label and
  // does not expose a separate window title through its NDK.
  info.title = record->label;
  info.application = record->label;
  const std::optional<ProcessInfo> process = FindProcess(record->label);
  if (process.has_value()) {
    info.pid = process->pid;
    info.path = process->path;
    if (!process->name.empty()) info.application = process->name;
  }
  // Application icons live in ArkUI resources; the NDK exposes no lookup for
  // an arbitrary process path, so the documented empty-string placeholder is
  // returned instead of fabricating image data.
  return info;
}

std::string StateKey(const std::optional<WindowInfo>& info) {
  if (!info.has_value()) return "null";
  std::string key = "window";
  for (const std::string* field :
       {&info->title, &info->application, &info->path}) {
    key.push_back('\x1f');
    key.append(*field);
  }
  key.push_back('\x1f');
  key.append(std::to_string(info->pid));
  key.push_back('\x1f');
  key.append(info->icon);
  return key;
}

napi_value CreateWindowInfoObject(napi_env env, const WindowInfo& info) {
  napi_value object = nullptr;
  if (napi_create_object(env, &object) != napi_ok) return nullptr;
  const auto set_string = [env, object](const char* name,
                                        const std::string& value) {
    napi_value string = nullptr;
    if (napi_create_string_utf8(env, value.c_str(), value.size(), &string) !=
        napi_ok) {
      return false;
    }
    return napi_set_named_property(env, object, name, string) == napi_ok;
  };
  if (!set_string("title", info.title)) return nullptr;
  if (!set_string("application", info.application)) return nullptr;
  if (!set_string("path", info.path)) return nullptr;
  if (!set_string("icon", info.icon)) return nullptr;
  napi_value pid = nullptr;
  if (napi_create_int32(env, info.pid, &pid) != napi_ok) return nullptr;
  if (napi_set_named_property(env, object, "pid", pid) != napi_ok) {
    return nullptr;
  }
  return object;
}

void CallJsCallback(napi_env env, napi_value js_callback, void* context,
                    void* data) {
  (void)context;
  std::unique_ptr<WindowInfo> info(static_cast<WindowInfo*>(data));
  if (env == nullptr || js_callback == nullptr) return;
  napi_value argument = nullptr;
  if (info != nullptr) {
    argument = CreateWindowInfoObject(env, *info);
    if (argument == nullptr) return;
  } else if (napi_get_null(env, &argument) != napi_ok) {
    return;
  }
  napi_value undefined = nullptr;
  napi_value result = nullptr;
  if (napi_get_undefined(env, &undefined) != napi_ok) return;
  napi_call_function(env, undefined, js_callback, 1, &argument, &result);
}

void BroadcastWindowInfo(const std::optional<WindowInfo>& info) {
  std::lock_guard<std::mutex> lock(g_mutex);
  for (const auto& entry : g_watches) {
    napi_threadsafe_function callback = entry.second;
    if (callback == nullptr) continue;
    WindowInfo* copy = nullptr;
    if (info.has_value()) copy = new WindowInfo(*info);
    const napi_status status = napi_call_threadsafe_function(
        callback, copy, napi_tsfn_nonblocking);
    if (status != napi_ok) delete copy;
  }
}

void WatchThreadMain() {
  bool first = true;
  std::string previous;
  while (!g_thread_should_exit.load(std::memory_order_relaxed)) {
    const std::optional<WindowInfo> info = GetActiveWindowInfo();
    const std::string key = StateKey(info);
    if (first || key != previous) {
      first = false;
      previous = key;
      BroadcastWindowInfo(info);
    }
    for (int slice = 0; slice < 10; ++slice) {
      if (g_thread_should_exit.load(std::memory_order_relaxed)) break;
      usleep(10000);
    }
  }
}

void OnEnvironmentCleanup(void* arg) {
  (void)arg;
  g_thread_should_exit.store(true, std::memory_order_relaxed);
  std::thread* thread = nullptr;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    thread = g_watch_thread;
    g_watch_thread = nullptr;
  }
  if (thread != nullptr) {
    if (thread->joinable()) thread->join();
    delete thread;
  }
  std::vector<napi_threadsafe_function> callbacks;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    callbacks.reserve(g_watches.size());
    for (const auto& entry : g_watches) callbacks.push_back(entry.second);
    g_watches.clear();
  }
  for (napi_threadsafe_function callback : callbacks) {
    if (callback != nullptr) {
      napi_release_threadsafe_function(callback, napi_tsfn_abort);
    }
  }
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

napi_value GetActiveWindow(napi_env env, napi_callback_info info) {
  (void)info;
  const std::optional<WindowInfo> window = GetActiveWindowInfo();
  if (!window.has_value()) {
    ThrowError(env, "Failed to get active window");
    return nullptr;
  }
  napi_value object = CreateWindowInfoObject(env, *window);
  if (object == nullptr) {
    ThrowError(env, "Failed to encode active window");
    return nullptr;
  }
  return object;
}

napi_value Subscribe(napi_env env, napi_callback_info info) {
  size_t argc = 16;
  napi_value arguments[16];
  if (napi_get_cb_info(env, info, &argc, arguments, nullptr, nullptr) !=
      napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc != 1) {
    ThrowTypeError(env, "Expected 1 argument");
    return nullptr;
  }
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, arguments[0], &type) != napi_ok ||
      type != napi_function) {
    ThrowTypeError(env, "Expected first argument to be function");
    return nullptr;
  }
  napi_value resource_name = nullptr;
  if (napi_create_string_utf8(env, "Active Window Callback",
                              NAPI_AUTO_LENGTH, &resource_name) != napi_ok) {
    ThrowError(env, "Failed to create callback name");
    return nullptr;
  }
  napi_threadsafe_function callback = nullptr;
  if (napi_create_threadsafe_function(env, arguments[0], nullptr,
                                      resource_name, 0, 1, nullptr, nullptr,
                                      nullptr, CallJsCallback,
                                      &callback) != napi_ok ||
      callback == nullptr) {
    ThrowError(env, "Failed to create callback");
    return nullptr;
  }
  unsigned int watch_id = g_next_watch_id.fetch_add(1);
  if (watch_id == 0) watch_id = g_next_watch_id.fetch_add(1);
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    g_watches[watch_id] = callback;
    if (g_watch_thread == nullptr) {
      g_thread_should_exit.store(false, std::memory_order_relaxed);
      try {
        g_watch_thread = new std::thread(WatchThreadMain);
      } catch (...) {
        g_watches.erase(watch_id);
        napi_release_threadsafe_function(callback, napi_tsfn_abort);
        ThrowError(env, "Failed to start active window watcher");
        return nullptr;
      }
    }
  }
  napi_value result = nullptr;
  if (napi_create_uint32(env, watch_id, &result) != napi_ok) {
    ThrowError(env, "Failed to encode watch id");
    return nullptr;
  }
  return result;
}

napi_value Unsubscribe(napi_env env, napi_callback_info info) {
  size_t argc = 16;
  napi_value arguments[16];
  if (napi_get_cb_info(env, info, &argc, arguments, nullptr, nullptr) !=
      napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argc != 1) {
    ThrowTypeError(env, "Expected 1 argument");
    return nullptr;
  }
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, arguments[0], &type) != napi_ok ||
      type != napi_number) {
    ThrowTypeError(env, "Expected first argument to be number");
    return nullptr;
  }
  uint32_t watch_id = 0;
  if (napi_get_value_uint32(env, arguments[0], &watch_id) != napi_ok) {
    ThrowTypeError(env, "Expected first argument to be number");
    return nullptr;
  }
  napi_threadsafe_function callback = nullptr;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    const auto found = g_watches.find(watch_id);
    if (found != g_watches.end()) {
      callback = found->second;
      g_watches.erase(found);
    }
  }
  if (callback != nullptr) {
    napi_release_threadsafe_function(callback, napi_tsfn_abort);
  }
  return Undefined(env);
}

napi_value Initialize(napi_env env, napi_callback_info info) {
  (void)info;
  (void)GetWindowManagerApi();
  return Undefined(env);
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"getActiveWindow", nullptr, GetActiveWindow, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"subscribe", nullptr, Subscribe, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"unsubscribe", nullptr, Unsubscribe, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"initialize", nullptr, Initialize, nullptr, nullptr, nullptr,
       napi_default, nullptr},
  };
  napi_define_properties(env, exports,
                         sizeof(properties) / sizeof(properties[0]),
                         properties);
  napi_add_env_cleanup_hook(env, OnEnvironmentCleanup, nullptr);
  return exports;
}
