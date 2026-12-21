#include <node_api.h>

#include <arpa/inet.h>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

namespace {

constexpr int kTimeoutMs = 5000;
constexpr size_t kMaxResponseBytes = 1024 * 1024;
constexpr const char* kDefaultEndpoint = "127.0.0.1:31777";

std::string JsonEscape(const std::string& value) {
  static const char kHex[] = "0123456789abcdef";
  std::string escaped;
  escaped.reserve(value.size() + 2);
  escaped.push_back('"');
  for (unsigned char byte : value) {
    switch (byte) {
      case '"':
        escaped += "\\\"";
        break;
      case '\\':
        escaped += "\\\\";
        break;
      case '\b':
        escaped += "\\b";
        break;
      case '\f':
        escaped += "\\f";
        break;
      case '\n':
        escaped += "\\n";
        break;
      case '\r':
        escaped += "\\r";
        break;
      case '\t':
        escaped += "\\t";
        break;
      default:
        if (byte < 0x20) {
          escaped += "\\u00";
          escaped.push_back(kHex[byte >> 4]);
          escaped.push_back(kHex[byte & 0x0f]);
        } else {
          escaped.push_back(static_cast<char>(byte));
        }
        break;
    }
  }
  escaped.push_back('"');
  return escaped;
}

class JsonResponse {
 public:
  explicit JsonResponse(const std::string& input) : input_(input) {}

  bool Parse(std::string& error) {
    SkipWhitespace();
    if (!Consume('{')) return Fail("expected object", error);
    SkipWhitespace();
    if (Consume('}')) return Fail("missing ok field", error);
    for (;;) {
      SkipWhitespace();
      std::string key;
      if (!ParseString(key, error)) return false;
      SkipWhitespace();
      if (!Consume(':')) return Fail("expected ':'", error);
      SkipWhitespace();
      if (key == "ok") {
        if (!ParseBool(ok_, error)) return false;
        has_ok_ = true;
      } else if (key == "error") {
        if (Peek() == 'n') {
          if (!ConsumeLiteral("null")) return Fail("expected null", error);
          error_text_.clear();
        } else if (!ParseString(error_text_, error)) {
          return false;
        }
      } else if (!SkipValue(error)) {
        return false;
      }
      SkipWhitespace();
      if (Consume(',')) continue;
      if (Consume('}')) break;
      return Fail("expected ',' or '}'", error);
    }
    SkipWhitespace();
    if (pos_ != input_.size()) return Fail("trailing data", error);
    if (!has_ok_) return Fail("missing ok field", error);
    return true;
  }

  bool ok() const { return ok_; }
  const std::string& error_text() const { return error_text_; }

 private:
  bool Fail(const char* message, std::string& error) const {
    error = message;
    return false;
  }

  char Peek() const {
    return pos_ < input_.size() ? input_[pos_] : '\0';
  }

  bool Consume(char expected) {
    if (Peek() != expected) return false;
    ++pos_;
    return true;
  }

  bool ConsumeLiteral(const char* literal) {
    size_t length = std::strlen(literal);
    if (input_.compare(pos_, length, literal) != 0) return false;
    pos_ += length;
    return true;
  }

  void SkipWhitespace() {
    while (pos_ < input_.size()) {
      char current = input_[pos_];
      if (current != ' ' && current != '\t' && current != '\r' && current != '\n') break;
      ++pos_;
    }
  }

  static void AppendUtf8(std::string& output, unsigned int codepoint) {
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

  bool ParseHex4(unsigned int& value, std::string& error) {
    if (pos_ + 4 > input_.size()) return Fail("truncated unicode escape", error);
    value = 0;
    for (int index = 0; index < 4; ++index) {
      char digit = input_[pos_++];
      value <<= 4;
      if (digit >= '0' && digit <= '9') {
        value |= static_cast<unsigned int>(digit - '0');
      } else if (digit >= 'a' && digit <= 'f') {
        value |= static_cast<unsigned int>(digit - 'a' + 10);
      } else if (digit >= 'A' && digit <= 'F') {
        value |= static_cast<unsigned int>(digit - 'A' + 10);
      } else {
        return Fail("invalid unicode escape", error);
      }
    }
    return true;
  }

  bool ParseString(std::string& output, std::string& error) {
    if (!Consume('"')) return Fail("expected string", error);
    output.clear();
    while (pos_ < input_.size()) {
      unsigned char byte = static_cast<unsigned char>(input_[pos_++]);
      if (byte == '"') return true;
      if (byte < 0x20) return Fail("control character in string", error);
      if (byte != '\\') {
        output.push_back(static_cast<char>(byte));
        continue;
      }
      if (pos_ >= input_.size()) return Fail("unterminated escape", error);
      char escape = input_[pos_++];
      switch (escape) {
        case '"':
          output.push_back('"');
          break;
        case '\\':
          output.push_back('\\');
          break;
        case '/':
          output.push_back('/');
          break;
        case 'b':
          output.push_back('\b');
          break;
        case 'f':
          output.push_back('\f');
          break;
        case 'n':
          output.push_back('\n');
          break;
        case 'r':
          output.push_back('\r');
          break;
        case 't':
          output.push_back('\t');
          break;
        case 'u': {
          unsigned int codepoint = 0;
          if (!ParseHex4(codepoint, error)) return false;
          if (codepoint >= 0xd800 && codepoint <= 0xdbff) {
            if (pos_ + 1 >= input_.size() || input_[pos_] != '\\' || input_[pos_ + 1] != 'u') {
              return Fail("unpaired high surrogate", error);
            }
            pos_ += 2;
            unsigned int low = 0;
            if (!ParseHex4(low, error)) return false;
            if (low < 0xdc00 || low > 0xdfff) return Fail("invalid surrogate pair", error);
            codepoint = 0x10000 + ((codepoint - 0xd800) << 10) + (low - 0xdc00);
          } else if (codepoint >= 0xdc00 && codepoint <= 0xdfff) {
            return Fail("unpaired low surrogate", error);
          }
          AppendUtf8(output, codepoint);
          break;
        }
        default:
          return Fail("invalid escape", error);
      }
    }
    return Fail("unterminated string", error);
  }

  bool ParseBool(bool& output, std::string& error) {
    if (ConsumeLiteral("true")) {
      output = true;
      return true;
    }
    if (ConsumeLiteral("false")) {
      output = false;
      return true;
    }
    return Fail("expected boolean", error);
  }

  bool SkipObject(std::string& error) {
    if (!Consume('{')) return Fail("expected object", error);
    SkipWhitespace();
    if (Consume('}')) return true;
    for (;;) {
      SkipWhitespace();
      std::string key;
      if (!ParseString(key, error)) return false;
      SkipWhitespace();
      if (!Consume(':')) return Fail("expected ':'", error);
      if (!SkipValue(error)) return false;
      SkipWhitespace();
      if (Consume(',')) continue;
      if (Consume('}')) return true;
      return Fail("expected ',' or '}'", error);
    }
  }

  bool SkipArray(std::string& error) {
    if (!Consume('[')) return Fail("expected array", error);
    SkipWhitespace();
    if (Consume(']')) return true;
    for (;;) {
      if (!SkipValue(error)) return false;
      SkipWhitespace();
      if (Consume(',')) continue;
      if (Consume(']')) return true;
      return Fail("expected ',' or ']'", error);
    }
  }

  bool SkipValue(std::string& error) {
    SkipWhitespace();
    char current = Peek();
    if (current == '"') {
      std::string ignored;
      return ParseString(ignored, error);
    }
    if (current == '{') return SkipObject(error);
    if (current == '[') return SkipArray(error);
    if (current == 't') return ConsumeLiteral("true") ? true : Fail("invalid literal", error);
    if (current == 'f') return ConsumeLiteral("false") ? true : Fail("invalid literal", error);
    if (current == 'n') return ConsumeLiteral("null") ? true : Fail("invalid literal", error);
    if (current == '-' || (current >= '0' && current <= '9')) {
      while (pos_ < input_.size()) {
        char digit = input_[pos_];
        if ((digit >= '0' && digit <= '9') || digit == '-' || digit == '+' ||
            digit == '.' || digit == 'e' || digit == 'E') {
          ++pos_;
        } else {
          break;
        }
      }
      return true;
    }
    return Fail("invalid value", error);
  }

  const std::string& input_;
  size_t pos_ = 0;
  bool ok_ = false;
  bool has_ok_ = false;
  std::string error_text_;
};

struct BridgeEndpoint {
  bool unix_socket = false;
  std::string display;
  sockaddr_storage address{};
  socklen_t address_length = 0;
};

std::string ErrnoMessage(const char* operation, int code) {
  return std::string(operation) + ": " + std::strerror(code);
}

bool ResolveEndpoint(BridgeEndpoint& endpoint, std::string& error) {
  const char* configured = std::getenv("OHOS_NOTIFICATION_BRIDGE");
  std::string spec = configured != nullptr && configured[0] != '\0' ? configured : kDefaultEndpoint;
  if (spec.rfind("tcp://", 0) == 0) spec.erase(0, 6);

  std::string unix_path;
  bool is_unix = false;
  if (spec.rfind("unix://", 0) == 0) {
    is_unix = true;
    unix_path = spec.substr(7);
  } else if (!spec.empty() && spec[0] == '/') {
    is_unix = true;
    unix_path = spec;
  }

  if (is_unix) {
    if (unix_path.empty()) {
      error = "OHOS_NOTIFICATION_BRIDGE unix socket path is empty";
      return false;
    }
    sockaddr_un address{};
    address.sun_family = AF_UNIX;
    if (unix_path.size() >= sizeof(address.sun_path)) {
      error = "OHOS_NOTIFICATION_BRIDGE unix socket path is too long";
      return false;
    }
    std::memcpy(address.sun_path, unix_path.c_str(), unix_path.size() + 1);
    endpoint.unix_socket = true;
    endpoint.display = unix_path;
    std::memcpy(&endpoint.address, &address, sizeof(address));
    endpoint.address_length = sizeof(address);
    return true;
  }

  if (spec.find("://") != std::string::npos) {
    error = "OHOS_NOTIFICATION_BRIDGE must use tcp://127.0.0.1:<port>, 127.0.0.1:<port>, or a unix socket path";
    return false;
  }
  size_t colon = spec.rfind(':');
  if (colon == std::string::npos || colon == 0 || colon + 1 >= spec.size() ||
      spec.find(':') != colon) {
    error = "OHOS_NOTIFICATION_BRIDGE must use loopback host:port or a unix socket path";
    return false;
  }
  std::string host = spec.substr(0, colon);
  std::string port_text = spec.substr(colon + 1);
  if (host != "127.0.0.1" && host != "localhost") {
    error = "OHOS_NOTIFICATION_BRIDGE must connect to loopback 127.0.0.1 or localhost";
    return false;
  }
  if (port_text.empty() || port_text.size() > 5) {
    error = "OHOS_NOTIFICATION_BRIDGE port is invalid";
    return false;
  }
  unsigned int port = 0;
  for (char digit : port_text) {
    if (digit < '0' || digit > '9') {
      error = "OHOS_NOTIFICATION_BRIDGE port is invalid";
      return false;
    }
    port = port * 10 + static_cast<unsigned int>(digit - '0');
  }
  if (port == 0 || port > 65535) {
    error = "OHOS_NOTIFICATION_BRIDGE port is out of range";
    return false;
  }

  sockaddr_in address{};
  address.sin_family = AF_INET;
  address.sin_port = htons(static_cast<uint16_t>(port));
  if (inet_pton(AF_INET, "127.0.0.1", &address.sin_addr) != 1) {
    error = "failed to initialize loopback bridge address";
    return false;
  }
  endpoint.unix_socket = false;
  endpoint.display = host + ":" + port_text;
  std::memcpy(&endpoint.address, &address, sizeof(address));
  endpoint.address_length = sizeof(address);
  return true;
}

int ConnectEndpoint(const BridgeEndpoint& endpoint, std::string& error) {
  int descriptor = socket(endpoint.unix_socket ? AF_UNIX : AF_INET, SOCK_STREAM, 0);
  if (descriptor < 0) {
    error = ErrnoMessage("create OpenHarmony notification bridge socket failed", errno);
    return -1;
  }

  int flags = fcntl(descriptor, F_GETFL, 0);
  if (flags < 0 || fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) < 0) {
    int code = errno;
    close(descriptor);
    error = ErrnoMessage("configure OpenHarmony notification bridge socket failed", code);
    return -1;
  }

  int result = connect(
      descriptor,
      reinterpret_cast<const sockaddr*>(&endpoint.address),
      endpoint.address_length);
  if (result != 0 && errno != EINPROGRESS) {
    int code = errno;
    close(descriptor);
    error = ErrnoMessage(
        ("connect to OpenHarmony notification bridge failed (" + endpoint.display + ")").c_str(),
        code);
    return -1;
  }

  if (result != 0) {
    pollfd poll_descriptor{descriptor, POLLOUT, 0};
    int waited = 0;
    do {
      waited = poll(&poll_descriptor, 1, kTimeoutMs);
    } while (waited < 0 && errno == EINTR);
    if (waited == 0) {
      close(descriptor);
      error = "connect to OpenHarmony notification bridge timed out (" + endpoint.display + ")";
      return -1;
    }
    if (waited < 0) {
      int code = errno;
      close(descriptor);
      error = ErrnoMessage("poll OpenHarmony notification bridge socket failed", code);
      return -1;
    }
    int socket_error = 0;
    socklen_t length = sizeof(socket_error);
    if (getsockopt(descriptor, SOL_SOCKET, SO_ERROR, &socket_error, &length) != 0) {
      socket_error = errno;
    }
    if (socket_error != 0) {
      close(descriptor);
      error = ErrnoMessage(
          ("connect to OpenHarmony notification bridge failed (" + endpoint.display + ")").c_str(),
          socket_error);
      return -1;
    }
  }

  if (fcntl(descriptor, F_SETFL, flags) < 0) {
    int code = errno;
    close(descriptor);
    error = ErrnoMessage("restore OpenHarmony notification bridge socket flags failed", code);
    return -1;
  }

  timeval timeout{};
  timeout.tv_sec = kTimeoutMs / 1000;
  timeout.tv_usec = (kTimeoutMs % 1000) * 1000;
  setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  return descriptor;
}

bool SendAll(int descriptor, const std::string& payload, std::string& error) {
  size_t offset = 0;
  while (offset < payload.size()) {
    ssize_t written = send(
        descriptor,
        payload.data() + offset,
        payload.size() - offset,
        MSG_NOSIGNAL);
    if (written > 0) {
      offset += static_cast<size_t>(written);
      continue;
    }
    if (written < 0 && errno == EINTR) continue;
    error = ErrnoMessage(
        "send request to OpenHarmony notification bridge failed",
        written < 0 ? errno : EPIPE);
    return false;
  }
  return true;
}

bool SendBridgeRequest(const std::string& request, std::string& error) {
  BridgeEndpoint endpoint;
  if (!ResolveEndpoint(endpoint, error)) return false;
  int descriptor = ConnectEndpoint(endpoint, error);
  if (descriptor < 0) return false;

  std::string line = request;
  line.push_back('\n');
  if (!SendAll(descriptor, line, error)) {
    close(descriptor);
    return false;
  }
  shutdown(descriptor, SHUT_WR);

  std::string response;
  char buffer[4096];
  for (;;) {
    ssize_t count = recv(descriptor, buffer, sizeof(buffer), 0);
    if (count > 0) {
      response.append(buffer, static_cast<size_t>(count));
      if (response.find('\n') != std::string::npos) break;
      if (response.size() > kMaxResponseBytes) {
        error = "response from OpenHarmony notification bridge is too large";
        close(descriptor);
        return false;
      }
      continue;
    }
    if (count == 0) break;
    if (errno == EINTR) continue;
    error = ErrnoMessage(
        "read response from OpenHarmony notification bridge failed",
        errno);
    close(descriptor);
    return false;
  }
  close(descriptor);

  size_t newline = response.find('\n');
  if (newline == std::string::npos) {
    error = "OpenHarmony notification bridge closed connection without a complete response";
    return false;
  }
  response.resize(newline);
  if (!response.empty() && response.back() == '\r') response.pop_back();

  JsonResponse parsed(response);
  std::string parse_error;
  if (!parsed.Parse(parse_error)) {
    error = "invalid response from OpenHarmony notification bridge: " + parse_error;
    return false;
  }
  if (!parsed.ok()) {
    error = parsed.error_text().empty()
        ? "OpenHarmony notification bridge rejected request"
        : "OpenHarmony notification bridge rejected request: " + parsed.error_text();
    return false;
  }
  return true;
}

napi_value Undefined(napi_env env) {
  napi_value value = nullptr;
  napi_get_undefined(env, &value);
  return value;
}

bool ReadExactArguments(
    napi_env env,
    napi_callback_info info,
    size_t expected,
    napi_value* arguments) {
  size_t count = expected;
  if (napi_get_cb_info(env, info, &count, arguments, nullptr, nullptr) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to read arguments");
    return false;
  }
  if (count != expected || arguments == nullptr) {
    napi_throw_error(env, nullptr, "Invalid argument count");
    return false;
  }
  return true;
}

bool ValidateTypes(
    napi_env env,
    napi_value* values,
    const napi_valuetype* expected,
    size_t count) {
  for (size_t index = 0; index < count; ++index) {
    napi_valuetype actual = napi_undefined;
    if (napi_typeof(env, values[index], &actual) != napi_ok || actual != expected[index]) {
      napi_throw_error(env, nullptr, "Invalid argument type");
      return false;
    }
  }
  return true;
}

bool ReadString(napi_env env, napi_value value, std::string& output) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) return false;
  std::string buffer(length + 1, '\0');
  size_t written = 0;
  if (napi_get_value_string_utf8(
          env,
          value,
          buffer.data(),
          buffer.size(),
          &written) != napi_ok) {
    return false;
  }
  buffer.resize(written);
  output = std::move(buffer);
  return true;
}

napi_value ShowNotification(napi_env env, napi_callback_info info) {
  napi_value arguments[5];
  if (!ReadExactArguments(env, info, 5, arguments)) return nullptr;
  const napi_valuetype types[5] = {
      napi_string, napi_string, napi_string, napi_string, napi_boolean};
  if (!ValidateTypes(env, arguments, types, 5)) return nullptr;

  std::string app_id;
  std::string toast_xml;
  std::string tag;
  std::string group;
  bool expires_on_reboot = false;
  if (!ReadString(env, arguments[0], app_id) ||
      !ReadString(env, arguments[1], toast_xml) ||
      !ReadString(env, arguments[2], tag) ||
      !ReadString(env, arguments[3], group) ||
      napi_get_value_bool(env, arguments[4], &expires_on_reboot) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to read arguments");
    return nullptr;
  }

  std::string request =
      "{\"version\":1,\"operation\":\"show\",\"appId\":" + JsonEscape(app_id) +
      ",\"toastXml\":" + JsonEscape(toast_xml) +
      ",\"tag\":" + JsonEscape(tag) +
      ",\"group\":" + JsonEscape(group) +
      ",\"expiresOnReboot\":";
  request += expires_on_reboot ? "true}" : "false}";

  std::string error;
  if (!SendBridgeRequest(request, error)) {
    napi_throw_error(env, "ERR_OHOS_NOTIFICATION_BRIDGE", error.c_str());
    return nullptr;
  }
  return Undefined(env);
}

napi_value RemoveNotification(napi_env env, napi_callback_info info) {
  napi_value arguments[3];
  if (!ReadExactArguments(env, info, 3, arguments)) return nullptr;
  const napi_valuetype types[3] = {napi_string, napi_string, napi_string};
  if (!ValidateTypes(env, arguments, types, 3)) return nullptr;

  std::string app_id;
  std::string tag;
  std::string group;
  if (!ReadString(env, arguments[0], app_id) ||
      !ReadString(env, arguments[1], tag) ||
      !ReadString(env, arguments[2], group)) {
    napi_throw_error(env, nullptr, "Failed to read arguments");
    return nullptr;
  }

  std::string request =
      "{\"version\":1,\"operation\":\"remove\",\"appId\":" + JsonEscape(app_id) +
      ",\"tag\":" + JsonEscape(tag) +
      ",\"group\":" + JsonEscape(group) + "}";
  std::string error;
  if (!SendBridgeRequest(request, error)) {
    napi_throw_error(env, "ERR_OHOS_NOTIFICATION_BRIDGE", error.c_str());
    return nullptr;
  }
  return Undefined(env);
}

napi_value ClearHistory(napi_env env, napi_callback_info info) {
  napi_value arguments[1];
  if (!ReadExactArguments(env, info, 1, arguments)) return nullptr;
  const napi_valuetype types[1] = {napi_string};
  if (!ValidateTypes(env, arguments, types, 1)) return nullptr;

  std::string app_id;
  if (!ReadString(env, arguments[0], app_id)) {
    napi_throw_error(env, nullptr, "Failed to read arguments");
    return nullptr;
  }

  std::string request =
      "{\"version\":1,\"operation\":\"clearAll\",\"appId\":" + JsonEscape(app_id) + "}";
  std::string error;
  if (!SendBridgeRequest(request, error)) {
    napi_throw_error(env, "ERR_OHOS_NOTIFICATION_BRIDGE", error.c_str());
    return nullptr;
  }
  return Undefined(env);
}

napi_value SendDummyKeystroke(napi_env env, napi_callback_info info) {
  (void)info;
  const std::string request = "{\"version\":1,\"operation\":\"sendDummyKeystroke\"}";
  std::string error;
  if (!SendBridgeRequest(request, error)) {
    napi_throw_error(env, "ERR_OHOS_NOTIFICATION_BRIDGE", error.c_str());
    return nullptr;
  }
  return Undefined(env);
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"showNotification", nullptr, ShowNotification, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"removeNotification", nullptr, RemoveNotification, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"clearHistory", nullptr, ClearHistory, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"sendDummyKeystroke", nullptr, SendDummyKeystroke, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_define_properties(
          env,
          exports,
          sizeof(properties) / sizeof(properties[0]),
          properties) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to initialize OpenHarmony notification binding");
    return nullptr;
  }
  return exports;
}
