/*
 * Small C shared library used by test.mjs to exercise the installed @ubjs/node
 * FFI runtime without depending on a full UniFFI Rust fixture.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#define FIXTURE_EXPORT __declspec(dllexport)
#define FIXTURE_CALL __cdecl
#else
#define FIXTURE_EXPORT __attribute__((visibility("default")))
#define FIXTURE_CALL
#endif

typedef struct {
  uint64_t capacity;
  uint64_t len;
  uint8_t* data;
} RustBuffer;

typedef struct {
  int32_t len;
  const uint8_t* data;
} ForeignBytes;

typedef struct {
  int8_t code;
  RustBuffer error_buf;
} RustCallStatus;

static RustBuffer make_buffer(const uint8_t* bytes, uint64_t len) {
  RustBuffer buffer = {0, 0, NULL};
  if (len == 0 || bytes == NULL) {
    return buffer;
  }
  uint8_t* data = (uint8_t*)malloc((size_t)len);
  if (data == NULL) {
    abort();
  }
  memcpy(data, bytes, (size_t)len);
  buffer.capacity = len;
  buffer.len = len;
  buffer.data = data;
  return buffer;
}

FIXTURE_EXPORT RustBuffer FIXTURE_CALL fixture_rustbuffer_alloc(int32_t size, RustCallStatus* status) {
  status->code = 0;
  RustBuffer buffer = {0, 0, NULL};
  if (size <= 0) {
    return buffer;
  }
  uint8_t* data = (uint8_t*)calloc(1, (size_t)size);
  if (data == NULL) {
    abort();
  }
  buffer.capacity = (uint64_t)size;
  buffer.len = 0;
  buffer.data = data;
  return buffer;
}

FIXTURE_EXPORT RustBuffer FIXTURE_CALL fixture_rustbuffer_from_bytes(ForeignBytes bytes, RustCallStatus* status) {
  status->code = 0;
  if (bytes.len <= 0 || bytes.data == NULL) {
    RustBuffer empty = {0, 0, NULL};
    return empty;
  }
  return make_buffer(bytes.data, (uint64_t)bytes.len);
}

FIXTURE_EXPORT void FIXTURE_CALL fixture_rustbuffer_free(RustBuffer buffer, RustCallStatus* status) {
  status->code = 0;
  free(buffer.data);
}

FIXTURE_EXPORT int32_t FIXTURE_CALL fixture_add(int32_t a, int32_t b, RustCallStatus* status) {
  status->code = 0;
  return a + b;
}

FIXTURE_EXPORT int32_t FIXTURE_CALL fixture_subtract_no_status(int32_t a, int32_t b) {
  return a - b;
}

FIXTURE_EXPORT int64_t FIXTURE_CALL fixture_mul_i64(int64_t a, int64_t b, RustCallStatus* status) {
  status->code = 0;
  return a * b;
}

FIXTURE_EXPORT uint64_t FIXTURE_CALL fixture_xor_u64(uint64_t a, uint64_t b, RustCallStatus* status) {
  status->code = 0;
  return a ^ b;
}

FIXTURE_EXPORT double FIXTURE_CALL fixture_half(double x, RustCallStatus* status) {
  status->code = 0;
  return x / 2.0;
}

FIXTURE_EXPORT RustBuffer FIXTURE_CALL fixture_echo_buffer(RustBuffer buffer, RustCallStatus* status) {
  status->code = 0;
  RustBuffer copy = make_buffer(buffer.data, buffer.len);
  free(buffer.data);
  return copy;
}

FIXTURE_EXPORT int32_t FIXTURE_CALL fixture_buffer_len(RustBuffer buffer, RustCallStatus* status) {
  status->code = 0;
  int32_t len = (int32_t)buffer.len;
  free(buffer.data);
  return len;
}

FIXTURE_EXPORT int32_t FIXTURE_CALL fixture_fail(RustCallStatus* status) {
  static const char message[] = "fixture failure";
  status->code = 2;
  status->error_buf = make_buffer((const uint8_t*)message, sizeof(message) - 1);
  return -1;
}

typedef uint32_t (*AddCallback)(uint32_t, uint32_t, RustCallStatus*);

FIXTURE_EXPORT uint32_t FIXTURE_CALL fixture_call_callback(AddCallback callback, uint32_t a, uint32_t b, RustCallStatus* status) {
  status->code = 0;
  RustCallStatus callback_status = {0, {0, 0, NULL}};
  uint32_t result = callback(a, b, &callback_status);
  if (callback_status.code != 0) {
    status->code = callback_status.code;
    status->error_buf = callback_status.error_buf;
  }
  return result;
}
