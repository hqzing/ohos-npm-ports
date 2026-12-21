/*
 * Minimal PKCS#11 2.40 module used by the installed-package functional test.
 * It implements enough of the Cryptoki interface to exercise real dlopen()
 * loading, token/session management, object attributes, random generation,
 * SHA-256 digest operations, and asynchronous worker callbacks through
 * pkcs11js on OpenHarmony.
 */
#include <pkcs11/pkcs11.h>

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#define FIXTURE_EXPORT __declspec(dllexport)
#else
#define FIXTURE_EXPORT __attribute__((visibility("default")))
#endif

#define FIXTURE_SLOT_ID 1UL
#define FIXTURE_MAX_OBJECTS 8
#define FIXTURE_MAX_LABEL 64
#define FIXTURE_MAX_VALUE 256

typedef struct {
  int present;
  CK_OBJECT_HANDLE handle;
  CK_ULONG class_value;
  unsigned char label[FIXTURE_MAX_LABEL];
  CK_ULONG label_len;
  unsigned char value[FIXTURE_MAX_VALUE];
  CK_ULONG value_len;
} fixture_object;

typedef struct {
  uint32_t state[8];
  uint64_t bitlen;
  unsigned char data[64];
  size_t datalen;
} sha256_ctx;

static int g_initialized = 0;
static int g_session_open = 0;
static int g_logged_in = 0;
static CK_FLAGS g_session_flags = 0;
static CK_SESSION_HANDLE g_session_handle = 0;
static CK_ULONG g_session_serial = 0;
static CK_OBJECT_HANDLE g_next_handle = 0x2001UL;
static fixture_object g_objects[FIXTURE_MAX_OBJECTS];
static CK_OBJECT_HANDLE g_find_results[FIXTURE_MAX_OBJECTS];
static CK_ULONG g_find_count = 0;
static CK_ULONG g_find_index = 0;
static CK_ULONG g_random_counter = 0;
static sha256_ctx g_digest;
static int g_digest_active = 0;

static void copy_padded(CK_UTF8CHAR *dst, size_t size, const char *src) {
  size_t len = strlen(src);
  memset(dst, ' ', size);
  if (len > size) len = size;
  memcpy(dst, src, len);
}

static fixture_object *find_object(CK_OBJECT_HANDLE handle) {
  for (size_t i = 0; i < FIXTURE_MAX_OBJECTS; i += 1) {
    if (g_objects[i].present && g_objects[i].handle == handle) {
      return &g_objects[i];
    }
  }
  return NULL;
}

static int valid_session(CK_SESSION_HANDLE handle) {
  return g_initialized && g_session_open && handle == g_session_handle;
}

static CK_RV lookup_attribute(const fixture_object *object, CK_ATTRIBUTE_TYPE type,
                              const unsigned char **data, CK_ULONG *length) {
  switch (type) {
    case CKA_CLASS:
      *data = (const unsigned char *)&object->class_value;
      *length = sizeof(object->class_value);
      return CKR_OK;
    case CKA_LABEL:
      *data = object->label;
      *length = object->label_len;
      return CKR_OK;
    case CKA_VALUE:
      *data = object->value;
      *length = object->value_len;
      return CKR_OK;
    default:
      return CKR_ATTRIBUTE_TYPE_INVALID;
  }
}

static int template_matches(const fixture_object *object, const CK_ATTRIBUTE_PTR template,
                            CK_ULONG count) {
  for (CK_ULONG i = 0; i < count; i += 1) {
    const CK_ATTRIBUTE *attr = &template[i];
    if (attr->type == CKA_CLASS) {
      if (attr->ulValueLen != sizeof(CK_ULONG) ||
          memcmp(attr->pValue, &object->class_value, sizeof(CK_ULONG)) != 0) {
        return 0;
      }
    } else if (attr->type == CKA_LABEL) {
      if (attr->ulValueLen != object->label_len ||
          (attr->ulValueLen > 0 && memcmp(attr->pValue, object->label, attr->ulValueLen) != 0)) {
        return 0;
      }
    } else if (attr->type == CKA_VALUE) {
      if (attr->ulValueLen != object->value_len ||
          (attr->ulValueLen > 0 && memcmp(attr->pValue, object->value, attr->ulValueLen) != 0)) {
        return 0;
      }
    }
  }
  return 1;
}

static const uint32_t sha256_k[64] = {
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
};

static uint32_t rotr32(uint32_t value, uint32_t bits) {
  return (value >> bits) | (value << (32 - bits));
}

static void sha256_transform(sha256_ctx *ctx, const unsigned char data[64]) {
  uint32_t w[64];
  for (int i = 0; i < 16; i += 1) {
    w[i] = ((uint32_t)data[i * 4] << 24) |
           ((uint32_t)data[i * 4 + 1] << 16) |
           ((uint32_t)data[i * 4 + 2] << 8) |
           (uint32_t)data[i * 4 + 3];
  }
  for (int i = 16; i < 64; i += 1) {
    uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }
  uint32_t a = ctx->state[0];
  uint32_t b = ctx->state[1];
  uint32_t c = ctx->state[2];
  uint32_t d = ctx->state[3];
  uint32_t e = ctx->state[4];
  uint32_t f = ctx->state[5];
  uint32_t g = ctx->state[6];
  uint32_t h = ctx->state[7];
  for (int i = 0; i < 64; i += 1) {
    uint32_t s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    uint32_t ch = (e & f) ^ ((~e) & g);
    uint32_t temp1 = h + s1 + ch + sha256_k[i] + w[i];
    uint32_t s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t temp2 = s0 + maj;
    h = g;
    g = f;
    f = e;
    e = d + temp1;
    d = c;
    c = b;
    b = a;
    a = temp1 + temp2;
  }
  ctx->state[0] += a;
  ctx->state[1] += b;
  ctx->state[2] += c;
  ctx->state[3] += d;
  ctx->state[4] += e;
  ctx->state[5] += f;
  ctx->state[6] += g;
  ctx->state[7] += h;
}

static void sha256_init(sha256_ctx *ctx) {
  ctx->datalen = 0;
  ctx->bitlen = 0;
  ctx->state[0] = 0x6a09e667;
  ctx->state[1] = 0xbb67ae85;
  ctx->state[2] = 0x3c6ef372;
  ctx->state[3] = 0xa54ff53a;
  ctx->state[4] = 0x510e527f;
  ctx->state[5] = 0x9b05688c;
  ctx->state[6] = 0x1f83d9ab;
  ctx->state[7] = 0x5be0cd19;
}

static void sha256_update(sha256_ctx *ctx, const unsigned char *data, size_t len) {
  for (size_t i = 0; i < len; i += 1) {
    ctx->data[ctx->datalen] = data[i];
    ctx->datalen += 1;
    if (ctx->datalen == 64) {
      sha256_transform(ctx, ctx->data);
      ctx->bitlen += 512;
      ctx->datalen = 0;
    }
  }
}

static void sha256_final(sha256_ctx *ctx, unsigned char hash[32]) {
  size_t i = ctx->datalen;
  if (ctx->datalen < 56) {
    ctx->data[i++] = 0x80;
    while (i < 56) ctx->data[i++] = 0;
  } else {
    ctx->data[i++] = 0x80;
    while (i < 64) ctx->data[i++] = 0;
    sha256_transform(ctx, ctx->data);
    memset(ctx->data, 0, 56);
  }
  uint64_t bitlen = ctx->bitlen + (uint64_t)ctx->datalen * 8;
  for (int j = 0; j < 8; j += 1) {
    ctx->data[63 - j] = (unsigned char)(bitlen >> (j * 8));
  }
  sha256_transform(ctx, ctx->data);
  for (int j = 0; j < 8; j += 1) {
    hash[j * 4] = (unsigned char)(ctx->state[j] >> 24);
    hash[j * 4 + 1] = (unsigned char)(ctx->state[j] >> 16);
    hash[j * 4 + 2] = (unsigned char)(ctx->state[j] >> 8);
    hash[j * 4 + 3] = (unsigned char)(ctx->state[j]);
  }
  memset(ctx, 0, sizeof(*ctx));
}

static CK_RV fixture_initialize(CK_VOID_PTR pInitArgs) {
  (void)pInitArgs;
  if (g_initialized) return CKR_CRYPTOKI_ALREADY_INITIALIZED;
  g_initialized = 1;
  g_session_open = 0;
  g_logged_in = 0;
  g_session_handle = 0;
  g_session_serial = 0;
  g_find_count = 0;
  g_find_index = 0;
  g_digest_active = 0;
  memset(g_objects, 0, sizeof(g_objects));
  g_next_handle = 0x2001UL;
  return CKR_OK;
}

static CK_RV fixture_finalize(CK_VOID_PTR pReserved) {
  (void)pReserved;
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  g_initialized = 0;
  g_session_open = 0;
  g_logged_in = 0;
  g_session_handle = 0;
  return CKR_OK;
}

static CK_RV fixture_get_info(CK_INFO_PTR pInfo) {
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (pInfo == NULL) return CKR_ARGUMENTS_BAD;
  memset(pInfo, 0, sizeof(*pInfo));
  pInfo->cryptokiVersion.major = 2;
  pInfo->cryptokiVersion.minor = 40;
  copy_padded(pInfo->manufacturerID, sizeof(pInfo->manufacturerID), "OHOS Fixture");
  pInfo->flags = 0;
  copy_padded(pInfo->libraryDescription, sizeof(pInfo->libraryDescription),
              "pkcs11js OpenHarmony Test Module");
  pInfo->libraryVersion.major = 1;
  pInfo->libraryVersion.minor = 0;
  return CKR_OK;
}

static CK_RV fixture_get_slot_list(CK_BBOOL tokenPresent, CK_SLOT_ID_PTR pSlotList,
                                   CK_ULONG_PTR pulCount) {
  (void)tokenPresent;
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (pulCount == NULL) return CKR_ARGUMENTS_BAD;
  if (pSlotList == NULL) {
    *pulCount = 1;
    return CKR_OK;
  }
  if (*pulCount < 1) {
    *pulCount = 1;
    return CKR_BUFFER_TOO_SMALL;
  }
  pSlotList[0] = FIXTURE_SLOT_ID;
  *pulCount = 1;
  return CKR_OK;
}

static CK_RV fixture_get_slot_info(CK_SLOT_ID slotID, CK_SLOT_INFO_PTR pInfo) {
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (slotID != FIXTURE_SLOT_ID) return CKR_SLOT_ID_INVALID;
  if (pInfo == NULL) return CKR_ARGUMENTS_BAD;
  memset(pInfo, 0, sizeof(*pInfo));
  copy_padded(pInfo->slotDescription, sizeof(pInfo->slotDescription),
              "OpenHarmony PKCS11 Fixture Slot");
  copy_padded(pInfo->manufacturerID, sizeof(pInfo->manufacturerID), "OHOS Fixture");
  pInfo->flags = CKF_TOKEN_PRESENT;
  pInfo->hardwareVersion.major = 1;
  pInfo->hardwareVersion.minor = 0;
  pInfo->firmwareVersion.major = 1;
  pInfo->firmwareVersion.minor = 0;
  return CKR_OK;
}

static CK_RV fixture_get_token_info(CK_SLOT_ID slotID, CK_TOKEN_INFO_PTR pInfo) {
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (slotID != FIXTURE_SLOT_ID) return CKR_SLOT_ID_INVALID;
  if (pInfo == NULL) return CKR_ARGUMENTS_BAD;
  memset(pInfo, 0, sizeof(*pInfo));
  copy_padded(pInfo->label, sizeof(pInfo->label), "OpenHarmony Fixture Token");
  copy_padded(pInfo->manufacturerID, sizeof(pInfo->manufacturerID), "OHOS Fixture");
  copy_padded(pInfo->model, sizeof(pInfo->model), "Fixture 1.0");
  copy_padded(pInfo->serialNumber, sizeof(pInfo->serialNumber), "0000000000000001");
  pInfo->flags = CKF_RNG | CKF_LOGIN_REQUIRED | CKF_USER_PIN_INITIALIZED | CKF_TOKEN_INITIALIZED;
  pInfo->ulMaxSessionCount = 16;
  pInfo->ulSessionCount = g_session_open ? 1 : 0;
  pInfo->ulMaxRwSessionCount = 8;
  pInfo->ulRwSessionCount = g_session_open && (g_session_flags & CKF_RW_SESSION) ? 1 : 0;
  pInfo->ulMaxPinLen = 64;
  pInfo->ulMinPinLen = 4;
  pInfo->ulTotalPublicMemory = 4096;
  pInfo->ulFreePublicMemory = 2048;
  pInfo->ulTotalPrivateMemory = 4096;
  pInfo->ulFreePrivateMemory = 2048;
  pInfo->hardwareVersion.major = 1;
  pInfo->hardwareVersion.minor = 0;
  pInfo->firmwareVersion.major = 1;
  pInfo->firmwareVersion.minor = 0;
  memcpy(pInfo->utcTime, "2026010112000000", 16);
  return CKR_OK;
}

static CK_RV fixture_get_mechanism_list(CK_SLOT_ID slotID, CK_MECHANISM_TYPE_PTR pMechanismList,
                                        CK_ULONG_PTR pulCount) {
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (slotID != FIXTURE_SLOT_ID) return CKR_SLOT_ID_INVALID;
  if (pulCount == NULL) return CKR_ARGUMENTS_BAD;
  const CK_MECHANISM_TYPE mechanisms[2] = { CKM_SHA256, CKM_AES_KEY_GEN };
  if (pMechanismList == NULL) {
    *pulCount = 2;
    return CKR_OK;
  }
  if (*pulCount < 2) {
    *pulCount = 2;
    return CKR_BUFFER_TOO_SMALL;
  }
  pMechanismList[0] = mechanisms[0];
  pMechanismList[1] = mechanisms[1];
  *pulCount = 2;
  return CKR_OK;
}

static CK_RV fixture_get_mechanism_info(CK_SLOT_ID slotID, CK_MECHANISM_TYPE type,
                                        CK_MECHANISM_INFO_PTR pInfo) {
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (slotID != FIXTURE_SLOT_ID) return CKR_SLOT_ID_INVALID;
  if (pInfo == NULL) return CKR_ARGUMENTS_BAD;
  memset(pInfo, 0, sizeof(*pInfo));
  if (type == CKM_SHA256) {
    pInfo->ulMinKeySize = 0;
    pInfo->ulMaxKeySize = 0;
    pInfo->flags = CKF_DIGEST;
    return CKR_OK;
  }
  if (type == CKM_AES_KEY_GEN) {
    pInfo->ulMinKeySize = 16;
    pInfo->ulMaxKeySize = 32;
    pInfo->flags = CKF_GENERATE;
    return CKR_OK;
  }
  return CKR_MECHANISM_INVALID;
}

static CK_RV fixture_open_session(CK_SLOT_ID slotID, CK_FLAGS flags, CK_VOID_PTR pApplication,
                                  CK_NOTIFY notify, CK_SESSION_HANDLE_PTR phSession) {
  (void)pApplication;
  (void)notify;
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (slotID != FIXTURE_SLOT_ID) return CKR_SLOT_ID_INVALID;
  if (phSession == NULL) return CKR_ARGUMENTS_BAD;
  if (g_session_open) return CKR_SESSION_COUNT;
  g_session_serial += 1;
  g_session_handle = 0x1234UL + g_session_serial;
  g_session_open = 1;
  g_session_flags = flags;
  g_logged_in = 0;
  *phSession = g_session_handle;
  return CKR_OK;
}

static CK_RV fixture_close_session(CK_SESSION_HANDLE hSession) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  g_session_open = 0;
  g_logged_in = 0;
  return CKR_OK;
}

static CK_RV fixture_close_all_sessions(CK_SLOT_ID slotID) {
  if (!g_initialized) return CKR_CRYPTOKI_NOT_INITIALIZED;
  if (slotID != FIXTURE_SLOT_ID) return CKR_SLOT_ID_INVALID;
  g_session_open = 0;
  g_logged_in = 0;
  return CKR_OK;
}

static CK_RV fixture_get_session_info(CK_SESSION_HANDLE hSession, CK_SESSION_INFO_PTR pInfo) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pInfo == NULL) return CKR_ARGUMENTS_BAD;
  memset(pInfo, 0, sizeof(*pInfo));
  pInfo->slotID = FIXTURE_SLOT_ID;
  if (g_logged_in) {
    pInfo->state = (g_session_flags & CKF_RW_SESSION) ?
      CKS_RW_USER_FUNCTIONS : CKS_RO_USER_FUNCTIONS;
  } else {
    pInfo->state = (g_session_flags & CKF_RW_SESSION) ?
      CKS_RW_PUBLIC_SESSION : CKS_RO_PUBLIC_SESSION;
  }
  pInfo->flags = g_session_flags;
  pInfo->ulDeviceError = 0;
  return CKR_OK;
}

static CK_RV fixture_login(CK_SESSION_HANDLE hSession, CK_USER_TYPE userType,
                           CK_UTF8CHAR_PTR pPin, CK_ULONG ulPinLen) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (userType != CKU_USER) return CKR_USER_TYPE_INVALID;
  if (pPin == NULL) return CKR_ARGUMENTS_BAD;
  if (ulPinLen != 4 || memcmp(pPin, "1234", 4) != 0) return CKR_PIN_INCORRECT;
  g_logged_in = 1;
  return CKR_OK;
}

static CK_RV fixture_logout(CK_SESSION_HANDLE hSession) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (!g_logged_in) return CKR_USER_NOT_LOGGED_IN;
  g_logged_in = 0;
  return CKR_OK;
}

static CK_RV fixture_seed_random(CK_SESSION_HANDLE hSession, CK_BYTE_PTR pSeed,
                                 CK_ULONG ulSeedLen) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pSeed == NULL && ulSeedLen > 0) return CKR_ARGUMENTS_BAD;
  for (CK_ULONG i = 0; i < ulSeedLen; i += 1) {
    g_random_counter = g_random_counter * 33 + pSeed[i];
  }
  return CKR_OK;
}

static CK_RV fixture_generate_random(CK_SESSION_HANDLE hSession, CK_BYTE_PTR pRandomData,
                                     CK_ULONG ulRandomLen) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pRandomData == NULL && ulRandomLen > 0) return CKR_ARGUMENTS_BAD;
  for (CK_ULONG i = 0; i < ulRandomLen; i += 1) {
    g_random_counter += 1;
    uint32_t value = (uint32_t)(g_random_counter * 2654435761UL);
    pRandomData[i] = (CK_BYTE)((value >> 24) ^ (value >> 8) ^ 0x5a);
  }
  return CKR_OK;
}

static CK_RV fixture_create_object(CK_SESSION_HANDLE hSession, CK_ATTRIBUTE_PTR pTemplate,
                                   CK_ULONG ulCount, CK_OBJECT_HANDLE_PTR phObject) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pTemplate == NULL && ulCount > 0) return CKR_ARGUMENTS_BAD;
  if (phObject == NULL) return CKR_ARGUMENTS_BAD;
  fixture_object *slot = NULL;
  for (size_t i = 0; i < FIXTURE_MAX_OBJECTS; i += 1) {
    if (!g_objects[i].present) {
      slot = &g_objects[i];
      break;
    }
  }
  if (slot == NULL) return CKR_DEVICE_MEMORY;
  memset(slot, 0, sizeof(*slot));
  slot->class_value = CKO_DATA;
  for (CK_ULONG i = 0; i < ulCount; i += 1) {
    CK_ATTRIBUTE *attr = &pTemplate[i];
    if (attr->type == CKA_CLASS) {
      if (attr->ulValueLen < sizeof(CK_ULONG)) return CKR_ATTRIBUTE_VALUE_INVALID;
      memcpy(&slot->class_value, attr->pValue, sizeof(CK_ULONG));
    } else if (attr->type == CKA_LABEL) {
      if (attr->ulValueLen > FIXTURE_MAX_LABEL) return CKR_ATTRIBUTE_VALUE_INVALID;
      slot->label_len = attr->ulValueLen;
      if (attr->ulValueLen > 0) memcpy(slot->label, attr->pValue, attr->ulValueLen);
    } else if (attr->type == CKA_VALUE) {
      if (attr->ulValueLen > FIXTURE_MAX_VALUE) return CKR_ATTRIBUTE_VALUE_INVALID;
      slot->value_len = attr->ulValueLen;
      if (attr->ulValueLen > 0) memcpy(slot->value, attr->pValue, attr->ulValueLen);
    }
  }
  slot->present = 1;
  slot->handle = g_next_handle;
  g_next_handle += 1;
  *phObject = slot->handle;
  return CKR_OK;
}

static CK_RV fixture_destroy_object(CK_SESSION_HANDLE hSession, CK_OBJECT_HANDLE hObject) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  fixture_object *object = find_object(hObject);
  if (object == NULL) return CKR_OBJECT_HANDLE_INVALID;
  memset(object, 0, sizeof(*object));
  return CKR_OK;
}

static CK_RV fixture_get_object_size(CK_SESSION_HANDLE hSession, CK_OBJECT_HANDLE hObject,
                                     CK_ULONG_PTR pulSize) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  fixture_object *object = find_object(hObject);
  if (object == NULL) return CKR_OBJECT_HANDLE_INVALID;
  if (pulSize == NULL) return CKR_ARGUMENTS_BAD;
  *pulSize = object->value_len;
  return CKR_OK;
}

static CK_RV fixture_get_attribute_value(CK_SESSION_HANDLE hSession, CK_OBJECT_HANDLE hObject,
                                         CK_ATTRIBUTE_PTR pTemplate, CK_ULONG ulCount) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  fixture_object *object = find_object(hObject);
  if (object == NULL) return CKR_OBJECT_HANDLE_INVALID;
  if (pTemplate == NULL && ulCount > 0) return CKR_ARGUMENTS_BAD;
  for (CK_ULONG i = 0; i < ulCount; i += 1) {
    CK_ATTRIBUTE *attr = &pTemplate[i];
    const unsigned char *data = NULL;
    CK_ULONG length = 0;
    CK_RV rv = lookup_attribute(object, attr->type, &data, &length);
    if (rv != CKR_OK) {
      attr->ulValueLen = CK_UNAVAILABLE_INFORMATION;
      return rv;
    }
    if (attr->pValue == NULL) {
      attr->ulValueLen = length;
      continue;
    }
    if (attr->ulValueLen < length) {
      attr->ulValueLen = length;
      return CKR_BUFFER_TOO_SMALL;
    }
    if (length > 0) memcpy(attr->pValue, data, length);
    attr->ulValueLen = length;
  }
  return CKR_OK;
}

static CK_RV fixture_find_objects_init(CK_SESSION_HANDLE hSession, CK_ATTRIBUTE_PTR pTemplate,
                                       CK_ULONG ulCount) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pTemplate == NULL && ulCount > 0) return CKR_ARGUMENTS_BAD;
  g_find_count = 0;
  g_find_index = 0;
  for (size_t i = 0; i < FIXTURE_MAX_OBJECTS; i += 1) {
    if (g_objects[i].present && template_matches(&g_objects[i], pTemplate, ulCount)) {
      g_find_results[g_find_count] = g_objects[i].handle;
      g_find_count += 1;
    }
  }
  return CKR_OK;
}

static CK_RV fixture_find_objects(CK_SESSION_HANDLE hSession, CK_OBJECT_HANDLE_PTR phObject,
                                  CK_ULONG ulMaxObjectCount, CK_ULONG_PTR pulObjectCount) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pulObjectCount == NULL) return CKR_ARGUMENTS_BAD;
  if (phObject == NULL && ulMaxObjectCount > 0) return CKR_ARGUMENTS_BAD;
  CK_ULONG count = 0;
  while (count < ulMaxObjectCount && g_find_index < g_find_count) {
    phObject[count] = g_find_results[g_find_index];
    count += 1;
    g_find_index += 1;
  }
  *pulObjectCount = count;
  return CKR_OK;
}

static CK_RV fixture_find_objects_final(CK_SESSION_HANDLE hSession) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  g_find_count = 0;
  g_find_index = 0;
  return CKR_OK;
}

static CK_RV fixture_digest_init(CK_SESSION_HANDLE hSession, CK_MECHANISM_PTR pMechanism) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pMechanism == NULL) return CKR_ARGUMENTS_BAD;
  if (pMechanism->mechanism != CKM_SHA256) return CKR_MECHANISM_INVALID;
  sha256_init(&g_digest);
  g_digest_active = 1;
  return CKR_OK;
}

static CK_RV fixture_digest_update(CK_SESSION_HANDLE hSession, CK_BYTE_PTR pPart,
                                   CK_ULONG ulPartLen) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (!g_digest_active) return CKR_OPERATION_NOT_INITIALIZED;
  if (pPart == NULL && ulPartLen > 0) return CKR_ARGUMENTS_BAD;
  sha256_update(&g_digest, pPart, ulPartLen);
  return CKR_OK;
}

static CK_RV fixture_digest_final(CK_SESSION_HANDLE hSession, CK_BYTE_PTR pDigest,
                                  CK_ULONG_PTR pulDigestLen) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (!g_digest_active) return CKR_OPERATION_NOT_INITIALIZED;
  if (pulDigestLen == NULL) return CKR_ARGUMENTS_BAD;
  if (pDigest == NULL || *pulDigestLen < 32) {
    *pulDigestLen = 32;
    return CKR_BUFFER_TOO_SMALL;
  }
  sha256_final(&g_digest, pDigest);
  *pulDigestLen = 32;
  g_digest_active = 0;
  return CKR_OK;
}

static CK_RV fixture_digest(CK_SESSION_HANDLE hSession, CK_BYTE_PTR pData, CK_ULONG ulDataLen,
                            CK_BYTE_PTR pDigest, CK_ULONG_PTR pulDigestLen) {
  if (!valid_session(hSession)) return CKR_SESSION_HANDLE_INVALID;
  if (pData == NULL && ulDataLen > 0) return CKR_ARGUMENTS_BAD;
  if (pulDigestLen == NULL) return CKR_ARGUMENTS_BAD;
  if (pDigest == NULL || *pulDigestLen < 32) {
    *pulDigestLen = 32;
    return CKR_BUFFER_TOO_SMALL;
  }
  sha256_init(&g_digest);
  sha256_update(&g_digest, pData, ulDataLen);
  sha256_final(&g_digest, pDigest);
  *pulDigestLen = 32;
  return CKR_OK;
}

static CK_FUNCTION_LIST g_function_list = {
  .version = { 2, 40 },
  .C_Initialize = fixture_initialize,
  .C_Finalize = fixture_finalize,
  .C_GetInfo = fixture_get_info,
  .C_GetFunctionList = C_GetFunctionList,
  .C_GetSlotList = fixture_get_slot_list,
  .C_GetSlotInfo = fixture_get_slot_info,
  .C_GetTokenInfo = fixture_get_token_info,
  .C_GetMechanismList = fixture_get_mechanism_list,
  .C_GetMechanismInfo = fixture_get_mechanism_info,
  .C_OpenSession = fixture_open_session,
  .C_CloseSession = fixture_close_session,
  .C_CloseAllSessions = fixture_close_all_sessions,
  .C_GetSessionInfo = fixture_get_session_info,
  .C_Login = fixture_login,
  .C_Logout = fixture_logout,
  .C_SeedRandom = fixture_seed_random,
  .C_GenerateRandom = fixture_generate_random,
  .C_CreateObject = fixture_create_object,
  .C_DestroyObject = fixture_destroy_object,
  .C_GetObjectSize = fixture_get_object_size,
  .C_GetAttributeValue = fixture_get_attribute_value,
  .C_FindObjectsInit = fixture_find_objects_init,
  .C_FindObjects = fixture_find_objects,
  .C_FindObjectsFinal = fixture_find_objects_final,
  .C_DigestInit = fixture_digest_init,
  .C_DigestUpdate = fixture_digest_update,
  .C_DigestFinal = fixture_digest_final,
  .C_Digest = fixture_digest
};

FIXTURE_EXPORT CK_RV C_GetFunctionList(CK_FUNCTION_LIST_PTR_PTR ppFunctionList) {
  if (ppFunctionList == NULL) return CKR_ARGUMENTS_BAD;
  *ppFunctionList = &g_function_list;
  return CKR_OK;
}
