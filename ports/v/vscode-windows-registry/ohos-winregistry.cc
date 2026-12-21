#include <node_api.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <string>
#include <sys/stat.h>
#include <utility>
#include <vector>

namespace {

constexpr size_t kMaxArgumentBytes = 16383;
constexpr size_t kMaxRegistryFileBytes = 16 * 1024 * 1024;
constexpr const char* kRegistryDirectoryVariable = "OHOS_WINDOWS_REGISTRY_DIR";

enum class ValueType {
  kString,
  kExpandString,
  kDword,
  kOther,
};

struct Value {
  ValueType type = ValueType::kOther;
  std::string text;
  uint32_t dword = 0;
};

using ValueMap = std::map<std::string, Value>;
using KeyMap = std::map<std::string, ValueMap>;

std::string LowerAscii(const std::string& input) {
  std::string output = input;
  for (char& character : output) {
    unsigned char byte = static_cast<unsigned char>(character);
    if (byte >= 'A' && byte <= 'Z') {
      character = static_cast<char>(byte - 'A' + 'a');
    }
  }
  return output;
}

std::string TrimWhitespace(const std::string& input) {
  size_t begin = 0;
  size_t end = input.size();
  while (begin < end && (input[begin] == ' ' || input[begin] == '\t' || input[begin] == '\r')) {
    ++begin;
  }
  while (end > begin && (input[end - 1] == ' ' || input[end - 1] == '\t' || input[end - 1] == '\r')) {
    --end;
  }
  return input.substr(begin, end - begin);
}

std::string NormalizeSeparators(const std::string& input) {
  std::string output;
  bool previous_separator = true;
  for (char character : input) {
    if (character == '\\' || character == '/') {
      if (!previous_separator) output.push_back('\\');
      previous_separator = true;
    } else {
      output.push_back(character);
      previous_separator = false;
    }
  }
  if (!output.empty() && output.back() == '\\') output.pop_back();
  return output;
}

void AppendUtf8(std::string& output, uint32_t codepoint) {
  if (codepoint <= 0x7f) {
    output.push_back(static_cast<char>(codepoint));
  } else if (codepoint <= 0x7ff) {
    output.push_back(static_cast<char>(0xc0 | (codepoint >> 6)));
    output.push_back(static_cast<char>(0x80 | (codepoint & 0x3f)));
  } else if (codepoint <= 0xffff) {
    output.push_back(static_cast<char>(0xe0 | (codepoint >> 12)));
    output.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3f)));
    output.push_back(static_cast<char>(0x80 | (codepoint & 0x3f)));
  } else {
    output.push_back(static_cast<char>(0xf0 | (codepoint >> 18)));
    output.push_back(static_cast<char>(0x80 | ((codepoint >> 12) & 0x3f)));
    output.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3f)));
    output.push_back(static_cast<char>(0x80 | (codepoint & 0x3f)));
  }
}

bool DecodeUtf16Le(const std::string& input, size_t offset, std::string& output) {
  output.clear();
  size_t index = offset;
  while (index + 1 < input.size()) {
    uint16_t unit = static_cast<uint16_t>(static_cast<unsigned char>(input[index])) |
                    (static_cast<uint16_t>(static_cast<unsigned char>(input[index + 1])) << 8);
    index += 2;
    uint32_t codepoint = unit;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (index + 1 >= input.size()) return false;
      uint16_t low = static_cast<uint16_t>(static_cast<unsigned char>(input[index])) |
                     (static_cast<uint16_t>(static_cast<unsigned char>(input[index + 1])) << 8);
      if (low < 0xdc00 || low > 0xdfff) return false;
      index += 2;
      codepoint = 0x10000 + ((static_cast<uint32_t>(unit - 0xd800) << 10) |
                             static_cast<uint32_t>(low - 0xdc00));
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
    AppendUtf8(output, codepoint);
  }
  return true;
}

std::string DecodeRegistryText(const std::string& bytes) {
  if (bytes.size() >= 2 && static_cast<unsigned char>(bytes[0]) == 0xff &&
      static_cast<unsigned char>(bytes[1]) == 0xfe) {
    std::string decoded;
    if (DecodeUtf16Le(bytes, 2, decoded)) return decoded;
  }
  if (bytes.size() >= 3 && static_cast<unsigned char>(bytes[0]) == 0xef &&
      static_cast<unsigned char>(bytes[1]) == 0xbb &&
      static_cast<unsigned char>(bytes[2]) == 0xbf) {
    return bytes.substr(3);
  }
  return bytes;
}

std::vector<std::string> SplitDirectories(const char* value) {
  std::vector<std::string> directories;
  if (value == nullptr) return directories;
  std::string input(value);
  size_t begin = 0;
  while (begin <= input.size()) {
    size_t separator = input.find(':', begin);
    if (separator == std::string::npos) separator = input.size();
    if (separator > begin) directories.push_back(input.substr(begin, separator - begin));
    if (separator == input.size()) break;
    begin = separator + 1;
  }
  return directories;
}

std::vector<std::string> RegistrySearchDirectories() {
  const char* configured = std::getenv(kRegistryDirectoryVariable);
  if (configured != nullptr) return SplitDirectories(configured);

  std::vector<std::string> directories;
  const char* xdg_data_home = std::getenv("XDG_DATA_HOME");
  if (xdg_data_home != nullptr && xdg_data_home[0] != '\0') {
    directories.push_back(std::string(xdg_data_home) + "/ohos/windows-registry");
  }
  const char* home = std::getenv("HOME");
  if (home != nullptr && home[0] != '\0') {
    directories.push_back(std::string(home) + "/.local/share/ohos/windows-registry");
    directories.push_back(std::string(home) + "/.config/ohos/windows-registry");
  }
  directories.push_back("/system/etc/ohos/windows-registry");
  directories.push_back("/etc/ohos/windows-registry");
  return directories;
}

bool IsRegularFile(const std::string& path) {
  struct stat info;
  return stat(path.c_str(), &info) == 0 && S_ISREG(info.st_mode);
}

bool ReadFile(const std::string& path, std::string& contents) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream) return false;
  stream.seekg(0, std::ios::end);
  std::streamoff size = stream.tellg();
  if (size < 0 || static_cast<uint64_t>(size) > kMaxRegistryFileBytes) return false;
  stream.seekg(0, std::ios::beg);
  contents.resize(static_cast<size_t>(size));
  if (size > 0) {
    stream.read(&contents[0], size);
    if (stream.gcount() != size) return false;
  }
  return true;
}

bool ParseQuoted(const std::string& line, size_t& position, std::string& output) {
  if (position >= line.size() || line[position] != '"') return false;
  ++position;
  output.clear();
  while (position < line.size()) {
    char character = line[position++];
    if (character == '"') return true;
    if (character != '\\') {
      output.push_back(character);
      continue;
    }
    if (position >= line.size()) return false;
    char escaped = line[position++];
    switch (escaped) {
      case '\\': output.push_back('\\'); break;
      case '"': output.push_back('"'); break;
      case 'n': output.push_back('\n'); break;
      case 'r': output.push_back('\r'); break;
      case 't': output.push_back('\t'); break;
      case '0': output.push_back('\0'); break;
      default: output.push_back(escaped); break;
    }
  }
  return false;
}

int HexDigit(char character) {
  if (character >= '0' && character <= '9') return character - '0';
  if (character >= 'a' && character <= 'f') return character - 'a' + 10;
  if (character >= 'A' && character <= 'F') return character - 'A' + 10;
  return -1;
}

bool ParseDword(const std::string& text, uint32_t& output) {
  std::string trimmed = TrimWhitespace(text);
  if (trimmed.empty() || trimmed.size() > 8) return false;
  uint32_t result = 0;
  for (char character : trimmed) {
    int digit = HexDigit(character);
    if (digit < 0) return false;
    result = (result << 4) | static_cast<uint32_t>(digit);
  }
  output = result;
  return true;
}

bool ParseHexBytes(const std::string& line, size_t& position, std::vector<uint8_t>& bytes) {
  bytes.clear();
  bool has_byte = false;
  bool expected = true;
  while (position < line.size()) {
    while (position < line.size() && (line[position] == ' ' || line[position] == '\t')) ++position;
    if (position >= line.size()) break;
    if (!expected) {
      if (line[position] != ',') return false;
      ++position;
      expected = true;
      continue;
    }
    if (position + 1 >= line.size()) return false;
    int high = HexDigit(line[position]);
    int low = HexDigit(line[position + 1]);
    if (high < 0 || low < 0) return false;
    bytes.push_back(static_cast<uint8_t>((high << 4) | low));
    has_byte = true;
    position += 2;
    expected = false;
  }
  return has_byte && !expected;
}

std::string DecodeUtf16Bytes(const std::vector<uint8_t>& bytes) {
  std::string output;
  size_t index = 0;
  while (index + 1 < bytes.size()) {
    uint16_t unit = static_cast<uint16_t>(bytes[index]) |
                    (static_cast<uint16_t>(bytes[index + 1]) << 8);
    index += 2;
    if (unit == 0) break;
    uint32_t codepoint = unit;
    if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < bytes.size()) {
      uint16_t low = static_cast<uint16_t>(bytes[index]) |
                     (static_cast<uint16_t>(bytes[index + 1]) << 8);
      if (low >= 0xdc00 && low <= 0xdfff) {
        index += 2;
        codepoint = 0x10000 + ((static_cast<uint32_t>(unit - 0xd800) << 10) |
                               static_cast<uint32_t>(low - 0xdc00));
      }
    }
    AppendUtf8(output, codepoint);
  }
  return output;
}

void EraseKeyTree(KeyMap& keys, const std::string& relative_lower) {
  auto iterator = keys.lower_bound(relative_lower);
  while (iterator != keys.end()) {
    const std::string& candidate = iterator->first;
    bool exact = candidate == relative_lower;
    bool child = candidate.size() > relative_lower.size() &&
                 candidate.compare(0, relative_lower.size(), relative_lower) == 0 &&
                 candidate[relative_lower.size()] == '\\';
    if (!exact && !child) break;
    iterator = keys.erase(iterator);
  }
}

bool ParseRegistryFile(const std::string& contents, const std::string& hive_name, KeyMap& keys) {
  std::string text = DecodeRegistryText(contents);
  std::vector<std::string> raw_lines;
  size_t begin = 0;
  while (begin <= text.size()) {
    size_t newline = text.find('\n', begin);
    std::string line = newline == std::string::npos ? text.substr(begin) : text.substr(begin, newline - begin);
    if (!line.empty() && line.back() == '\r') line.pop_back();
    raw_lines.push_back(std::move(line));
    if (newline == std::string::npos) break;
    begin = newline + 1;
  }

  std::vector<std::string> lines;
  for (size_t index = 0; index < raw_lines.size(); ++index) {
    std::string line = raw_lines[index];
    while (!line.empty() && line.back() == '\\' && index + 1 < raw_lines.size()) {
      line.pop_back();
      ++index;
      const std::string& next_line = raw_lines[index];
      size_t start = 0;
      while (start < next_line.size() && (next_line[start] == ' ' || next_line[start] == '\t')) ++start;
      line += next_line.substr(start);
    }
    lines.push_back(std::move(line));
  }

  const std::string hive_lower = LowerAscii(hive_name);
  bool has_section = false;
  std::string current_key;

  for (const std::string& raw_line : lines) {
    std::string line = TrimWhitespace(raw_line);
    if (line.empty() || line[0] == ';') continue;
    if (line[0] == '[') {
      if (line.back() != ']') {
        has_section = false;
        continue;
      }
      std::string inside = TrimWhitespace(line.substr(1, line.size() - 2));
      bool deletion = !inside.empty() && inside[0] == '-';
      if (deletion) inside.erase(0, 1);
      std::string full_path = NormalizeSeparators(inside);
      std::string full_lower = LowerAscii(full_path);
      std::string relative;
      if (full_lower == hive_lower) {
        relative.clear();
      } else if (full_lower.size() > hive_lower.size() &&
                 full_lower.compare(0, hive_lower.size(), hive_lower) == 0 &&
                 full_path[hive_lower.size()] == '\\') {
        relative = full_path.substr(hive_lower.size() + 1);
      } else {
        has_section = false;
        continue;
      }
      current_key = LowerAscii(relative);
      if (deletion) {
        EraseKeyTree(keys, current_key);
        has_section = false;
      } else {
        keys.emplace(current_key, ValueMap{});
        has_section = true;
      }
      continue;
    }
    if (!has_section) continue;
    if (line == "Windows Registry Editor Version 5.00" || line == "REGEDIT4") continue;

    std::string value_name;
    size_t position = 0;
    if (line[0] == '"') {
      if (!ParseQuoted(line, position, value_name)) continue;
    } else if (line[0] == '@') {
      value_name.clear();
      position = 1;
    } else {
      continue;
    }
    while (position < line.size() && (line[position] == ' ' || line[position] == '\t')) ++position;
    if (position >= line.size() || line[position] != '=') continue;
    ++position;
    while (position < line.size() && (line[position] == ' ' || line[position] == '\t')) ++position;
    if (position >= line.size()) continue;
    std::string data = TrimWhitespace(line.substr(position));
    if (data.empty()) continue;

    std::string value_key = LowerAscii(value_name);
    ValueMap& values = keys[current_key];
    if (data == "-") {
      values.erase(value_key);
      continue;
    }

    Value value;
    if (data[0] == '"') {
      size_t data_position = 0;
      std::string decoded;
      if (!ParseQuoted(data, data_position, decoded)) continue;
      if (!TrimWhitespace(data.substr(data_position)).empty()) continue;
      value.type = ValueType::kString;
      value.text = std::move(decoded);
    } else {
      std::string lower_data = LowerAscii(data);
      if (lower_data.rfind("dword:", 0) == 0) {
        uint32_t parsed = 0;
        if (!ParseDword(data.substr(6), parsed)) continue;
        value.type = ValueType::kDword;
        value.dword = parsed;
      } else if (lower_data.rfind("hex(", 0) == 0) {
        size_t close = lower_data.find("):");
        if (close == std::string::npos || close <= 4) continue;
        std::string kind = lower_data.substr(4, close - 4);
        size_t bytes_position = close + 2;
        std::vector<uint8_t> bytes;
        if (!ParseHexBytes(data, bytes_position, bytes)) continue;
        if (kind == "1") {
          value.type = ValueType::kString;
          value.text = DecodeUtf16Bytes(bytes);
        } else if (kind == "2") {
          value.type = ValueType::kExpandString;
          value.text = DecodeUtf16Bytes(bytes);
        } else {
          value.type = ValueType::kOther;
        }
      } else if (lower_data.rfind("hex:", 0) == 0) {
        value.type = ValueType::kOther;
      } else {
        continue;
      }
    }
    values[value_key] = std::move(value);
  }
  return true;
}

bool LoadHive(const std::string& hive_name, KeyMap& keys) {
  keys.clear();
  for (const std::string& directory : RegistrySearchDirectories()) {
    if (directory.empty()) continue;
    std::string path = directory;
    if (path.back() != '/') path.push_back('/');
    path += hive_name;
    path += ".reg";
    if (!IsRegularFile(path)) continue;
    std::string contents;
    if (!ReadFile(path, contents)) return false;
    keys[std::string()] = ValueMap{};
    return ParseRegistryFile(contents, hive_name, keys);
  }
  return false;
}

bool IsValidHive(const std::string& hive) {
  static const char* const kHives[] = {
      "HKEY_CURRENT_USER",
      "HKEY_LOCAL_MACHINE",
      "HKEY_CLASSES_ROOT",
      "HKEY_USERS",
      "HKEY_CURRENT_CONFIG",
  };
  for (const char* candidate : kHives) {
    if (hive == candidate) return true;
  }
  return false;
}

napi_value UndefinedValue(napi_env env) {
  napi_value value = nullptr;
  napi_get_undefined(env, &value);
  return value;
}

bool ReadStringArgument(napi_env env, napi_value value, std::string& output) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) {
    napi_throw_error(env, "EINVAL", "Expected string");
    return false;
  }
  if (length >= kMaxArgumentBytes) {
    napi_throw_error(env, "EINVAL", "Arguments too long");
    return false;
  }
  std::string buffer(length + 1, '\0');
  size_t written = 0;
  if (napi_get_value_string_utf8(env, value, buffer.data(), buffer.size(), &written) != napi_ok) {
    napi_throw_error(env, "EINVAL", "Expected string");
    return false;
  }
  buffer.resize(written);
  output = std::move(buffer);
  return true;
}

bool ReadArguments(napi_env env, napi_callback_info info, std::string& hive, std::string& path, std::string& name) {
  napi_value arguments[3] = {nullptr, nullptr, nullptr};
  size_t argument_count = 3;
  if (napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to read arguments");
    return false;
  }
  if (argument_count < 3) {
    napi_throw_error(env, "EINVAL", "Wrong number of arguments");
    return false;
  }
  for (int index = 0; index < 3; ++index) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, arguments[index], &type) != napi_ok || type != napi_string) {
      napi_throw_error(env, "EINVAL", "Expected string");
      return false;
    }
  }
  if (!ReadStringArgument(env, arguments[0], hive)) return false;
  if (!ReadStringArgument(env, arguments[1], path)) return false;
  if (!ReadStringArgument(env, arguments[2], name)) return false;
  if (!IsValidHive(hive)) {
    napi_throw_error(env, nullptr, "Unable to open registry hive");
    return false;
  }
  return true;
}

const Value* LookupValue(napi_env env, const std::string& hive, const std::string& path,
                         const std::string& name, KeyMap& keys) {
  if (!LoadHive(hive, keys)) {
    napi_throw_error(env, nullptr, "Unable to open registry key");
    return nullptr;
  }
  auto key_iterator = keys.find(LowerAscii(NormalizeSeparators(path)));
  if (key_iterator == keys.end()) {
    napi_throw_error(env, nullptr, "Unable to open registry key");
    return nullptr;
  }
  auto value_iterator = key_iterator->second.find(LowerAscii(name));
  if (value_iterator == key_iterator->second.end()) return nullptr;
  return &value_iterator->second;
}

napi_value GetStringRegKey(napi_env env, napi_callback_info info) {
  std::string hive;
  std::string path;
  std::string name;
  if (!ReadArguments(env, info, hive, path, name)) return nullptr;
  KeyMap keys;
  const Value* value = LookupValue(env, hive, path, name, keys);
  if (value == nullptr) {
    bool exception_pending = false;
    napi_is_exception_pending(env, &exception_pending);
    if (exception_pending) return nullptr;
    return UndefinedValue(env);
  }
  if (value->type != ValueType::kString && value->type != ValueType::kExpandString) {
    return UndefinedValue(env);
  }
  napi_value result = nullptr;
  if (napi_create_string_utf8(env, value->text.data(), value->text.size(), &result) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to create string result");
    return nullptr;
  }
  return result;
}

napi_value GetDWORDRegKey(napi_env env, napi_callback_info info) {
  std::string hive;
  std::string path;
  std::string name;
  if (!ReadArguments(env, info, hive, path, name)) return nullptr;
  KeyMap keys;
  const Value* value = LookupValue(env, hive, path, name, keys);
  if (value == nullptr) {
    bool exception_pending = false;
    napi_is_exception_pending(env, &exception_pending);
    if (exception_pending) return nullptr;
    return UndefinedValue(env);
  }
  if (value->type != ValueType::kDword) return UndefinedValue(env);
  napi_value result = nullptr;
  if (napi_create_uint32(env, value->dword, &result) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to create DWORD result");
    return nullptr;
  }
  return result;
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"GetStringRegKey", nullptr, GetStringRegKey, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"GetDWORDRegKey", nullptr, GetDWORDRegKey, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_define_properties(
          env, exports, sizeof(properties) / sizeof(properties[0]), properties) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to initialize OpenHarmony registry binding");
    return nullptr;
  }
  return exports;
}
