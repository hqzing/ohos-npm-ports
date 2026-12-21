#include <node_api.h>

#include <dirent.h>
#include <dlfcn.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <optional>
#include <sstream>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace {

constexpr const char* kFixtureVariable = "OHOS_GET_WINDOWS_FIXTURE";

struct Rect {
  int32_t x = 0;
  int32_t y = 0;
  uint32_t width = 0;
  uint32_t height = 0;
};

struct WindowManagerRect {
  int32_t pos_x = 0;
  int32_t pos_y = 0;
  uint32_t width = 0;
  uint32_t height = 0;
};

struct WindowManagerMainWindowInfo {
  uint64_t display_id = 0;
  int32_t window_id = 0;
  bool showing = false;
  const char* label = nullptr;
};

struct WindowManagerWindowProperties {
  WindowManagerRect window_rect;
  WindowManagerRect drawable_rect;
  int32_t type = 0;
  bool is_full_screen = false;
  bool is_layout_full_screen = false;
  bool focusable = false;
  bool touchable = false;
  float brightness = 0.0F;
  bool is_keep_screen_on = false;
  bool is_privacy_mode = false;
  bool is_transparent = false;
  uint32_t id = 0;
  uint32_t display_id = 0;
};

using GetAllMainWindowInfo = int32_t (*)(WindowManagerMainWindowInfo**, size_t*);
using ReleaseAllMainWindowInfo = void (*)(WindowManagerMainWindowInfo*);
using GetWindowProperties = int32_t (*)(int32_t, WindowManagerWindowProperties*);
using GetAllWindowLayoutInfoList = int32_t (*)(int64_t, WindowManagerRect**, size_t*);
using ReleaseAllWindowLayoutInfoList = void (*)(WindowManagerRect*);
using GetDefaultDisplayId = int32_t (*)(uint64_t*);

struct WindowManagerFunctions {
  GetAllMainWindowInfo get_all_main = nullptr;
  ReleaseAllMainWindowInfo release_all_main = nullptr;
  GetWindowProperties get_properties = nullptr;
  GetAllWindowLayoutInfoList get_all_layout = nullptr;
  ReleaseAllWindowLayoutInfoList release_all_layout = nullptr;
};

struct DisplayManagerFunctions {
  GetDefaultDisplayId get_default_display_id = nullptr;
};

void* OpenLibrary(const char* const* names, size_t count) {
  for (size_t index = 0; index < count; ++index) {
    void* handle = dlopen(names[index], RTLD_NOW | RTLD_LOCAL);
    if (handle != nullptr) return handle;
  }
  return nullptr;
}

template <typename Function>
Function LoadSymbol(void* handle, const char* name) {
  return reinterpret_cast<Function>(dlsym(handle, name));
}

const WindowManagerFunctions* WindowManagerApi() {
  static const std::optional<WindowManagerFunctions> api = []() -> std::optional<WindowManagerFunctions> {
    static constexpr const char* kLibraries[] = {
        "libnative_window_manager.so",
        "libnative_window_manager.z.so",
    };
    void* handle = OpenLibrary(kLibraries, 2);
    if (handle == nullptr) return std::nullopt;
    WindowManagerFunctions functions;
    functions.get_all_main = LoadSymbol<GetAllMainWindowInfo>(
        handle, "OH_WindowManager_GetAllMainWindowInfo");
    functions.release_all_main = LoadSymbol<ReleaseAllMainWindowInfo>(
        handle, "OH_WindowManager_ReleaseAllMainWindowInfo");
    functions.get_properties = LoadSymbol<GetWindowProperties>(
        handle, "OH_WindowManager_GetWindowProperties");
    functions.get_all_layout = LoadSymbol<GetAllWindowLayoutInfoList>(
        handle, "OH_WindowManager_GetAllWindowLayoutInfoList");
    functions.release_all_layout = LoadSymbol<ReleaseAllWindowLayoutInfoList>(
        handle, "OH_WindowManager_ReleaseAllWindowLayoutInfoList");
    const bool has_main = functions.get_all_main != nullptr && functions.release_all_main != nullptr;
    const bool has_layout =
        functions.get_all_layout != nullptr && functions.release_all_layout != nullptr;
    if (!has_main && !has_layout) return std::nullopt;
    if (!has_main) {
      functions.get_all_main = nullptr;
      functions.release_all_main = nullptr;
    }
    if (!has_layout) {
      functions.get_all_layout = nullptr;
      functions.release_all_layout = nullptr;
    }
    return functions;
  }();
  return api ? &*api : nullptr;
}

const DisplayManagerFunctions* DisplayManagerApi() {
  static const std::optional<DisplayManagerFunctions> api = []() -> std::optional<DisplayManagerFunctions> {
    static constexpr const char* kLibraries[] = {
        "libnative_display_manager.so",
        "libnative_display_manager.z.so",
    };
    void* handle = OpenLibrary(kLibraries, 2);
    if (handle == nullptr) return std::nullopt;
    DisplayManagerFunctions functions;
    functions.get_default_display_id = LoadSymbol<GetDefaultDisplayId>(
        handle, "OH_NativeDisplayManager_GetDefaultDisplayId");
    if (functions.get_default_display_id == nullptr) return std::nullopt;
    return functions;
  }();
  return api ? &*api : nullptr;
}

std::optional<uint64_t> DefaultDisplayId() {
  const DisplayManagerFunctions* api = DisplayManagerApi();
  if (api == nullptr) return std::nullopt;
  uint64_t display_id = 0;
  if (api->get_default_display_id(&display_id) != 0) return std::nullopt;
  return display_id;
}

std::string Trim(const std::string& value) {
  size_t begin = 0;
  size_t end = value.size();
  while (begin < end && std::isspace(static_cast<unsigned char>(value[begin]))) ++begin;
  while (end > begin && std::isspace(static_cast<unsigned char>(value[end - 1]))) --end;
  return value.substr(begin, end - begin);
}

struct WindowRecord {
  int32_t id = 0;
  std::string label;
  Rect bounds;
  bool showing = false;
  uint64_t display_id = 0;
};

struct FixtureWindow {
  int32_t id = 0;
  bool showing = false;
  uint64_t display_id = 0;
  std::string label;
};

struct Fixture {
  uint64_t display_id = 0;
  std::vector<FixtureWindow> windows;
  std::unordered_map<int32_t, Rect> rects;
  std::vector<Rect> layout;
};

bool LoadFixture(Fixture& fixture) {
  const char* path = std::getenv(kFixtureVariable);
  if (path == nullptr || path[0] == '\0') return false;
  std::ifstream stream(path);
  if (!stream) return false;
  std::string line;
  while (std::getline(stream, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    const std::string trimmed = Trim(line);
    if (trimmed.empty() || trimmed[0] == '#') continue;
    std::istringstream line_stream(trimmed);
    std::string kind;
    line_stream >> kind;
    if (kind == "display_id") {
      uint64_t value = 0;
      if (line_stream >> value) fixture.display_id = value;
    } else if (kind == "window") {
      int32_t id = 0;
      uint64_t display_id = 0;
      int showing = 0;
      if (line_stream >> id >> display_id >> showing) {
        std::string label;
        std::getline(line_stream, label);
        FixtureWindow window;
        window.id = id;
        window.display_id = display_id;
        window.showing = showing != 0;
        window.label = Trim(label);
        fixture.windows.push_back(std::move(window));
      }
    } else if (kind == "rect") {
      int32_t id = 0;
      int64_t x = 0;
      int64_t y = 0;
      int64_t width = 0;
      int64_t height = 0;
      if (line_stream >> id >> x >> y >> width >> height) {
        fixture.rects[id] = Rect{
            static_cast<int32_t>(x),
            static_cast<int32_t>(y),
            static_cast<uint32_t>(std::max<int64_t>(width, 0)),
            static_cast<uint32_t>(std::max<int64_t>(height, 0)),
        };
      }
    } else if (kind == "layout") {
      uint64_t display_id = 0;
      int64_t x = 0;
      int64_t y = 0;
      int64_t width = 0;
      int64_t height = 0;
      if (line_stream >> display_id >> x >> y >> width >> height) {
        (void)display_id;
        fixture.layout.push_back(Rect{
            static_cast<int32_t>(x),
            static_cast<int32_t>(y),
            static_cast<uint32_t>(std::max<int64_t>(width, 0)),
            static_cast<uint32_t>(std::max<int64_t>(height, 0)),
        });
      }
    }
  }
  return true;
}

bool SameRect(const Rect& left, const Rect& right) {
  return left.x == right.x && left.y == right.y && left.width == right.width &&
         left.height == right.height;
}

void ReorderByLayout(std::vector<WindowRecord>& records, const std::vector<Rect>& layout) {
  if (records.empty() || layout.empty()) return;
  auto rank = [&layout](const WindowRecord& record) -> size_t {
    for (size_t index = 0; index < layout.size(); ++index) {
      if (SameRect(record.bounds, layout[index])) return index;
    }
    return layout.size();
  };
  std::stable_sort(records.begin(), records.end(),
                   [&rank](const WindowRecord& left, const WindowRecord& right) {
                     return rank(left) < rank(right);
                   });
}

std::vector<Rect> QueryLayout(const WindowManagerFunctions& api, uint64_t display_id) {
  std::vector<Rect> layout;
  if (api.get_all_layout == nullptr || api.release_all_layout == nullptr) return layout;
  WindowManagerRect* list = nullptr;
  size_t size = 0;
  const int32_t result = api.get_all_layout(static_cast<int64_t>(display_id), &list, &size);
  if (result != 0 || list == nullptr) {
    if (list != nullptr) api.release_all_layout(list);
    return layout;
  }
  layout.reserve(size);
  for (size_t index = 0; index < size; ++index) {
    const WindowManagerRect& rect = list[index];
    layout.push_back(Rect{
        rect.pos_x,
        rect.pos_y,
        rect.width,
        rect.height,
    });
  }
  api.release_all_layout(list);
  return layout;
}

std::vector<WindowRecord> QueryFixtureRecords(const Fixture& fixture) {
  std::vector<WindowRecord> records;
  for (const FixtureWindow& window : fixture.windows) {
    if (window.id <= 0) continue;
    WindowRecord record;
    record.id = window.id;
    record.label = window.label;
    record.showing = window.showing;
    record.display_id = window.display_id;
    auto rect = fixture.rects.find(window.id);
    if (rect != fixture.rects.end()) record.bounds = rect->second;
    records.push_back(std::move(record));
  }
  if (records.empty() && !fixture.layout.empty()) {
    for (size_t index = 0; index < fixture.layout.size(); ++index) {
      WindowRecord record;
      record.id = static_cast<int32_t>(index + 1);
      record.showing = index == 0;
      record.display_id = fixture.display_id;
      record.bounds = fixture.layout[index];
      records.push_back(std::move(record));
    }
    return records;
  }
  ReorderByLayout(records, fixture.layout);
  return records;
}

std::vector<WindowRecord> QueryWindowRecords() {
  Fixture fixture;
  if (LoadFixture(fixture)) return QueryFixtureRecords(fixture);

  const WindowManagerFunctions* api = WindowManagerApi();
  if (api == nullptr) return {};

  std::vector<WindowRecord> records;
  if (api->get_all_main != nullptr && api->release_all_main != nullptr) {
    WindowManagerMainWindowInfo* list = nullptr;
    size_t size = 0;
    const int32_t result = api->get_all_main(&list, &size);
    if (result == 0 && list != nullptr && size > 0) {
      records.reserve(size);
      for (size_t index = 0; index < size; ++index) {
        const WindowManagerMainWindowInfo& info = list[index];
        if (info.window_id <= 0) continue;
        WindowRecord record;
        record.id = info.window_id;
        record.label = info.label == nullptr ? std::string() : std::string(info.label);
        record.showing = info.showing;
        record.display_id = info.display_id;
        if (api->get_properties != nullptr) {
          WindowManagerWindowProperties properties{};
          if (api->get_properties(info.window_id, &properties) == 0) {
            record.bounds = Rect{
                properties.window_rect.pos_x,
                properties.window_rect.pos_y,
                properties.window_rect.width,
                properties.window_rect.height,
            };
            if (record.display_id == 0) record.display_id = properties.display_id;
          }
        }
        records.push_back(std::move(record));
      }
    }
    if (list != nullptr) api->release_all_main(list);
  }

  if (records.empty() && api->get_all_layout != nullptr && api->release_all_layout != nullptr) {
    const uint64_t display_id = DefaultDisplayId().value_or(0);
    const std::vector<Rect> layout = QueryLayout(*api, display_id);
    records.reserve(layout.size());
    for (size_t index = 0; index < layout.size(); ++index) {
      WindowRecord record;
      record.id = static_cast<int32_t>(index + 1);
      record.showing = index == 0;
      record.display_id = display_id;
      record.bounds = layout[index];
      records.push_back(std::move(record));
    }
    return records;
  }

  if (!records.empty() && api->get_all_layout != nullptr && api->release_all_layout != nullptr) {
    uint64_t display_id = DefaultDisplayId().value_or(records.front().display_id);
    if (display_id == 0) display_id = records.front().display_id;
    const std::vector<Rect> layout = QueryLayout(*api, display_id);
    ReorderByLayout(records, layout);
  }
  return records;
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

std::string ReadSmallFileLine(const std::string& path) {
  std::ifstream stream(path);
  std::string value;
  std::getline(stream, value);
  while (!value.empty() && std::isspace(static_cast<unsigned char>(value.back()))) {
    value.pop_back();
  }
  return value;
}

std::string ReadExecutablePath(uint32_t pid) {
  const std::string path = "/proc/" + std::to_string(pid) + "/exe";
  char buffer[4096];
  const ssize_t length = readlink(path.c_str(), buffer, sizeof(buffer) - 1);
  if (length <= 0) return {};
  return std::string(buffer, static_cast<size_t>(length));
}

std::string ReadCmdlineName(uint32_t pid) {
  std::ifstream stream("/proc/" + std::to_string(pid) + "/cmdline", std::ios::binary);
  if (!stream) return {};
  std::string value;
  std::getline(stream, value, '\0');
  const size_t slash = value.find_last_of('/');
  if (slash != std::string::npos) return value.substr(slash + 1);
  return value;
}

std::string FileBasename(const std::string& path) {
  const size_t slash = path.find_last_of('/');
  return slash == std::string::npos ? path : path.substr(slash + 1);
}

struct ProcessCandidate {
  uint32_t pid = 0;
  std::string path;
  std::string executable;
  std::string comm;
};

std::optional<ProcessCandidate> FindProcess(const std::string& label) {
  const std::string target = NormalizeProcessName(label);
  if (target.empty()) return std::nullopt;
  DIR* directory = opendir("/proc");
  if (directory == nullptr) return std::nullopt;
  std::vector<uint32_t> pids;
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
    pids.push_back(static_cast<uint32_t>(std::strtoul(name.c_str(), nullptr, 10)));
  }
  closedir(directory);
  std::sort(pids.begin(), pids.end());
  std::optional<ProcessCandidate> partial;
  for (uint32_t pid : pids) {
    const std::string comm = ReadSmallFileLine("/proc/" + std::to_string(pid) + "/comm");
    const std::string path = ReadExecutablePath(pid);
    const std::string executable = FileBasename(path);
    const std::string command = ReadCmdlineName(pid);
    const std::string comm_key = NormalizeProcessName(comm);
    const std::string executable_key = NormalizeProcessName(executable);
    const std::string command_key = NormalizeProcessName(command);
    if (target == comm_key || target == executable_key || target == command_key) {
      return ProcessCandidate{
          pid,
          path,
          executable.empty() ? (comm.empty() ? label : comm) : executable,
          comm,
      };
    }
    if (!partial && !executable_key.empty() &&
        (target.find(executable_key) != std::string::npos ||
         executable_key.find(target) != std::string::npos)) {
      partial = ProcessCandidate{pid, path, executable, comm};
    }
  }
  return partial;
}

uint64_t ProcessMemoryUsage(uint32_t pid) {
  if (pid == 0) return 0;
  std::ifstream stream("/proc/" + std::to_string(pid) + "/statm");
  uint64_t total = 0;
  uint64_t resident = 0;
  if (!(stream >> total >> resident)) return 0;
  (void)total;
  long page_size = sysconf(_SC_PAGESIZE);
  if (page_size <= 0) page_size = 4096;
  return resident * static_cast<uint64_t>(page_size);
}

struct WindowResult {
  int32_t id = 0;
  std::string title;
  Rect bounds;
  std::string owner_name;
  std::string owner_path;
  uint32_t owner_process_id = 0;
  uint64_t memory_usage = 0;
};

using ProcessCache = std::unordered_map<std::string, std::optional<ProcessCandidate>>;

WindowResult BuildWindowResult(const WindowRecord& record, ProcessCache* cache) {
  WindowResult result;
  result.id = record.id;
  result.title = record.label;
  result.bounds = record.bounds;
  result.owner_name = record.label;
  if (!record.label.empty()) {
    std::optional<ProcessCandidate> process;
    if (cache != nullptr) {
      auto cached = cache->find(record.label);
      if (cached == cache->end()) {
        cached = cache->emplace(record.label, FindProcess(record.label)).first;
      }
      process = cached->second;
    } else {
      process = FindProcess(record.label);
    }
    if (process.has_value()) {
      result.owner_process_id = process->pid;
      result.owner_path = process->path;
      result.memory_usage = ProcessMemoryUsage(process->pid);
      if (result.owner_name.empty()) {
        result.owner_name = process->comm.empty() ? process->executable : process->comm;
      }
    }
  }
  return result;
}

bool SetNumberProperty(napi_env env, napi_value object, const char* name, double value) {
  napi_value number = nullptr;
  if (napi_create_double(env, value, &number) != napi_ok) return false;
  return napi_set_named_property(env, object, name, number) == napi_ok;
}

bool SetStringProperty(napi_env env, napi_value object, const char* name, const std::string& value) {
  napi_value string = nullptr;
  if (napi_create_string_utf8(env, value.data(), value.size(), &string) != napi_ok) return false;
  return napi_set_named_property(env, object, name, string) == napi_ok;
}

bool SetObjectProperty(napi_env env, napi_value object, const char* name, napi_value value) {
  return napi_set_named_property(env, object, name, value) == napi_ok;
}

napi_value CreateRect(napi_env env, const Rect& rect) {
  napi_value object = nullptr;
  if (napi_create_object(env, &object) != napi_ok) return nullptr;
  if (!SetNumberProperty(env, object, "x", static_cast<double>(rect.x)) ||
      !SetNumberProperty(env, object, "y", static_cast<double>(rect.y)) ||
      !SetNumberProperty(env, object, "width", static_cast<double>(rect.width)) ||
      !SetNumberProperty(env, object, "height", static_cast<double>(rect.height))) {
    return nullptr;
  }
  return object;
}

napi_value CreateWindowObject(napi_env env, const WindowResult& result) {
  napi_value object = nullptr;
  if (napi_create_object(env, &object) != napi_ok) return nullptr;
  if (!SetStringProperty(env, object, "platform", "openharmony") ||
      !SetStringProperty(env, object, "title", result.title) ||
      !SetNumberProperty(env, object, "id", static_cast<double>(result.id))) {
    return nullptr;
  }
  napi_value bounds = CreateRect(env, result.bounds);
  if (bounds == nullptr || !SetObjectProperty(env, object, "bounds", bounds)) return nullptr;

  napi_value owner = nullptr;
  if (napi_create_object(env, &owner) != napi_ok) return nullptr;
  if (!SetStringProperty(env, owner, "name", result.owner_name) ||
      !SetNumberProperty(env, owner, "processId", static_cast<double>(result.owner_process_id)) ||
      !SetStringProperty(env, owner, "path", result.owner_path)) {
    return nullptr;
  }
  if (!SetObjectProperty(env, object, "owner", owner)) return nullptr;
  if (!SetNumberProperty(env, object, "memoryUsage", static_cast<double>(result.memory_usage))) {
    return nullptr;
  }
  return object;
}

napi_value GetActiveWindow(napi_env env, napi_callback_info) {
  const std::vector<WindowRecord> records = QueryWindowRecords();
  const WindowRecord* selected = nullptr;
  for (const WindowRecord& record : records) {
    if (record.showing) {
      selected = &record;
      break;
    }
  }
  if (selected == nullptr && !records.empty()) selected = &records.front();
  if (selected == nullptr) {
    napi_value null_value = nullptr;
    if (napi_get_null(env, &null_value) != napi_ok) return nullptr;
    return null_value;
  }
  const WindowResult result = BuildWindowResult(*selected, nullptr);
  napi_value object = CreateWindowObject(env, result);
  if (object == nullptr) {
    napi_throw_error(env, nullptr, "Failed to build active window result");
  }
  return object;
}

napi_value GetOpenWindows(napi_env env, napi_callback_info) {
  const std::vector<WindowRecord> records = QueryWindowRecords();
  napi_value array = nullptr;
  if (napi_create_array_with_length(env, records.size(), &array) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to create open windows array");
    return nullptr;
  }
  ProcessCache cache;
  for (size_t index = 0; index < records.size(); ++index) {
    const WindowResult result = BuildWindowResult(records[index], &cache);
    napi_value object = CreateWindowObject(env, result);
    if (object == nullptr || napi_set_element(env, array, static_cast<uint32_t>(index), object) != napi_ok) {
      napi_throw_error(env, nullptr, "Failed to build open window result");
      return nullptr;
    }
  }
  return array;
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"getActiveWindow", nullptr, GetActiveWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"getOpenWindows", nullptr, GetOpenWindows, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_define_properties(
          env, exports, sizeof(properties) / sizeof(properties[0]), properties) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to initialize OpenHarmony get-windows binding");
    return nullptr;
  }
  return exports;
}
