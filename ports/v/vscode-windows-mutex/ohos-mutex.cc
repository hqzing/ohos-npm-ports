#include <node_api.h>

#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <string>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

namespace {

constexpr const char* kDirectoryVariable = "OHOS_WINDOWS_MUTEX_DIR";
constexpr const char* kNameErrorMessage = "Provide a mutex name";
constexpr const char* kAlreadyExistsMessage = "Error mutex already exists";
constexpr const char* kCreateErrorMessage = "Error creating mutex";

inline uint32_t RotateRight(uint32_t value, uint32_t bits) {
  return (value >> bits) | (value << (32 - bits));
}

void Sha256Transform(uint32_t state[8], const uint8_t block[64]) {
  static constexpr uint32_t kConstants[64] = {
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
      0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
      0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
      0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
      0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
      0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
      0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
      0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
      0xc67178f2,
  };
  uint32_t words[64];
  for (size_t index = 0; index < 16; ++index) {
    const size_t offset = index * 4;
    words[index] = (static_cast<uint32_t>(block[offset]) << 24) |
                   (static_cast<uint32_t>(block[offset + 1]) << 16) |
                   (static_cast<uint32_t>(block[offset + 2]) << 8) |
                   static_cast<uint32_t>(block[offset + 3]);
  }
  for (size_t index = 16; index < 64; ++index) {
    const uint32_t s0 = RotateRight(words[index - 15], 7) ^
                        RotateRight(words[index - 15], 18) ^ (words[index - 15] >> 3);
    const uint32_t s1 = RotateRight(words[index - 2], 17) ^
                        RotateRight(words[index - 2], 19) ^ (words[index - 2] >> 10);
    words[index] = words[index - 16] + s0 + words[index - 7] + s1;
  }
  uint32_t a = state[0];
  uint32_t b = state[1];
  uint32_t c = state[2];
  uint32_t d = state[3];
  uint32_t e = state[4];
  uint32_t f = state[5];
  uint32_t g = state[6];
  uint32_t h = state[7];
  for (size_t index = 0; index < 64; ++index) {
    const uint32_t s1 =
        RotateRight(e, 6) ^ RotateRight(e, 11) ^ RotateRight(e, 25);
    const uint32_t ch = (e & f) ^ (~e & g);
    const uint32_t temp1 = h + s1 + ch + kConstants[index] + words[index];
    const uint32_t s0 =
        RotateRight(a, 2) ^ RotateRight(a, 13) ^ RotateRight(a, 22);
    const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    const uint32_t temp2 = s0 + maj;
    h = g;
    g = f;
    f = e;
    e = d + temp1;
    d = c;
    c = b;
    b = a;
    a = temp1 + temp2;
  }
  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
  state[4] += e;
  state[5] += f;
  state[6] += g;
  state[7] += h;
}

void Sha256(const std::string& input, uint8_t digest[32]) {
  uint32_t state[8] = {
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  };
  const size_t length = input.size();
  size_t offset = 0;
  while (length - offset >= 64) {
    Sha256Transform(state, reinterpret_cast<const uint8_t*>(input.data() + offset));
    offset += 64;
  }
  uint8_t block[64] = {};
  const size_t remaining = length - offset;
  if (remaining > 0) {
    std::memcpy(block, input.data() + offset, remaining);
  }
  block[remaining] = 0x80;
  if (remaining >= 56) {
    Sha256Transform(state, block);
    std::memset(block, 0, sizeof(block));
  }
  const uint64_t bit_length = static_cast<uint64_t>(length) * 8;
  for (size_t index = 0; index < 8; ++index) {
    block[63 - index] = static_cast<uint8_t>((bit_length >> (index * 8)) & 0xff);
  }
  Sha256Transform(state, block);
  for (size_t index = 0; index < 8; ++index) {
    digest[index * 4] = static_cast<uint8_t>(state[index] >> 24);
    digest[index * 4 + 1] = static_cast<uint8_t>(state[index] >> 16);
    digest[index * 4 + 2] = static_cast<uint8_t>(state[index] >> 8);
    digest[index * 4 + 3] = static_cast<uint8_t>(state[index]);
  }
}

std::string TrimTrailingSlashes(const std::string& value) {
  size_t end = value.size();
  while (end > 1 && value[end - 1] == '/') --end;
  return value.substr(0, end);
}

std::string JoinPath(const std::string& base, const std::string& name) {
  if (base.empty()) return name;
  if (base.back() == '/') return base + name;
  return base + "/" + name;
}

std::string RuntimeDirectory() {
  const char* configured = std::getenv(kDirectoryVariable);
  if (configured != nullptr && configured[0] != '\0') {
    return TrimTrailingSlashes(configured);
  }
  const char* runtime = std::getenv("XDG_RUNTIME_DIR");
  if (runtime != nullptr && runtime[0] != '\0') {
    return JoinPath(TrimTrailingSlashes(runtime), "ohos-windows-mutex");
  }
  const char* temporary = std::getenv("TMPDIR");
  const std::string base =
      (temporary != nullptr && temporary[0] != '\0') ? TrimTrailingSlashes(temporary) : "/tmp";
  return JoinPath(base, "ohos-windows-mutex-" + std::to_string(static_cast<unsigned long>(geteuid())));
}

bool EnsureDirectory(const std::string& path) {
  if (path.empty()) return false;
  struct stat info;
  if (stat(path.c_str(), &info) == 0) return S_ISDIR(info.st_mode);
  std::string current;
  size_t index = 0;
  if (path[0] == '/') {
    current = "/";
    index = 1;
  }
  while (index < path.size()) {
    const size_t slash = path.find('/', index);
    const std::string component =
        path.substr(index, slash == std::string::npos ? std::string::npos : slash - index);
    if (!component.empty()) {
      if (!current.empty() && current.back() != '/') current.push_back('/');
      current += component;
      if (mkdir(current.c_str(), 0700) != 0 && errno != EEXIST) return false;
      if (stat(current.c_str(), &info) != 0 || !S_ISDIR(info.st_mode)) return false;
    }
    if (slash == std::string::npos) break;
    index = slash + 1;
  }
  return stat(path.c_str(), &info) == 0 && S_ISDIR(info.st_mode);
}

void BuildMutexPath(const std::string& name, std::string& directory, std::string& path) {
  directory = RuntimeDirectory();
  uint8_t digest[32];
  Sha256(name, digest);
  static constexpr char kHex[] = "0123456789abcdef";
  std::string filename = "mutex-";
  filename.reserve(6 + 64 + 5);
  for (uint8_t byte : digest) {
    filename.push_back(kHex[byte >> 4]);
    filename.push_back(kHex[byte & 0x0f]);
  }
  filename += ".lock";
  path = JoinPath(directory, filename);
}

napi_value ThrowError(napi_env env, const char* message) {
  napi_throw_error(env, nullptr, message);
  return nullptr;
}

bool ReadName(napi_env env, size_t argc, napi_value* argv, std::string& name) {
  if (argc < 1) {
    ThrowError(env, kNameErrorMessage);
    return false;
  }
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_string) {
    ThrowError(env, kNameErrorMessage);
    return false;
  }
  size_t length = 0;
  if (napi_get_value_string_utf8(env, argv[0], nullptr, 0, &length) != napi_ok) {
    ThrowError(env, kNameErrorMessage);
    return false;
  }
  std::string buffer(length + 1, '\0');
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, argv[0], buffer.data(), buffer.size(), &copied) != napi_ok) {
    ThrowError(env, kNameErrorMessage);
    return false;
  }
  name.assign(buffer.data(), copied);
  return true;
}

struct MutexData {
  int fd = -1;
  std::string path;
  bool unnamed_active = false;

  ~MutexData() {
    Release();
  }

  void Release() {
    if (fd >= 0) {
      if (!path.empty()) unlink(path.c_str());
      close(fd);
      fd = -1;
    }
    unnamed_active = false;
  }

  bool IsActive() const {
    return fd >= 0 || unnamed_active;
  }
};

void FinalizeMutex(napi_env, void* data, void*) {
  delete static_cast<MutexData*>(data);
}

napi_value MutexConstructor(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_value js_this = nullptr;
  if (napi_get_cb_info(env, info, &argc, argv, &js_this, nullptr) != napi_ok) {
    return ThrowError(env, kNameErrorMessage);
  }
  std::string name;
  if (!ReadName(env, argc, argv, name)) return nullptr;
  auto* mutex = new MutexData();
  if (name.empty()) {
    mutex->unnamed_active = true;
  } else {
    std::string directory;
    std::string path;
    BuildMutexPath(name, directory, path);
    if (!EnsureDirectory(directory)) {
      delete mutex;
      return ThrowError(env, kCreateErrorMessage);
    }
    const int fd = open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    if (fd < 0) {
      delete mutex;
      return ThrowError(env, kCreateErrorMessage);
    }
    if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
      const int error = errno;
      close(fd);
      delete mutex;
      if (error == EWOULDBLOCK || error == EAGAIN) {
        return ThrowError(env, kAlreadyExistsMessage);
      }
      return ThrowError(env, kCreateErrorMessage);
    }
    mutex->fd = fd;
    mutex->path = path;
  }
  if (napi_wrap(env, js_this, mutex, FinalizeMutex, nullptr, nullptr) != napi_ok) {
    delete mutex;
    return ThrowError(env, kCreateErrorMessage);
  }
  return js_this;
}

napi_value MutexRelease(napi_env env, napi_callback_info info) {
  napi_value js_this = nullptr;
  size_t argc = 0;
  if (napi_get_cb_info(env, info, &argc, nullptr, &js_this, nullptr) != napi_ok) {
    return ThrowError(env, kCreateErrorMessage);
  }
  void* data = nullptr;
  if (napi_unwrap(env, js_this, &data) == napi_ok && data != nullptr) {
    static_cast<MutexData*>(data)->Release();
  }
  napi_value undefined = nullptr;
  napi_get_undefined(env, &undefined);
  return undefined;
}

napi_value MutexIsActive(napi_env env, napi_callback_info info) {
  napi_value js_this = nullptr;
  size_t argc = 0;
  if (napi_get_cb_info(env, info, &argc, nullptr, &js_this, nullptr) != napi_ok) {
    return ThrowError(env, kCreateErrorMessage);
  }
  void* data = nullptr;
  const bool active = napi_unwrap(env, js_this, &data) == napi_ok && data != nullptr &&
                      static_cast<MutexData*>(data)->IsActive();
  napi_value result = nullptr;
  napi_get_boolean(env, active, &result);
  return result;
}

napi_value IsActive(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_value js_this = nullptr;
  if (napi_get_cb_info(env, info, &argc, argv, &js_this, nullptr) != napi_ok) {
    return ThrowError(env, kNameErrorMessage);
  }
  std::string name;
  if (!ReadName(env, argc, argv, name)) return nullptr;
  bool active = false;
  if (!name.empty()) {
    std::string directory;
    std::string path;
    BuildMutexPath(name, directory, path);
    struct stat directory_info;
    if (stat(directory.c_str(), &directory_info) == 0 && S_ISDIR(directory_info.st_mode)) {
      const int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC);
      if (fd >= 0) {
        if (flock(fd, LOCK_SH | LOCK_NB) == 0) {
          flock(fd, LOCK_UN);
        } else if (errno == EWOULDBLOCK || errno == EAGAIN) {
          active = true;
        }
        close(fd);
      }
    }
  }
  napi_value result = nullptr;
  napi_get_boolean(env, active, &result);
  return result;
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor methods[] = {
      {"release", nullptr, MutexRelease, nullptr, nullptr, nullptr, napi_default_method, nullptr},
      {"isActive", nullptr, MutexIsActive, nullptr, nullptr, nullptr, napi_default_method, nullptr},
  };
  napi_value mutex_class = nullptr;
  if (napi_define_class(env, "Mutex", NAPI_AUTO_LENGTH, MutexConstructor, nullptr,
                        sizeof(methods) / sizeof(methods[0]), methods, &mutex_class) != napi_ok) {
    return ThrowError(env, kCreateErrorMessage);
  }
  napi_value is_active_function = nullptr;
  if (napi_create_function(env, "isActive", NAPI_AUTO_LENGTH, IsActive, nullptr,
                           &is_active_function) != napi_ok) {
    return ThrowError(env, kCreateErrorMessage);
  }
  if (napi_set_named_property(env, exports, "isActive", is_active_function) != napi_ok ||
      napi_set_named_property(env, exports, "Mutex", mutex_class) != napi_ok) {
    return ThrowError(env, kCreateErrorMessage);
  }
  return exports;
}
