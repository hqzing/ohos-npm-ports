/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

#include "keymapping.h"
#include "string_conversion.h"
#include "common.h"

#include <dlfcn.h>
#include <multimodalinput/oh_input_manager.h>
#include <multimodalinput/oh_key_code.h>

#include <algorithm>
#include <cstring>
#include <mutex>
#include <set>
#include <string>
#include <utility>
#include <vector>

using namespace vscode_keyboard;

namespace {

typedef Input_Result (*GetDeviceIdsFunction)(int32_t *, int32_t, int32_t *);
typedef Input_Result (*GetKeyboardTypeFunction)(int32_t, int32_t *);
typedef Input_Result (*RegisterDeviceListenerFunction)(Input_DeviceListener *);
typedef Input_Result (*UnregisterDeviceListenerFunction)(Input_DeviceListener *);

template<typename T>
void LoadSymbol(void *library, const char *name, T *symbol) {
  void *address = dlsym(library, name);
  memcpy(symbol, &address, sizeof(address));
}

struct InputApi {
  void *library = nullptr;
  GetDeviceIdsFunction get_device_ids = nullptr;
  GetKeyboardTypeFunction get_keyboard_type = nullptr;
  RegisterDeviceListenerFunction register_listener = nullptr;
  UnregisterDeviceListenerFunction unregister_listener = nullptr;

  bool Available() const {
    return library && get_device_ids && get_keyboard_type && register_listener && unregister_listener;
  }
};

InputApi LoadInputApi() {
  const char *libraries[] = {"libohinput.so", "libohinput.z.so"};
  for (const char *library_name : libraries) {
    void *library = dlopen(library_name, RTLD_NOW | RTLD_LOCAL);
    if (!library) {
      continue;
    }
    InputApi api;
    api.library = library;
    LoadSymbol(library, "OH_Input_GetDeviceIds", &api.get_device_ids);
    LoadSymbol(library, "OH_Input_GetKeyboardType", &api.get_keyboard_type);
    LoadSymbol(library, "OH_Input_RegisterDeviceListener", &api.register_listener);
    LoadSymbol(library, "OH_Input_UnregisterDeviceListener", &api.unregister_listener);
    if (api.Available()) {
      return api;
    }
    dlclose(library);
  }
  return InputApi();
}

InputApi &GetInputApi() {
  static InputApi api = LoadInputApi();
  return api;
}

bool IsKeyboardType(int32_t keyboard_type) {
  return keyboard_type == KEYBOARD_TYPE_ALPHABETIC ||
         keyboard_type == KEYBOARD_TYPE_DIGITAL ||
         keyboard_type == KEYBOARD_TYPE_REMOTE_CONTROL ||
         keyboard_type == KEYBOARD_TYPE_UNKNOWN;
}

bool IsKeyboardDevice(int32_t device_id) {
  InputApi &api = GetInputApi();
  if (!api.Available()) {
    return false;
  }
  int32_t keyboard_type = KEYBOARD_TYPE_NONE;
  if (api.get_keyboard_type(device_id, &keyboard_type) != INPUT_SUCCESS) {
    return false;
  }
  return IsKeyboardType(keyboard_type);
}

std::set<int32_t> QueryKeyboardIds() {
  std::set<int32_t> keyboard_ids;
  InputApi &api = GetInputApi();
  if (!api.Available()) {
    return keyboard_ids;
  }
  int32_t device_ids[128] = {};
  int32_t count = 0;
  if (api.get_device_ids(device_ids, static_cast<int32_t>(sizeof(device_ids) / sizeof(device_ids[0])), &count) != INPUT_SUCCESS) {
    return keyboard_ids;
  }
  if (count > static_cast<int32_t>(sizeof(device_ids) / sizeof(device_ids[0]))) {
    count = static_cast<int32_t>(sizeof(device_ids) / sizeof(device_ids[0]));
  }
  for (int32_t index = 0; index < count; ++index) {
    if (IsKeyboardDevice(device_ids[index])) {
      keyboard_ids.insert(device_ids[index]);
    }
  }
  return keyboard_ids;
}

std::mutex g_listeners_mutex;
std::vector<vscode_keyboard::NotificationCallbackData *> g_listeners;
std::set<int32_t> g_keyboard_ids;
bool g_device_listener_registered = false;

void NotifyListeners() {
  std::lock_guard<std::mutex> lock(g_listeners_mutex);
  for (vscode_keyboard::NotificationCallbackData *data : g_listeners) {
    vscode_keyboard::InvokeNotificationCallback(data);
  }
}

void OnDeviceAdded(int32_t device_id) {
  if (!IsKeyboardDevice(device_id)) {
    return;
  }
  bool changed = false;
  {
    std::lock_guard<std::mutex> lock(g_listeners_mutex);
    changed = g_keyboard_ids.insert(device_id).second;
  }
  if (changed) {
    NotifyListeners();
  }
}

void OnDeviceRemoved(int32_t device_id) {
  bool changed = false;
  {
    std::lock_guard<std::mutex> lock(g_listeners_mutex);
    changed = g_keyboard_ids.erase(device_id) > 0;
  }
  if (changed) {
    NotifyListeners();
  }
}

Input_DeviceListener g_device_listener = {OnDeviceAdded, OnDeviceRemoved};

struct KeyCharPair {
  const char *code;
  const char *value;
  const char *with_shift;
};

const KeyCharPair kKeyCharPairs[] = {
  {"Enter", "\r", "\r"},
  {"Escape", "\x1b", "\x1b"},
  {"Backspace", "\b", "\b"},
  {"Tab", "\t", ""},
  {"Space", " ", " "},
  {"Minus", "-", "_"},
  {"Equal", "=", "+"},
  {"BracketLeft", "[", "{"},
  {"BracketRight", "]", "}"},
  {"Backslash", "\\", "|"},
  {"Semicolon", ";", ":"},
  {"Quote", "'", "\""},
  {"Backquote", "`", "~"},
  {"Comma", ",", "<"},
  {"Period", ".", ">"},
  {"Slash", "/", "?"},
  {"IntlBackslash", "\\", "|"},
  {"Digit1", "1", "!"},
  {"Digit2", "2", "@"},
  {"Digit3", "3", "#"},
  {"Digit4", "4", "$"},
  {"Digit5", "5", "%"},
  {"Digit6", "6", "^"},
  {"Digit7", "7", "&"},
  {"Digit8", "8", "*"},
  {"Digit9", "9", "("},
  {"Digit0", "0", ")"},
  {"NumpadDivide", "/", "/"},
  {"NumpadMultiply", "*", "*"},
  {"NumpadSubtract", "-", "-"},
  {"NumpadAdd", "+", "+"},
  {"NumpadEnter", "\r", "\r"},
  {"NumpadEqual", "=", "="},
  {"NumpadComma", ",", ","},
  {"Numpad0", "", "0"},
  {"Numpad1", "", "1"},
  {"Numpad2", "", "2"},
  {"Numpad3", "", "3"},
  {"Numpad4", "", "4"},
  {"Numpad5", "", "5"},
  {"Numpad6", "", "6"},
  {"Numpad7", "", "7"},
  {"Numpad8", "", "8"},
  {"Numpad9", "", "9"},
  {"NumpadDecimal", "", "."},
};

std::pair<std::string, std::string> GetUsKeyChars(const char *code) {
  if (code[0] == 'K' && code[1] == 'e' && code[2] == 'y' &&
      code[3] >= 'A' && code[3] <= 'Z' && code[4] == '\0') {
    const char lower = static_cast<char>(code[3] - 'A' + 'a');
    return std::make_pair(std::string(1, lower), std::string(1, code[3]));
  }
  for (const KeyCharPair &pair : kKeyCharPairs) {
    if (strcmp(pair.code, code) == 0) {
      return std::make_pair(std::string(pair.value), std::string(pair.with_shift));
    }
  }
  return std::make_pair(std::string(), std::string());
}

struct OpenHarmonyKeycodeEntry {
  uint32_t usb_keycode;
  int native_keycode;
  const char *code;
};

#define DOM_CODE(usb, evdev, xkb, win, mac, code, id) {usb, xkb, code}
#define DOM_CODE_DECLARATION static const OpenHarmonyKeycodeEntry kOpenHarmonyKeycodeMap[] =
#include "../deps/chromium/dom_code_data.inc"
#undef DOM_CODE
#undef DOM_CODE_DECLARATION

napi_value CreateOpenHarmonyKeyMap(napi_env env) {
  napi_value result;
  NAPI_CALL(env, napi_create_object(env, &result));

  const size_t count = sizeof(kOpenHarmonyKeycodeMap) / sizeof(kOpenHarmonyKeycodeMap[0]);
  for (size_t index = 0; index < count; ++index) {
    const char *code = kOpenHarmonyKeycodeMap[index].code;
    if (!code || kOpenHarmonyKeycodeMap[index].native_keycode <= 0) {
      continue;
    }
    std::pair<std::string, std::string> chars = GetUsKeyChars(code);
    napi_value entry;
    NAPI_CALL(env, napi_create_object(env, &entry));
    NAPI_CALL(env, napi_set_named_property_string_utf8(env, entry, "value", chars.first.c_str()));
    NAPI_CALL(env, napi_set_named_property_string_utf8(env, entry, "withShift", chars.second.c_str()));
    NAPI_CALL(env, napi_set_named_property_string_utf8(env, entry, "withAltGr", chars.first.c_str()));
    NAPI_CALL(env, napi_set_named_property_string_utf8(env, entry, "withShiftAltGr", chars.second.c_str()));
    NAPI_CALL(env, napi_set_named_property_string_utf8(env, entry, "withLevel5", chars.first.c_str()));
    NAPI_CALL(env, napi_set_named_property_string_utf8(env, entry, "withLevel3Level5", chars.first.c_str()));
    NAPI_CALL(env, napi_set_named_property(env, result, code, entry));
  }
  return result;
}

napi_value CreateOpenHarmonyLayoutInfo(napi_env env) {
  napi_value result;
  NAPI_CALL(env, napi_create_object(env, &result));
  NAPI_CALL(env, napi_set_named_property_string_utf8(env, result, "model", "pc105"));
  NAPI_CALL(env, napi_set_named_property_int32(env, result, "group", 0));
  NAPI_CALL(env, napi_set_named_property_string_utf8(env, result, "layout", "us"));
  NAPI_CALL(env, napi_set_named_property_string_utf8(env, result, "variant", ""));
  NAPI_CALL(env, napi_set_named_property_string_utf8(env, result, "options", ""));
  NAPI_CALL(env, napi_set_named_property_string_utf8(env, result, "rules", "evdev"));
  return result;
}

} // namespace

namespace vscode_keyboard {

napi_value GetKeyMapImpl(napi_env env, napi_callback_info info) {
  return CreateOpenHarmonyKeyMap(env);
}

napi_value GetCurrentKeyboardLayoutImpl(napi_env env, napi_callback_info info) {
  return CreateOpenHarmonyLayoutInfo(env);
}

napi_value GetKeyboardLayoutsImpl(napi_env env, napi_callback_info info) {
  napi_value result;
  NAPI_CALL(env, napi_create_array(env, &result));
  napi_value layout_info = CreateOpenHarmonyLayoutInfo(env);
  if (!layout_info) {
    return nullptr;
  }
  napi_value mapping = CreateOpenHarmonyKeyMap(env);
  if (!mapping) {
    return nullptr;
  }
  napi_value entry;
  NAPI_CALL(env, napi_create_object(env, &entry));
  NAPI_CALL(env, napi_set_named_property(env, entry, "info", layout_info));
  NAPI_CALL(env, napi_set_named_property(env, entry, "mapping", mapping));
  NAPI_CALL(env, napi_set_element(env, result, 0, entry));
  return result;
}

napi_value GetKeyboardBackendsImpl(napi_env env, napi_callback_info info) {
  return napi_fetch_undefined(env);
}

napi_value IsISOKeyboardImpl(napi_env env, napi_callback_info info) {
  return napi_fetch_undefined(env);
}

void RegisterKeyboardLayoutChangeListenerImpl(NotificationCallbackData *data) {
  InputApi &api = GetInputApi();
  if (!api.Available()) {
    return;
  }
  std::lock_guard<std::mutex> lock(g_listeners_mutex);
  if (std::find(g_listeners.begin(), g_listeners.end(), data) == g_listeners.end()) {
    g_listeners.push_back(data);
  }
  if (!g_device_listener_registered) {
    g_keyboard_ids = QueryKeyboardIds();
    if (api.register_listener(&g_device_listener) == INPUT_SUCCESS) {
      g_device_listener_registered = true;
    } else {
      g_listeners.erase(std::remove(g_listeners.begin(), g_listeners.end(), data), g_listeners.end());
    }
  }
}

bool CanRegisterKeyboardLayoutChangeListener() {
  return GetInputApi().Available();
}

void DisposeKeyboardLayoutChangeListenerImpl(NotificationCallbackData *data) {
  InputApi &api = GetInputApi();
  std::lock_guard<std::mutex> lock(g_listeners_mutex);
  g_listeners.erase(std::remove(g_listeners.begin(), g_listeners.end(), data), g_listeners.end());
  if (g_listeners.empty() && g_device_listener_registered) {
    if (api.unregister_listener) {
      api.unregister_listener(&g_device_listener);
    }
    g_device_listener_registered = false;
    g_keyboard_ids.clear();
  }
}

} // namespace vscode_keyboard
