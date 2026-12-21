/*
 * OpenHarmony media bridge for node-mac-recorder.
 *
 * The addon loads OpenHarmony system libraries dynamically so it still loads on
 * headless build hosts where those libraries are not present. It exposes display
 * discovery, OHAudio device enumeration and AVScreenCapture file recording.
 */

#define NAPI_VERSION 8
#include <node_api.h>

#include <dlfcn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* OpenHarmony display manager ABI (subset of oh_display_manager.h). */
typedef int32_t (*display_get_u64_fn)(uint64_t *value);
typedef int32_t (*display_get_i32_fn)(int32_t *value);
typedef int32_t (*display_get_f32_fn)(float *value);

typedef struct {
  void *handle;
  bool ready;
  display_get_u64_fn get_default_id;
  display_get_i32_fn get_default_width;
  display_get_i32_fn get_default_height;
  display_get_i32_fn get_default_rotation;
  display_get_f32_fn get_default_density;
} display_api;

static display_api g_display = {0};

/* OHAudio routing manager ABI (subset of native_audio_*.h). */
typedef struct {
  uint32_t size;
  void **descriptors;
} audio_device_array;

typedef int32_t (*audio_get_manager_fn)(void **manager);
typedef int32_t (*audio_get_routing_manager_fn)(void **routing);
typedef int32_t (*audio_get_devices_fn)(void *routing, int32_t flag, audio_device_array **out);
typedef int32_t (*audio_release_devices_fn)(void *routing, audio_device_array *array);
typedef int32_t (*audio_get_preferred_fn)(void *routing, int32_t use, audio_device_array **out);
typedef int32_t (*audio_get_role_fn)(void *descriptor, int32_t *role);
typedef int32_t (*audio_get_type_fn)(void *descriptor, int32_t *type);
typedef int32_t (*audio_get_id_fn)(void *descriptor, uint32_t *id);
typedef int32_t (*audio_get_string_fn)(void *descriptor, char **value);

typedef struct {
  void *handle;
  bool ready;
  audio_get_manager_fn get_manager;
  audio_get_routing_manager_fn get_routing_manager;
  audio_get_devices_fn get_devices;
  audio_release_devices_fn release_devices;
  audio_get_preferred_fn get_preferred_output;
  audio_get_preferred_fn get_preferred_input;
  audio_get_role_fn get_role;
  audio_get_type_fn get_type;
  audio_get_id_fn get_id;
  audio_get_string_fn get_name;
  audio_get_string_fn get_display_name;
  audio_get_string_fn get_address;
} audio_api;

static audio_api g_audio = {0};

/* AVScreenCapture ABI (native_avscreen_capture_base.h). */
typedef struct {
  int32_t audioSampleRate;
  int32_t audioChannels;
  int32_t audioSource;
} oh_audio_capture_info;

typedef struct {
  int32_t audioBitrate;
  int32_t audioCodecformat;
} oh_audio_enc_info;

typedef struct {
  oh_audio_capture_info micCapInfo;
  oh_audio_capture_info innerCapInfo;
  oh_audio_enc_info audioEncInfo;
} oh_audio_info;

typedef struct {
  uint64_t displayId;
  int32_t *missionIDs;
  int32_t missionIDsLen;
  int32_t videoFrameWidth;
  int32_t videoFrameHeight;
  int32_t videoSource;
} oh_video_capture_info;

typedef struct {
  int32_t videoCodec;
  int32_t videoBitrate;
  int32_t videoFrameRate;
} oh_video_enc_info;

typedef struct {
  oh_video_capture_info videoCapInfo;
  oh_video_enc_info videoEncInfo;
} oh_video_info;

typedef struct {
  char *url;
  uint32_t urlLen;
  int32_t fileFormat;
} oh_recorder_info;

typedef struct {
  int32_t captureMode;
  int32_t dataType;
  oh_audio_info audioInfo;
  oh_video_info videoInfo;
  oh_recorder_info recorderInfo;
} oh_screen_capture_config;

typedef void *(*capture_create_fn)(void);
typedef int32_t (*capture_init_fn)(void *capture, oh_screen_capture_config config);
typedef int32_t (*capture_start_fn)(void *capture);
typedef int32_t (*capture_stop_fn)(void *capture);
typedef int32_t (*capture_release_fn)(void *capture);
typedef int32_t (*capture_mic_fn)(void *capture, bool enabled);

typedef struct {
  void *handle;
  bool ready;
  capture_create_fn create;
  capture_init_fn init;
  capture_start_fn start;
  capture_stop_fn stop;
  capture_release_fn release;
  capture_mic_fn set_microphone;
} capture_api;

static capture_api g_capture_api = {0};
static void *g_capture_instance = NULL;
static char *g_capture_url = NULL;

static const char *library_path(const char *env_name, const char *fallback) {
  const char *value = getenv(env_name);
  if (value != NULL && value[0] != '\0') return value;
  return fallback;
}

#define LOAD_SYMBOL(handle, target, symbol)                                    \
  do {                                                                         \
    void *loaded = dlsym((handle), (symbol));                                  \
    if (loaded != NULL) memcpy(&(target), &loaded, sizeof(loaded));            \
  } while (0)

static bool ensure_display_api(void) {
  if (g_display.ready) return true;
  g_display.handle = dlopen(library_path("OHOS_DISPLAY_MANAGER_LIBRARY",
      "libnative_display_manager.so"), RTLD_LAZY | RTLD_LOCAL);
  if (g_display.handle == NULL) return false;
  LOAD_SYMBOL(g_display.handle, g_display.get_default_id,
      "OH_NativeDisplayManager_GetDefaultDisplayId");
  LOAD_SYMBOL(g_display.handle, g_display.get_default_width,
      "OH_NativeDisplayManager_GetDefaultDisplayWidth");
  LOAD_SYMBOL(g_display.handle, g_display.get_default_height,
      "OH_NativeDisplayManager_GetDefaultDisplayHeight");
  LOAD_SYMBOL(g_display.handle, g_display.get_default_rotation,
      "OH_NativeDisplayManager_GetDefaultDisplayRotation");
  LOAD_SYMBOL(g_display.handle, g_display.get_default_density,
      "OH_NativeDisplayManager_GetDefaultDisplayVirtualPixelRatio");
  if (g_display.get_default_width == NULL || g_display.get_default_height == NULL) {
    dlclose(g_display.handle);
    memset(&g_display, 0, sizeof(g_display));
    return false;
  }
  g_display.ready = true;
  return true;
}

static bool ensure_audio_api(void) {
  if (g_audio.ready) return true;
  g_audio.handle = dlopen(library_path("OHOS_AUDIO_LIBRARY", "libohaudio.so"),
      RTLD_LAZY | RTLD_LOCAL);
  if (g_audio.handle == NULL) return false;
  LOAD_SYMBOL(g_audio.handle, g_audio.get_manager, "OH_GetAudioManager");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_routing_manager,
      "OH_AudioManager_GetAudioRoutingManager");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_devices, "OH_AudioRoutingManager_GetDevices");
  LOAD_SYMBOL(g_audio.handle, g_audio.release_devices,
      "OH_AudioRoutingManager_ReleaseDevices");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_preferred_output,
      "OH_AudioRoutingManager_GetPreferredOutputDevice");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_preferred_input,
      "OH_AudioRoutingManager_GetPreferredInputDevice");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_role, "OH_AudioDeviceDescriptor_GetDeviceRole");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_type, "OH_AudioDeviceDescriptor_GetDeviceType");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_id, "OH_AudioDeviceDescriptor_GetDeviceId");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_name, "OH_AudioDeviceDescriptor_GetDeviceName");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_display_name,
      "OH_AudioDeviceDescriptor_GetDeviceDisplayName");
  LOAD_SYMBOL(g_audio.handle, g_audio.get_address,
      "OH_AudioDeviceDescriptor_GetDeviceAddress");
  if (g_audio.get_manager == NULL || g_audio.get_routing_manager == NULL ||
      g_audio.get_devices == NULL || g_audio.release_devices == NULL) {
    dlclose(g_audio.handle);
    memset(&g_audio, 0, sizeof(g_audio));
    return false;
  }
  g_audio.ready = true;
  return true;
}

static bool ensure_capture_api(void) {
  if (g_capture_api.ready) return true;
  g_capture_api.handle = dlopen(library_path("OHOS_SCREEN_CAPTURE_LIBRARY",
      "libnative_avscreen_capture.so"), RTLD_LAZY | RTLD_LOCAL);
  if (g_capture_api.handle == NULL) return false;
  LOAD_SYMBOL(g_capture_api.handle, g_capture_api.create, "OH_AVScreenCapture_Create");
  LOAD_SYMBOL(g_capture_api.handle, g_capture_api.init, "OH_AVScreenCapture_Init");
  LOAD_SYMBOL(g_capture_api.handle, g_capture_api.start, "OH_AVScreenCapture_StartScreenRecording");
  LOAD_SYMBOL(g_capture_api.handle, g_capture_api.stop, "OH_AVScreenCapture_StopScreenRecording");
  LOAD_SYMBOL(g_capture_api.handle, g_capture_api.release, "OH_AVScreenCapture_Release");
  LOAD_SYMBOL(g_capture_api.handle, g_capture_api.set_microphone,
      "OH_AVScreenCapture_SetMicrophoneEnabled");
  if (g_capture_api.create == NULL || g_capture_api.init == NULL ||
      g_capture_api.start == NULL || g_capture_api.stop == NULL ||
      g_capture_api.release == NULL) {
    dlclose(g_capture_api.handle);
    memset(&g_capture_api, 0, sizeof(g_capture_api));
    return false;
  }
  g_capture_api.ready = true;
  return true;
}

static napi_value make_string(napi_env env, const char *value) {
  napi_value result;
  napi_create_string_utf8(env, value != NULL ? value : "", NAPI_AUTO_LENGTH, &result);
  return result;
}

static void set_string(napi_env env, napi_value object, const char *key, const char *value) {
  napi_value string = make_string(env, value);
  napi_set_named_property(env, object, key, string);
}

static void set_int32(napi_env env, napi_value object, const char *key, int32_t value) {
  napi_value number;
  napi_create_int32(env, value, &number);
  napi_set_named_property(env, object, key, number);
}

static void set_uint32(napi_env env, napi_value object, const char *key, uint32_t value) {
  napi_value number;
  napi_create_uint32(env, value, &number);
  napi_set_named_property(env, object, key, number);
}

static void set_bool(napi_env env, napi_value object, const char *key, bool value) {
  napi_value boolean;
  napi_get_boolean(env, value, &boolean);
  napi_set_named_property(env, object, key, boolean);
}

static char *get_string_arg(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok) return NULL;
  char *buffer = (char *)malloc(length + 1);
  if (buffer == NULL) return NULL;
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, value, buffer, length + 1, &copied) != napi_ok) {
    free(buffer);
    return NULL;
  }
  buffer[length] = '\0';
  return buffer;
}

static int32_t get_int32_arg(napi_env env, napi_value value, int32_t fallback) {
  int32_t result = fallback;
  if (value == NULL) return fallback;
  napi_value number;
  if (napi_coerce_to_number(env, value, &number) != napi_ok) return fallback;
  if (napi_get_value_int32(env, number, &result) != napi_ok) return fallback;
  return result;
}

static bool get_bool_arg(napi_env env, napi_value value, bool fallback) {
  bool result = fallback;
  if (value == NULL) return fallback;
  napi_value boolean;
  if (napi_coerce_to_bool(env, value, &boolean) != napi_ok) return fallback;
  if (napi_get_value_bool(env, boolean, &result) != napi_ok) return fallback;
  return result;
}

static napi_value capabilities(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value result;
  napi_create_object(env, &result);
  set_bool(env, result, "displayManager", ensure_display_api());
  set_bool(env, result, "audio", ensure_audio_api());
  set_bool(env, result, "screenCapture", ensure_capture_api());
  return result;
}

static napi_value get_displays(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value array;
  napi_create_array(env, &array);
  if (!ensure_display_api()) return array;
  uint64_t id = 0;
  int32_t width = 0;
  int32_t height = 0;
  int32_t rotation = 0;
  float density = 1.0f;
  if (g_display.get_default_id != NULL) g_display.get_default_id(&id);
  if (g_display.get_default_width(&width) != 0 || g_display.get_default_height(&height) != 0) {
    return array;
  }
  if (width <= 0 || height <= 0) return array;
  if (g_display.get_default_rotation != NULL) g_display.get_default_rotation(&rotation);
  if (g_display.get_default_density != NULL) g_display.get_default_density(&density);
  napi_value display;
  napi_create_object(env, &display);
  set_uint32(env, display, "id", (uint32_t)id);
  set_string(env, display, "name", "OpenHarmony Display");
  set_int32(env, display, "width", width);
  set_int32(env, display, "height", height);
  set_int32(env, display, "x", 0);
  set_int32(env, display, "y", 0);
  set_int32(env, display, "rotation", rotation * 90);
  set_bool(env, display, "isPrimary", true);
  napi_value density_value;
  napi_create_double(env, density, &density_value);
  napi_set_named_property(env, display, "density", density_value);
  napi_set_element(env, array, 0, display);
  return array;
}

static uint32_t preferred_device_id(void *routing, audio_get_preferred_fn getter, int32_t use) {
  if (routing == NULL || getter == NULL || g_audio.get_id == NULL) return 0;
  audio_device_array *preferred = NULL;
  if (getter(routing, use, &preferred) != 0 || preferred == NULL) return 0;
  uint32_t id = 0;
  if (preferred->size > 0 && preferred->descriptors != NULL &&
      preferred->descriptors[0] != NULL) {
    g_audio.get_id(preferred->descriptors[0], &id);
  }
  g_audio.release_devices(routing, preferred);
  return id;
}

static napi_value get_audio_devices(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value array;
  napi_create_array(env, &array);
  if (!ensure_audio_api()) return array;
  void *manager = NULL;
  void *routing = NULL;
  audio_device_array *devices = NULL;
  if (g_audio.get_manager(&manager) != 0 || manager == NULL) return array;
  if (g_audio.get_routing_manager(&routing) != 0 || routing == NULL) return array;
  if (g_audio.get_devices(routing, 3, &devices) != 0 || devices == NULL) return array;
  const uint32_t preferred_output = preferred_device_id(routing, g_audio.get_preferred_output, 1);
  const uint32_t preferred_input = preferred_device_id(routing, g_audio.get_preferred_input, 0);
  uint32_t output_index = 0;
  for (uint32_t index = 0; index < devices->size; index += 1) {
    if (devices->descriptors == NULL || devices->descriptors[index] == NULL) continue;
    void *descriptor = devices->descriptors[index];
    uint32_t id = index;
    int32_t role = 0;
    int32_t type = 0;
    if (g_audio.get_id != NULL) g_audio.get_id(descriptor, &id);
    if (g_audio.get_role != NULL) g_audio.get_role(descriptor, &role);
    if (g_audio.get_type != NULL) g_audio.get_type(descriptor, &type);
    char *name = NULL;
    char *display_name = NULL;
    char *address = NULL;
    if (g_audio.get_name != NULL) g_audio.get_name(descriptor, &name);
    if (g_audio.get_display_name != NULL) g_audio.get_display_name(descriptor, &display_name);
    if (g_audio.get_address != NULL) g_audio.get_address(descriptor, &address);
    const char *chosen_name = (display_name != NULL && display_name[0] != '\0')
        ? display_name
        : ((name != NULL && name[0] != '\0') ? name : "OpenHarmony Audio Device");
    char id_text[64];
    id_text[0] = '\0';
    {
      const char *prefix = "ohos:";
      size_t position = 0;
      while (prefix[position] != '\0') {
        id_text[position] = prefix[position];
        position += 1;
      }
      char digits[32];
      int digit_count = 0;
      uint32_t value = id;
      do {
        digits[digit_count++] = (char)('0' + (value % 10));
        value /= 10;
      } while (value > 0 && digit_count < 31);
      while (digit_count > 0) id_text[position++] = digits[--digit_count];
      id_text[position] = '\0';
    }
    napi_value device;
    napi_create_object(env, &device);
    set_string(env, device, "id", id_text);
    set_string(env, device, "name", chosen_name);
    set_string(env, device, "manufacturer", "OpenHarmony");
    bool is_default = (role == 2 && preferred_output == id) || (role == 1 && preferred_input == id);
    set_bool(env, device, "isDefault", is_default);
    set_int32(env, device, "transportType", type);
    (void)address;
    napi_set_element(env, array, output_index++, device);
  }
  g_audio.release_devices(routing, devices);
  return array;
}

static napi_value start_screen_recording(napi_env env, napi_callback_info info) {
  size_t argc = 7;
  napi_value argv[7];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_value result;
  napi_create_object(env, &result);
  if (!ensure_capture_api()) {
    set_bool(env, result, "ok", false);
    set_string(env, result, "error", "libnative_avscreen_capture.so is unavailable");
    return result;
  }
  if (g_capture_instance != NULL) {
    set_bool(env, result, "ok", false);
    set_string(env, result, "error", "an OpenHarmony screen capture session is already active");
    return result;
  }
  if (argc < 1) {
    set_bool(env, result, "ok", false);
    set_string(env, result, "error", "output path is required");
    return result;
  }
  char *path = get_string_arg(env, argv[0]);
  if (path == NULL) {
    set_bool(env, result, "ok", false);
    set_string(env, result, "error", "output path must be a string");
    return result;
  }
  const int32_t width = get_int32_arg(env, argc > 1 ? argv[1] : NULL, 1280);
  const int32_t height = get_int32_arg(env, argc > 2 ? argv[2] : NULL, 720);
  const int32_t fps = get_int32_arg(env, argc > 3 ? argv[3] : NULL, 30);
  const int32_t bitrate = get_int32_arg(env, argc > 4 ? argv[4] : NULL, 8000000);
  const bool include_microphone = get_bool_arg(env, argc > 5 ? argv[5] : NULL, false);
  const bool include_system_audio = get_bool_arg(env, argc > 6 ? argv[6] : NULL, false);

  size_t prefix_length = strlen("file://");
  size_t path_length = strlen(path);
  g_capture_url = (char *)malloc(prefix_length + path_length + 1);
  if (g_capture_url == NULL) {
    free(path);
    set_bool(env, result, "ok", false);
    set_string(env, result, "error", "out of memory");
    return result;
  }
  memcpy(g_capture_url, "file://", prefix_length);
  memcpy(g_capture_url + prefix_length, path, path_length + 1);
  free(path);

  oh_screen_capture_config config;
  memset(&config, 0, sizeof(config));
  config.captureMode = 0; /* OH_CAPTURE_HOME_SCREEN */
  config.dataType = 2;    /* OH_CAPTURE_FILE */
  config.videoInfo.videoCapInfo.videoFrameWidth = width > 0 ? width : 1280;
  config.videoInfo.videoCapInfo.videoFrameHeight = height > 0 ? height : 720;
  config.videoInfo.videoCapInfo.videoSource = 2; /* OH_VIDEO_SOURCE_SURFACE_RGBA */
  config.videoInfo.videoEncInfo.videoCodec = 2;  /* OH_H264 */
  config.videoInfo.videoEncInfo.videoBitrate = bitrate > 0 ? bitrate : 8000000;
  config.videoInfo.videoEncInfo.videoFrameRate = fps > 0 ? fps : 30;
  if (include_system_audio) {
    config.audioInfo.innerCapInfo.audioSampleRate = 48000;
    config.audioInfo.innerCapInfo.audioChannels = 2;
    config.audioInfo.innerCapInfo.audioSource = 2; /* OH_ALL_PLAYBACK */
    config.audioInfo.audioEncInfo.audioBitrate = 128000;
    config.audioInfo.audioEncInfo.audioCodecformat = 3; /* OH_AAC_LC */
  }
  if (include_microphone) {
    config.audioInfo.micCapInfo.audioSampleRate = 48000;
    config.audioInfo.micCapInfo.audioChannels = 1;
    config.audioInfo.micCapInfo.audioSource = 1; /* OH_MIC */
    config.audioInfo.audioEncInfo.audioBitrate = 128000;
    config.audioInfo.audioEncInfo.audioCodecformat = 3; /* OH_AAC_LC */
  }
  config.recorderInfo.url = g_capture_url;
  config.recorderInfo.urlLen = (uint32_t)strlen(g_capture_url);
  config.recorderInfo.fileFormat = 1; /* CFT_MPEG_4 */

  g_capture_instance = g_capture_api.create();
  if (g_capture_instance == NULL) {
    free(g_capture_url);
    g_capture_url = NULL;
    set_bool(env, result, "ok", false);
    set_string(env, result, "error", "OH_AVScreenCapture_Create failed");
    return result;
  }
  if (g_capture_api.set_microphone != NULL) {
    g_capture_api.set_microphone(g_capture_instance, include_microphone);
  }
  int32_t code = g_capture_api.init(g_capture_instance, config);
  if (code == 0) code = g_capture_api.start(g_capture_instance);
  if (code != 0) {
    if (g_capture_instance != NULL) g_capture_api.release(g_capture_instance);
    g_capture_instance = NULL;
    free(g_capture_url);
    g_capture_url = NULL;
    set_bool(env, result, "ok", false);
    set_int32(env, result, "code", code);
    set_string(env, result, "error", "OH_AVScreenCapture failed to start recording");
    return result;
  }
  set_bool(env, result, "ok", true);
  return result;
}

static napi_value stop_screen_recording(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value result;
  napi_create_object(env, &result);
  if (g_capture_instance == NULL) {
    set_bool(env, result, "ok", false);
    set_string(env, result, "error", "no OpenHarmony screen capture session is active");
    return result;
  }
  const int32_t code = g_capture_api.stop(g_capture_instance);
  g_capture_api.release(g_capture_instance);
  g_capture_instance = NULL;
  if (g_capture_url != NULL) {
    free(g_capture_url);
    g_capture_url = NULL;
  }
  set_bool(env, result, "ok", code == 0);
  set_int32(env, result, "code", code);
  if (code != 0) {
    set_string(env, result, "error", "OH_AVScreenCapture failed to stop recording");
  }
  return result;
}

static napi_value is_screen_recording(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value result;
  napi_get_boolean(env, g_capture_instance != NULL, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value function;
#define EXPORT(name, callback)                                                  \
  do {                                                                          \
    napi_create_function(env, (name), NAPI_AUTO_LENGTH, (callback), NULL,       \
        &function);                                                             \
    napi_set_named_property(env, exports, (name), function);                    \
  } while (0)
  EXPORT("capabilities", capabilities);
  EXPORT("getDisplays", get_displays);
  EXPORT("getAudioDevices", get_audio_devices);
  EXPORT("startScreenRecording", start_screen_recording);
  EXPORT("stopScreenRecording", stop_screen_recording);
  EXPORT("isScreenRecording", is_screen_recording);
#undef EXPORT
  return exports;
}
