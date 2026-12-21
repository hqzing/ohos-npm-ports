#include <node_api.h>

#include <openssl/asn1.h>
#include <openssl/bio.h>
#include <openssl/crypto.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/objects.h>
#include <openssl/pem.h>
#include <openssl/pkcs12.h>
#include <openssl/x509.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <fstream>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <utility>
#include <vector>

namespace {

constexpr uint32_t kStoreCurrentUser = 0x00010000;
constexpr uint32_t kStoreLocalMachine = 0x00020000;
constexpr uint32_t kStoreCurrentService = 0x00040000;
constexpr uint32_t kStoreServices = 0x00050000;
constexpr uint32_t kStoreUsers = 0x00060000;
constexpr uint32_t kStoreCurrentUserGroupPolicy = 0x00070000;
constexpr uint32_t kStoreLocalMachineGroupPolicy = 0x00080000;
constexpr uint32_t kStoreLocalMachineEnterprise = 0x00090000;

struct BioDeleter {
  void operator()(BIO* value) const { BIO_free(value); }
};
struct X509Deleter {
  void operator()(X509* value) const { X509_free(value); }
};
struct EvpKeyDeleter {
  void operator()(EVP_PKEY* value) const { EVP_PKEY_free(value); }
};
struct Pkcs12Deleter {
  void operator()(PKCS12* value) const { PKCS12_free(value); }
};

using BioPtr = std::unique_ptr<BIO, BioDeleter>;
using X509Ptr = std::unique_ptr<X509, X509Deleter>;
using EvpKeyPtr = std::unique_ptr<EVP_PKEY, EvpKeyDeleter>;
using Pkcs12Ptr = std::unique_ptr<PKCS12, Pkcs12Deleter>;

std::string openssl_error(const std::string& context) {
  unsigned long code = ERR_get_error();
  if (code == 0) return context;
  char buffer[256];
  ERR_error_string_n(code, buffer, sizeof(buffer));
  return context + ": " + buffer;
}

bool is_current_user_store(uint32_t store_type) {
  return store_type == kStoreCurrentUser || store_type == kStoreCurrentUserGroupPolicy;
}

std::vector<std::string> split_paths(const std::string& value) {
  std::vector<std::string> paths;
  size_t start = 0;
  while (start <= value.size()) {
    size_t separator = value.find(':', start);
    if (separator == std::string::npos) separator = value.size();
    if (separator > start) paths.push_back(value.substr(start, separator - start));
    if (separator == value.size()) break;
    start = separator + 1;
  }
  return paths;
}

std::string home_directory() {
  const char* home = std::getenv("HOME");
  return home == nullptr ? std::string() : std::string(home);
}

std::vector<std::string> system_certificate_paths() {
  return {
      "/system/etc/ssl/certs/cacert.pem",
      "/system/etc/security/certificates",
      "/system/etc/security/cacerts",
      "/etc/ssl/certs/cacert.pem",
      "/etc/security/certificates",
      "/etc/security/cacerts",
  };
}

std::vector<std::string> user_certificate_paths() {
  std::vector<std::string> paths;
  std::string home = home_directory();
  if (!home.empty()) {
    paths.push_back(home + "/.local/share/ohos/certificates");
    paths.push_back(home + "/.config/ohos/certificates");
  }
  return paths;
}

std::vector<std::string> system_keychain_paths() {
  return {
      "/system/etc/security/ohos/keychain",
      "/etc/security/ohos/keychain",
  };
}

std::vector<std::string> user_keychain_paths() {
  std::vector<std::string> paths;
  std::string home = home_directory();
  if (!home.empty()) {
    paths.push_back(home + "/.local/share/ohos/keychain");
    paths.push_back(home + "/.config/ohos/keychain");
  }
  return paths;
}

std::vector<std::string> configured_paths(const char* name,
                                          uint32_t store_type,
                                          const std::vector<std::string>& system_defaults,
                                          const std::vector<std::string>& user_defaults) {
  const char* value = std::getenv(name);
  if (value != nullptr) return split_paths(value);
  return is_current_user_store(store_type) ? user_defaults : system_defaults;
}

std::vector<std::string> expand_paths(const std::vector<std::string>& inputs) {
  std::vector<std::string> files;
  for (const std::string& input : inputs) {
    struct stat info;
    if (stat(input.c_str(), &info) != 0) continue;
    if (S_ISREG(info.st_mode)) {
      files.push_back(input);
      continue;
    }
    if (!S_ISDIR(info.st_mode)) continue;
    DIR* directory = opendir(input.c_str());
    if (directory == nullptr) continue;
    std::vector<std::string> names;
    for (dirent* entry = readdir(directory); entry != nullptr; entry = readdir(directory)) {
      if (std::strcmp(entry->d_name, ".") == 0 || std::strcmp(entry->d_name, "..") == 0) continue;
      names.emplace_back(entry->d_name);
    }
    closedir(directory);
    std::sort(names.begin(), names.end());
    for (const std::string& name : names) {
      std::string child = input;
      if (!child.empty() && child.back() != '/') child.push_back('/');
      child += name;
      struct stat child_info;
      if (stat(child.c_str(), &child_info) == 0 && S_ISREG(child_info.st_mode)) {
        files.push_back(std::move(child));
      }
    }
  }
  return files;
}

bool read_file(const std::string& path, std::string& contents) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream) return false;
  stream.seekg(0, std::ios::end);
  std::streamoff size = stream.tellg();
  if (size < 0) return false;
  stream.seekg(0, std::ios::beg);
  contents.resize(static_cast<size_t>(size));
  if (size > 0) stream.read(&contents[0], size);
  return stream.good() || stream.eof();
}

std::vector<X509Ptr> parse_certificates(const std::string& contents) {
  std::vector<X509Ptr> certificates;
  if (contents.empty()) return certificates;
  BioPtr bio(BIO_new_mem_buf(contents.data(), static_cast<int>(contents.size())));
  if (!bio) return certificates;
  for (;;) {
    ERR_clear_error();
    X509* certificate = PEM_read_bio_X509(bio.get(), nullptr, nullptr, nullptr);
    if (certificate == nullptr) break;
    certificates.emplace_back(certificate);
  }
  ERR_clear_error();
  if (!certificates.empty()) return certificates;

  const unsigned char* cursor = reinterpret_cast<const unsigned char*>(contents.data());
  const unsigned char* end = cursor + contents.size();
  while (cursor < end) {
    ERR_clear_error();
    X509* certificate = d2i_X509(nullptr, &cursor, static_cast<long>(end - cursor));
    if (certificate == nullptr) break;
    certificates.emplace_back(certificate);
  }
  ERR_clear_error();
  return certificates;
}

int pem_password_callback(char* buffer, int size, int, void* userdata) {
  if (userdata == nullptr || size <= 0) return -1;
  const std::string* passphrase = static_cast<const std::string*>(userdata);
  if (static_cast<int>(passphrase->size()) >= size) return -1;
  std::memcpy(buffer, passphrase->data(), passphrase->size());
  buffer[passphrase->size()] = '\0';
  return static_cast<int>(passphrase->size());
}

std::vector<EvpKeyPtr> parse_private_keys(const std::string& contents,
                                          const std::string& passphrase) {
  std::vector<EvpKeyPtr> keys;
  if (contents.empty()) return keys;
  BioPtr bio(BIO_new_mem_buf(contents.data(), static_cast<int>(contents.size())));
  if (!bio) return keys;
  std::string password = passphrase;
  for (;;) {
    ERR_clear_error();
    EVP_PKEY* key = PEM_read_bio_PrivateKey(bio.get(), nullptr, pem_password_callback, &password);
    if (key == nullptr) break;
    keys.emplace_back(key);
  }
  ERR_clear_error();
  return keys;
}

std::string certificate_fingerprint(X509* certificate) {
  unsigned char digest[EVP_MAX_MD_SIZE];
  unsigned int length = 0;
  if (X509_digest(certificate, EVP_sha256(), digest, &length) != 1) {
    throw std::runtime_error(openssl_error("Failed to fingerprint certificate"));
  }
  static const char hex[] = "0123456789abcdef";
  std::string result;
  result.reserve(length * 2);
  for (unsigned int index = 0; index < length; ++index) {
    result.push_back(hex[digest[index] >> 4]);
    result.push_back(hex[digest[index] & 0x0f]);
  }
  return result;
}

std::vector<uint8_t> certificate_to_der(X509* certificate) {
  int length = i2d_X509(certificate, nullptr);
  if (length <= 0) {
    throw std::runtime_error(openssl_error("Failed to encode certificate"));
  }
  std::vector<uint8_t> encoded(static_cast<size_t>(length));
  unsigned char* cursor = encoded.data();
  if (i2d_X509(certificate, &cursor) != length) {
    throw std::runtime_error(openssl_error("Failed to encode certificate"));
  }
  return encoded;
}

std::string bio_to_string(BIO* bio) {
  char* data = nullptr;
  long length = BIO_get_mem_data(bio, &data);
  if (length <= 0 || data == nullptr) return std::string();
  return std::string(data, static_cast<size_t>(length));
}

bool subject_matches(X509* certificate, const std::string& expected) {
  X509_NAME* name = X509_get_subject_name(certificate);
  if (name == nullptr) return false;

  char* oneline = X509_NAME_oneline(name, nullptr, 0);
  if (oneline != nullptr) {
    bool matches = expected == oneline;
    OPENSSL_free(oneline);
    if (matches) return true;
  }

  BioPtr bio(BIO_new(BIO_s_mem()));
  if (bio) {
    if (X509_NAME_print_ex(bio.get(), name, 0, XN_FLAG_RFC2253) >= 0 &&
        expected == bio_to_string(bio.get())) {
      return true;
    }
  }

  int index = -1;
  while ((index = X509_NAME_get_index_by_NID(name, NID_commonName, index)) >= 0) {
    X509_NAME_ENTRY* entry = X509_NAME_get_entry(name, index);
    if (entry == nullptr) continue;
    ASN1_STRING* value = X509_NAME_ENTRY_get_data(entry);
    if (value == nullptr) continue;
    unsigned char* utf8 = nullptr;
    int length = ASN1_STRING_to_UTF8(&utf8, value);
    if (length < 0 || utf8 == nullptr) {
      ERR_clear_error();
      continue;
    }
    std::string common_name(reinterpret_cast<char*>(utf8), static_cast<size_t>(length));
    OPENSSL_free(utf8);
    if (expected == common_name) return true;
  }
  ERR_clear_error();
  return false;
}

bool thumbprint_matches(X509* certificate, const std::vector<uint8_t>& thumbprint) {
  const EVP_MD* digest = nullptr;
  if (thumbprint.size() == 20) {
    digest = EVP_sha1();
  } else if (thumbprint.size() == 32) {
    digest = EVP_sha256();
  } else {
    return false;
  }
  unsigned char hash[EVP_MAX_MD_SIZE];
  unsigned int hash_length = 0;
  if (X509_digest(certificate, digest, hash, &hash_length) != 1) {
    ERR_clear_error();
    return false;
  }
  return hash_length == thumbprint.size() &&
         std::memcmp(hash, thumbprint.data(), hash_length) == 0;
}

struct MatchSpec {
  bool has_subject = false;
  std::string subject;
  std::vector<uint8_t> thumbprint;

  bool matches(X509* certificate) const {
    return has_subject ? subject_matches(certificate, subject)
                       : thumbprint_matches(certificate, thumbprint);
  }
};

struct Identity {
  X509Ptr certificate;
  EvpKeyPtr key;
};

std::vector<X509Ptr> load_system_certificates(uint32_t store_type) {
  std::vector<std::string> files =
      expand_paths(configured_paths("OHOS_CERTIFICATE_STORE_PATH",
                                    store_type,
                                    system_certificate_paths(),
                                    user_certificate_paths()));
  std::set<std::string> seen;
  std::vector<X509Ptr> certificates;
  for (const std::string& file : files) {
    std::string contents;
    if (!read_file(file, contents)) continue;
    for (X509Ptr& certificate : parse_certificates(contents)) {
      std::string fingerprint = certificate_fingerprint(certificate.get());
      if (!seen.insert(fingerprint).second) continue;
      certificates.push_back(std::move(certificate));
    }
  }
  return certificates;
}

void append_pem_identities(const std::string& contents,
                           const std::string& passphrase,
                           std::vector<Identity>& identities,
                           std::set<std::string>& seen) {
  std::vector<X509Ptr> certificates = parse_certificates(contents);
  std::vector<EvpKeyPtr> keys = parse_private_keys(contents, passphrase);
  for (X509Ptr& certificate : certificates) {
    if (!certificate) continue;
    for (EvpKeyPtr& key : keys) {
      if (!key) continue;
      ERR_clear_error();
      if (X509_check_private_key(certificate.get(), key.get()) != 1) {
        ERR_clear_error();
        continue;
      }
      std::string fingerprint = certificate_fingerprint(certificate.get());
      if (!seen.insert(fingerprint).second) break;
      Identity identity;
      identity.certificate = std::move(certificate);
      identity.key = std::move(key);
      identities.push_back(std::move(identity));
      break;
    }
  }
}

bool append_pkcs12_identity(const std::string& contents,
                            const std::string& passphrase,
                            std::vector<Identity>& identities,
                            std::set<std::string>& seen) {
  if (contents.empty()) return false;
  BioPtr bio(BIO_new_mem_buf(contents.data(), static_cast<int>(contents.size())));
  if (!bio) return false;
  ERR_clear_error();
  Pkcs12Ptr pkcs12(d2i_PKCS12_bio(bio.get(), nullptr));
  if (!pkcs12) {
    ERR_clear_error();
    return false;
  }
  EVP_PKEY* raw_key = nullptr;
  X509* raw_certificate = nullptr;
  STACK_OF(X509)* chain = nullptr;
  if (PKCS12_parse(pkcs12.get(), passphrase.c_str(), &raw_key, &raw_certificate, &chain) != 1) {
    ERR_clear_error();
    if (chain != nullptr) sk_X509_pop_free(chain, X509_free);
    return false;
  }
  if (chain != nullptr) sk_X509_pop_free(chain, X509_free);
  if (raw_key == nullptr || raw_certificate == nullptr) {
    if (raw_key != nullptr) EVP_PKEY_free(raw_key);
    if (raw_certificate != nullptr) X509_free(raw_certificate);
    return false;
  }
  X509Ptr certificate(raw_certificate);
  EvpKeyPtr key(raw_key);
  std::string fingerprint = certificate_fingerprint(certificate.get());
  if (!seen.insert(fingerprint).second) return true;
  Identity identity;
  identity.certificate = std::move(certificate);
  identity.key = std::move(key);
  identities.push_back(std::move(identity));
  return true;
}

std::vector<Identity> load_identities(uint32_t store_type) {
  std::vector<std::string> files =
      expand_paths(configured_paths("OHOS_KEYCHAIN_PATH",
                                    store_type,
                                    system_keychain_paths(),
                                    user_keychain_paths()));
  const char* configured_passphrase = std::getenv("OHOS_KEYCHAIN_PASSPHRASE");
  std::string passphrase = configured_passphrase == nullptr ? "" : configured_passphrase;
  std::set<std::string> seen;
  std::vector<Identity> identities;
  for (const std::string& file : files) {
    std::string contents;
    if (!read_file(file, contents)) continue;
    size_t previous_count = identities.size();
    append_pem_identities(contents, passphrase, identities, seen);
    if (identities.size() == previous_count) {
      append_pkcs12_identity(contents, passphrase, identities, seen);
    }
  }
  return identities;
}

std::vector<uint8_t> export_pkcs12(EVP_PKEY* key,
                                   X509* certificate,
                                   const std::string& passphrase) {
  ERR_clear_error();
  Pkcs12Ptr pkcs12(PKCS12_create(passphrase.c_str(),
                                 "OpenHarmony exported certificate",
                                 key,
                                 certificate,
                                 nullptr,
                                 0,
                                 0,
                                 0,
                                 0,
                                 0));
  if (!pkcs12) throw std::runtime_error(openssl_error("Failed to export certificate"));
  BioPtr bio(BIO_new(BIO_s_mem()));
  if (!bio || i2d_PKCS12_bio(bio.get(), pkcs12.get()) != 1) {
    throw std::runtime_error(openssl_error("Failed to encode certificate"));
  }
  char* data = nullptr;
  long length = BIO_get_mem_data(bio.get(), &data);
  if (length <= 0 || data == nullptr) {
    throw std::runtime_error("Failed to read encoded certificate");
  }
  return std::vector<uint8_t>(reinterpret_cast<uint8_t*>(data),
                              reinterpret_cast<uint8_t*>(data) + length);
}

X509Ptr find_system_certificate(const MatchSpec& spec, uint32_t store_type) {
  std::vector<X509Ptr> certificates = load_system_certificates(store_type);
  for (X509Ptr& certificate : certificates) {
    if (spec.matches(certificate.get())) return std::move(certificate);
  }
  return nullptr;
}

std::vector<uint8_t> export_certificate_and_key(const MatchSpec& spec,
                                                const std::string& passphrase,
                                                bool require_private_key,
                                                uint32_t store_type) {
  std::vector<Identity> identities = load_identities(store_type);
  for (Identity& identity : identities) {
    if (!spec.matches(identity.certificate.get())) continue;
    return export_pkcs12(identity.key.get(), identity.certificate.get(), passphrase);
  }
  if (!require_private_key) {
    X509Ptr certificate = find_system_certificate(spec, store_type);
    if (certificate) return export_pkcs12(nullptr, certificate.get(), passphrase);
  }
  throw std::runtime_error("Could not find a matching certificate");
}

std::vector<std::vector<uint8_t>> export_all_certificates(uint32_t store_type) {
  std::vector<X509Ptr> certificates = load_system_certificates(store_type);
  std::vector<std::vector<uint8_t>> results;
  results.reserve(certificates.size());
  for (X509Ptr& certificate : certificates) {
    results.push_back(certificate_to_der(certificate.get()));
  }
  return results;
}

std::string get_string(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) {
    throw std::runtime_error("Expected a string");
  }
  std::string result(length + 1, '\0');
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, value, &result[0], result.size(), &copied) != napi_ok) {
    throw std::runtime_error("Expected a string");
  }
  result.resize(copied);
  return result;
}

uint32_t get_uint32(napi_env env, napi_value value) {
  napi_value numeric;
  double converted = 0;
  if (napi_coerce_to_number(env, value, &numeric) != napi_ok ||
      napi_get_value_double(env, numeric, &converted) != napi_ok ||
      !std::isfinite(converted) || converted < 0 || converted > 4294967295.0) {
    throw std::runtime_error("`storeType` needs to be a valid number");
  }
  return static_cast<uint32_t>(converted);
}

bool get_bool(napi_env env, napi_value value) {
  napi_value boolean_value;
  bool result = true;
  if (napi_coerce_to_bool(env, value, &boolean_value) != napi_ok ||
      napi_get_value_bool(env, boolean_value, &result) != napi_ok) {
    return true;
  }
  return result;
}

std::vector<uint8_t> get_uint8_array(napi_env env, napi_value value) {
  bool is_typedarray = false;
  napi_is_typedarray(env, value, &is_typedarray);
  if (is_typedarray) {
    napi_typedarray_type type;
    size_t length = 0;
    void* data = nullptr;
    napi_value arraybuffer;
    size_t byte_offset = 0;
    if (napi_get_typedarray_info(env, value, &type, &length, &data, &arraybuffer, &byte_offset) !=
            napi_ok ||
        type != napi_uint8_array) {
      throw std::runtime_error("`thumbprint` needs to be a Uint8Array");
    }
    if (length == 0) return std::vector<uint8_t>();
    const uint8_t* bytes = static_cast<const uint8_t*>(data);
    return std::vector<uint8_t>(bytes, bytes + length);
  }
  bool is_buffer = false;
  napi_is_buffer(env, value, &is_buffer);
  if (is_buffer) {
    void* data = nullptr;
    size_t length = 0;
    if (napi_get_buffer_info(env, value, &data, &length) != napi_ok) {
      throw std::runtime_error("`thumbprint` needs to be a Uint8Array");
    }
    if (length == 0) return std::vector<uint8_t>();
    const uint8_t* bytes = static_cast<const uint8_t*>(data);
    return std::vector<uint8_t>(bytes, bytes + length);
  }
  throw std::runtime_error("`thumbprint` needs to be a Uint8Array");
}

MatchSpec get_match_spec(napi_env env, napi_value options) {
  napi_valuetype type;
  if (napi_typeof(env, options, &type) != napi_ok || type != napi_object) {
    throw std::runtime_error("Expected lookup options object");
  }
  napi_value thumbprint_key;
  napi_create_string_utf8(env, "thumbprint", NAPI_AUTO_LENGTH, &thumbprint_key);
  bool has_thumbprint = false;
  if (napi_has_own_property(env, options, thumbprint_key, &has_thumbprint) != napi_ok) {
    throw std::runtime_error("Unable to inspect lookup options");
  }
  MatchSpec spec;
  if (has_thumbprint) {
    napi_value thumbprint;
    if (napi_get_named_property(env, options, "thumbprint", &thumbprint) != napi_ok) {
      throw std::runtime_error("`thumbprint` needs to be a Uint8Array");
    }
    spec.thumbprint = get_uint8_array(env, thumbprint);
    return spec;
  }
  napi_value subject_key;
  napi_create_string_utf8(env, "subject", NAPI_AUTO_LENGTH, &subject_key);
  bool has_subject = false;
  if (napi_has_own_property(env, options, subject_key, &has_subject) != napi_ok) {
    throw std::runtime_error("Unable to inspect lookup options");
  }
  if (has_subject) {
    napi_value subject;
    napi_valuetype subject_type;
    if (napi_get_named_property(env, options, "subject", &subject) != napi_ok ||
        napi_typeof(env, subject, &subject_type) != napi_ok ||
        subject_type != napi_string) {
      throw std::runtime_error("`subject` needs to be a string");
    }
    spec.has_subject = true;
    spec.subject = get_string(env, subject);
    return spec;
  }
  throw std::runtime_error("Need to specify either `thumbprint` or `subject`");
}

void throw_js_error(napi_env env, const std::string& message) {
  bool pending = false;
  napi_is_exception_pending(env, &pending);
  if (!pending) napi_throw_error(env, nullptr, message.c_str());
}

napi_value make_buffer(napi_env env, const std::vector<uint8_t>& bytes) {
  napi_value buffer;
  void* target = nullptr;
  if (bytes.empty()) {
    if (napi_create_buffer(env, 0, &target, &buffer) != napi_ok) {
      throw std::runtime_error("Failed to allocate result buffer");
    }
    return buffer;
  }
  if (napi_create_buffer_copy(env, bytes.size(), bytes.data(), &target, &buffer) != napi_ok) {
    throw std::runtime_error("Failed to allocate result buffer");
  }
  return buffer;
}

napi_value make_buffer_array(napi_env env,
                             const std::vector<std::vector<uint8_t>>& values) {
  napi_value array;
  if (napi_create_array_with_length(env, values.size(), &array) != napi_ok) {
    throw std::runtime_error("Failed to allocate result array");
  }
  for (size_t index = 0; index < values.size(); ++index) {
    napi_value buffer = make_buffer(env, values[index]);
    if (napi_set_element(env, array, static_cast<uint32_t>(index), buffer) != napi_ok) {
      throw std::runtime_error("Failed to populate result array");
    }
  }
  return array;
}

enum class Operation {
  kExportCertificateAndKey,
  kExportAllCertificates,
};

struct AsyncData {
  napi_env env = nullptr;
  napi_ref callback = nullptr;
  napi_async_work work = nullptr;
  Operation operation = Operation::kExportAllCertificates;
  MatchSpec spec;
  std::string passphrase;
  bool require_private_key = true;
  uint32_t store_type = kStoreLocalMachine;
  std::vector<uint8_t> pfx;
  std::vector<std::vector<uint8_t>> certificates;
  std::string error;
  bool succeeded = false;
};

void execute_async(napi_env, void* raw_data) {
  AsyncData* data = static_cast<AsyncData*>(raw_data);
  try {
    if (data->operation == Operation::kExportCertificateAndKey) {
      data->pfx = export_certificate_and_key(data->spec,
                                             data->passphrase,
                                             data->require_private_key,
                                             data->store_type);
    } else {
      data->certificates = export_all_certificates(data->store_type);
    }
    data->succeeded = true;
  } catch (const std::exception& error) {
    data->error = error.what();
  } catch (...) {
    data->error = "Unknown error";
  }
}

void complete_async(napi_env env, napi_status status, void* raw_data) {
  AsyncData* data = static_cast<AsyncData*>(raw_data);
  napi_value callback = nullptr;
  if (data->callback != nullptr) {
    napi_get_reference_value(env, data->callback, &callback);
  }
  if (callback != nullptr) {
    napi_value global;
    napi_get_global(env, &global);
    napi_value arguments[2];
    if (status == napi_ok && data->succeeded) {
      napi_get_null(env, &arguments[0]);
      try {
        if (data->operation == Operation::kExportCertificateAndKey) {
          arguments[1] = make_buffer(env, data->pfx);
        } else {
          arguments[1] = make_buffer_array(env, data->certificates);
        }
      } catch (const std::exception& error) {
        data->succeeded = false;
        data->error = error.what();
      }
    }
    if (!(status == napi_ok && data->succeeded)) {
      std::string message = data->error;
      if (message.empty()) message = "Async certificate operation failed";
      napi_value text;
      napi_create_string_utf8(env, message.data(), message.size(), &text);
      napi_create_error(env, nullptr, text, &arguments[0]);
      napi_get_undefined(env, &arguments[1]);
    }
    napi_value ignored;
    napi_call_function(env, global, callback, 2, arguments, &ignored);
  }
  if (data->callback != nullptr) napi_delete_reference(env, data->callback);
  if (data->work != nullptr) napi_delete_async_work(env, data->work);
  delete data;
}

bool get_callback(napi_env env, napi_value value, napi_ref* reference) {
  napi_valuetype type;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_function) return false;
  return napi_create_reference(env, value, 1, reference) == napi_ok;
}

napi_value export_certificate_and_key_sync(napi_env env, napi_callback_info info) {
  try {
    size_t argc = 5;
    napi_value args[5];
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 5) {
      throw std::runtime_error(
          "Expected password, store, store type, lookup options, and requirePrivKey");
    }
    std::string passphrase = get_string(env, args[0]);
    (void)get_string(env, args[1]);
    uint32_t store_type = get_uint32(env, args[2]);
    MatchSpec spec = get_match_spec(env, args[3]);
    bool require_private_key = get_bool(env, args[4]);
    return make_buffer(env,
                       export_certificate_and_key(spec,
                                                  passphrase,
                                                  require_private_key,
                                                  store_type));
  } catch (const std::exception& error) {
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value export_all_certificates_sync(napi_env env, napi_callback_info info) {
  try {
    size_t argc = 2;
    napi_value args[2];
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 2) {
      throw std::runtime_error("Expected store and store type");
    }
    (void)get_string(env, args[0]);
    uint32_t store_type = get_uint32(env, args[1]);
    return make_buffer_array(env, export_all_certificates(store_type));
  } catch (const std::exception& error) {
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value export_certificate_and_key_async(napi_env env, napi_callback_info info) {
  AsyncData* data = nullptr;
  try {
    size_t argc = 6;
    napi_value args[6];
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 6) {
      throw std::runtime_error(
          "Expected password, store, store type, lookup options, requirePrivKey, and callback");
    }
    data = new AsyncData();
    data->env = env;
    data->operation = Operation::kExportCertificateAndKey;
    data->passphrase = get_string(env, args[0]);
    (void)get_string(env, args[1]);
    data->store_type = get_uint32(env, args[2]);
    data->spec = get_match_spec(env, args[3]);
    data->require_private_key = get_bool(env, args[4]);
    if (!get_callback(env, args[5], &data->callback)) {
      throw std::runtime_error("Expected callback function");
    }
    napi_value resource_name;
    napi_create_string_utf8(env,
                            "win_export_cert:ExportCertificateAndKey",
                            NAPI_AUTO_LENGTH,
                            &resource_name);
    if (napi_create_async_work(env,
                               nullptr,
                               resource_name,
                               execute_async,
                               complete_async,
                               data,
                               &data->work) != napi_ok) {
      throw std::runtime_error("Failed to create async work");
    }
    if (napi_queue_async_work(env, data->work) != napi_ok) {
      napi_delete_async_work(env, data->work);
      data->work = nullptr;
      throw std::runtime_error("Failed to queue async work");
    }
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
  } catch (const std::exception& error) {
    if (data != nullptr) {
      if (data->callback != nullptr) napi_delete_reference(env, data->callback);
      delete data;
    }
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value export_all_certificates_async(napi_env env, napi_callback_info info) {
  AsyncData* data = nullptr;
  try {
    size_t argc = 3;
    napi_value args[3];
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 3) {
      throw std::runtime_error("Expected store, store type, and callback");
    }
    data = new AsyncData();
    data->env = env;
    data->operation = Operation::kExportAllCertificates;
    (void)get_string(env, args[0]);
    data->store_type = get_uint32(env, args[1]);
    if (!get_callback(env, args[2], &data->callback)) {
      throw std::runtime_error("Expected callback function");
    }
    napi_value resource_name;
    napi_create_string_utf8(env,
                            "win_export_cert:ExportAllCertificates",
                            NAPI_AUTO_LENGTH,
                            &resource_name);
    if (napi_create_async_work(env,
                               nullptr,
                               resource_name,
                               execute_async,
                               complete_async,
                               data,
                               &data->work) != napi_ok) {
      throw std::runtime_error("Failed to create async work");
    }
    if (napi_queue_async_work(env, data->work) != napi_ok) {
      napi_delete_async_work(env, data->work);
      data->work = nullptr;
      throw std::runtime_error("Failed to queue async work");
    }
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
  } catch (const std::exception& error) {
    if (data != nullptr) {
      if (data->callback != nullptr) napi_delete_reference(env, data->callback);
      delete data;
    }
    throw_js_error(env, error.what());
    return nullptr;
  }
}

napi_value init(napi_env env, napi_value exports) {
  napi_value export_certificate_and_key_fn;
  napi_value export_all_certificates_fn;
  napi_value export_certificate_and_key_async_fn;
  napi_value export_all_certificates_async_fn;
  napi_create_function(env,
                       "exportCertificateAndKey",
                       NAPI_AUTO_LENGTH,
                       export_certificate_and_key_sync,
                       nullptr,
                       &export_certificate_and_key_fn);
  napi_create_function(env,
                       "exportAllCertificates",
                       NAPI_AUTO_LENGTH,
                       export_all_certificates_sync,
                       nullptr,
                       &export_all_certificates_fn);
  napi_create_function(env,
                       "exportCertificateAndKeyAsync",
                       NAPI_AUTO_LENGTH,
                       export_certificate_and_key_async,
                       nullptr,
                       &export_certificate_and_key_async_fn);
  napi_create_function(env,
                       "exportAllCertificatesAsync",
                       NAPI_AUTO_LENGTH,
                       export_all_certificates_async,
                       nullptr,
                       &export_all_certificates_async_fn);
  napi_set_named_property(env, exports, "exportCertificateAndKey", export_certificate_and_key_fn);
  napi_set_named_property(env, exports, "exportAllCertificates", export_all_certificates_fn);
  napi_set_named_property(env,
                          exports,
                          "exportCertificateAndKeyAsync",
                          export_certificate_and_key_async_fn);
  napi_set_named_property(env,
                          exports,
                          "exportAllCertificatesAsync",
                          export_all_certificates_async_fn);

  napi_value store_types;
  napi_create_object(env, &store_types);
  auto set_store_type = [&](const char* name, uint32_t value) {
    napi_value number;
    napi_create_uint32(env, value, &number);
    napi_set_named_property(env, store_types, name, number);
  };
  set_store_type("CERT_SYSTEM_STORE_CURRENT_SERVICE", kStoreCurrentService);
  set_store_type("CERT_SYSTEM_STORE_CURRENT_USER", kStoreCurrentUser);
  set_store_type("CERT_SYSTEM_STORE_CURRENT_USER_GROUP_POLICY",
                 kStoreCurrentUserGroupPolicy);
  set_store_type("CERT_SYSTEM_STORE_LOCAL_MACHINE", kStoreLocalMachine);
  set_store_type("CERT_SYSTEM_STORE_LOCAL_MACHINE_ENTERPRISE",
                 kStoreLocalMachineEnterprise);
  set_store_type("CERT_SYSTEM_STORE_LOCAL_MACHINE_GROUP_POLICY",
                 kStoreLocalMachineGroupPolicy);
  set_store_type("CERT_SYSTEM_STORE_SERVICES", kStoreServices);
  set_store_type("CERT_SYSTEM_STORE_USERS", kStoreUsers);
  napi_set_named_property(env, exports, "storeTypes", store_types);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
