#include "keytar.h"
#include "credentials.h"

#include <asset/asset_api.h>

#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <fcntl.h>
#include <mutex>
#include <string>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>
#include <vector>

namespace keytar {
namespace {

constexpr uint32_t kMaxAssetLabelBytes = 2048;
constexpr uint32_t kMaxAssetSecretBytes = 1024;
constexpr uint64_t kMaxStoreBytes = 64ULL * 1024ULL * 1024ULL;

struct Entry {
  std::string service;
  std::string account;
  std::string password;
};

using AssetAddFn = int32_t (*)(const Asset_Attr*, uint32_t);
using AssetQueryFn = int32_t (*)(const Asset_Attr*, uint32_t, Asset_ResultSet*);
using AssetRemoveFn = int32_t (*)(const Asset_Attr*, uint32_t);
using AssetParseAttrFn = Asset_Attr* (*)(const Asset_Result*, Asset_Tag);
using AssetFreeResultSetFn = void (*)(Asset_ResultSet*);

struct AssetApi {
  AssetAddFn add = nullptr;
  AssetQueryFn query = nullptr;
  AssetRemoveFn remove = nullptr;
  AssetParseAttrFn parse_attr = nullptr;
  AssetFreeResultSetFn free_result_set = nullptr;
};

AssetApi* GetAssetApi() {
  static std::once_flag once;
  static AssetApi api;
  static bool available = false;

  std::call_once(once, []() {
    // The addon is also exercised in the build container, where the device
    // Asset service library is not present. Resolve the NDK entry points
    // dynamically so the addon still loads there.
    void* handle = dlopen("libasset_ndk.z.so", RTLD_LAZY | RTLD_LOCAL);
    if (handle == nullptr) {
      return;
    }

    api.add = reinterpret_cast<AssetAddFn>(dlsym(handle, "OH_Asset_Add"));
    api.query = reinterpret_cast<AssetQueryFn>(dlsym(handle, "OH_Asset_Query"));
    api.remove = reinterpret_cast<AssetRemoveFn>(dlsym(handle, "OH_Asset_Remove"));
    api.parse_attr = reinterpret_cast<AssetParseAttrFn>(dlsym(handle, "OH_Asset_ParseAttr"));
    api.free_result_set = reinterpret_cast<AssetFreeResultSetFn>(dlsym(handle, "OH_Asset_FreeResultSet"));

    if (api.add != nullptr && api.query != nullptr && api.remove != nullptr &&
        api.parse_attr != nullptr && api.free_result_set != nullptr) {
      available = true;
    } else {
      dlclose(handle);
      api = AssetApi();
    }
  });

  return available ? &api : nullptr;
}

Asset_Attr BlobAttr(Asset_Tag tag, const std::string& value) {
  Asset_Attr attr;
  std::memset(&attr, 0, sizeof(attr));
  attr.tag = tag;
  attr.value.blob.size = static_cast<uint32_t>(value.size());
  attr.value.blob.data = reinterpret_cast<uint8_t*>(const_cast<char*>(value.data()));
  return attr;
}

Asset_Attr U32Attr(Asset_Tag tag, uint32_t value) {
  Asset_Attr attr;
  std::memset(&attr, 0, sizeof(attr));
  attr.tag = tag;
  attr.value.u32 = value;
  return attr;
}

uint32_t RotateRight(uint32_t value, uint32_t bits) {
  return (value >> bits) | (value << (32U - bits));
}

void Sha256Transform(uint32_t state[8], const uint8_t block[64]) {
  static const uint32_t k[64] = {
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
      0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
      0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
      0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
      0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
      0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  };

  uint32_t w[64];
  for (int i = 0; i < 16; ++i) {
    w[i] = (static_cast<uint32_t>(block[i * 4]) << 24) |
           (static_cast<uint32_t>(block[i * 4 + 1]) << 16) |
           (static_cast<uint32_t>(block[i * 4 + 2]) << 8) |
           static_cast<uint32_t>(block[i * 4 + 3]);
  }
  for (int i = 16; i < 64; ++i) {
    uint32_t s0 = RotateRight(w[i - 15], 7) ^ RotateRight(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t s1 = RotateRight(w[i - 2], 17) ^ RotateRight(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }

  uint32_t a = state[0];
  uint32_t b = state[1];
  uint32_t c = state[2];
  uint32_t d = state[3];
  uint32_t e = state[4];
  uint32_t f = state[5];
  uint32_t g = state[6];
  uint32_t h = state[7];

  for (int i = 0; i < 64; ++i) {
    uint32_t sum1 = RotateRight(e, 6) ^ RotateRight(e, 11) ^ RotateRight(e, 25);
    uint32_t choose = (e & f) ^ (~e & g);
    uint32_t temp1 = h + sum1 + choose + k[i] + w[i];
    uint32_t sum0 = RotateRight(a, 2) ^ RotateRight(a, 13) ^ RotateRight(a, 22);
    uint32_t majority = (a & b) ^ (a & c) ^ (b & c);
    uint32_t temp2 = sum0 + majority;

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

std::string MakeAlias(const std::string& service, const std::string& account) {
  std::string input = service;
  input.push_back('\0');
  input += account;

  uint32_t state[8] = {
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  };

  size_t offset = 0;
  while (input.size() - offset >= 64) {
    Sha256Transform(state, reinterpret_cast<const uint8_t*>(input.data() + offset));
    offset += 64;
  }

  uint8_t padding[128];
  std::memset(padding, 0, sizeof(padding));
  size_t remaining = input.size() - offset;
  if (remaining > 0) {
    std::memcpy(padding, input.data() + offset, remaining);
  }
  padding[remaining] = 0x80;
  size_t total = remaining + 1;
  size_t padded_length = total <= 56 ? 64 : 128;
  uint64_t bit_length = static_cast<uint64_t>(input.size()) * 8ULL;
  for (int i = 0; i < 8; ++i) {
    padding[padded_length - 1 - i] = static_cast<uint8_t>((bit_length >> (i * 8)) & 0xff);
  }
  Sha256Transform(state, padding);
  if (padded_length == 128) {
    Sha256Transform(state, padding + 64);
  }

  static const char kHex[] = "0123456789abcdef";
  std::string alias = "keytar:";
  for (uint32_t word : state) {
    for (int shift = 28; shift >= 0; shift -= 4) {
      alias.push_back(kHex[(word >> shift) & 0xf]);
    }
  }
  return alias;
}

void SetAssetError(std::string* error, const char* action, int32_t code) {
  if (error != nullptr) {
    *error = std::string("OpenHarmony Asset store ") + action +
             " failed with error " + std::to_string(code);
  }
}

class ResultSetGuard {
 public:
  ResultSetGuard(const AssetApi& api, Asset_ResultSet* result_set)
      : api_(api), result_set_(result_set) {}

  ~ResultSetGuard() {
    if (result_set_ != nullptr) {
      api_.free_result_set(result_set_);
    }
  }

 private:
  const AssetApi& api_;
  Asset_ResultSet* result_set_;
};

bool ReadAttribute(const AssetApi& api, const Asset_Result& result, Asset_Tag tag,
                   std::string* value, bool* present) {
  Asset_Attr* attr = api.parse_attr(&result, tag);
  if (attr == nullptr) {
    *present = false;
    return false;
  }
  *present = true;
  if (attr->value.blob.data != nullptr && attr->value.blob.size > 0) {
    value->assign(reinterpret_cast<const char*>(attr->value.blob.data),
                  attr->value.blob.size);
  } else {
    value->clear();
  }
  return true;
}

KEYTAR_OP_RESULT AssetSetPassword(const AssetApi& api, const std::string& service,
                                  const std::string& account,
                                  const std::string& password, std::string* error) {
  if (service.empty() || account.empty() || password.empty()) {
    *error = "OpenHarmony Asset store requires a non-empty service, account, and password";
    return FAIL_ERROR;
  }
  if (service.size() > kMaxAssetLabelBytes || account.size() > kMaxAssetLabelBytes) {
    *error = "OpenHarmony Asset store labels are limited to 2048 bytes";
    return FAIL_ERROR;
  }
  if (password.size() > kMaxAssetSecretBytes) {
    *error = "OpenHarmony Asset store passwords are limited to 1024 bytes";
    return FAIL_ERROR;
  }

  std::string alias = MakeAlias(service, account);
  Asset_Attr attrs[] = {
      BlobAttr(ASSET_TAG_SECRET, password),
      BlobAttr(ASSET_TAG_ALIAS, alias),
      BlobAttr(ASSET_TAG_DATA_LABEL_NORMAL_1, service),
      BlobAttr(ASSET_TAG_DATA_LABEL_NORMAL_2, account),
      U32Attr(ASSET_TAG_ACCESSIBILITY, ASSET_ACCESSIBILITY_DEVICE_FIRST_UNLOCKED),
      U32Attr(ASSET_TAG_AUTH_TYPE, ASSET_AUTH_TYPE_NONE),
      U32Attr(ASSET_TAG_SYNC_TYPE, ASSET_SYNC_TYPE_NEVER),
      U32Attr(ASSET_TAG_CONFLICT_RESOLUTION, ASSET_CONFLICT_OVERWRITE),
  };
  int32_t result = api.add(attrs, static_cast<uint32_t>(sizeof(attrs) / sizeof(attrs[0])));
  if (result != ASSET_SUCCESS) {
    SetAssetError(error, "set", result);
    return FAIL_ERROR;
  }
  return SUCCESS;
}

KEYTAR_OP_RESULT AssetGetPassword(const AssetApi& api, const std::string& service,
                                  const std::string& account,
                                  std::string* password, std::string* error) {
  std::string alias = MakeAlias(service, account);
  Asset_Attr query[] = {
      BlobAttr(ASSET_TAG_ALIAS, alias),
      U32Attr(ASSET_TAG_RETURN_TYPE, ASSET_RETURN_ALL),
  };
  Asset_ResultSet result_set = {0};
  int32_t result = api.query(query, 2, &result_set);
  if (result == ASSET_NOT_FOUND) {
    return FAIL_NONFATAL;
  }
  if (result != ASSET_SUCCESS) {
    SetAssetError(error, "lookup", result);
    return FAIL_ERROR;
  }
  ResultSetGuard guard(api, &result_set);
  for (uint32_t i = 0; i < result_set.count; ++i) {
    std::string stored_service;
    std::string stored_account;
    std::string stored_password;
    bool has_service = false;
    bool has_account = false;
    bool has_password = false;
    ReadAttribute(api, result_set.results[i], ASSET_TAG_DATA_LABEL_NORMAL_1,
                  &stored_service, &has_service);
    ReadAttribute(api, result_set.results[i], ASSET_TAG_DATA_LABEL_NORMAL_2,
                  &stored_account, &has_account);
    ReadAttribute(api, result_set.results[i], ASSET_TAG_SECRET,
                  &stored_password, &has_password);
    if ((!has_service || stored_service == service) &&
        (!has_account || stored_account == account) && has_password) {
      *password = stored_password;
      return SUCCESS;
    }
  }
  return FAIL_NONFATAL;
}

KEYTAR_OP_RESULT AssetDeletePassword(const AssetApi& api, const std::string& service,
                                     const std::string& account, std::string* error) {
  std::string alias = MakeAlias(service, account);
  Asset_Attr query[] = {
      BlobAttr(ASSET_TAG_ALIAS, alias),
  };
  int32_t result = api.remove(query, 1);
  if (result == ASSET_NOT_FOUND) {
    return FAIL_NONFATAL;
  }
  if (result != ASSET_SUCCESS) {
    SetAssetError(error, "delete", result);
    return FAIL_ERROR;
  }
  return SUCCESS;
}

KEYTAR_OP_RESULT AssetFindPassword(const AssetApi& api, const std::string& service,
                                   std::string* password, std::string* error) {
  Asset_Attr query[] = {
      BlobAttr(ASSET_TAG_DATA_LABEL_NORMAL_1, service),
      U32Attr(ASSET_TAG_RETURN_TYPE, ASSET_RETURN_ALL),
      U32Attr(ASSET_TAG_RETURN_LIMIT, 1),
  };
  Asset_ResultSet result_set = {0};
  int32_t result = api.query(query, 3, &result_set);
  if (result == ASSET_NOT_FOUND) {
    return FAIL_NONFATAL;
  }
  if (result != ASSET_SUCCESS) {
    SetAssetError(error, "find", result);
    return FAIL_ERROR;
  }
  ResultSetGuard guard(api, &result_set);
  if (result_set.count == 0) {
    return FAIL_NONFATAL;
  }
  std::string stored_password;
  bool has_password = false;
  ReadAttribute(api, result_set.results[0], ASSET_TAG_SECRET, &stored_password, &has_password);
  if (!has_password) {
    return FAIL_NONFATAL;
  }
  *password = stored_password;
  return SUCCESS;
}

KEYTAR_OP_RESULT AssetFindCredentials(const AssetApi& api, const std::string& service,
                                      std::vector<Credentials>* credentials,
                                      std::string* error) {
  Asset_Attr query[] = {
      BlobAttr(ASSET_TAG_DATA_LABEL_NORMAL_1, service),
      U32Attr(ASSET_TAG_RETURN_TYPE, ASSET_RETURN_ALL),
  };
  Asset_ResultSet result_set = {0};
  int32_t result = api.query(query, 2, &result_set);
  if (result == ASSET_NOT_FOUND) {
    return SUCCESS;
  }
  if (result != ASSET_SUCCESS) {
    SetAssetError(error, "enumerate", result);
    return FAIL_ERROR;
  }
  ResultSetGuard guard(api, &result_set);
  for (uint32_t i = 0; i < result_set.count; ++i) {
    std::string account;
    std::string password;
    bool has_account = false;
    bool has_password = false;
    ReadAttribute(api, result_set.results[i], ASSET_TAG_DATA_LABEL_NORMAL_2,
                  &account, &has_account);
    ReadAttribute(api, result_set.results[i], ASSET_TAG_SECRET,
                  &password, &has_password);
    if (!has_account || !has_password) {
      continue;
    }
    credentials->push_back(Credentials(account, password));
  }
  return SUCCESS;
}

std::string StorePath() {
  const char* xdg_data_home = std::getenv("XDG_DATA_HOME");
  if (xdg_data_home != nullptr && *xdg_data_home != '\0') {
    std::string base(xdg_data_home);
    if (base.back() == '/') {
      base.pop_back();
    }
    return base + "/keytar/credentials.dat";
  }
  const char* home = std::getenv("HOME");
  if (home != nullptr && *home != '\0') {
    std::string base(home);
    if (base.back() == '/') {
      base.pop_back();
    }
    return base + "/.local/share/keytar/credentials.dat";
  }
  return "/tmp/keytar-" + std::to_string(static_cast<long long>(getuid())) +
         "/credentials.dat";
}

std::string ErrnoMessage(const char* action, const std::string& path, int error_code) {
  return std::string("OpenHarmony keytar fallback ") + action + " " + path +
         " failed: " + std::strerror(error_code);
}

bool EnsureParentDirectory(const std::string& path, std::string* error) {
  size_t separator = path.find_last_of('/');
  if (separator == std::string::npos) {
    return true;
  }
  std::string directory = path.substr(0, separator);
  if (directory.empty()) {
    return true;
  }

  std::string current;
  size_t position = 0;
  if (directory[0] == '/') {
    current = "/";
    position = 1;
  }
  while (position <= directory.size()) {
    size_t next = directory.find('/', position);
    if (next == std::string::npos) {
      next = directory.size();
    }
    std::string component = directory.substr(position, next - position);
    if (!component.empty()) {
      if (!current.empty() && current.back() != '/') {
        current.push_back('/');
      }
      current += component;
      if (mkdir(current.c_str(), 0700) != 0 && errno != EEXIST) {
        *error = ErrnoMessage("create directory", current, errno);
        return false;
      }
      struct stat info;
      if (stat(current.c_str(), &info) != 0) {
        *error = ErrnoMessage("stat directory", current, errno);
        return false;
      }
      if (!S_ISDIR(info.st_mode)) {
        *error = std::string("OpenHarmony keytar fallback path is not a directory: ") + current;
        return false;
      }
    }
    if (next == directory.size()) {
      break;
    }
    position = next + 1;
  }
  return true;
}

class StoreLock {
 public:
  StoreLock() : fd_(-1) {}

  ~StoreLock() {
    if (fd_ >= 0) {
      struct flock unlock_info;
      std::memset(&unlock_info, 0, sizeof(unlock_info));
      unlock_info.l_type = F_UNLCK;
      unlock_info.l_whence = SEEK_SET;
      fcntl(fd_, F_SETLK, &unlock_info);
      close(fd_);
    }
  }

  bool Acquire(const std::string& lock_path, std::string* error) {
    fd_ = open(lock_path.c_str(), O_RDWR | O_CREAT, 0600);
    if (fd_ < 0) {
      *error = ErrnoMessage("open lock file", lock_path, errno);
      return false;
    }
    if (fchmod(fd_, 0600) != 0) {
      *error = ErrnoMessage("protect lock file", lock_path, errno);
      close(fd_);
      fd_ = -1;
      return false;
    }
    struct flock lock_info;
    std::memset(&lock_info, 0, sizeof(lock_info));
    lock_info.l_type = F_WRLCK;
    lock_info.l_whence = SEEK_SET;
    while (fcntl(fd_, F_SETLKW, &lock_info) != 0) {
      if (errno == EINTR) {
        continue;
      }
      *error = ErrnoMessage("lock", lock_path, errno);
      close(fd_);
      fd_ = -1;
      return false;
    }
    return true;
  }

 private:
  int fd_;
};

void AppendU32(std::string* output, uint32_t value) {
  char bytes[4] = {
      static_cast<char>(value & 0xff),
      static_cast<char>((value >> 8) & 0xff),
      static_cast<char>((value >> 16) & 0xff),
      static_cast<char>((value >> 24) & 0xff),
  };
  output->append(bytes, sizeof(bytes));
}

bool ReadU32(const std::string& input, size_t* offset, uint32_t* value) {
  if (*offset > input.size() || input.size() - *offset < 4) {
    return false;
  }
  const unsigned char* data = reinterpret_cast<const unsigned char*>(input.data() + *offset);
  *value = static_cast<uint32_t>(data[0]) |
           (static_cast<uint32_t>(data[1]) << 8) |
           (static_cast<uint32_t>(data[2]) << 16) |
           (static_cast<uint32_t>(data[3]) << 24);
  *offset += 4;
  return true;
}

bool ReadStore(const std::string& path, std::vector<Entry>* entries, std::string* error) {
  int fd = open(path.c_str(), O_RDONLY);
  if (fd < 0) {
    if (errno == ENOENT) {
      return true;
    }
    *error = ErrnoMessage("read", path, errno);
    return false;
  }

  struct stat info;
  if (fstat(fd, &info) != 0) {
    *error = ErrnoMessage("stat", path, errno);
    close(fd);
    return false;
  }
  if (info.st_size < 0 || static_cast<uint64_t>(info.st_size) > kMaxStoreBytes) {
    *error = "OpenHarmony keytar fallback credential store has an invalid size";
    close(fd);
    return false;
  }

  std::string content;
  content.resize(static_cast<size_t>(info.st_size));
  size_t offset = 0;
  while (offset < content.size()) {
    ssize_t count = read(fd, &content[offset], content.size() - offset);
    if (count < 0) {
      if (errno == EINTR) {
        continue;
      }
      *error = ErrnoMessage("read", path, errno);
      close(fd);
      return false;
    }
    if (count == 0) {
      break;
    }
    offset += static_cast<size_t>(count);
  }
  close(fd);
  if (offset != content.size()) {
    *error = "OpenHarmony keytar fallback credential store was truncated";
    return false;
  }
  if (content.empty()) {
    return true;
  }
  if (content.size() < 6 || content.compare(0, 6, "KTPR1\n") != 0) {
    *error = "OpenHarmony keytar fallback credential store is corrupt";
    return false;
  }

  size_t position = 6;
  while (position < content.size()) {
    Entry entry;
    std::string* fields[] = {&entry.service, &entry.account, &entry.password};
    for (std::string* field : fields) {
      uint32_t length = 0;
      if (!ReadU32(content, &position, &length) ||
          length > kMaxStoreBytes ||
          position > content.size() ||
          content.size() - position < length) {
        *error = "OpenHarmony keytar fallback credential store is corrupt";
        return false;
      }
      field->assign(content.data() + position, length);
      position += length;
    }
    entries->push_back(std::move(entry));
  }
  return true;
}

bool WriteStore(const std::string& path, const std::vector<Entry>& entries,
                std::string* error) {
  std::string content = "KTPR1\n";
  for (const Entry& entry : entries) {
    const std::string* fields[] = {&entry.service, &entry.account, &entry.password};
    for (const std::string* field : fields) {
      if (field->size() > static_cast<size_t>(UINT32_MAX)) {
        *error = "OpenHarmony keytar fallback credential is too large";
        return false;
      }
      AppendU32(&content, static_cast<uint32_t>(field->size()));
      content.append(*field);
    }
  }

  static unsigned long temp_counter = 0;
  std::string temporary = path + ".tmp." + std::to_string(static_cast<long long>(getpid())) +
                          "." + std::to_string(++temp_counter);
  int fd = open(temporary.c_str(), O_WRONLY | O_CREAT | O_EXCL, 0600);
  if (fd < 0) {
    *error = ErrnoMessage("create temporary store", temporary, errno);
    return false;
  }
  if (fchmod(fd, 0600) != 0) {
    *error = ErrnoMessage("protect temporary store", temporary, errno);
    close(fd);
    unlink(temporary.c_str());
    return false;
  }

  size_t offset = 0;
  while (offset < content.size()) {
    ssize_t count = write(fd, content.data() + offset, content.size() - offset);
    if (count < 0) {
      if (errno == EINTR) {
        continue;
      }
      *error = ErrnoMessage("write temporary store", temporary, errno);
      close(fd);
      unlink(temporary.c_str());
      return false;
    }
    offset += static_cast<size_t>(count);
  }
  if (fsync(fd) != 0) {
    *error = ErrnoMessage("sync temporary store", temporary, errno);
    close(fd);
    unlink(temporary.c_str());
    return false;
  }
  if (close(fd) != 0) {
    *error = ErrnoMessage("close temporary store", temporary, errno);
    unlink(temporary.c_str());
    return false;
  }
  if (rename(temporary.c_str(), path.c_str()) != 0) {
    *error = ErrnoMessage("replace store", path, errno);
    unlink(temporary.c_str());
    return false;
  }
  return true;
}

std::mutex& StoreMutex() {
  static std::mutex mutex;
  return mutex;
}

bool LockAndLoad(const std::string& path, StoreLock* lock, std::vector<Entry>* entries,
                 std::string* error) {
  if (!EnsureParentDirectory(path, error)) {
    return false;
  }
  if (!lock->Acquire(path + ".lock", error)) {
    return false;
  }
  return ReadStore(path, entries, error);
}

KEYTAR_OP_RESULT FallbackSetPassword(const std::string& service,
                                     const std::string& account,
                                     const std::string& password,
                                     std::string* error) {
  std::lock_guard<std::mutex> guard(StoreMutex());
  std::string path = StorePath();
  StoreLock lock;
  std::vector<Entry> entries;
  if (!LockAndLoad(path, &lock, &entries, error)) {
    return FAIL_ERROR;
  }
  std::vector<Entry> updated;
  updated.reserve(entries.size() + 1);
  bool replaced = false;
  for (const Entry& entry : entries) {
    if (entry.service == service && entry.account == account) {
      if (!replaced) {
        Entry replacement = {service, account, password};
        updated.push_back(std::move(replacement));
        replaced = true;
      }
      continue;
    }
    updated.push_back(entry);
  }
  if (!replaced) {
    Entry added = {service, account, password};
    updated.push_back(std::move(added));
  }
  if (!WriteStore(path, updated, error)) {
    return FAIL_ERROR;
  }
  return SUCCESS;
}

KEYTAR_OP_RESULT FallbackGetPassword(const std::string& service,
                                     const std::string& account,
                                     std::string* password, std::string* error) {
  std::lock_guard<std::mutex> guard(StoreMutex());
  std::string path = StorePath();
  StoreLock lock;
  std::vector<Entry> entries;
  if (!LockAndLoad(path, &lock, &entries, error)) {
    return FAIL_ERROR;
  }
  for (const Entry& entry : entries) {
    if (entry.service == service && entry.account == account) {
      *password = entry.password;
      return SUCCESS;
    }
  }
  return FAIL_NONFATAL;
}

KEYTAR_OP_RESULT FallbackDeletePassword(const std::string& service,
                                        const std::string& account,
                                        std::string* error) {
  std::lock_guard<std::mutex> guard(StoreMutex());
  std::string path = StorePath();
  StoreLock lock;
  std::vector<Entry> entries;
  if (!LockAndLoad(path, &lock, &entries, error)) {
    return FAIL_ERROR;
  }
  std::vector<Entry> remaining;
  remaining.reserve(entries.size());
  bool removed = false;
  for (const Entry& entry : entries) {
    if (entry.service == service && entry.account == account) {
      removed = true;
      continue;
    }
    remaining.push_back(entry);
  }
  if (!removed) {
    return FAIL_NONFATAL;
  }
  if (!WriteStore(path, remaining, error)) {
    return FAIL_ERROR;
  }
  return SUCCESS;
}

KEYTAR_OP_RESULT FallbackFindPassword(const std::string& service,
                                      std::string* password, std::string* error) {
  std::lock_guard<std::mutex> guard(StoreMutex());
  std::string path = StorePath();
  StoreLock lock;
  std::vector<Entry> entries;
  if (!LockAndLoad(path, &lock, &entries, error)) {
    return FAIL_ERROR;
  }
  for (const Entry& entry : entries) {
    if (entry.service == service) {
      *password = entry.password;
      return SUCCESS;
    }
  }
  return FAIL_NONFATAL;
}

KEYTAR_OP_RESULT FallbackFindCredentials(const std::string& service,
                                         std::vector<Credentials>* credentials,
                                         std::string* error) {
  std::lock_guard<std::mutex> guard(StoreMutex());
  std::string path = StorePath();
  StoreLock lock;
  std::vector<Entry> entries;
  if (!LockAndLoad(path, &lock, &entries, error)) {
    return FAIL_ERROR;
  }
  for (const Entry& entry : entries) {
    if (entry.service == service) {
      credentials->push_back(Credentials(entry.account, entry.password));
    }
  }
  return SUCCESS;
}

}  // namespace

KEYTAR_OP_RESULT SetPassword(const std::string& service,
                             const std::string& account,
                             const std::string& password,
                             std::string* error) {
  AssetApi* api = GetAssetApi();
  if (api != nullptr) {
    return AssetSetPassword(*api, service, account, password, error);
  }
  return FallbackSetPassword(service, account, password, error);
}

KEYTAR_OP_RESULT GetPassword(const std::string& service,
                             const std::string& account,
                             std::string* password,
                             std::string* error) {
  AssetApi* api = GetAssetApi();
  if (api != nullptr) {
    return AssetGetPassword(*api, service, account, password, error);
  }
  return FallbackGetPassword(service, account, password, error);
}

KEYTAR_OP_RESULT DeletePassword(const std::string& service,
                                const std::string& account,
                                std::string* error) {
  AssetApi* api = GetAssetApi();
  if (api != nullptr) {
    return AssetDeletePassword(*api, service, account, error);
  }
  return FallbackDeletePassword(service, account, error);
}

KEYTAR_OP_RESULT FindPassword(const std::string& service,
                              std::string* password,
                              std::string* error) {
  AssetApi* api = GetAssetApi();
  if (api != nullptr) {
    return AssetFindPassword(*api, service, password, error);
  }
  return FallbackFindPassword(service, password, error);
}

KEYTAR_OP_RESULT FindCredentials(const std::string& service,
                                 std::vector<Credentials>* credentials,
                                 std::string* error) {
  AssetApi* api = GetAssetApi();
  if (api != nullptr) {
    return AssetFindCredentials(*api, service, credentials, error);
  }
  return FallbackFindCredentials(service, credentials, error);
}

}  // namespace keytar
