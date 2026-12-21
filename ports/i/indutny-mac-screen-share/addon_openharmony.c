#include <node_api.h>

#include <dlfcn.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <multimedia/player_framework/native_avbuffer.h>
#include <multimedia/player_framework/native_avscreen_capture.h>
#include <multimedia/player_framework/native_avscreen_capture_base.h>
#include <multimedia/player_framework/native_avscreen_capture_errors.h>
#include <native_buffer/native_buffer.h>

typedef struct {
  OH_AVScreenCapture *(*create)(void);
  OH_AVSCREEN_CAPTURE_ErrCode (*init)(OH_AVScreenCapture *capture,
                                      OH_AVScreenCaptureConfig config);
  OH_AVSCREEN_CAPTURE_ErrCode (*start)(OH_AVScreenCapture *capture);
  OH_AVSCREEN_CAPTURE_ErrCode (*stop)(OH_AVScreenCapture *capture);
  OH_AVSCREEN_CAPTURE_ErrCode (*release)(OH_AVScreenCapture *capture);
  OH_AVSCREEN_CAPTURE_ErrCode (*set_state_callback)(
      OH_AVScreenCapture *capture, OH_AVScreenCapture_OnStateChange callback,
      void *user_data);
  OH_AVSCREEN_CAPTURE_ErrCode (*set_error_callback)(
      OH_AVScreenCapture *capture, OH_AVScreenCapture_OnError callback,
      void *user_data);
  OH_AVSCREEN_CAPTURE_ErrCode (*set_data_callback)(
      OH_AVScreenCapture *capture, OH_AVScreenCapture_OnBufferAvailable callback,
      void *user_data);
  OH_AVSCREEN_CAPTURE_ErrCode (*set_microphone_enabled)(
      OH_AVScreenCapture *capture, bool enabled);
  uint8_t *(*buffer_addr)(OH_AVBuffer *buffer);
  OH_NativeBuffer *(*buffer_native)(OH_AVBuffer *buffer);
  int32_t (*buffer_capacity)(OH_AVBuffer *buffer);
  OH_AVFormat *(*buffer_parameter)(OH_AVBuffer *buffer);
  bool (*format_int_buffer)(OH_AVFormat *format, const char *key,
                            int32_t **addr, size_t *size);
  void (*format_destroy)(OH_AVFormat *format);
  void (*native_config)(OH_NativeBuffer *buffer,
                        OH_NativeBuffer_Config *config);
  int32_t (*native_unreference)(OH_NativeBuffer *buffer);
  const char *content_rect_key;
} ScreenApi;

static ScreenApi g_api;
static pthread_once_t g_runtime_once = PTHREAD_ONCE_INIT;
static int g_runtime_available = 0;

typedef struct {
  uint8_t *data;
  size_t size;
  uint32_t width;
  uint32_t height;
} FrameMessage;

typedef struct {
  int has_error;
  char message[192];
} StopMessage;

typedef struct StreamState {
  pthread_mutex_t lock;
  OH_AVScreenCapture *capture;
  napi_ref self_ref;
  napi_threadsafe_function on_start_tsfn;
  napi_threadsafe_function on_stop_tsfn;
  napi_threadsafe_function on_frame_tsfn;
  int started;
  int stop_scheduled;
  int start_notified;
  int cleaned;
  int32_t width;
  int32_t height;
  int32_t frame_rate;
} StreamState;

static int load_symbol(void *library, const char *name, void *target,
                       size_t target_size) {
  void *symbol = dlsym(library, name);
  if (symbol == NULL) return 0;
  memcpy(target, &symbol, target_size < sizeof(symbol) ? target_size
                                                       : sizeof(symbol));
  return 1;
}

static void load_runtime(void) {
  void *screen_library = NULL;
  void *core_library = NULL;
  void *buffer_library = NULL;
  int ok = 1;

  memset(&g_api, 0, sizeof(g_api));
  screen_library =
      dlopen("libnative_avscreen_capture.so", RTLD_NOW | RTLD_LOCAL);
  core_library = dlopen("libnative_media_core.so", RTLD_NOW | RTLD_LOCAL);
  buffer_library = dlopen("libnative_buffer.so", RTLD_NOW | RTLD_LOCAL);
  if (screen_library == NULL || core_library == NULL || buffer_library == NULL) {
    ok = 0;
  }

#define LOAD_REQUIRED(library, field, symbol)                               \
  do {                                                                      \
    if (!load_symbol((library), #symbol, &g_api.field,                     \
                     sizeof(g_api.field))) {                               \
      ok = 0;                                                               \
    }                                                                       \
  } while (0)

  if (ok) {
    LOAD_REQUIRED(screen_library, create, OH_AVScreenCapture_Create);
    LOAD_REQUIRED(screen_library, init, OH_AVScreenCapture_Init);
    LOAD_REQUIRED(screen_library, start,
                  OH_AVScreenCapture_StartScreenCapture);
    LOAD_REQUIRED(screen_library, stop, OH_AVScreenCapture_StopScreenCapture);
    LOAD_REQUIRED(screen_library, release, OH_AVScreenCapture_Release);
    LOAD_REQUIRED(screen_library, set_state_callback,
                  OH_AVScreenCapture_SetStateCallback);
    LOAD_REQUIRED(screen_library, set_error_callback,
                  OH_AVScreenCapture_SetErrorCallback);
    LOAD_REQUIRED(screen_library, set_data_callback,
                  OH_AVScreenCapture_SetDataCallback);
    LOAD_REQUIRED(screen_library, set_microphone_enabled,
                  OH_AVScreenCapture_SetMicrophoneEnabled);
    LOAD_REQUIRED(core_library, buffer_addr, OH_AVBuffer_GetAddr);
    LOAD_REQUIRED(core_library, buffer_native, OH_AVBuffer_GetNativeBuffer);
    LOAD_REQUIRED(core_library, buffer_capacity, OH_AVBuffer_GetCapacity);
    LOAD_REQUIRED(buffer_library, native_config, OH_NativeBuffer_GetConfig);
    LOAD_REQUIRED(buffer_library, native_unreference,
                  OH_NativeBuffer_Unreference);
    if (!load_symbol(core_library, "OH_AVBuffer_GetParameter",
                     &g_api.buffer_parameter,
                     sizeof(g_api.buffer_parameter))) {
      g_api.buffer_parameter = NULL;
    }
    if (!load_symbol(core_library, "OH_AVFormat_GetIntBuffer",
                     &g_api.format_int_buffer,
                     sizeof(g_api.format_int_buffer))) {
      g_api.format_int_buffer = NULL;
    }
    if (!load_symbol(core_library, "OH_AVFormat_Destroy",
                     &g_api.format_destroy,
                     sizeof(g_api.format_destroy))) {
      g_api.format_destroy = NULL;
    }
    if (g_api.buffer_parameter == NULL || g_api.format_int_buffer == NULL ||
        g_api.format_destroy == NULL) {
      g_api.buffer_parameter = NULL;
      g_api.format_int_buffer = NULL;
      g_api.format_destroy = NULL;
    }
    void *rect_symbol =
        dlsym(screen_library, "OH_SCREEN_CAPTURE_CONTENT_RECT");
    if (rect_symbol != NULL) {
      const char *key = NULL;
      memcpy(&key, rect_symbol, sizeof(key));
      if (key != NULL) g_api.content_rect_key = key;
    }
  }

#undef LOAD_REQUIRED

  if (!ok) {
    if (screen_library != NULL) dlclose(screen_library);
    if (core_library != NULL) dlclose(core_library);
    if (buffer_library != NULL) dlclose(buffer_library);
    memset(&g_api, 0, sizeof(g_api));
    g_runtime_available = 0;
    return;
  }
  g_runtime_available = 1;
}

static void ensure_runtime(void) { pthread_once(&g_runtime_once, load_runtime); }

static uint8_t clamp_u8(int value) {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return (uint8_t)value;
}

static uint8_t rgba_to_y(uint8_t r, uint8_t g, uint8_t b) {
  return clamp_u8(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
}

static uint8_t rgba_to_cb(int r, int g, int b) {
  return clamp_u8(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128);
}

static uint8_t rgba_to_cr(int r, int g, int b) {
  return clamp_u8(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128);
}

static size_t nv12_size(uint32_t width, uint32_t height) {
  size_t y_size = (size_t)width * height;
  size_t uv_width = (size_t)width + (width & 1);
  size_t uv_height = ((size_t)height + 1) / 2;
  return y_size + uv_width * uv_height;
}

static void convert_rgba_to_nv12(const uint8_t *rgba, size_t stride,
                                 uint32_t width, uint32_t height,
                                 uint8_t *output) {
  uint8_t *y_plane = output;
  size_t uv_width = (size_t)width + (width & 1);
  size_t uv_height = ((size_t)height + 1) / 2;
  uint8_t *uv_plane = output + (size_t)width * height;

  for (uint32_t y = 0; y < height; y++) {
    const uint8_t *row = rgba + (size_t)y * stride;
    for (uint32_t x = 0; x < width; x++) {
      const uint8_t *pixel = row + (size_t)x * 4;
      y_plane[(size_t)y * width + x] =
          rgba_to_y(pixel[0], pixel[1], pixel[2]);
    }
  }

  for (uint32_t by = 0; by < uv_height; by++) {
    uint32_t y0 = by * 2;
    uint32_t y1 = y0 + 1 < height ? y0 + 1 : y0;
    for (uint32_t bx = 0; bx < width; bx += 2) {
      uint32_t x0 = bx;
      uint32_t x1 = bx + 1 < width ? bx + 1 : bx;
      const uint8_t *p00 = rgba + (size_t)y0 * stride + (size_t)x0 * 4;
      const uint8_t *p10 = rgba + (size_t)y0 * stride + (size_t)x1 * 4;
      const uint8_t *p01 = rgba + (size_t)y1 * stride + (size_t)x0 * 4;
      const uint8_t *p11 = rgba + (size_t)y1 * stride + (size_t)x1 * 4;
      int r = (p00[0] + p10[0] + p01[0] + p11[0]) / 4;
      int g = (p00[1] + p10[1] + p01[1] + p11[1]) / 4;
      int b = (p00[2] + p10[2] + p01[2] + p11[2]) / 4;
      uint8_t *chroma = uv_plane + (size_t)by * uv_width + bx;
      chroma[0] = rgba_to_cb(r, g, b);
      chroma[1] = rgba_to_cr(r, g, b);
    }
  }
}

static void call_on_start_js(napi_env env, napi_value js_callback,
                             void *context, void *data) {
  (void)context;
  (void)data;
  if (env == NULL || js_callback == NULL) return;
  napi_value undefined;
  if (napi_get_undefined(env, &undefined) != napi_ok) return;
  napi_call_function(env, undefined, js_callback, 0, NULL, NULL);
}

static void call_on_frame_js(napi_env env, napi_value js_callback,
                             void *context, void *data) {
  (void)context;
  FrameMessage *message = (FrameMessage *)data;
  if (message == NULL) return;
  if (env != NULL && js_callback != NULL) {
    napi_value undefined;
    napi_value buffer;
    napi_value width;
    napi_value height;
    if (napi_get_undefined(env, &undefined) == napi_ok &&
        napi_create_buffer_copy(env, message->size, message->data, NULL,
                                &buffer) == napi_ok &&
        napi_create_uint32(env, message->width, &width) == napi_ok &&
        napi_create_uint32(env, message->height, &height) == napi_ok) {
      napi_value argv[3] = {buffer, width, height};
      napi_call_function(env, undefined, js_callback, 3, argv, NULL);
    }
  }
  free(message->data);
  free(message);
}

static void stream_finalize(napi_env env, void *data, void *hint);

static void call_on_stop_js(napi_env env, napi_value js_callback,
                            void *context, void *data);

static void cleanup_stream_js(napi_env env, StreamState *state) {
  napi_threadsafe_function start_tsfn = NULL;
  napi_threadsafe_function stop_tsfn = NULL;
  napi_threadsafe_function frame_tsfn = NULL;
  napi_ref self_ref = NULL;

  pthread_mutex_lock(&state->lock);
  if (state->cleaned) {
    pthread_mutex_unlock(&state->lock);
    return;
  }
  state->cleaned = 1;
  start_tsfn = state->on_start_tsfn;
  stop_tsfn = state->on_stop_tsfn;
  frame_tsfn = state->on_frame_tsfn;
  self_ref = state->self_ref;
  state->on_start_tsfn = NULL;
  state->on_stop_tsfn = NULL;
  state->on_frame_tsfn = NULL;
  state->self_ref = NULL;
  pthread_mutex_unlock(&state->lock);

  if (start_tsfn != NULL) {
    napi_release_threadsafe_function(start_tsfn, napi_tsfn_abort);
  }
  if (frame_tsfn != NULL) {
    napi_release_threadsafe_function(frame_tsfn, napi_tsfn_abort);
  }
  if (stop_tsfn != NULL) {
    napi_release_threadsafe_function(stop_tsfn, napi_tsfn_release);
  }
  if (self_ref != NULL) napi_delete_reference(env, self_ref);
}

static void call_on_stop_js(napi_env env, napi_value js_callback,
                            void *context, void *data) {
  StreamState *state = (StreamState *)context;
  StopMessage *message = (StopMessage *)data;
  if (env != NULL && js_callback != NULL) {
    napi_value undefined;
    napi_value argument;
    if (napi_get_undefined(env, &undefined) == napi_ok) {
      if (message != NULL && message->has_error) {
        napi_value text;
        if (napi_create_string_utf8(env, message->message, NAPI_AUTO_LENGTH,
                                    &text) == napi_ok) {
          napi_create_error(env, NULL, text, &argument);
        } else {
          napi_get_null(env, &argument);
        }
      } else {
        napi_get_null(env, &argument);
      }
      napi_call_function(env, undefined, js_callback, 1, &argument, NULL);
    }
  }
  free(message);
  if (env != NULL && state != NULL) cleanup_stream_js(env, state);
}

static void request_stop(StreamState *state, const char *error_message) {
  OH_AVScreenCapture *capture = NULL;
  napi_threadsafe_function stop_tsfn = NULL;
  int should_stop = 0;
  StopMessage *message = NULL;

  pthread_mutex_lock(&state->lock);
  if (state->stop_scheduled || state->cleaned) {
    pthread_mutex_unlock(&state->lock);
    return;
  }
  state->stop_scheduled = 1;
  capture = state->capture;
  state->capture = NULL;
  should_stop = state->started;
  state->started = 0;
  stop_tsfn = state->on_stop_tsfn;
  if (stop_tsfn != NULL) napi_acquire_threadsafe_function(stop_tsfn);
  pthread_mutex_unlock(&state->lock);

  if (capture != NULL) {
    if (should_stop && g_api.stop != NULL) g_api.stop(capture);
    if (g_api.release != NULL) g_api.release(capture);
  }

  if (stop_tsfn == NULL) return;
  message = (StopMessage *)calloc(1, sizeof(*message));
  if (message != NULL) {
    if (error_message != NULL) {
      message->has_error = 1;
      snprintf(message->message, sizeof(message->message), "%s",
               error_message);
    }
    if (napi_call_threadsafe_function(stop_tsfn, message,
                                      napi_tsfn_nonblocking) != napi_ok) {
      free(message);
    }
  }
  napi_release_threadsafe_function(stop_tsfn, napi_tsfn_release);
}

static void notify_started(StreamState *state) {
  napi_threadsafe_function start_tsfn = NULL;
  pthread_mutex_lock(&state->lock);
  if (!state->stop_scheduled && !state->cleaned && !state->start_notified &&
      state->on_start_tsfn != NULL) {
    state->start_notified = 1;
    start_tsfn = state->on_start_tsfn;
    napi_acquire_threadsafe_function(start_tsfn);
  }
  pthread_mutex_unlock(&state->lock);
  if (start_tsfn == NULL) return;
  napi_call_threadsafe_function(start_tsfn, NULL, napi_tsfn_nonblocking);
  napi_release_threadsafe_function(start_tsfn, napi_tsfn_release);
}

static void on_state_change(OH_AVScreenCapture *capture,
                            OH_AVScreenCaptureStateCode state_code,
                            void *user_data) {
  StreamState *state = (StreamState *)user_data;
  (void)capture;
  if (state == NULL) return;
  switch (state_code) {
    case OH_SCREEN_CAPTURE_STATE_STARTED:
      notify_started(state);
      break;
    case OH_SCREEN_CAPTURE_STATE_CANCELED:
      request_stop(state, "Picker canceled");
      break;
    case OH_SCREEN_CAPTURE_STATE_STOPPED_BY_USER:
      request_stop(state, NULL);
      break;
    case OH_SCREEN_CAPTURE_STATE_INTERRUPTED_BY_OTHER:
      request_stop(state, "Screen capture interrupted by another capture");
      break;
    case OH_SCREEN_CAPTURE_STATE_STOPPED_BY_CALL:
      request_stop(state, "Screen capture stopped by a call");
      break;
    case OH_SCREEN_CAPTURE_STATE_STOPPED_BY_USER_SWITCHES:
      request_stop(state, "Screen capture stopped by user switches");
      break;
    default:
      break;
  }
}

static void on_error(OH_AVScreenCapture *capture, int32_t error_code,
                     void *user_data) {
  StreamState *state = (StreamState *)user_data;
  char message[96];
  (void)capture;
  if (state == NULL) return;
  snprintf(message, sizeof(message), "OpenHarmony screen capture error %d",
           error_code);
  request_stop(state, message);
}

static void on_buffer(OH_AVScreenCapture *capture, OH_AVBuffer *buffer,
                      OH_AVScreenCaptureBufferType buffer_type,
                      int64_t timestamp, void *user_data) {
  StreamState *state = (StreamState *)user_data;
  napi_threadsafe_function frame_tsfn = NULL;
  (void)capture;
  (void)timestamp;
  if (state == NULL || buffer == NULL ||
      buffer_type != OH_SCREEN_CAPTURE_BUFFERTYPE_VIDEO ||
      g_api.buffer_addr == NULL || g_api.buffer_native == NULL ||
      g_api.native_config == NULL || g_api.native_unreference == NULL) {
    return;
  }

  pthread_mutex_lock(&state->lock);
  if (!state->stop_scheduled && !state->cleaned &&
      state->on_frame_tsfn != NULL) {
    frame_tsfn = state->on_frame_tsfn;
    napi_acquire_threadsafe_function(frame_tsfn);
  }
  pthread_mutex_unlock(&state->lock);
  if (frame_tsfn == NULL) return;

  uint8_t *address = g_api.buffer_addr(buffer);
  OH_NativeBuffer *native_buffer = g_api.buffer_native(buffer);
  if (address == NULL || native_buffer == NULL) {
    if (native_buffer != NULL) g_api.native_unreference(native_buffer);
    napi_release_threadsafe_function(frame_tsfn, napi_tsfn_release);
    return;
  }

  OH_NativeBuffer_Config config;
  memset(&config, 0, sizeof(config));
  g_api.native_config(native_buffer, &config);
  int32_t width = config.width < 0 ? -config.width : config.width;
  int32_t height = config.height < 0 ? -config.height : config.height;
  size_t stride =
      config.stride > 0 ? (size_t)config.stride : (size_t)width * 4;
  int32_t origin_x = 0;
  int32_t origin_y = 0;

  if (g_api.buffer_parameter != NULL && g_api.format_int_buffer != NULL &&
      g_api.format_destroy != NULL && g_api.content_rect_key != NULL) {
    OH_AVFormat *format = g_api.buffer_parameter(buffer);
    if (format != NULL) {
      int32_t *rect = NULL;
      size_t rect_size = 0;
      if (g_api.format_int_buffer(format, g_api.content_rect_key, &rect,
                                  &rect_size) &&
          rect != NULL && rect_size >= 4) {
        int32_t top = rect[0];
        int32_t left = rect[1];
        int32_t rect_width = rect[2];
        int32_t rect_height = rect[3];
        if (top >= 0 && left >= 0 && rect_width > 0 && rect_height > 0 &&
            left + rect_width <= width && top + rect_height <= height) {
          origin_x = left;
          origin_y = top;
          width = rect_width;
          height = rect_height;
        }
      }
      g_api.format_destroy(format);
    }
  }

  int32_t capacity = g_api.buffer_capacity != NULL
                         ? g_api.buffer_capacity(buffer)
                         : -1;
  if (width <= 0 || height <= 0 || stride < (size_t)width * 4 ||
      (capacity > 0 &&
       (size_t)(height - 1) * stride + (size_t)width * 4 >
           (size_t)capacity)) {
    g_api.native_unreference(native_buffer);
    napi_release_threadsafe_function(frame_tsfn, napi_tsfn_release);
    return;
  }

  size_t size = nv12_size((uint32_t)width, (uint32_t)height);
  uint8_t *nv12 = (uint8_t *)malloc(size);
  FrameMessage *message =
      (FrameMessage *)calloc(1, sizeof(*message));
  if (nv12 == NULL || message == NULL) {
    free(nv12);
    free(message);
    g_api.native_unreference(native_buffer);
    napi_release_threadsafe_function(frame_tsfn, napi_tsfn_release);
    return;
  }

  const uint8_t *source = address + (size_t)origin_y * stride +
                          (size_t)origin_x * 4;
  convert_rgba_to_nv12(source, stride, (uint32_t)width, (uint32_t)height,
                       nv12);
  g_api.native_unreference(native_buffer);
  message->data = nv12;
  message->size = size;
  message->width = (uint32_t)width;
  message->height = (uint32_t)height;
  if (napi_call_threadsafe_function(frame_tsfn, message,
                                    napi_tsfn_blocking) != napi_ok) {
    free(message->data);
    free(message);
  }
  napi_release_threadsafe_function(frame_tsfn, napi_tsfn_release);
}

static void stream_finalize(napi_env env, void *data, void *hint) {
  StreamState *state = (StreamState *)data;
  OH_AVScreenCapture *capture = NULL;
  int should_stop = 0;
  (void)env;
  (void)hint;
  if (state == NULL) return;

  pthread_mutex_lock(&state->lock);
  capture = state->capture;
  state->capture = NULL;
  should_stop = state->started;
  state->started = 0;
  state->cleaned = 1;
  pthread_mutex_unlock(&state->lock);
  if (capture != NULL) {
    if (should_stop && g_api.stop != NULL) g_api.stop(capture);
    if (g_api.release != NULL) g_api.release(capture);
  }
  pthread_mutex_destroy(&state->lock);
  free(state);
}

static void throw_error(napi_env env, const char *message) {
  napi_throw_error(env, NULL, message);
}

static int get_function_property(napi_env env, napi_value object,
                                 const char *name, const char *error_message,
                                 napi_value *result) {
  napi_valuetype type;
  if (napi_get_named_property(env, object, name, result) != napi_ok ||
      napi_typeof(env, *result, &type) != napi_ok ||
      type != napi_function) {
    throw_error(env, error_message);
    return 0;
  }
  return 1;
}

static int get_number_property(napi_env env, napi_value object,
                               const char *name, const char *error_message,
                               int32_t *result) {
  napi_value value;
  napi_valuetype type;
  if (napi_get_named_property(env, object, name, &value) != napi_ok ||
      napi_typeof(env, value, &type) != napi_ok || type != napi_number) {
    throw_error(env, error_message);
    return 0;
  }
  if (napi_get_value_int32(env, value, result) != napi_ok) {
    throw_error(env, error_message);
    return 0;
  }
  return 1;
}

static napi_status create_tsfn(napi_env env, napi_value callback,
                               const char *name, size_t max_queue,
                               StreamState *state,
                               napi_threadsafe_function *result,
                               napi_threadsafe_function_call_js call_js) {
  napi_value resource_name;
  napi_status status = napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH,
                                               &resource_name);
  if (status != napi_ok) return status;
  return napi_create_threadsafe_function(
      env, callback, NULL, resource_name, max_queue, 1, state, NULL, state,
      call_js, result);
}

static napi_value stream_constructor(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_value this_arg = NULL;
  napi_valuetype options_type = napi_undefined;
  napi_value on_start = NULL;
  napi_value on_stop = NULL;
  napi_value on_frame = NULL;
  StreamState *state = NULL;
  napi_status status = napi_ok;

  if (napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL) != napi_ok) {
    throw_error(env, "Missing options object");
    return NULL;
  }
  if (argc < 1 || napi_typeof(env, argv[0], &options_type) != napi_ok ||
      options_type != napi_object) {
    throw_error(env, "Missing options object");
    return NULL;
  }
  if (!get_function_property(env, argv[0], "onStart",
                             "options.onStart is not a function", &on_start) ||
      !get_function_property(env, argv[0], "onStop",
                             "options.onStop is not a function", &on_stop) ||
      !get_function_property(env, argv[0], "onFrame",
                             "options.onFrame is not a function", &on_frame)) {
    return NULL;
  }

  state = (StreamState *)calloc(1, sizeof(*state));
  if (state == NULL) {
    throw_error(env, "Out of memory");
    return NULL;
  }
  pthread_mutex_init(&state->lock, NULL);
  if (!get_number_property(env, argv[0], "width",
                           "options.width is not a number", &state->width) ||
      !get_number_property(env, argv[0], "height",
                           "options.height is not a number", &state->height) ||
      !get_number_property(env, argv[0], "frameRate",
                           "options.frameRate is not a number",
                           &state->frame_rate)) {
    pthread_mutex_destroy(&state->lock);
    free(state);
    return NULL;
  }

  status = create_tsfn(env, on_start, "mac-screen-share.Stream.onStart", 0,
                       state, &state->on_start_tsfn, call_on_start_js);
  if (status == napi_ok) {
    status = create_tsfn(env, on_stop, "mac-screen-share.Stream.onStop", 0,
                         state, &state->on_stop_tsfn, call_on_stop_js);
  }
  if (status == napi_ok) {
    status = create_tsfn(env, on_frame, "mac-screen-share.Stream.onFrame", 1,
                         state, &state->on_frame_tsfn, call_on_frame_js);
  }
  if (status != napi_ok) {
    if (state->on_start_tsfn != NULL) {
      napi_release_threadsafe_function(state->on_start_tsfn, napi_tsfn_abort);
    }
    if (state->on_stop_tsfn != NULL) {
      napi_release_threadsafe_function(state->on_stop_tsfn, napi_tsfn_abort);
    }
    if (state->on_frame_tsfn != NULL) {
      napi_release_threadsafe_function(state->on_frame_tsfn, napi_tsfn_abort);
    }
    pthread_mutex_destroy(&state->lock);
    free(state);
    throw_error(env, "Failed to create stream callbacks");
    return NULL;
  }

  if (napi_wrap(env, this_arg, state, stream_finalize, NULL, NULL) !=
      napi_ok) {
    napi_release_threadsafe_function(state->on_start_tsfn, napi_tsfn_abort);
    napi_release_threadsafe_function(state->on_stop_tsfn, napi_tsfn_abort);
    napi_release_threadsafe_function(state->on_frame_tsfn, napi_tsfn_abort);
    pthread_mutex_destroy(&state->lock);
    free(state);
    throw_error(env, "Failed to wrap stream instance");
    return NULL;
  }
  if (napi_create_reference(env, this_arg, 1, &state->self_ref) != napi_ok) {
    throw_error(env, "Failed to reference stream instance");
    return NULL;
  }

  ensure_runtime();
  if (!g_runtime_available) {
    request_stop(state, "OpenHarmony AVScreenCapture runtime is unavailable");
    return this_arg;
  }

  OH_AVScreenCapture *capture = g_api.create();
  if (capture == NULL) {
    request_stop(state, "Failed to create OpenHarmony screen capture");
    return this_arg;
  }
  pthread_mutex_lock(&state->lock);
  state->capture = capture;
  pthread_mutex_unlock(&state->lock);

  g_api.set_microphone_enabled(capture, false);

  OH_AVScreenCaptureConfig config;
  memset(&config, 0, sizeof(config));
  config.captureMode = OH_CAPTURE_HOME_SCREEN;
  config.dataType = OH_ORIGINAL_STREAM;
  config.videoInfo.videoCapInfo.videoFrameWidth = state->width;
  config.videoInfo.videoCapInfo.videoFrameHeight = state->height;
  config.videoInfo.videoCapInfo.videoSource = OH_VIDEO_SOURCE_SURFACE_RGBA;
  config.videoInfo.videoEncInfo.videoCodec = OH_H264;
  config.videoInfo.videoEncInfo.videoBitrate = 2000000;
  config.videoInfo.videoEncInfo.videoFrameRate = state->frame_rate;

  if (g_api.init(capture, config) != AV_SCREEN_CAPTURE_ERR_OK) {
    request_stop(state, "Failed to initialize OpenHarmony screen capture");
    return this_arg;
  }
  if (g_api.set_state_callback(capture, on_state_change, state) !=
          AV_SCREEN_CAPTURE_ERR_OK ||
      g_api.set_error_callback(capture, on_error, state) !=
          AV_SCREEN_CAPTURE_ERR_OK ||
      g_api.set_data_callback(capture, on_buffer, state) !=
          AV_SCREEN_CAPTURE_ERR_OK) {
    request_stop(state, "Failed to register OpenHarmony screen callbacks");
    return this_arg;
  }

  pthread_mutex_lock(&state->lock);
  state->started = 1;
  pthread_mutex_unlock(&state->lock);
  if (g_api.start(capture) != AV_SCREEN_CAPTURE_ERR_OK) {
    pthread_mutex_lock(&state->lock);
    state->started = 0;
    pthread_mutex_unlock(&state->lock);
    request_stop(state, "Failed to start OpenHarmony screen capture");
  }
  return this_arg;
}

static napi_value stream_stop(napi_env env, napi_callback_info info) {
  size_t argc = 0;
  napi_value this_arg = NULL;
  StreamState *state = NULL;
  napi_value undefined;
  if (napi_get_cb_info(env, info, &argc, NULL, &this_arg, NULL) != napi_ok ||
      napi_unwrap(env, this_arg, (void **)&state) != napi_ok ||
      state == NULL) {
    napi_throw_type_error(env, NULL, "Illegal invocation");
    return NULL;
  }
  request_stop(state, NULL);
  napi_get_undefined(env, &undefined);
  return undefined;
}

static napi_value test_convert_rgba_to_nv12(napi_env env,
                                             napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4];
  bool is_buffer = false;
  void *input = NULL;
  size_t input_length = 0;
  int64_t width_value = 0;
  int64_t height_value = 0;
  int64_t stride_value = 0;

  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok ||
      argc < 3 || napi_is_buffer(env, argv[0], &is_buffer) != napi_ok ||
      !is_buffer ||
      napi_get_buffer_info(env, argv[0], &input, &input_length) != napi_ok ||
      napi_get_value_int64(env, argv[1], &width_value) != napi_ok ||
      napi_get_value_int64(env, argv[2], &height_value) != napi_ok ||
      width_value <= 0 || height_value <= 0 ||
      width_value > 16384 || height_value > 16384) {
    throw_error(env, "Invalid conversion arguments");
    return NULL;
  }
  if (argc >= 4) {
    if (napi_get_value_int64(env, argv[3], &stride_value) != napi_ok ||
        stride_value < 0) {
      throw_error(env, "Invalid conversion stride");
      return NULL;
    }
  }
  if (stride_value == 0) stride_value = width_value * 4;
  if (stride_value < width_value * 4) {
    throw_error(env, "Invalid conversion stride");
    return NULL;
  }
  size_t required =
      (size_t)(height_value - 1) * (size_t)stride_value +
      (size_t)width_value * 4;
  if (input_length < required) {
    throw_error(env, "Input buffer is too small");
    return NULL;
  }

  size_t output_size =
      nv12_size((uint32_t)width_value, (uint32_t)height_value);
  void *output = NULL;
  napi_value result;
  if (napi_create_buffer(env, output_size, &output, &result) != napi_ok ||
      output == NULL) {
    throw_error(env, "Failed to allocate output buffer");
    return NULL;
  }
  convert_rgba_to_nv12((const uint8_t *)input, (size_t)stride_value,
                       (uint32_t)width_value, (uint32_t)height_value,
                       (uint8_t *)output);
  return result;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor methods[] = {
      {"stop", NULL, stream_stop, NULL, NULL, NULL, napi_default_method, NULL},
  };
  napi_value stream_class;
  napi_value supported;
  napi_value test_function;

  ensure_runtime();
  if (napi_define_class(env, "Stream", NAPI_AUTO_LENGTH, stream_constructor,
                        NULL, 1, methods, &stream_class) != napi_ok) {
    return exports;
  }
  napi_set_named_property(env, exports, "Stream", stream_class);
  napi_get_boolean(env, g_runtime_available, &supported);
  napi_set_named_property(env, exports, "isSupported", supported);
  if (napi_create_function(env, "__testConvertRgbaToNv12", NAPI_AUTO_LENGTH,
                           test_convert_rgba_to_nv12, NULL,
                           &test_function) == napi_ok) {
    napi_set_named_property(env, exports, "__testConvertRgbaToNv12",
                            test_function);
  }
  return exports;
}
