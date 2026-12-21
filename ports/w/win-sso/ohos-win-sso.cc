#include <node_api.h>

#include <dlfcn.h>
#include <fcntl.h>
#include <pwd.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#include <gssapi/gssapi.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

constexpr uint32_t kNtlmUnicode = 0x00000001;
constexpr uint32_t kNtlmOem = 0x00000002;
constexpr uint32_t kNtlmRequestTarget = 0x00000004;
constexpr uint32_t kNtlmSign = 0x00000010;
constexpr uint32_t kNtlmSeal = 0x00000020;
constexpr uint32_t kNtlmNtlm = 0x00000200;
constexpr uint32_t kNtlmAlwaysSign = 0x00008000;
constexpr uint32_t kNtlmExtendedSessionSecurity = 0x00080000;
constexpr uint32_t kNtlmTargetInfo = 0x00800000;
constexpr uint32_t kNtlmVersion = 0x02000000;
constexpr uint32_t kNtlm128 = 0x20000000;
constexpr uint32_t kNtlmKeyExch = 0x40000000;
constexpr uint32_t kNtlm56 = 0x80000000;

constexpr uint16_t kNtlmAvEol = 0x0000;
constexpr uint16_t kNtlmAvChannelBindings = 0x000A;

constexpr uint32_t kNtlmClientFlags =
    kNtlmUnicode | kNtlmOem | kNtlmRequestTarget | kNtlmNtlm |
    kNtlmAlwaysSign | kNtlmExtendedSessionSecurity | kNtlmTargetInfo |
    kNtlm128 | kNtlm56 | kNtlmKeyExch;

constexpr uint32_t kNtlmResponseFlagsMask =
    kNtlmUnicode | kNtlmOem | kNtlmRequestTarget | kNtlmNtlm |
    kNtlmAlwaysSign | kNtlmExtendedSessionSecurity | kNtlmTargetInfo |
    kNtlm128 | kNtlm56 | kNtlmKeyExch;

const char kNtlmSignature[8] = {'N', 'T', 'L', 'M', 'S', 'S', 'P', '\0'};
const uint8_t kSpnegoOid[] = {0x2b, 0x06, 0x01, 0x05, 0x05, 0x02};
const uint8_t kNtlmOid[] = {
    0x2b, 0x06, 0x01, 0x04, 0x01, 0x82, 0x37, 0x02, 0x02, 0x0a};

gss_OID_desc kSpnegoOidDesc = {
    sizeof(kSpnegoOid), const_cast<uint8_t*>(kSpnegoOid)};

std::string get_env(const char* name) {
  const char* value = std::getenv(name);
  return value == nullptr ? std::string() : std::string(value);
}

std::string ascii_upper(std::string value) {
  for (char& ch : value) {
    if (ch >= 'a' && ch <= 'z') {
      ch = static_cast<char>(ch - 'a' + 'A');
    }
  }
  return value;
}

std::string hostname_upper() {
  char buffer[256] = {};
  if (gethostname(buffer, sizeof(buffer) - 1) == 0 && buffer[0] != '\0') {
    return ascii_upper(buffer);
  }
  return "OPENHARMONY";
}

std::vector<uint8_t> utf16le(const std::string& value) {
  std::vector<uint8_t> out;
  size_t index = 0;
  while (index < value.size()) {
    uint32_t codepoint = 0xfffd;
    const unsigned char first =
        static_cast<unsigned char>(value[index]);
    if (first < 0x80) {
      codepoint = first;
      index += 1;
    } else if ((first & 0xe0) == 0xc0 && index + 1 < value.size()) {
      codepoint = ((first & 0x1f) << 6) |
                  (static_cast<unsigned char>(value[index + 1]) & 0x3f);
      index += 2;
    } else if ((first & 0xf0) == 0xe0 && index + 2 < value.size()) {
      codepoint = ((first & 0x0f) << 12) |
                  ((static_cast<unsigned char>(value[index + 1]) & 0x3f) << 6) |
                  (static_cast<unsigned char>(value[index + 2]) & 0x3f);
      index += 3;
    } else if ((first & 0xf8) == 0xf0 && index + 3 < value.size()) {
      codepoint = ((first & 0x07) << 18) |
                  ((static_cast<unsigned char>(value[index + 1]) & 0x3f) << 12) |
                  ((static_cast<unsigned char>(value[index + 2]) & 0x3f) << 6) |
                  (static_cast<unsigned char>(value[index + 3]) & 0x3f);
      index += 4;
    } else {
      index += 1;
    }
    if (codepoint <= 0xffff) {
      out.push_back(static_cast<uint8_t>(codepoint & 0xff));
      out.push_back(static_cast<uint8_t>((codepoint >> 8) & 0xff));
    } else {
      codepoint -= 0x10000;
      const uint32_t high = 0xd800 + (codepoint >> 10);
      const uint32_t low = 0xdc00 + (codepoint & 0x3ff);
      out.push_back(static_cast<uint8_t>(high & 0xff));
      out.push_back(static_cast<uint8_t>((high >> 8) & 0xff));
      out.push_back(static_cast<uint8_t>(low & 0xff));
      out.push_back(static_cast<uint8_t>((low >> 8) & 0xff));
    }
  }
  return out;
}

std::vector<uint8_t> encode_text(const std::string& value, bool unicode) {
  if (unicode) {
    return utf16le(value);
  }
  return std::vector<uint8_t>(value.begin(), value.end());
}

uint32_t read32le(const uint8_t* data) {
  return static_cast<uint32_t>(data[0]) |
         (static_cast<uint32_t>(data[1]) << 8) |
         (static_cast<uint32_t>(data[2]) << 16) |
         (static_cast<uint32_t>(data[3]) << 24);
}

uint16_t read16le(const uint8_t* data) {
  return static_cast<uint16_t>(data[0]) |
         (static_cast<uint16_t>(data[1]) << 8);
}

void append16le(std::vector<uint8_t>& out, uint16_t value) {
  out.push_back(static_cast<uint8_t>(value & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
}

void append32le(std::vector<uint8_t>& out, uint32_t value) {
  out.push_back(static_cast<uint8_t>(value & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 16) & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 24) & 0xff));
}

void write32le(std::vector<uint8_t>& out, size_t offset, uint32_t value) {
  out[offset] = static_cast<uint8_t>(value & 0xff);
  out[offset + 1] = static_cast<uint8_t>((value >> 8) & 0xff);
  out[offset + 2] = static_cast<uint8_t>((value >> 16) & 0xff);
  out[offset + 3] = static_cast<uint8_t>((value >> 24) & 0xff);
}

void write16le(std::vector<uint8_t>& out, size_t offset, uint16_t value) {
  out[offset] = static_cast<uint8_t>(value & 0xff);
  out[offset + 1] = static_cast<uint8_t>((value >> 8) & 0xff);
}

void append_security_buffer(std::vector<uint8_t>& out, size_t offset,
                            size_t length, uint32_t data_offset) {
  write16le(out, offset, static_cast<uint16_t>(length));
  write16le(out, offset + 2, static_cast<uint16_t>(length));
  write32le(out, offset + 4, data_offset);
}

uint32_t rotate_left(uint32_t value, uint32_t bits) {
  return (value << bits) | (value >> (32 - bits));
}

uint32_t rotate_right(uint32_t value, uint32_t bits) {
  return (value >> bits) | (value << (32 - bits));
}

void md4_transform(uint32_t state[4], const uint8_t block[64]) {
  uint32_t x[16];
  for (int i = 0; i < 16; ++i) {
    x[i] = read32le(block + i * 4);
  }
  uint32_t a = state[0];
  uint32_t b = state[1];
  uint32_t c = state[2];
  uint32_t d = state[3];

#define MD4_F(u, v, w) (((u) & (v)) | ((~u) & (w)))
#define MD4_G(u, v, w) (((u) & (v)) | ((u) & (w)) | ((v) & (w)))
#define MD4_H(u, v, w) ((u) ^ (v) ^ (w))
#define MD4_FF(u, v, w, z, value, shift) \
  (u) = rotate_left((u) + MD4_F((v), (w), (z)) + (value), (shift))
#define MD4_GG(u, v, w, z, value, shift) \
  (u) = rotate_left((u) + MD4_G((v), (w), (z)) + (value) + 0x5a827999u, (shift))
#define MD4_HH(u, v, w, z, value, shift) \
  (u) = rotate_left((u) + MD4_H((v), (w), (z)) + (value) + 0x6ed9eba1u, (shift))

  MD4_FF(a, b, c, d, x[0], 3);
  MD4_FF(d, a, b, c, x[1], 7);
  MD4_FF(c, d, a, b, x[2], 11);
  MD4_FF(b, c, d, a, x[3], 19);
  MD4_FF(a, b, c, d, x[4], 3);
  MD4_FF(d, a, b, c, x[5], 7);
  MD4_FF(c, d, a, b, x[6], 11);
  MD4_FF(b, c, d, a, x[7], 19);
  MD4_FF(a, b, c, d, x[8], 3);
  MD4_FF(d, a, b, c, x[9], 7);
  MD4_FF(c, d, a, b, x[10], 11);
  MD4_FF(b, c, d, a, x[11], 19);
  MD4_FF(a, b, c, d, x[12], 3);
  MD4_FF(d, a, b, c, x[13], 7);
  MD4_FF(c, d, a, b, x[14], 11);
  MD4_FF(b, c, d, a, x[15], 19);

  MD4_GG(a, b, c, d, x[0], 3);
  MD4_GG(d, a, b, c, x[4], 5);
  MD4_GG(c, d, a, b, x[8], 9);
  MD4_GG(b, c, d, a, x[12], 13);
  MD4_GG(a, b, c, d, x[1], 3);
  MD4_GG(d, a, b, c, x[5], 5);
  MD4_GG(c, d, a, b, x[9], 9);
  MD4_GG(b, c, d, a, x[13], 13);
  MD4_GG(a, b, c, d, x[2], 3);
  MD4_GG(d, a, b, c, x[6], 5);
  MD4_GG(c, d, a, b, x[10], 9);
  MD4_GG(b, c, d, a, x[14], 13);
  MD4_GG(a, b, c, d, x[3], 3);
  MD4_GG(d, a, b, c, x[7], 5);
  MD4_GG(c, d, a, b, x[11], 9);
  MD4_GG(b, c, d, a, x[15], 13);

  MD4_HH(a, b, c, d, x[0], 3);
  MD4_HH(d, a, b, c, x[8], 9);
  MD4_HH(c, d, a, b, x[4], 11);
  MD4_HH(b, c, d, a, x[12], 15);
  MD4_HH(a, b, c, d, x[2], 3);
  MD4_HH(d, a, b, c, x[10], 9);
  MD4_HH(c, d, a, b, x[6], 11);
  MD4_HH(b, c, d, a, x[14], 15);
  MD4_HH(a, b, c, d, x[1], 3);
  MD4_HH(d, a, b, c, x[9], 9);
  MD4_HH(c, d, a, b, x[5], 11);
  MD4_HH(b, c, d, a, x[13], 15);
  MD4_HH(a, b, c, d, x[3], 3);
  MD4_HH(d, a, b, c, x[11], 9);
  MD4_HH(c, d, a, b, x[7], 11);
  MD4_HH(b, c, d, a, x[15], 15);

#undef MD4_FF
#undef MD4_GG
#undef MD4_HH
#undef MD4_F
#undef MD4_G
#undef MD4_H

  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
}

std::vector<uint8_t> md4(const std::vector<uint8_t>& input) {
  uint32_t state[4] = {0x67452301u, 0xefcdab89u, 0x98badcfeu, 0x10325476u};
  std::vector<uint8_t> padded = input;
  const uint64_t bit_length =
      static_cast<uint64_t>(input.size()) * 8u;
  padded.push_back(0x80);
  while ((padded.size() % 64) != 56) {
    padded.push_back(0);
  }
  for (int i = 0; i < 8; ++i) {
    padded.push_back(static_cast<uint8_t>((bit_length >> (8 * i)) & 0xff));
  }
  for (size_t offset = 0; offset < padded.size(); offset += 64) {
    md4_transform(state, padded.data() + offset);
  }
  std::vector<uint8_t> digest(16);
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      digest[i * 4 + j] =
          static_cast<uint8_t>((state[i] >> (8 * j)) & 0xff);
    }
  }
  return digest;
}

const uint32_t kMd5Shift[64] = {
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21};

const uint32_t kMd5K[64] = {
    0xd76aa478u, 0xe8c7b756u, 0x242070dbu, 0xc1bdceeeu,
    0xf57c0fafu, 0x4787c62au, 0xa8304613u, 0xfd469501u,
    0x698098d8u, 0x8b44f7afu, 0xffff5bb1u, 0x895cd7beu,
    0x6b901122u, 0xfd987193u, 0xa679438eu, 0x49b40821u,
    0xf61e2562u, 0xc040b340u, 0x265e5a51u, 0xe9b6c7aau,
    0xd62f105du, 0x02441453u, 0xd8a1e681u, 0xe7d3fbc8u,
    0x21e1cde6u, 0xc33707d6u, 0xf4d50d87u, 0x455a14edu,
    0xa9e3e905u, 0xfcefa3f8u, 0x676f02d9u, 0x8d2a4c8au,
    0xfffa3942u, 0x8771f681u, 0x6d9d6122u, 0xfde5380cu,
    0xa4beea44u, 0x4bdecfa9u, 0xf6bb4b60u, 0xbebfbc70u,
    0x289b7ec6u, 0xeaa127fau, 0xd4ef3085u, 0x04881d05u,
    0xd9d4d039u, 0xe6db99e5u, 0x1fa27cf8u, 0xc4ac5665u,
    0xf4292244u, 0x432aff97u, 0xab9423a7u, 0xfc93a039u,
    0x655b59c3u, 0x8f0ccc92u, 0xffeff47du, 0x85845dd1u,
    0x6fa87e4fu, 0xfe2ce6e0u, 0xa3014314u, 0x4e0811a1u,
    0xf7537e82u, 0xbd3af235u, 0x2ad7d2bbu, 0xeb86d391u};

void md5_transform(uint32_t state[4], const uint8_t block[64]) {
  uint32_t m[16];
  for (int i = 0; i < 16; ++i) {
    m[i] = read32le(block + i * 4);
  }
  uint32_t a = state[0];
  uint32_t b = state[1];
  uint32_t c = state[2];
  uint32_t d = state[3];
  for (int i = 0; i < 64; ++i) {
    uint32_t f = 0;
    uint32_t g = 0;
    if (i < 16) {
      f = (b & c) | ((~b) & d);
      g = static_cast<uint32_t>(i);
    } else if (i < 32) {
      f = (d & b) | ((~d) & c);
      g = static_cast<uint32_t>((5 * i + 1) % 16);
    } else if (i < 48) {
      f = b ^ c ^ d;
      g = static_cast<uint32_t>((3 * i + 5) % 16);
    } else {
      f = c ^ (b | (~d));
      g = static_cast<uint32_t>((7 * i) % 16);
    }
    const uint32_t temp = d;
    d = c;
    c = b;
    b = b + rotate_left(a + f + kMd5K[i] + m[g], kMd5Shift[i]);
    a = temp;
  }
  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
}

std::vector<uint8_t> md5(const std::vector<uint8_t>& input) {
  uint32_t state[4] = {0x67452301u, 0xefcdab89u, 0x98badcfeu, 0x10325476u};
  std::vector<uint8_t> padded = input;
  const uint64_t bit_length =
      static_cast<uint64_t>(input.size()) * 8u;
  padded.push_back(0x80);
  while ((padded.size() % 64) != 56) {
    padded.push_back(0);
  }
  for (int i = 0; i < 8; ++i) {
    padded.push_back(static_cast<uint8_t>((bit_length >> (8 * i)) & 0xff));
  }
  for (size_t offset = 0; offset < padded.size(); offset += 64) {
    md5_transform(state, padded.data() + offset);
  }
  std::vector<uint8_t> digest(16);
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      digest[i * 4 + j] =
          static_cast<uint8_t>((state[i] >> (8 * j)) & 0xff);
    }
  }
  return digest;
}

std::vector<uint8_t> hmac_md5(const std::vector<uint8_t>& key,
                              const std::vector<uint8_t>& data) {
  std::vector<uint8_t> normalized_key = key;
  if (normalized_key.size() > 64) {
    normalized_key = md5(normalized_key);
  }
  normalized_key.resize(64, 0);
  std::vector<uint8_t> inner;
  inner.reserve(64 + data.size());
  for (uint8_t value : normalized_key) {
    inner.push_back(static_cast<uint8_t>(value ^ 0x36));
  }
  inner.insert(inner.end(), data.begin(), data.end());
  const std::vector<uint8_t> inner_hash = md5(inner);
  std::vector<uint8_t> outer;
  outer.reserve(64 + inner_hash.size());
  for (uint8_t value : normalized_key) {
    outer.push_back(static_cast<uint8_t>(value ^ 0x5c));
  }
  outer.insert(outer.end(), inner_hash.begin(), inner_hash.end());
  return md5(outer);
}

std::vector<uint8_t> rc4(const std::vector<uint8_t>& key,
                         const std::vector<uint8_t>& input) {
  uint8_t s[256];
  for (int i = 0; i < 256; ++i) {
    s[i] = static_cast<uint8_t>(i);
  }
  uint32_t j = 0;
  for (int i = 0; i < 256; ++i) {
    j = (j + s[i] + key[static_cast<size_t>(i) % key.size()]) & 0xff;
    std::swap(s[i], s[j]);
  }
  std::vector<uint8_t> output(input.size());
  uint32_t i = 0;
  j = 0;
  for (size_t index = 0; index < input.size(); ++index) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    std::swap(s[i], s[j]);
    const uint8_t stream = s[(s[i] + s[j]) & 0xff];
    output[index] = static_cast<uint8_t>(input[index] ^ stream);
  }
  return output;
}

std::vector<uint8_t> random_bytes(size_t length) {
  std::vector<uint8_t> out(length, 0);
  const int fd = open("/dev/urandom", O_RDONLY);
  if (fd >= 0) {
    size_t offset = 0;
    while (offset < length) {
      const ssize_t count =
          read(fd, out.data() + offset, length - offset);
      if (count <= 0) {
        break;
      }
      offset += static_cast<size_t>(count);
    }
    close(fd);
    if (offset == length) {
      return out;
    }
  }
  struct timespec now = {};
  clock_gettime(CLOCK_REALTIME, &now);
  uint64_t seed = static_cast<uint64_t>(now.tv_sec) << 32 |
                  static_cast<uint64_t>(now.tv_nsec) ^
                  static_cast<uint64_t>(getpid());
  for (size_t index = 0; index < length; ++index) {
    seed = seed * 6364136223846793005ULL + 1442695040888963407ULL;
    out[index] = static_cast<uint8_t>((seed >> 33) & 0xff);
  }
  return out;
}

uint64_t current_filetime() {
  struct timespec now = {};
  clock_gettime(CLOCK_REALTIME, &now);
  const uint64_t seconds =
      static_cast<uint64_t>(now.tv_sec) + 11644473600ULL;
  return seconds * 10000000ULL +
         static_cast<uint64_t>(now.tv_nsec) / 100ULL;
}

std::string get_os_account_name() {
  using GetNameFunction = int (*)(char*, size_t);
  static GetNameFunction function = []() -> GetNameFunction {
    const char* libraries[] = {
        "libos_account_ndk.z.so",
        "libos_account_ndk.so",
    };
    for (const char* library : libraries) {
      void* handle = dlopen(library, RTLD_LAZY | RTLD_LOCAL);
      if (handle == nullptr) {
        continue;
      }
      auto* resolved = reinterpret_cast<GetNameFunction>(
          dlsym(handle, "OH_OsAccount_GetName"));
      if (resolved != nullptr) {
        return resolved;
      }
    }
    return nullptr;
  }();
  if (function != nullptr) {
    char buffer[256] = {};
    if (function(buffer, sizeof(buffer)) == 0 && buffer[0] != '\0') {
      return buffer;
    }
  }
  const struct passwd* entry = getpwuid(geteuid());
  if (entry != nullptr && entry->pw_name != nullptr && entry->pw_name[0] != '\0') {
    return entry->pw_name;
  }
  const std::string user = get_env("USER");
  if (!user.empty()) {
    return user;
  }
  return "unknown";
}

struct Identity {
  std::string domain;
  std::string user;
  std::string workstation;
};

Identity resolve_identity() {
  Identity identity;
  identity.user = get_env("WIN_SSO_USERNAME");
  identity.domain = get_env("WIN_SSO_DOMAIN");
  const std::string configured_user = identity.user;
  const size_t slash = configured_user.find('\\');
  if (slash != std::string::npos) {
    if (identity.domain.empty()) {
      identity.domain = configured_user.substr(0, slash);
    }
    identity.user = configured_user.substr(slash + 1);
  } else {
    const size_t at = configured_user.find('@');
    if (at != std::string::npos) {
      if (identity.domain.empty()) {
        identity.domain = configured_user.substr(at + 1);
      }
      identity.user = configured_user.substr(0, at);
    }
  }
  if (identity.user.empty()) {
    identity.user = get_os_account_name();
  }
  if (identity.domain.empty()) {
    identity.domain = get_env("USERDOMAIN");
  }
  if (identity.domain.empty()) {
    identity.domain = hostname_upper();
  }
  identity.workstation = get_env("WIN_SSO_WORKSTATION");
  if (identity.workstation.empty()) {
    identity.workstation = hostname_upper();
  } else {
    identity.workstation = ascii_upper(identity.workstation);
  }
  return identity;
}

std::vector<uint8_t> nt_hash_from_password(const std::string& password) {
  return md4(utf16le(password));
}

std::vector<uint8_t> parse_hex(const std::string& text) {
  if (text.size() % 2 != 0) {
    throw std::runtime_error(
        "WIN_SSO_NT_HASH must contain an even number of hexadecimal characters");
  }
  std::vector<uint8_t> out;
  out.reserve(text.size() / 2);
  auto nibble = [](char ch) -> int {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
    if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
    return -1;
  };
  for (size_t index = 0; index < text.size(); index += 2) {
    const int high = nibble(text[index]);
    const int low = nibble(text[index + 1]);
    if (high < 0 || low < 0) {
      throw std::runtime_error(
          "WIN_SSO_NT_HASH must contain only hexadecimal characters");
    }
    out.push_back(static_cast<uint8_t>((high << 4) | low));
  }
  return out;
}

std::vector<uint8_t> resolve_nt_hash() {
  const std::string token = get_env("WIN_SSO_NT_HASH");
  if (!token.empty()) {
    std::vector<uint8_t> hash = parse_hex(token);
    if (hash.size() != 16) {
      throw std::runtime_error("WIN_SSO_NT_HASH must decode to 16 bytes");
    }
    return hash;
  }
  const std::string password = get_env("WIN_SSO_PASSWORD");
  if (password.empty()) {
    throw std::runtime_error(
        "NTLM credentials are not configured on OpenHarmony; set "
        "WIN_SSO_USERNAME and WIN_SSO_PASSWORD or WIN_SSO_NT_HASH");
  }
  return nt_hash_from_password(password);
}

std::vector<uint8_t> make_channel_binding_hash(
    const std::vector<uint8_t>& application_data) {
  std::vector<uint8_t> bindings;
  bindings.reserve(32 + application_data.size());
  append32le(bindings, 0);
  append32le(bindings, 0);
  append32le(bindings, 0);
  append32le(bindings, 0);
  append32le(bindings, 0);
  append32le(bindings, 0);
  append32le(bindings, static_cast<uint32_t>(application_data.size()));
  append32le(bindings, 32);
  bindings.insert(bindings.end(), application_data.begin(),
                  application_data.end());
  return md5(bindings);
}

std::vector<uint8_t> build_ntlm_type1() {
  const Identity identity = resolve_identity();
  const std::vector<uint8_t> domain = utf16le(identity.domain);
  const std::vector<uint8_t> workstation = utf16le(identity.workstation);
  const size_t header_size = 32;
  std::vector<uint8_t> message(header_size, 0);
  std::memcpy(message.data(), kNtlmSignature, 8);
  write32le(message, 8, 1);
  write32le(message, 12, kNtlmClientFlags);
  size_t offset = header_size;
  append_security_buffer(message, 16, domain.size(),
                         static_cast<uint32_t>(offset));
  offset += domain.size();
  append_security_buffer(message, 24, workstation.size(),
                         static_cast<uint32_t>(offset));
  message.insert(message.end(), domain.begin(), domain.end());
  message.insert(message.end(), workstation.begin(), workstation.end());
  return message;
}

std::vector<uint8_t> build_client_target_info(
    const std::vector<uint8_t>& server_info,
    const std::vector<uint8_t>& channel_bindings) {
  std::vector<uint8_t> out;
  size_t offset = 0;
  while (offset + 4 <= server_info.size()) {
    const uint16_t id = read16le(server_info.data() + offset);
    const uint16_t length = read16le(server_info.data() + offset + 2);
    offset += 4;
    if (offset + length > server_info.size()) {
      break;
    }
    if (id == kNtlmAvEol) {
      break;
    }
    if (id != kNtlmAvChannelBindings) {
      append16le(out, id);
      append16le(out, length);
      out.insert(out.end(), server_info.begin() + offset,
                 server_info.begin() + offset + length);
    }
    offset += length;
  }
  if (!channel_bindings.empty()) {
    const std::vector<uint8_t> hash =
        make_channel_binding_hash(channel_bindings);
    append16le(out, kNtlmAvChannelBindings);
    append16le(out, static_cast<uint16_t>(hash.size()));
    out.insert(out.end(), hash.begin(), hash.end());
  }
  append16le(out, kNtlmAvEol);
  append16le(out, 0);
  return out;
}

std::vector<uint8_t> build_ntlm_type3(
    const std::vector<uint8_t>& type2,
    const std::vector<uint8_t>& channel_bindings) {
  if (type2.size() < 32 || std::memcmp(type2.data(), kNtlmSignature, 8) != 0 ||
      read32le(type2.data() + 8) != 2) {
    throw std::runtime_error(
        "Could not init security context. Result: -2146893048");
  }
  const uint32_t server_flags = read32le(type2.data() + 20);
  if ((server_flags & kNtlmExtendedSessionSecurity) == 0) {
    throw std::runtime_error(
        "Could not init security context. Result: -2146893054");
  }
  if (type2.size() < 48) {
    throw std::runtime_error(
        "Could not init security context. Result: -2146893048");
  }
  if ((server_flags & kNtlmNtlm) == 0) {
    throw std::runtime_error(
        "Could not init security context. Result: -2146893048");
  }
  const uint8_t* server_challenge = type2.data() + 24;
  const uint16_t target_info_length = read16le(type2.data() + 40);
  const uint32_t target_info_offset = read32le(type2.data() + 44);
  if (target_info_length > 0 &&
      (static_cast<size_t>(target_info_offset) + target_info_length >
       type2.size())) {
    throw std::runtime_error(
        "Could not init security context. Result: -2146893048");
  }
  std::vector<uint8_t> server_target_info;
  if (target_info_length > 0) {
    server_target_info.assign(
        type2.begin() + target_info_offset,
        type2.begin() + target_info_offset + target_info_length);
  }
  const Identity identity = resolve_identity();
  const std::vector<uint8_t> nt_hash = resolve_nt_hash();
  const std::vector<uint8_t> response_key =
      hmac_md5(nt_hash, utf16le(ascii_upper(identity.user) + identity.domain));

  std::vector<uint8_t> client_challenge = random_bytes(8);
  std::vector<uint8_t> blob;
  blob.reserve(32 + server_target_info.size());
  blob.push_back(0x01);
  blob.push_back(0x01);
  blob.push_back(0x00);
  blob.push_back(0x00);
  append32le(blob, 0);
  const uint64_t filetime = current_filetime();
  for (int index = 0; index < 8; ++index) {
    blob.push_back(
        static_cast<uint8_t>((filetime >> (8 * index)) & 0xff));
  }
  blob.insert(blob.end(), client_challenge.begin(), client_challenge.end());
  append32le(blob, 0);
  const std::vector<uint8_t> client_target_info =
      build_client_target_info(server_target_info, channel_bindings);
  blob.insert(blob.end(), client_target_info.begin(),
              client_target_info.end());

  std::vector<uint8_t> proof_input(server_challenge,
                                   server_challenge + 8);
  proof_input.insert(proof_input.end(), blob.begin(), blob.end());
  const std::vector<uint8_t> proof =
      hmac_md5(response_key, proof_input);
  std::vector<uint8_t> nt_response = proof;
  nt_response.insert(nt_response.end(), blob.begin(), blob.end());

  std::vector<uint8_t> lm_input(server_challenge, server_challenge + 8);
  lm_input.insert(lm_input.end(), client_challenge.begin(),
                  client_challenge.end());
  std::vector<uint8_t> lm_response = hmac_md5(response_key, lm_input);
  lm_response.insert(lm_response.end(), client_challenge.begin(),
                     client_challenge.end());

  uint32_t response_flags = server_flags & kNtlmResponseFlagsMask;
  response_flags &= ~kNtlmVersion;
  std::vector<uint8_t> encrypted_session_key;
  if ((response_flags & kNtlmKeyExch) != 0) {
    const std::vector<uint8_t> session_key = random_bytes(16);
    const std::vector<uint8_t> export_key =
        hmac_md5(response_key, proof);
    encrypted_session_key = rc4(export_key, session_key);
  }

  const bool unicode = (response_flags & kNtlmUnicode) != 0;
  const std::vector<uint8_t> domain =
      encode_text(identity.domain, unicode);
  const std::vector<uint8_t> user = encode_text(identity.user, unicode);
  const std::vector<uint8_t> workstation =
      encode_text(identity.workstation, unicode);

  const size_t header_size = 64;
  std::vector<uint8_t> message(header_size, 0);
  std::memcpy(message.data(), kNtlmSignature, 8);
  write32le(message, 8, 3);
  size_t payload_offset = header_size;

  auto set_field = [&](size_t field_offset,
                       const std::vector<uint8_t>& payload) {
    append_security_buffer(message, field_offset, payload.size(),
                           static_cast<uint32_t>(payload_offset));
    message.insert(message.end(), payload.begin(), payload.end());
    payload_offset += payload.size();
  };

  set_field(12, lm_response);
  set_field(20, nt_response);
  set_field(28, domain);
  set_field(36, user);
  set_field(44, workstation);
  set_field(52, encrypted_session_key);
  write32le(message, 60, response_flags);
  return message;
}

struct DerTlv {
  uint8_t tag = 0;
  size_t start = 0;
  size_t content_offset = 0;
  size_t content_length = 0;
  size_t next = 0;
};

bool read_tlv(const uint8_t* data, size_t length, size_t& position,
              DerTlv& tlv) {
  if (position >= length) {
    return false;
  }
  const size_t start = position;
  const uint8_t tag = data[position++];
  if (position >= length) {
    return false;
  }
  uint8_t first = data[position++];
  size_t content_length = 0;
  if ((first & 0x80) == 0) {
    content_length = first;
  } else {
    const int count = first & 0x7f;
    if (count == 0 || count > 4 || position + static_cast<size_t>(count) > length) {
      return false;
    }
    for (int index = 0; index < count; ++index) {
      content_length = (content_length << 8) | data[position++];
    }
  }
  if (position + content_length > length) {
    return false;
  }
  tlv.tag = tag;
  tlv.start = start;
  tlv.content_offset = position;
  tlv.content_length = content_length;
  tlv.next = position + content_length;
  position = tlv.next;
  return true;
}

void append_der_length(std::vector<uint8_t>& out, size_t length) {
  if (length < 0x80) {
    out.push_back(static_cast<uint8_t>(length));
    return;
  }
  std::vector<uint8_t> bytes;
  while (length > 0) {
    bytes.push_back(static_cast<uint8_t>(length & 0xff));
    length >>= 8;
  }
  out.push_back(static_cast<uint8_t>(0x80 | bytes.size()));
  for (auto it = bytes.rbegin(); it != bytes.rend(); ++it) {
    out.push_back(*it);
  }
}

std::vector<uint8_t> der_tlv(uint8_t tag,
                             const std::vector<uint8_t>& content) {
  std::vector<uint8_t> out;
  out.push_back(tag);
  append_der_length(out, content.size());
  out.insert(out.end(), content.begin(), content.end());
  return out;
}

std::vector<uint8_t> der_oid(const uint8_t* oid, size_t length) {
  std::vector<uint8_t> content(oid, oid + length);
  return der_tlv(0x06, content);
}

std::vector<uint8_t> der_octet_string(const std::vector<uint8_t>& value) {
  return der_tlv(0x04, value);
}

std::vector<uint8_t> encode_spnego_initial(
    const std::vector<uint8_t>& mech_token) {
  const std::vector<uint8_t> mech_oid = der_oid(kNtlmOid, sizeof(kNtlmOid));
  const std::vector<uint8_t> mech_list = der_tlv(0x30, mech_oid);
  const std::vector<uint8_t> mech_types = der_tlv(0xa0, mech_list);
  std::vector<uint8_t> sequence_fields = mech_types;
  if (!mech_token.empty()) {
    const std::vector<uint8_t> octet = der_octet_string(mech_token);
    const std::vector<uint8_t> token_field = der_tlv(0xa2, octet);
    sequence_fields.insert(sequence_fields.end(), token_field.begin(),
                           token_field.end());
  }
  const std::vector<uint8_t> neg_init =
      der_tlv(0xa0, der_tlv(0x30, sequence_fields));
  std::vector<uint8_t> outer_content =
      der_oid(kSpnegoOid, sizeof(kSpnegoOid));
  outer_content.insert(outer_content.end(), neg_init.begin(), neg_init.end());
  return der_tlv(0x60, outer_content);
}

std::vector<uint8_t> encode_spnego_response(
    const std::vector<uint8_t>& mech_token) {
  std::vector<uint8_t> fields;
  if (!mech_token.empty()) {
    const std::vector<uint8_t> octet = der_octet_string(mech_token);
    const std::vector<uint8_t> token_field = der_tlv(0xa2, octet);
    fields.insert(fields.end(), token_field.begin(), token_field.end());
  }
  const std::vector<uint8_t> neg_response =
      der_tlv(0xa1, der_tlv(0x30, fields));
  return neg_response;
}

bool parse_spnego_response(const std::vector<uint8_t>& input,
                           bool& has_state, int& state,
                           bool& has_response,
                           std::vector<uint8_t>& response_token) {
  has_state = false;
  state = -1;
  has_response = false;
  response_token.clear();
  if (input.empty()) {
    return false;
  }
  std::vector<uint8_t> current = input;
  DerTlv top;
  size_t position = 0;
  if (!read_tlv(current.data(), current.size(), position, top) ||
      position != current.size()) {
    return false;
  }
  if (top.tag == 0x60) {
    size_t inner_position = top.content_offset;
    DerTlv oid;
    if (!read_tlv(current.data(), current.size(), inner_position, oid) ||
        oid.tag != 0x06) {
      return false;
    }
    DerTlv inner;
    if (!read_tlv(current.data(), current.size(), inner_position, inner) ||
        inner_position != top.next) {
      return false;
    }
    current.assign(current.begin() + inner.start,
                   current.begin() + inner.next);
    position = 0;
    if (!read_tlv(current.data(), current.size(), position, top) ||
        position != current.size()) {
      return false;
    }
  }
  std::vector<uint8_t> fields;
  if (top.tag == 0x30) {
    fields.assign(current.begin() + top.content_offset,
                  current.begin() + top.next);
  } else if (top.tag == 0xa0 || top.tag == 0xa1) {
    std::vector<uint8_t> content(current.begin() + top.content_offset,
                                 current.begin() + top.next);
    if (!content.empty()) {
      DerTlv first;
      size_t first_position = 0;
      if (read_tlv(content.data(), content.size(), first_position, first) &&
          first.tag == 0x30 && first_position == content.size()) {
        fields.assign(content.begin() + first.content_offset,
                      content.begin() + first.next);
      } else {
        fields = content;
      }
    }
  } else {
    return false;
  }
  size_t offset = 0;
  while (offset < fields.size()) {
    DerTlv child;
    if (!read_tlv(fields.data(), fields.size(), offset, child)) {
      return false;
    }
    if (child.tag == 0xa0) {
      std::vector<uint8_t> inner(fields.begin() + child.content_offset,
                                 fields.begin() + child.next);
      size_t inner_offset = 0;
      DerTlv enumerated;
      if (read_tlv(inner.data(), inner.size(), inner_offset, enumerated) &&
          enumerated.tag == 0x0a && enumerated.content_length >= 1) {
        state = inner[enumerated.content_offset];
        has_state = true;
      } else if (!inner.empty()) {
        state = inner[0];
        has_state = true;
      }
    } else if (child.tag == 0xa2) {
      std::vector<uint8_t> inner(fields.begin() + child.content_offset,
                                 fields.begin() + child.next);
      size_t inner_offset = 0;
      DerTlv octet;
      if (read_tlv(inner.data(), inner.size(), inner_offset, octet) &&
          octet.tag == 0x04) {
        response_token.assign(inner.begin() + octet.content_offset,
                              inner.begin() + octet.next);
      } else {
        response_token = inner;
      }
      has_response = !response_token.empty();
    }
  }
  return true;
}

uint32_t map_sspi_to_gss_flags(uint32_t flags) {
  uint32_t result = 0;
  if ((flags & 0x0001) != 0) result |= GSS_C_DELEG_FLAG;
  if ((flags & 0x0002) != 0) result |= GSS_C_MUTUAL_FLAG;
  if ((flags & 0x0004) != 0) result |= GSS_C_REPLAY_FLAG;
  if ((flags & 0x0008) != 0) result |= GSS_C_SEQUENCE_FLAG;
  if ((flags & 0x0010) != 0) result |= GSS_C_CONF_FLAG;
  if ((flags & 0x0020) != 0) result |= GSS_C_INTEG_FLAG;
  if ((flags & 0x0040) != 0) result |= GSS_C_ANON_FLAG;
  if ((flags & 0x0080) != 0) result |= GSS_C_PROT_READY_FLAG;
  if ((flags & 0x0100) != 0) result |= GSS_C_TRANS_FLAG;
  return result;
}

class AuthContext {
 public:
  enum class Mode {
    kNtlm,
    kNegotiateNtlm,
    kNegotiateGss,
  };

  AuthContext(std::string security_package, std::string target_host,
              std::vector<uint8_t> application_data, uint32_t flags,
              bool flags_provided)
      : security_package_(std::move(security_package)),
        target_host_(std::move(target_host)),
        application_data_(std::move(application_data)),
        flags_(flags),
        flags_provided_(flags_provided) {
    if (security_package_ == "NTLM") {
      mode_ = Mode::kNtlm;
    } else if (security_package_ == "Negotiate") {
      mode_ = Mode::kNegotiateNtlm;
      uint32_t effective_flags = flags_;
      if (!flags_provided_) {
        effective_flags = 0x0002 | 0x0008;
      }
      gss_flags_ = map_sspi_to_gss_flags(effective_flags);
    } else {
      throw std::runtime_error(
          "Unsupported security package: " + security_package_);
    }
  }

  ~AuthContext() {
    if (gss_ctx_ != GSS_C_NO_CONTEXT) {
      OM_uint32 minor = 0;
      gss_delete_sec_context(&minor, &gss_ctx_, GSS_C_NO_BUFFER);
    }
    if (gss_target_ != GSS_C_NO_NAME) {
      OM_uint32 minor = 0;
      gss_release_name(&minor, &gss_target_);
    }
    if (gss_cred_ != GSS_C_NO_CREDENTIAL) {
      OM_uint32 minor = 0;
      gss_release_cred(&minor, &gss_cred_);
    }
  }

  std::vector<uint8_t> CreateAuthRequest() {
    if (request_created_) {
      return initial_token_;
    }
    if (mode_ == Mode::kNtlm) {
      initial_token_ = build_ntlm_type1();
      request_created_ = true;
      return initial_token_;
    }
    if (mode_ == Mode::kNegotiateNtlm) {
      std::vector<uint8_t> gss_token;
      if (TryStartGss(&gss_token)) {
        mode_ = Mode::kNegotiateGss;
        initial_token_ = std::move(gss_token);
      } else {
        initial_token_ = encode_spnego_initial(build_ntlm_type1());
      }
      request_created_ = true;
      return initial_token_;
    }
    throw std::runtime_error("Auth context is already initialized");
  }

  std::vector<uint8_t> CreateAuthResponse(
      const std::vector<uint8_t>& input_token) {
    if (!request_created_) {
      throw std::runtime_error("Auth context has no authentication request");
    }
    if (mode_ == Mode::kNtlm) {
      return build_ntlm_type3(input_token, application_data_);
    }
    if (mode_ == Mode::kNegotiateGss) {
      return ContinueGss(input_token);
    }
    if (input_token.size() >= 8 &&
        std::memcmp(input_token.data(), kNtlmSignature, 8) == 0) {
      return build_ntlm_type3(input_token, application_data_);
    }
    bool has_state = false;
    int state = -1;
    bool has_response = false;
    std::vector<uint8_t> response_token;
    if (!parse_spnego_response(input_token, has_state, state,
                               has_response, response_token)) {
      throw std::runtime_error(
          "Could not init security context. Result: -2146893048");
    }
    if (!has_response) {
      if (has_state && state == 2) {
        throw std::runtime_error("Negotiate authentication was rejected");
      }
      if (!has_state || state == 0) {
        return std::vector<uint8_t>();
      }
      throw std::runtime_error(
          "Could not init security context. Result: -2146893048");
    }
    const std::vector<uint8_t> ntlm_response =
        build_ntlm_type3(response_token, application_data_);
    return encode_spnego_response(ntlm_response);
  }

 private:
  bool TryStartGss(std::vector<uint8_t>* token) {
    if (target_host_.empty()) {
      return false;
    }
    const std::string service = "HTTP@" + target_host_;
    gss_buffer_desc name_buffer = {
        service.size(), const_cast<char*>(service.data())};
    OM_uint32 minor = 0;
    if (gss_import_name(&minor, &name_buffer, GSS_C_NT_HOSTBASED_SERVICE,
                        &gss_target_) != GSS_S_COMPLETE) {
      gss_target_ = GSS_C_NO_NAME;
      return false;
    }
    gss_buffer_desc output = GSS_C_EMPTY_BUFFER;
    const OM_uint32 major = gss_init_sec_context(
        &minor, GSS_C_NO_CREDENTIAL, &gss_ctx_, gss_target_,
        &kSpnegoOidDesc, gss_flags_, 0, nullptr, nullptr, nullptr, &output,
        nullptr, nullptr);
    if (major != GSS_S_COMPLETE && major != GSS_S_CONTINUE_NEEDED) {
      if (output.value != nullptr) {
        gss_release_buffer(&minor, &output);
      }
      if (gss_ctx_ != GSS_C_NO_CONTEXT) {
        gss_delete_sec_context(&minor, &gss_ctx_, GSS_C_NO_BUFFER);
        gss_ctx_ = GSS_C_NO_CONTEXT;
      }
      gss_release_name(&minor, &gss_target_);
      gss_target_ = GSS_C_NO_NAME;
      return false;
    }
    if (output.value != nullptr && output.length > 0) {
      token->assign(static_cast<uint8_t*>(output.value),
                    static_cast<uint8_t*>(output.value) + output.length);
    }
    if (output.value != nullptr) {
      gss_release_buffer(&minor, &output);
    }
    return true;
  }

  std::vector<uint8_t> ContinueGss(
      const std::vector<uint8_t>& input_token) {
    gss_buffer_desc input = GSS_C_EMPTY_BUFFER;
    if (!input_token.empty()) {
      input.length = input_token.size();
      input.value = const_cast<uint8_t*>(input_token.data());
    }
    gss_buffer_desc output = GSS_C_EMPTY_BUFFER;
    OM_uint32 minor = 0;
    const OM_uint32 major = gss_init_sec_context(
        &minor, GSS_C_NO_CREDENTIAL, &gss_ctx_, gss_target_,
        &kSpnegoOidDesc, gss_flags_, 0, nullptr, &input, nullptr, &output,
        nullptr, nullptr);
    if (major != GSS_S_COMPLETE && major != GSS_S_CONTINUE_NEEDED) {
      if (output.value != nullptr) {
        gss_release_buffer(&minor, &output);
      }
      throw std::runtime_error(
          "Could not init security context. Result: -2146893048");
    }
    std::vector<uint8_t> result;
    if (output.value != nullptr && output.length > 0) {
      result.assign(static_cast<uint8_t*>(output.value),
                    static_cast<uint8_t*>(output.value) + output.length);
    }
    if (output.value != nullptr) {
      gss_release_buffer(&minor, &output);
    }
    return result;
  }

  std::string security_package_;
  std::string target_host_;
  std::vector<uint8_t> application_data_;
  uint32_t flags_ = 0;
  bool flags_provided_ = false;
  uint32_t gss_flags_ = 0;
  Mode mode_ = Mode::kNtlm;
  bool request_created_ = false;
  std::vector<uint8_t> initial_token_;
  gss_cred_id_t gss_cred_ = GSS_C_NO_CREDENTIAL;
  gss_ctx_id_t gss_ctx_ = GSS_C_NO_CONTEXT;
  gss_name_t gss_target_ = GSS_C_NO_NAME;
};

std::mutex g_context_mutex;
std::map<uint32_t, std::shared_ptr<AuthContext>> g_contexts;
uint32_t g_next_context_id = 0;

void throw_js_error(napi_env env, const std::string& message) {
  napi_throw_error(env, nullptr, message.c_str());
}

bool get_string_argument(napi_env env, napi_value value,
                         std::string& output) {
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_string) {
    return false;
  }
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

bool get_buffer_argument(napi_env env, napi_value value,
                         std::vector<uint8_t>& output) {
  bool is_buffer = false;
  if (napi_is_buffer(env, value, &is_buffer) != napi_ok || !is_buffer) {
    return false;
  }
  void* data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok) {
    return false;
  }
  const uint8_t* bytes = static_cast<const uint8_t*>(data);
  output.assign(bytes, bytes + length);
  return true;
}

bool get_uint32_argument(napi_env env, napi_value value, uint32_t& output) {
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_number) {
    return false;
  }
  if (napi_get_value_uint32(env, value, &output) != napi_ok) {
    return false;
  }
  return true;
}

napi_value make_buffer(napi_env env, const std::vector<uint8_t>& bytes) {
  napi_value result = nullptr;
  void* data = nullptr;
  if (napi_create_buffer(env, bytes.size(), &data, &result) != napi_ok) {
    return nullptr;
  }
  if (!bytes.empty()) {
    std::memcpy(data, bytes.data(), bytes.size());
  }
  return result;
}

std::shared_ptr<AuthContext> find_context(uint32_t id) {
  std::lock_guard<std::mutex> lock(g_context_mutex);
  const auto iterator = g_contexts.find(id);
  if (iterator == g_contexts.end()) {
    throw std::runtime_error("AuthContext not found");
  }
  return iterator->second;
}

napi_value GetLogonUserName(napi_env env, napi_callback_info) {
  try {
    const Identity identity = resolve_identity();
    const std::string name = identity.domain + "\\" + identity.user;
    napi_value result = nullptr;
    if (napi_create_string_utf8(env, name.c_str(), name.size(), &result) !=
        napi_ok) {
      return nullptr;
    }
    return result;
  } catch (const std::exception& error) {
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value CreateAuthContext(napi_env env, napi_callback_info info) {
  try {
    size_t argument_count = 4;
    napi_value arguments[4] = {};
    if (napi_get_cb_info(env, info, &argument_count, arguments, nullptr,
                         nullptr) != napi_ok ||
        argument_count < 4) {
      throw std::runtime_error("Wrong number of arguments");
    }
    std::string security_package;
    std::string target_host;
    std::vector<uint8_t> application_data;
    if (!get_string_argument(env, arguments[0], security_package) ||
        !get_string_argument(env, arguments[1], target_host) ||
        !get_buffer_argument(env, arguments[2], application_data)) {
      throw std::runtime_error("Wrong argument types");
    }
    napi_valuetype flags_type = napi_undefined;
    if (napi_typeof(env, arguments[3], &flags_type) != napi_ok ||
        (flags_type != napi_undefined && flags_type != napi_number)) {
      throw std::runtime_error("Wrong argument types");
    }
    uint32_t flags = 0;
    const bool flags_provided = flags_type == napi_number;
    if (flags_provided &&
        !get_uint32_argument(env, arguments[3], flags)) {
      throw std::runtime_error("Wrong argument types");
    }
    auto context = std::make_shared<AuthContext>(
        std::move(security_package), std::move(target_host),
        std::move(application_data), flags, flags_provided);
    uint32_t id = 0;
    {
      std::lock_guard<std::mutex> lock(g_context_mutex);
      id = ++g_next_context_id;
      g_contexts[id] = std::move(context);
    }
    napi_value result = nullptr;
    if (napi_create_uint32(env, id, &result) != napi_ok) {
      return nullptr;
    }
    return result;
  } catch (const std::exception& error) {
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value FreeAuthContext(napi_env env, napi_callback_info info) {
  try {
    size_t argument_count = 1;
    napi_value argument = nullptr;
    if (napi_get_cb_info(env, info, &argument_count, &argument, nullptr,
                         nullptr) != napi_ok ||
        argument_count < 1) {
      throw std::runtime_error("Wrong number of arguments");
    }
    uint32_t id = 0;
    if (!get_uint32_argument(env, argument, id)) {
      throw std::runtime_error("Wrong argument types");
    }
    size_t erased = 0;
    {
      std::lock_guard<std::mutex> lock(g_context_mutex);
      erased = g_contexts.erase(id);
    }
    napi_value result = nullptr;
    if (napi_create_uint32(env, static_cast<uint32_t>(erased), &result) !=
        napi_ok) {
      return nullptr;
    }
    return result;
  } catch (const std::exception& error) {
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value CreateAuthRequest(napi_env env, napi_callback_info info) {
  try {
    size_t argument_count = 1;
    napi_value argument = nullptr;
    if (napi_get_cb_info(env, info, &argument_count, &argument, nullptr,
                         nullptr) != napi_ok ||
        argument_count < 1) {
      throw std::runtime_error("Wrong number of arguments");
    }
    uint32_t id = 0;
    if (!get_uint32_argument(env, argument, id)) {
      throw std::runtime_error("Wrong argument types");
    }
    const auto context = find_context(id);
    return make_buffer(env, context->CreateAuthRequest());
  } catch (const std::exception& error) {
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value CreateAuthResponse(napi_env env, napi_callback_info info) {
  try {
    size_t argument_count = 2;
    napi_value arguments[2] = {};
    if (napi_get_cb_info(env, info, &argument_count, arguments, nullptr,
                         nullptr) != napi_ok ||
        argument_count < 2) {
      throw std::runtime_error("Wrong number of arguments");
    }
    uint32_t id = 0;
    std::vector<uint8_t> token;
    if (!get_uint32_argument(env, arguments[0], id) ||
        !get_buffer_argument(env, arguments[1], token)) {
      throw std::runtime_error("Wrong argument types");
    }
    const auto context = find_context(id);
    return make_buffer(env, context->CreateAuthResponse(token));
  } catch (const std::exception& error) {
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value Initialize(napi_env env, napi_value exports) {
  struct Export {
    const char* name;
    napi_callback callback;
  };
  const Export entries[] = {
      {"getLogonUserName", GetLogonUserName},
      {"createAuthContext", CreateAuthContext},
      {"freeAuthContext", FreeAuthContext},
      {"createAuthRequest", CreateAuthRequest},
      {"createAuthResponse", CreateAuthResponse},
  };
  for (const Export& entry : entries) {
    napi_value function = nullptr;
    if (napi_create_function(env, entry.name, NAPI_AUTO_LENGTH,
                             entry.callback, nullptr, &function) != napi_ok) {
      return nullptr;
    }
    if (napi_set_named_property(env, exports, entry.name, function) !=
        napi_ok) {
      return nullptr;
    }
  }
  return exports;
}

}  // namespace

NAPI_MODULE_INIT() {
  return Initialize(env, exports);
}
