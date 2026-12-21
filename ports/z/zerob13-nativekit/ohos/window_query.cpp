#include "windows/window_query.h"

#include <dirent.h>
#include <dlfcn.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace nativekit::platform {
namespace {

struct WindowManagerRect {
  std::int32_t pos_x = 0;
  std::int32_t pos_y = 0;
  std::uint32_t width = 0;
  std::uint32_t height = 0;
};

struct WindowManagerMainWindowInfo {
  std::uint64_t display_id = 0;
  std::int32_t window_id = 0;
  bool showing = false;
  const char* label = nullptr;
};

struct WindowManagerWindowProperties {
  WindowManagerRect window_rect;
  WindowManagerRect drawable_rect;
  std::int32_t type = 0;
  bool is_full_screen = false;
  bool is_layout_full_screen = false;
  bool focusable = false;
  bool touchable = false;
  float brightness = 0.0F;
  bool is_keep_screen_on = false;
  bool is_privacy_mode = false;
  bool is_transparent = false;
  std::uint32_t id = 0;
  std::uint32_t display_id = 0;
};

using GetAllMainWindowInfo = std::int32_t (*)(
    WindowManagerMainWindowInfo**,
    std::size_t*);
using ReleaseAllMainWindowInfo = void (*)(WindowManagerMainWindowInfo*);
using GetWindowProperties = std::int32_t (*)(
    std::int32_t,
    WindowManagerWindowProperties*);
using GetAllWindowLayoutInfoList = std::int32_t (*)(
    std::int64_t,
    WindowManagerRect**,
    std::size_t*);
using ReleaseAllWindowLayoutInfoList = void (*)(WindowManagerRect*);
using GetDefaultDisplayId = std::int32_t (*)(std::uint64_t*);
using GetDefaultDisplayWidth = std::int32_t (*)(std::int32_t*);
using GetDefaultDisplayHeight = std::int32_t (*)(std::int32_t*);

struct WindowManagerApi {
  GetAllMainWindowInfo get_all_main = nullptr;
  ReleaseAllMainWindowInfo release_all_main = nullptr;
  GetWindowProperties get_properties = nullptr;
  GetAllWindowLayoutInfoList get_all_layout = nullptr;
  ReleaseAllWindowLayoutInfoList release_all_layout = nullptr;
};

struct DisplayManagerApi {
  GetDefaultDisplayId get_default_id = nullptr;
  GetDefaultDisplayWidth get_default_width = nullptr;
  GetDefaultDisplayHeight get_default_height = nullptr;
};

void* open_library(const char* const* names, std::size_t count) {
  for (std::size_t index = 0; index < count; ++index) {
    void* handle = dlopen(names[index], RTLD_NOW | RTLD_LOCAL);
    if (handle != nullptr) return handle;
  }
  return nullptr;
}

template <typename Function>
Function load_symbol(void* handle, const char* name) {
  return reinterpret_cast<Function>(dlsym(handle, name));
}

const WindowManagerApi* window_manager_api() {
  static const std::optional<WindowManagerApi> api = []() -> std::optional<WindowManagerApi> {
    static constexpr const char* kLibraries[] = {
        "libnative_window_manager.so",
        "libnative_window_manager.z.so",
    };
    void* handle = open_library(kLibraries, 2);
    if (handle == nullptr) return std::optional<WindowManagerApi>{};
    WindowManagerApi result;
    result.get_all_main = load_symbol<GetAllMainWindowInfo>(
        handle, "OH_WindowManager_GetAllMainWindowInfo");
    result.release_all_main = load_symbol<ReleaseAllMainWindowInfo>(
        handle, "OH_WindowManager_ReleaseAllMainWindowInfo");
    result.get_properties = load_symbol<GetWindowProperties>(
        handle, "OH_WindowManager_GetWindowProperties");
    result.get_all_layout = load_symbol<GetAllWindowLayoutInfoList>(
        handle, "OH_WindowManager_GetAllWindowLayoutInfoList");
    result.release_all_layout = load_symbol<ReleaseAllWindowLayoutInfoList>(
        handle, "OH_WindowManager_ReleaseAllWindowLayoutInfoList");
    const bool has_main =
        result.get_all_main != nullptr && result.release_all_main != nullptr;
    const bool has_layout =
        result.get_all_layout != nullptr &&
        result.release_all_layout != nullptr;
    if (!has_main && !has_layout) return std::optional<WindowManagerApi>{};
    if (!has_main) {
      result.get_all_main = nullptr;
      result.release_all_main = nullptr;
    }
    if (!has_layout) {
      result.get_all_layout = nullptr;
      result.release_all_layout = nullptr;
    }
    return result;
  }();
  return api ? &*api : nullptr;
}

const DisplayManagerApi* display_manager_api() {
  static const std::optional<DisplayManagerApi> api = []() -> std::optional<DisplayManagerApi> {
    static constexpr const char* kLibraries[] = {
        "libnative_display_manager.so",
        "libnative_display_manager.z.so",
    };
    void* handle = open_library(kLibraries, 2);
    if (handle == nullptr) return std::optional<DisplayManagerApi>{};
    DisplayManagerApi result;
    result.get_default_id = load_symbol<GetDefaultDisplayId>(
        handle, "OH_NativeDisplayManager_GetDefaultDisplayId");
    result.get_default_width = load_symbol<GetDefaultDisplayWidth>(
        handle, "OH_NativeDisplayManager_GetDefaultDisplayWidth");
    result.get_default_height = load_symbol<GetDefaultDisplayHeight>(
        handle, "OH_NativeDisplayManager_GetDefaultDisplayHeight");
    if (result.get_default_id == nullptr) {
      return std::optional<DisplayManagerApi>{};
    }
    return result;
  }();
  return api ? &*api : nullptr;
}

std::optional<std::uint64_t> default_display_id() {
  const DisplayManagerApi* api = display_manager_api();
  if (api == nullptr) return std::nullopt;
  std::uint64_t display_id = 0;
  if (api->get_default_id(&display_id) != 0) return std::nullopt;
  return display_id;
}

struct DisplaySize {
  double width = 0;
  double height = 0;
};

std::optional<DisplaySize> default_display_size() {
  const DisplayManagerApi* api = display_manager_api();
  if (api == nullptr || api->get_default_width == nullptr ||
      api->get_default_height == nullptr) {
    return std::nullopt;
  }
  std::int32_t width = 0;
  std::int32_t height = 0;
  if (api->get_default_width(&width) != 0 ||
      api->get_default_height(&height) != 0 ||
      width <= 0 || height <= 0) {
    return std::nullopt;
  }
  return DisplaySize{
      static_cast<double>(width),
      static_cast<double>(height),
  };
}

std::string normalize_process_name(const std::string& value) {
  std::string result;
  result.reserve(value.size());
  for (unsigned char character : value) {
    if (std::isalnum(character)) {
      result.push_back(
          static_cast<char>(std::tolower(character)));
    }
  }
  return result;
}

std::string read_text_file(const std::string& path) {
  std::ifstream stream(path);
  std::string value;
  std::getline(stream, value);
  while (!value.empty() &&
         std::isspace(static_cast<unsigned char>(value.back()))) {
    value.pop_back();
  }
  return value;
}

std::string read_executable_path(std::uint32_t pid) {
  const std::string path = "/proc/" + std::to_string(pid) + "/exe";
  char buffer[4096];
  const ssize_t length = readlink(path.c_str(), buffer, sizeof(buffer) - 1);
  if (length <= 0) return {};
  return std::string(buffer, static_cast<std::size_t>(length));
}

std::string read_cmdline_name(std::uint32_t pid) {
  std::ifstream stream(
      "/proc/" + std::to_string(pid) + "/cmdline", std::ios::binary);
  if (!stream) return {};
  std::string value;
  std::getline(stream, value, '\0');
  const std::size_t slash = value.find_last_of('/');
  if (slash != std::string::npos) return value.substr(slash + 1);
  return value;
}

std::string file_basename(const std::string& path) {
  const std::size_t slash = path.find_last_of('/');
  return slash == std::string::npos ? path : path.substr(slash + 1);
}

struct ProcessInfo {
  std::uint32_t pid = 0;
  std::string path;
  std::string name;
};

std::optional<ProcessInfo> find_process(const std::string& label) {
  const std::string target = normalize_process_name(label);
  if (target.empty()) return std::nullopt;
  DIR* directory = opendir("/proc");
  if (directory == nullptr) return std::nullopt;
  std::vector<std::uint32_t> pids;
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
    pids.push_back(
        static_cast<std::uint32_t>(std::strtoul(name.c_str(), nullptr, 10)));
  }
  closedir(directory);
  std::sort(pids.begin(), pids.end());
  std::optional<ProcessInfo> partial;
  for (std::uint32_t pid : pids) {
    const std::string comm = read_text_file(
        "/proc/" + std::to_string(pid) + "/comm");
    const std::string path = read_executable_path(pid);
    const std::string executable = file_basename(path);
    const std::string command = read_cmdline_name(pid);
    const std::string comm_key = normalize_process_name(comm);
    const std::string executable_key = normalize_process_name(executable);
    const std::string command_key = normalize_process_name(command);
    if (target == comm_key || target == executable_key ||
        target == command_key) {
      return ProcessInfo{
          pid,
          path,
          executable.empty() ? (comm.empty() ? label : comm) : executable,
      };
    }
    if (!partial && !executable_key.empty() &&
        (target.find(executable_key) != std::string::npos ||
         executable_key.find(target) != std::string::npos)) {
      partial = ProcessInfo{pid, path, executable};
    }
  }
  return partial;
}

struct WindowRecord {
  WindowId id = 0;
  std::string label;
  Rect bounds;
  bool showing = false;
  std::uint64_t display_id = 0;
};

struct QueryResult {
  std::vector<WindowRecord> records;
  bool ok = false;
};

QueryResult query_main_windows(const WindowManagerApi& api) {
  QueryResult result;
  if (api.get_all_main == nullptr || api.release_all_main == nullptr) {
    return result;
  }
  WindowManagerMainWindowInfo* list = nullptr;
  std::size_t size = 0;
  if (api.get_all_main(&list, &size) != 0 || list == nullptr) {
    if (list != nullptr) api.release_all_main(list);
    return result;
  }
  result.ok = true;
  result.records.reserve(size);
  for (std::size_t index = 0; index < size; ++index) {
    const WindowManagerMainWindowInfo& info = list[index];
    if (info.window_id <= 0) continue;
    WindowRecord record;
    record.id = static_cast<WindowId>(
        static_cast<std::uint32_t>(info.window_id));
    record.label =
        info.label == nullptr ? std::string() : std::string(info.label);
    record.showing = info.showing;
    record.display_id = info.display_id;
    if (api.get_properties != nullptr) {
      WindowManagerWindowProperties properties;
      if (api.get_properties(info.window_id, &properties) == 0) {
        record.bounds = {
            static_cast<double>(properties.window_rect.pos_x),
            static_cast<double>(properties.window_rect.pos_y),
            static_cast<double>(properties.window_rect.width),
            static_cast<double>(properties.window_rect.height),
        };
        if (record.display_id == 0) {
          record.display_id = properties.display_id;
        }
      }
    }
    result.records.push_back(std::move(record));
  }
  api.release_all_main(list);
  return result;
}

QueryResult query_layout_windows(
    const WindowManagerApi& api,
    std::uint64_t display_id) {
  QueryResult result;
  if (api.get_all_layout == nullptr || api.release_all_layout == nullptr) {
    return result;
  }
  WindowManagerRect* list = nullptr;
  std::size_t size = 0;
  if (api.get_all_layout(
          static_cast<std::int64_t>(display_id), &list, &size) != 0 ||
      list == nullptr) {
    if (list != nullptr) api.release_all_layout(list);
    return result;
  }
  result.ok = true;
  result.records.reserve(size);
  for (std::size_t index = 0; index < size; ++index) {
    const WindowManagerRect& rect = list[index];
    WindowRecord record;
    record.id = static_cast<WindowId>(index + 1);
    record.showing = index == 0;
    record.display_id = display_id;
    record.bounds = {
        static_cast<double>(rect.pos_x),
        static_cast<double>(rect.pos_y),
        static_cast<double>(rect.width),
        static_cast<double>(rect.height),
    };
    result.records.push_back(std::move(record));
  }
  api.release_all_layout(list);
  return result;
}

void reorder_by_layout(
    const WindowManagerApi& api,
    std::vector<WindowRecord>& records) {
  if (records.empty() || api.get_all_layout == nullptr ||
      api.release_all_layout == nullptr) {
    return;
  }
  std::uint64_t display_id =
      default_display_id().value_or(records.front().display_id);
  if (display_id == 0) display_id = records.front().display_id;
  QueryResult layout = query_layout_windows(api, display_id);
  if (layout.records.empty()) return;
  std::vector<Rect> order;
  order.reserve(layout.records.size());
  for (const auto& record : layout.records) {
    order.push_back(record.bounds);
  }
  auto rank = [&order](const WindowRecord& record) {
    for (std::size_t index = 0; index < order.size(); ++index) {
      const Rect& candidate = order[index];
      if (record.bounds.x == candidate.x &&
          record.bounds.y == candidate.y &&
          record.bounds.width == candidate.width &&
          record.bounds.height == candidate.height) {
        return index;
      }
    }
    return order.size();
  };
  std::stable_sort(
      records.begin(),
      records.end(),
      [&rank](const WindowRecord& left, const WindowRecord& right) {
        return rank(left) < rank(right);
      });
}

std::vector<WindowRecord> query_records() {
  const WindowManagerApi* api = window_manager_api();
  if (api == nullptr) return {};
  QueryResult main = query_main_windows(*api);
  bool any_ok = main.ok;
  std::vector<WindowRecord> records = std::move(main.records);
  if (records.empty() && api->get_all_layout != nullptr &&
      api->release_all_layout != nullptr) {
    const std::uint64_t display_id = default_display_id().value_or(0);
    QueryResult layout = query_layout_windows(*api, display_id);
    any_ok = any_ok || layout.ok;
    records = std::move(layout.records);
  }
  if (!any_ok) return {};
  reorder_by_layout(*api, records);
  return records;
}

SystemWindow to_system_window(
    const WindowRecord& record,
    int level,
    const std::optional<DisplaySize>& display_size,
    std::unordered_map<std::string, std::optional<ProcessInfo>>& process_cache) {
  SystemWindow window;
  window.id = record.id;
  if (!record.label.empty()) window.name = record.label;
  window.bounds = record.bounds;
  window.level = level;
  auto cached = process_cache.find(record.label);
  if (cached == process_cache.end()) {
    cached = process_cache
        .emplace(record.label, find_process(record.label))
        .first;
  }
  if (cached->second.has_value()) {
    window.owner_pid = cached->second->pid;
    if (!cached->second->name.empty()) {
      window.owner_name = cached->second->name;
    }
  }
  bool intersects = true;
  if (display_size.has_value()) {
    intersects = window.bounds.x < display_size->width &&
        window.bounds.y < display_size->height &&
        window.bounds.x + window.bounds.width > 0 &&
        window.bounds.y + window.bounds.height > 0;
  }
  window.is_onscreen = record.showing &&
      window.bounds.width > 0 && window.bounds.height > 0 && intersects;
  return window;
}

std::vector<SystemWindow> all_windows() {
  const std::vector<WindowRecord> records = query_records();
  const std::optional<DisplaySize> display_size = default_display_size();
  std::unordered_map<std::string, std::optional<ProcessInfo>> process_cache;
  std::vector<SystemWindow> windows;
  windows.reserve(records.size());
  for (std::size_t index = 0; index < records.size(); ++index) {
    windows.push_back(to_system_window(
        records[index],
        static_cast<int>(index),
        display_size,
        process_cache));
  }
  return windows;
}

std::vector<SystemWindow> windows_below(
    std::vector<SystemWindow> windows,
    WindowId relative_to) {
  if (relative_to == 0) return windows;
  const auto reference = std::find_if(
      windows.begin(),
      windows.end(),
      [relative_to](const SystemWindow& window) {
        return window.id == relative_to;
      });
  if (reference == windows.end()) return {};
  windows.erase(windows.begin(), std::next(reference));
  return windows;
}

}  // namespace

std::vector<SystemWindow> list_windows(WindowId relative_to) {
  return windows_below(all_windows(), relative_to);
}

std::optional<SystemWindow> find_window(WindowId id) {
  const auto windows = all_windows();
  const auto match = std::find_if(
      windows.begin(),
      windows.end(),
      [id](const SystemWindow& window) {
        return window.id == id;
      });
  return match == windows.end() ? std::nullopt : std::optional(*match);
}

std::optional<FrontmostWindow> frontmost_window() {
  const std::vector<WindowRecord> records = query_records();
  if (records.empty()) return std::nullopt;
  auto match = std::find_if(
      records.begin(),
      records.end(),
      [](const WindowRecord& record) {
        return record.showing;
      });
  if (match == records.end()) match = records.begin();
  const auto process = find_process(match->label);
  const std::string path =
      process.has_value() ? process->path : std::string();
  FrontmostWindow result;
  result.bundle_id = path.empty() ? match->label : path;
  result.name = process.has_value()
      ? (process->name.empty() ? match->label : process->name)
      : match->label;
  if (!match->label.empty()) result.title = match->label;
  return result;
}

std::optional<SystemWindow> window_at_point(Point point, WindowId below_id) {
  const auto windows = list_windows(below_id);
  const auto match = std::find_if(
      windows.begin(),
      windows.end(),
      [&point](const SystemWindow& window) {
        return window.is_onscreen && window.bounds.contains(point);
      });
  return match == windows.end() ? std::nullopt : std::optional(*match);
}

}  // namespace nativekit::platform
