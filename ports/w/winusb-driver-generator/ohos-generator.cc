#include <node_api.h>

#include <algorithm>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <set>
#include <string>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>
#include <utility>
#include <vector>

namespace {

constexpr const char* kDevicesDirectoryVariable = "OHOS_USB_DEVICES_DIR";
constexpr const char* kDriverDirectoryVariable = "OHOS_USB_DRIVER_DIR";
constexpr const char* kAssociationSchema = "ohos-usb-driver-association/1";

struct DeviceInfo {
  uint16_t vid = 0;
  uint16_t pid = 0;
  std::string hid;
  std::string did;
};

struct DeviceEntry {
  std::string name;
  std::string path;
  std::string root;
};

napi_value UndefinedValue(napi_env env) {
  napi_value value = nullptr;
  napi_get_undefined(env, &value);
  return value;
}

void ThrowTypeError(napi_env env, const char* message) {
  napi_throw_type_error(env, nullptr, message);
}

void ThrowError(napi_env env, const std::string& message) {
  napi_throw_error(env, nullptr, message.c_str());
}

std::string Trim(const std::string& input) {
  size_t begin = 0;
  size_t end = input.size();
  while (begin < end && (input[begin] == ' ' || input[begin] == '\t' ||
                         input[begin] == '\r' || input[begin] == '\n')) {
    ++begin;
  }
  while (end > begin && (input[end - 1] == ' ' || input[end - 1] == '\t' ||
                         input[end - 1] == '\r' || input[end - 1] == '\n')) {
    --end;
  }
  return input.substr(begin, end - begin);
}

bool ReadTextFile(const std::string& path, std::string& output) {
  output.clear();
  FILE* file = std::fopen(path.c_str(), "rb");
  if (file == nullptr) return false;
  char buffer[4096];
  while (output.size() < 65536) {
    size_t count = std::fread(buffer, 1, sizeof(buffer), file);
    if (count > 0) output.append(buffer, count);
    if (count < sizeof(buffer)) break;
  }
  bool success = std::ferror(file) == 0;
  std::fclose(file);
  return success;
}

int HexDigit(char character) {
  if (character >= '0' && character <= '9') return character - '0';
  if (character >= 'a' && character <= 'f') return character - 'a' + 10;
  if (character >= 'A' && character <= 'F') return character - 'A' + 10;
  return -1;
}

bool ParseHex16(const std::string& text, uint16_t& value) {
  std::string trimmed = Trim(text);
  if (trimmed.empty() || trimmed.size() > 4) return false;
  uint32_t result = 0;
  for (char character : trimmed) {
    int digit = HexDigit(character);
    if (digit < 0) return false;
    result = (result << 4) | static_cast<uint32_t>(digit);
  }
  value = static_cast<uint16_t>(result);
  return true;
}

bool ParseAssociationName(const char* name, uint16_t& vid, uint16_t& pid) {
  if (name == nullptr) return false;
  std::string text(name);
  if (text.size() != 14) return false;
  if (text[4] != '_' || text.compare(9, 5, ".json") != 0) return false;
  uint32_t vendor = 0;
  uint32_t product = 0;
  for (size_t index = 0; index < 4; ++index) {
    int vendor_digit = HexDigit(text[index]);
    int product_digit = HexDigit(text[index + 5]);
    if (vendor_digit < 0 || product_digit < 0) return false;
    vendor = (vendor << 4) | static_cast<uint32_t>(vendor_digit);
    product = (product << 4) | static_cast<uint32_t>(product_digit);
  }
  vid = static_cast<uint16_t>(vendor);
  pid = static_cast<uint16_t>(product);
  return true;
}

std::vector<std::string> SplitPaths(const char* value) {
  std::vector<std::string> paths;
  if (value == nullptr) return paths;
  std::string input(value);
  size_t begin = 0;
  while (begin <= input.size()) {
    size_t separator = input.find(':', begin);
    if (separator == std::string::npos) separator = input.size();
    if (separator > begin) paths.push_back(input.substr(begin, separator - begin));
    if (separator == input.size()) break;
    begin = separator + 1;
  }
  return paths;
}

std::vector<std::string> DeviceScanRoots() {
  const char* configured = std::getenv(kDevicesDirectoryVariable);
  if (configured != nullptr) return SplitPaths(configured);
  return {"/sys/bus/usb/devices"};
}

std::vector<std::string> AssociationDirectories() {
  const char* configured = std::getenv(kDriverDirectoryVariable);
  if (configured != nullptr) return SplitPaths(configured);
  std::vector<std::string> directories;
  const char* xdg_data_home = std::getenv("XDG_DATA_HOME");
  if (xdg_data_home != nullptr && xdg_data_home[0] != '\0') {
    directories.push_back(std::string(xdg_data_home) + "/ohos/usb-drivers");
  }
  const char* home = std::getenv("HOME");
  if (home != nullptr && home[0] != '\0') {
    directories.push_back(std::string(home) + "/.local/share/ohos/usb-drivers");
  }
  directories.push_back("/system/etc/ohos/usb-drivers");
  directories.push_back("/etc/ohos/usb-drivers");
  return directories;
}

bool PathExists(const std::string& path) {
  struct stat info;
  return stat(path.c_str(), &info) == 0;
}

bool IsDirectory(const std::string& path) {
  struct stat info;
  return stat(path.c_str(), &info) == 0 && S_ISDIR(info.st_mode);
}

std::string LowerHex4(uint16_t value) {
  char buffer[8];
  std::snprintf(buffer, sizeof(buffer), "%04x", static_cast<unsigned>(value));
  return std::string(buffer);
}

std::string UpperHex4(uint16_t value) {
  char buffer[8];
  std::snprintf(buffer, sizeof(buffer), "%04X", static_cast<unsigned>(value));
  return std::string(buffer);
}

std::string HardwareId(uint16_t vid, uint16_t pid) {
  return "USB\\VID_" + UpperHex4(vid) + "&PID_" + UpperHex4(pid);
}

std::string JsonEscape(const std::string& input) {
  std::string output;
  output.reserve(input.size());
  for (unsigned char character : input) {
    switch (character) {
      case '"': output += "\\\""; break;
      case '\\': output += "\\\\"; break;
      case '\b': output += "\\b"; break;
      case '\f': output += "\\f"; break;
      case '\n': output += "\\n"; break;
      case '\r': output += "\\r"; break;
      case '\t': output += "\\t"; break;
      default:
        if (character < 0x20) {
          char buffer[8];
          std::snprintf(buffer, sizeof(buffer), "\\u%04x",
                        static_cast<unsigned>(character));
          output += buffer;
        } else {
          output.push_back(static_cast<char>(character));
        }
        break;
    }
  }
  return output;
}

std::set<uint32_t> LoadAssociations() {
  std::set<uint32_t> associations;
  for (const std::string& directory : AssociationDirectories()) {
    DIR* handle = opendir(directory.c_str());
    if (handle == nullptr) continue;
    while (struct dirent* entry = readdir(handle)) {
      if (entry->d_name[0] == '.') continue;
      uint16_t vid = 0;
      uint16_t pid = 0;
      if (!ParseAssociationName(entry->d_name, vid, pid)) continue;
      std::string path = directory + "/" + entry->d_name;
      struct stat info;
      if (stat(path.c_str(), &info) != 0 || !S_ISREG(info.st_mode)) continue;
      associations.insert((static_cast<uint32_t>(vid) << 16) |
                          static_cast<uint32_t>(pid));
    }
    closedir(handle);
  }
  return associations;
}

bool HasInterfaceDirectory(const std::string& directory,
                           const std::string& prefix,
                           const std::string& parent) {
  DIR* handle = opendir(directory.c_str());
  if (handle == nullptr) return false;
  bool found = false;
  while (struct dirent* entry = readdir(handle)) {
    if (std::strncmp(entry->d_name, prefix.c_str(), prefix.size()) != 0) {
      continue;
    }
    if (PathExists(parent + "/" + entry->d_name + "/driver")) {
      found = true;
      break;
    }
  }
  closedir(handle);
  return found;
}

bool HasKernelDriver(const std::string& root, const DeviceEntry& device) {
  if (PathExists(device.path + "/driver")) return true;
  std::string prefix = device.name + ":";
  if (HasInterfaceDirectory(root, prefix, root)) return true;
  if (HasInterfaceDirectory(device.path, prefix, device.path)) return true;
  return false;
}

bool CollectDriverlessDevices(std::vector<DeviceInfo>& devices,
                              std::string& error) {
  devices.clear();
  std::set<uint32_t> associations = LoadAssociations();
  std::vector<DeviceEntry> entries;

  for (const std::string& root : DeviceScanRoots()) {
    DIR* handle = opendir(root.c_str());
    if (handle == nullptr) {
      if (errno == ENOENT || errno == ENOTDIR) continue;
      error = "Unable to read USB device directory " + root + ": " +
              std::strerror(errno);
      return false;
    }
    while (struct dirent* entry = readdir(handle)) {
      std::string name(entry->d_name);
      if (name.empty() || name[0] == '.') continue;
      if (name.find(':') != std::string::npos) continue;
      if (name.compare(0, 3, "usb") == 0) continue;
      std::string path = root + "/" + name;
      if (!IsDirectory(path)) continue;
      entries.push_back({name, path, root});
    }
    closedir(handle);
  }

  std::sort(entries.begin(), entries.end(),
            [](const DeviceEntry& left, const DeviceEntry& right) {
              if (left.name != right.name) return left.name < right.name;
              return left.root < right.root;
            });

  for (const DeviceEntry& entry : entries) {
    std::string vendor_text;
    std::string product_text;
    if (!ReadTextFile(entry.path + "/idVendor", vendor_text) ||
        !ReadTextFile(entry.path + "/idProduct", product_text)) {
      continue;
    }
    uint16_t vid = 0;
    uint16_t pid = 0;
    if (!ParseHex16(vendor_text, vid) || !ParseHex16(product_text, pid)) {
      continue;
    }
    std::string class_text;
    uint16_t device_class = 0;
    if (ReadTextFile(entry.path + "/bDeviceClass", class_text) &&
        ParseHex16(class_text, device_class) && device_class == 0x09) {
      continue;
    }
    uint32_t key = (static_cast<uint32_t>(vid) << 16) |
                   static_cast<uint32_t>(pid);
    if (associations.count(key) != 0) continue;
    if (HasKernelDriver(entry.root, entry)) continue;

    std::string serial_text;
    std::string serial;
    if (ReadTextFile(entry.path + "/serial", serial_text)) {
      serial = Trim(serial_text);
    }
    DeviceInfo info;
    info.vid = vid;
    info.pid = pid;
    info.hid = HardwareId(vid, pid);
    info.did = info.hid + "\\" + (serial.empty() ? entry.name : serial);
    devices.push_back(info);
  }
  return true;
}

bool EnsureDirectory(const std::string& path, std::string& error) {
  if (path.empty()) {
    error = "empty directory path";
    return false;
  }
  struct stat info;
  if (stat(path.c_str(), &info) == 0) {
    if (S_ISDIR(info.st_mode)) return true;
    error = "path exists and is not a directory";
    return false;
  }
  size_t separator = path.find_last_of('/');
  if (separator != std::string::npos && separator > 0) {
    if (!EnsureDirectory(path.substr(0, separator), error)) return false;
  }
  if (mkdir(path.c_str(), 0755) != 0 && errno != EEXIST) {
    error = std::strerror(errno);
    return false;
  }
  return true;
}

bool WriteFileAtomic(const std::string& path,
                     const std::string& contents,
                     std::string& error) {
  std::string temporary =
      path + ".tmp." + std::to_string(static_cast<long long>(getpid()));
  int descriptor =
      open(temporary.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (descriptor < 0) {
    error = std::strerror(errno);
    return false;
  }
  size_t offset = 0;
  while (offset < contents.size()) {
    ssize_t written = write(descriptor, contents.data() + offset,
                            contents.size() - offset);
    if (written < 0) {
      if (errno == EINTR) continue;
      error = std::strerror(errno);
      close(descriptor);
      unlink(temporary.c_str());
      return false;
    }
    if (written == 0) {
      error = "short write";
      close(descriptor);
      unlink(temporary.c_str());
      return false;
    }
    offset += static_cast<size_t>(written);
  }
  if (close(descriptor) != 0) {
    error = std::strerror(errno);
    unlink(temporary.c_str());
    return false;
  }
  if (rename(temporary.c_str(), path.c_str()) != 0) {
    error = std::strerror(errno);
    unlink(temporary.c_str());
    return false;
  }
  return true;
}

bool WriteAssociation(uint16_t vid,
                      uint16_t pid,
                      const std::string& description,
                      std::string& error) {
  std::vector<std::string> directories = AssociationDirectories();
  if (directories.empty()) {
    error = "no OpenHarmony USB driver directory is configured";
    return false;
  }
  const std::string& directory = directories.front();
  std::string directory_error;
  if (!EnsureDirectory(directory, directory_error)) {
    error = "unable to create " + directory + ": " + directory_error;
    return false;
  }
  std::string filename = LowerHex4(vid) + "_" + LowerHex4(pid) + ".json";
  std::string path = directory + "/" + filename;
  std::string hardware = HardwareId(vid, pid);
  std::string contents;
  contents += "{\n";
  contents += "  \"schema\": \"" + std::string(kAssociationSchema) + "\",\n";
  contents += "  \"platform\": \"openharmony\",\n";
  contents += "  \"driver\": \"winusb\",\n";
  contents += "  \"vendorId\": " + std::to_string(vid) + ",\n";
  contents += "  \"productId\": " + std::to_string(pid) + ",\n";
  contents += "  \"vendorIdHex\": \"" + LowerHex4(vid) + "\",\n";
  contents += "  \"productIdHex\": \"" + LowerHex4(pid) + "\",\n";
  contents += "  \"hardwareId\": \"" + JsonEscape(hardware) + "\",\n";
  contents += "  \"description\": \"" + JsonEscape(description) + "\"\n";
  contents += "}\n";
  return WriteFileAtomic(path, contents, error);
}

bool ReadStringArgument(napi_env env,
                        napi_value value,
                        std::string& output) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) {
    return false;
  }
  std::vector<char> buffer(length + 1, '\0');
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, value, buffer.data(), buffer.size(),
                                 &copied) != napi_ok) {
    return false;
  }
  output.assign(buffer.data(), copied);
  return true;
}

napi_value ListDriverlessDevices(napi_env env, napi_callback_info info) {
  (void)info;
  std::vector<DeviceInfo> devices;
  std::string error;
  if (!CollectDriverlessDevices(devices, error)) {
    ThrowError(env, error);
    return nullptr;
  }
  napi_value array = nullptr;
  if (napi_create_array_with_length(env, devices.size(), &array) != napi_ok) {
    ThrowError(env, "Failed to allocate USB device list");
    return nullptr;
  }
  for (size_t index = 0; index < devices.size(); ++index) {
    napi_value object = nullptr;
    if (napi_create_object(env, &object) != napi_ok) {
      ThrowError(env, "Failed to allocate USB device entry");
      return nullptr;
    }
    napi_value value = nullptr;
    if (napi_create_uint32(env, devices[index].vid, &value) != napi_ok ||
        napi_set_named_property(env, object, "vid", value) != napi_ok) {
      ThrowError(env, "Failed to set USB device vendor id");
      return nullptr;
    }
    if (napi_create_uint32(env, devices[index].pid, &value) != napi_ok ||
        napi_set_named_property(env, object, "pid", value) != napi_ok) {
      ThrowError(env, "Failed to set USB device product id");
      return nullptr;
    }
    if (napi_create_string_utf8(env, devices[index].hid.data(),
                                devices[index].hid.size(), &value) != napi_ok ||
        napi_set_named_property(env, object, "hid", value) != napi_ok) {
      ThrowError(env, "Failed to set USB device hardware id");
      return nullptr;
    }
    if (napi_create_string_utf8(env, devices[index].did.data(),
                                devices[index].did.size(), &value) != napi_ok ||
        napi_set_named_property(env, object, "did", value) != napi_ok) {
      ThrowError(env, "Failed to set USB device id");
      return nullptr;
    }
    if (napi_set_element(env, array, static_cast<uint32_t>(index), object) !=
        napi_ok) {
      ThrowError(env, "Failed to append USB device");
      return nullptr;
    }
  }
  return array;
}

napi_value Associate(napi_env env, napi_callback_info info) {
  napi_value arguments[8];
  size_t argument_count = 8;
  if (napi_get_cb_info(env, info, &argument_count, arguments, nullptr,
                       nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return nullptr;
  }
  if (argument_count != 3) {
    ThrowTypeError(env, "This function expects 3 arguments");
    return nullptr;
  }
  napi_valuetype vendor_type = napi_undefined;
  napi_valuetype product_type = napi_undefined;
  napi_valuetype description_type = napi_undefined;
  if (napi_typeof(env, arguments[0], &vendor_type) != napi_ok ||
      vendor_type != napi_number) {
    ThrowTypeError(env, "Product id must be a number");
    return nullptr;
  }
  if (napi_typeof(env, arguments[1], &product_type) != napi_ok ||
      product_type != napi_number) {
    ThrowTypeError(env, "Vendor id must be a number");
    return nullptr;
  }
  if (napi_typeof(env, arguments[2], &description_type) != napi_ok ||
      description_type != napi_string) {
    ThrowTypeError(env, "Description must be a string");
    return nullptr;
  }
  uint32_t vendor = 0;
  uint32_t product = 0;
  if (napi_get_value_uint32(env, arguments[0], &vendor) != napi_ok) {
    ThrowTypeError(env, "Product id must be a number");
    return nullptr;
  }
  if (napi_get_value_uint32(env, arguments[1], &product) != napi_ok) {
    ThrowTypeError(env, "Vendor id must be a number");
    return nullptr;
  }
  if (vendor > 0xffff) {
    ThrowTypeError(env, "Vendor id must be between 0 and 65535");
    return nullptr;
  }
  if (product > 0xffff) {
    ThrowTypeError(env, "Product id must be between 0 and 65535");
    return nullptr;
  }
  std::string description;
  if (!ReadStringArgument(env, arguments[2], description)) {
    ThrowTypeError(env, "Description must be a string");
    return nullptr;
  }
  std::string error;
  if (!WriteAssociation(static_cast<uint16_t>(vendor),
                        static_cast<uint16_t>(product), description, error)) {
    ThrowError(env, "Unable to associate USB device: " + error);
    return nullptr;
  }
  return UndefinedValue(env);
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"listDriverlessDevices", nullptr, ListDriverlessDevices, nullptr, nullptr,
       nullptr, napi_default, nullptr},
      {"associate", nullptr, Associate, nullptr, nullptr, nullptr, napi_default,
       nullptr},
  };
  if (napi_define_properties(
          env, exports, sizeof(properties) / sizeof(properties[0]),
          properties) != napi_ok) {
    napi_throw_error(env, nullptr,
                     "Failed to initialize OpenHarmony WinUSB binding");
    return nullptr;
  }
  return exports;
}
