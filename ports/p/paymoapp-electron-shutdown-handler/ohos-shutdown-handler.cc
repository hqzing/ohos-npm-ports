#include <node_api.h>
#include <uv.h>

#include <atomic>
#include <csignal>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <string>
#include <utility>

namespace {

constexpr const char* kShutdownEvent = "usual.event.SHUTDOWN";
constexpr const char* kDefaultLibrary = "libohcommonevent.so";
constexpr const char* kSystemLibrary = "/system/lib64/libohcommonevent.so";

struct CommonEventRcvData;
using CommonEventReceiveCallback = void (*)(const CommonEventRcvData*);

using CreateSubscribeInfoFn = void* (*)(const char*[], int32_t);
using DestroySubscribeInfoFn = void (*)(void*);
using CreateSubscriberFn = void* (*)(const void*, CommonEventReceiveCallback);
using DestroySubscriberFn = void (*)(void*);
using SubscribeFn = int32_t (*)(const void*);
using UnSubscribeFn = int32_t (*)(const void*);
using GetEventFromRcvDataFn = const char* (*)(const void*);
using IsOrderedCommonEventFn = bool (*)(const void*);
using AbortCommonEventFn = bool (*)(void*);
using ClearAbortCommonEventFn = bool (*)(void*);
using FinishCommonEventFn = bool (*)(void*);

struct CommonEventApi {
  void* handle = nullptr;
  bool loaded = false;
  CreateSubscribeInfoFn create_subscribe_info = nullptr;
  DestroySubscribeInfoFn destroy_subscribe_info = nullptr;
  CreateSubscriberFn create_subscriber = nullptr;
  DestroySubscriberFn destroy_subscriber = nullptr;
  SubscribeFn subscribe = nullptr;
  UnSubscribeFn unsubscribe = nullptr;
  GetEventFromRcvDataFn get_event = nullptr;
  IsOrderedCommonEventFn is_ordered = nullptr;
  AbortCommonEventFn abort = nullptr;
  ClearAbortCommonEventFn clear_abort = nullptr;
  FinishCommonEventFn finish = nullptr;
};

struct AddonState {
  napi_env env = nullptr;
  napi_threadsafe_function tsfn = nullptr;
  bool has_window = false;
  bool hook_installed = false;
  std::atomic<bool> block_shutdown{false};
  std::string block_reason;
  std::string window_handle;
  uv_loop_t* loop = nullptr;
  uv_signal_t sigterm{};
  uv_signal_t sigint{};
  uv_signal_t sighup{};
  bool signals_initialized = false;
  bool signals_active = false;
  CommonEventApi common_event{};
  bool common_event_attempted = false;
  void* subscriber = nullptr;
  void* subscribe_info = nullptr;
};

AddonState g_state;

napi_value Undefined(napi_env env) {
  napi_value value = nullptr;
  napi_get_undefined(env, &value);
  return value;
}

napi_value BooleanValue(napi_env env, bool value) {
  napi_value result = nullptr;
  napi_get_boolean(env, value, &result);
  return result;
}

void ThrowTypeError(napi_env env, const char* message) {
  napi_throw_type_error(env, nullptr, message);
}

void ThrowError(napi_env env, const char* message) {
  napi_throw_error(env, nullptr, message);
}

bool ReadOneArgument(napi_env env, napi_callback_info info, napi_value* value) {
  size_t argc = 1;
  if (napi_get_cb_info(env, info, &argc, value, nullptr, nullptr) != napi_ok) {
    ThrowError(env, "Failed to read arguments");
    return false;
  }
  if (argc != 1) {
    ThrowTypeError(env, "Expected 1 argument");
    return false;
  }
  return true;
}

bool HasType(napi_env env, napi_value value, napi_valuetype expected) {
  napi_valuetype actual = napi_undefined;
  return napi_typeof(env, value, &actual) == napi_ok && actual == expected;
}

bool ReadUtf8(napi_env env, napi_value value, std::string& output) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) return false;
  std::string buffer(length + 1, '\0');
  size_t written = 0;
  if (napi_get_value_string_utf8(env, value, buffer.data(), buffer.size(), &written) != napi_ok) {
    return false;
  }
  buffer.resize(written);
  output = std::move(buffer);
  return true;
}

template <typename T>
void LoadSymbol(void* handle, const char* name, T& target) {
  void* symbol = dlsym(handle, name);
  if (symbol != nullptr) {
    std::memcpy(&target, &symbol, sizeof(target));
  }
}

void LoadCommonEventApi() {
  if (g_state.common_event_attempted) return;
  g_state.common_event_attempted = true;

  const char* configured = std::getenv("OHOS_COMMONEVENT_LIBRARY");
  const char* candidates[] = {
      configured != nullptr && configured[0] != '\0' ? configured : nullptr,
      kDefaultLibrary,
      kSystemLibrary,
  };
  void* handle = nullptr;
  for (const char* candidate : candidates) {
    if (candidate == nullptr || candidate[0] == '\0') continue;
    handle = dlopen(candidate, RTLD_NOW | RTLD_LOCAL);
    if (handle != nullptr) break;
  }
  if (handle == nullptr) return;

  CommonEventApi api;
  api.handle = handle;
  LoadSymbol(handle, "OH_CommonEvent_CreateSubscribeInfo", api.create_subscribe_info);
  LoadSymbol(handle, "OH_CommonEvent_DestroySubscribeInfo", api.destroy_subscribe_info);
  LoadSymbol(handle, "OH_CommonEvent_CreateSubscriber", api.create_subscriber);
  LoadSymbol(handle, "OH_CommonEvent_DestroySubscriber", api.destroy_subscriber);
  LoadSymbol(handle, "OH_CommonEvent_Subscribe", api.subscribe);
  LoadSymbol(handle, "OH_CommonEvent_UnSubscribe", api.unsubscribe);
  LoadSymbol(handle, "OH_CommonEvent_GetEventFromRcvData", api.get_event);
  LoadSymbol(handle, "OH_CommonEvent_IsOrderedCommonEvent", api.is_ordered);
  LoadSymbol(handle, "OH_CommonEvent_AbortCommonEvent", api.abort);
  LoadSymbol(handle, "OH_CommonEvent_ClearAbortCommonEvent", api.clear_abort);
  LoadSymbol(handle, "OH_CommonEvent_FinishCommonEvent", api.finish);

  if (api.create_subscribe_info == nullptr ||
      api.destroy_subscribe_info == nullptr ||
      api.create_subscriber == nullptr ||
      api.destroy_subscriber == nullptr ||
      api.subscribe == nullptr ||
      api.unsubscribe == nullptr ||
      api.get_event == nullptr) {
    dlclose(handle);
    return;
  }
  api.loaded = true;
  g_state.common_event = api;
}

void OnCommonEvent(const CommonEventRcvData* data) {
  if (data == nullptr) return;
  const CommonEventApi& api = g_state.common_event;
  if (api.get_event != nullptr) {
    const char* event = api.get_event(data);
    if (event == nullptr || std::strcmp(event, kShutdownEvent) != 0) return;
  }

  void* subscriber = g_state.subscriber;
  if (subscriber != nullptr && api.is_ordered != nullptr && api.is_ordered(subscriber)) {
    if (g_state.block_shutdown.load()) {
      if (api.abort != nullptr) api.abort(subscriber);
    } else if (api.clear_abort != nullptr) {
      api.clear_abort(subscriber);
    }
    if (api.finish != nullptr) api.finish(subscriber);
  }

  napi_threadsafe_function tsfn = g_state.tsfn;
  if (tsfn != nullptr) {
    napi_call_threadsafe_function(tsfn, nullptr, napi_tsfn_nonblocking);
  }
}

void SubscribeCommonEvent() {
  const CommonEventApi& api = g_state.common_event;
  if (!api.loaded) return;
  const char* events[] = {kShutdownEvent};
  void* info = api.create_subscribe_info(events, 1);
  if (info == nullptr) return;
  void* subscriber = api.create_subscriber(info, &OnCommonEvent);
  if (subscriber == nullptr) {
    api.destroy_subscribe_info(info);
    return;
  }
  if (api.subscribe(subscriber) != 0) {
    api.destroy_subscriber(subscriber);
    api.destroy_subscribe_info(info);
    return;
  }
  g_state.subscribe_info = info;
  g_state.subscriber = subscriber;
}

void UnsubscribeCommonEvent() {
  const CommonEventApi& api = g_state.common_event;
  void* subscriber = g_state.subscriber;
  void* info = g_state.subscribe_info;
  g_state.subscriber = nullptr;
  g_state.subscribe_info = nullptr;
  if (subscriber != nullptr && api.loaded) {
    if (api.unsubscribe != nullptr) api.unsubscribe(subscriber);
    if (api.destroy_subscriber != nullptr) api.destroy_subscriber(subscriber);
  }
  if (info != nullptr && api.loaded && api.destroy_subscribe_info != nullptr) {
    api.destroy_subscribe_info(info);
  }
}

void OnSignal(uv_signal_t* handle, int signum) {
  (void)handle;
  napi_threadsafe_function tsfn = g_state.tsfn;
  if (tsfn == nullptr) return;
  void* data = reinterpret_cast<void*>(static_cast<std::intptr_t>(signum));
  napi_call_threadsafe_function(tsfn, data, napi_tsfn_nonblocking);
}

void StopSignalHandlers() {
  if (!g_state.signals_initialized || !g_state.signals_active) return;
  uv_signal_stop(&g_state.sigterm);
  uv_signal_stop(&g_state.sigint);
  uv_signal_stop(&g_state.sighup);
  g_state.signals_active = false;
}

bool StartSignalHandlers(napi_env env) {
  if (!g_state.signals_initialized) {
    if (napi_get_uv_event_loop(env, &g_state.loop) != napi_ok || g_state.loop == nullptr) {
      return false;
    }
    if (uv_signal_init(g_state.loop, &g_state.sigterm) != 0) {
      g_state.loop = nullptr;
      return false;
    }
    if (uv_signal_init(g_state.loop, &g_state.sigint) != 0) {
      uv_close(reinterpret_cast<uv_handle_t*>(&g_state.sigterm), nullptr);
      g_state.loop = nullptr;
      return false;
    }
    if (uv_signal_init(g_state.loop, &g_state.sighup) != 0) {
      uv_close(reinterpret_cast<uv_handle_t*>(&g_state.sigterm), nullptr);
      uv_close(reinterpret_cast<uv_handle_t*>(&g_state.sigint), nullptr);
      g_state.loop = nullptr;
      return false;
    }
    g_state.signals_initialized = true;
  }

  bool started =
      uv_signal_start(&g_state.sigterm, OnSignal, SIGTERM) == 0 &&
      uv_signal_start(&g_state.sigint, OnSignal, SIGINT) == 0 &&
      uv_signal_start(&g_state.sighup, OnSignal, SIGHUP) == 0;
  if (!started) {
    uv_signal_stop(&g_state.sigterm);
    uv_signal_stop(&g_state.sigint);
    uv_signal_stop(&g_state.sighup);
    return false;
  }
  g_state.signals_active = true;
  return true;
}

void CallJs(
    napi_env env,
    napi_value js_callback,
    void* context,
    void* data) {
  (void)context;
  if (env == nullptr || js_callback == nullptr) return;
  napi_value undefined = Undefined(env);
  napi_value result = nullptr;
  napi_status status = napi_call_function(env, undefined, js_callback, 0, nullptr, &result);
  if (status == napi_pending_exception) {
    napi_value exception = nullptr;
    if (napi_get_and_clear_last_exception(env, &exception) == napi_ok && exception != nullptr) {
      napi_fatal_exception(env, exception);
    }
  }
  if (data != nullptr && !g_state.block_shutdown.load()) {
    int signum = static_cast<int>(reinterpret_cast<std::intptr_t>(data));
    StopSignalHandlers();
    raise(signum);
  }
}

void CleanupEnv(void* arg) {
  (void)arg;
  StopSignalHandlers();
  if (g_state.signals_initialized) {
    uv_close(reinterpret_cast<uv_handle_t*>(&g_state.sigterm), nullptr);
    uv_close(reinterpret_cast<uv_handle_t*>(&g_state.sigint), nullptr);
    uv_close(reinterpret_cast<uv_handle_t*>(&g_state.sighup), nullptr);
    g_state.signals_initialized = false;
  }
  UnsubscribeCommonEvent();
  if (g_state.tsfn != nullptr) {
    napi_release_threadsafe_function(g_state.tsfn, napi_tsfn_abort);
    g_state.tsfn = nullptr;
  }
  g_state.env = nullptr;
  g_state.hook_installed = false;
}

napi_value SetMainWindowHandle(napi_env env, napi_callback_info info) {
  napi_value value = nullptr;
  if (!ReadOneArgument(env, info, &value)) return nullptr;
  bool is_buffer = false;
  if (napi_is_buffer(env, value, &is_buffer) != napi_ok || !is_buffer) {
    ThrowTypeError(env, "Expected first argument to be a buffer");
    return nullptr;
  }
  void* data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok) {
    ThrowTypeError(env, "Expected first argument to be a buffer");
    return nullptr;
  }
  if (length > 0 && data != nullptr) {
    g_state.window_handle.assign(static_cast<const char*>(data), length);
  } else {
    g_state.window_handle.clear();
  }
  g_state.has_window = true;
  return Undefined(env);
}

napi_value InsertWndProcHook(napi_env env, napi_callback_info info) {
  napi_value callback = nullptr;
  if (!ReadOneArgument(env, info, &callback)) return nullptr;
  if (!HasType(env, callback, napi_function)) {
    ThrowTypeError(env, "Expected first argument to be a function");
    return nullptr;
  }
  if (!g_state.has_window) {
    ThrowError(env, "Should call setMainWindowHandle first");
    return nullptr;
  }
  if (g_state.hook_installed) {
    return BooleanValue(env, false);
  }

  napi_value resource_name = nullptr;
  if (napi_create_string_utf8(
          env,
          "OpenHarmony shutdown handler callback",
          NAPI_AUTO_LENGTH,
          &resource_name) != napi_ok) {
    ThrowError(env, "Failed to create shutdown callback");
    return nullptr;
  }
  napi_threadsafe_function tsfn = nullptr;
  if (napi_create_threadsafe_function(
          env,
          callback,
          nullptr,
          resource_name,
          0,
          1,
          nullptr,
          nullptr,
          nullptr,
          CallJs,
          &tsfn) != napi_ok ||
      tsfn == nullptr) {
    ThrowError(env, "Failed to create shutdown callback");
    return nullptr;
  }
  g_state.tsfn = tsfn;

  if (!StartSignalHandlers(env)) {
    g_state.tsfn = nullptr;
    napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
    ThrowError(env, "Failed to install OpenHarmony shutdown handlers");
    return nullptr;
  }
  SubscribeCommonEvent();
  g_state.hook_installed = true;
  return BooleanValue(env, true);
}

napi_value RemoveWndProcHook(napi_env env, napi_callback_info info) {
  (void)info;
  if (!g_state.has_window) {
    ThrowError(env, "Should call setMainWindowHandle first");
    return nullptr;
  }
  if (!g_state.hook_installed) {
    return BooleanValue(env, false);
  }
  StopSignalHandlers();
  UnsubscribeCommonEvent();
  napi_threadsafe_function tsfn = g_state.tsfn;
  g_state.tsfn = nullptr;
  g_state.hook_installed = false;
  if (tsfn != nullptr) {
    napi_release_threadsafe_function(tsfn, napi_tsfn_release);
  }
  return BooleanValue(env, true);
}

napi_value AcquireShutdownBlock(napi_env env, napi_callback_info info) {
  napi_value value = nullptr;
  if (!ReadOneArgument(env, info, &value)) return nullptr;
  if (!HasType(env, value, napi_string)) {
    ThrowTypeError(env, "Expected first argument to be a string");
    return nullptr;
  }
  if (!g_state.has_window) {
    ThrowError(env, "Should call setMainWindowHandle first");
    return nullptr;
  }
  std::string reason;
  if (!ReadUtf8(env, value, reason)) {
    ThrowTypeError(env, "Expected first argument to be a string");
    return nullptr;
  }
  g_state.block_reason = std::move(reason);
  g_state.block_shutdown.store(true);
  return BooleanValue(env, true);
}

napi_value ReleaseShutdownBlock(napi_env env, napi_callback_info info) {
  (void)info;
  if (!g_state.has_window) {
    ThrowError(env, "Should call setMainWindowHandle first");
    return nullptr;
  }
  g_state.block_shutdown.store(false);
  g_state.block_reason.clear();
  return BooleanValue(env, true);
}

}  // namespace

NAPI_MODULE_INIT() {
  g_state.env = env;
  LoadCommonEventApi();
  napi_add_env_cleanup_hook(env, CleanupEnv, nullptr);

  napi_property_descriptor properties[] = {
      {"setMainWindowHandle", nullptr, SetMainWindowHandle, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"insertWndProcHook", nullptr, InsertWndProcHook, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"removeWndProcHook", nullptr, RemoveWndProcHook, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"acquireShutdownBlock", nullptr, AcquireShutdownBlock, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"releaseShutdownBlock", nullptr, ReleaseShutdownBlock, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_define_properties(
          env,
          exports,
          sizeof(properties) / sizeof(properties[0]),
          properties) != napi_ok) {
    ThrowError(env, "Failed to initialize OpenHarmony shutdown handler");
    return nullptr;
  }
  return exports;
}
