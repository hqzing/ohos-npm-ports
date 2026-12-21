#define _POSIX_C_SOURCE 200809L

/* libUIOHook OpenHarmony backend using the multimodal Input Kit NDK.
 *
 * The desktop X11 backend depends on XRecord and XTest, neither of which is
 * available on OpenHarmony. This backend monitors physical input through
 * libohinput.so and injects events with the Input Kit injection APIs. The
 * library is loaded with dlopen so the addon still loads on systems where the
 * Input Kit shared library is absent, and start() reports a specific error.
 */

#include <dlfcn.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* The OpenHarmony header forward declares struct OH_PixelmapNative but uses
 * the typedef earlier in C mode; provide it before including the header. */
typedef struct OH_PixelmapNative OH_PixelmapNative;
#include <multimodalinput/oh_input_manager.h>

#include <uiohook.h>
#include "logger.h"

typedef Input_Result (*add_key_event_monitor_fn)(Input_KeyEventCallback);
typedef Input_Result (*remove_key_event_monitor_fn)(Input_KeyEventCallback);
typedef Input_Result (*add_mouse_event_monitor_fn)(Input_MouseEventCallback);
typedef Input_Result (*remove_mouse_event_monitor_fn)(Input_MouseEventCallback);
typedef Input_Result (*add_axis_event_monitor_fn)(InputEvent_AxisEventType, Input_AxisEventCallback);
typedef Input_Result (*remove_axis_event_monitor_fn)(InputEvent_AxisEventType, Input_AxisEventCallback);

typedef int32_t (*get_key_event_action_fn)(const Input_KeyEvent *);
typedef int32_t (*get_key_event_key_code_fn)(const Input_KeyEvent *);
typedef int64_t (*get_key_event_action_time_fn)(const Input_KeyEvent *);
typedef int32_t (*get_mouse_event_action_fn)(const Input_MouseEvent *);
typedef int32_t (*get_mouse_event_display_x_fn)(const Input_MouseEvent *);
typedef int32_t (*get_mouse_event_display_y_fn)(const Input_MouseEvent *);
typedef int32_t (*get_mouse_event_button_fn)(const Input_MouseEvent *);
typedef int64_t (*get_mouse_event_action_time_fn)(const Input_MouseEvent *);
typedef Input_Result (*get_axis_event_action_fn)(const Input_AxisEvent *, InputEvent_AxisAction *);
typedef Input_Result (*get_axis_event_action_time_fn)(const Input_AxisEvent *, int64_t *);
typedef Input_Result (*get_axis_event_display_x_fn)(const Input_AxisEvent *, float *);
typedef Input_Result (*get_axis_event_display_y_fn)(const Input_AxisEvent *, float *);
typedef Input_Result (*get_axis_event_axis_value_fn)(const Input_AxisEvent *, InputEvent_AxisType, double *);

typedef int32_t (*inject_key_event_fn)(const Input_KeyEvent *);
typedef int32_t (*inject_mouse_event_fn)(const Input_MouseEvent *);
typedef Input_KeyEvent *(*create_key_event_fn)(void);
typedef void (*destroy_key_event_fn)(Input_KeyEvent **);
typedef void (*set_key_event_action_fn)(Input_KeyEvent *, int32_t);
typedef void (*set_key_event_keycode_fn)(Input_KeyEvent *, int32_t);
typedef Input_MouseEvent *(*create_mouse_event_fn)(void);
typedef void (*destroy_mouse_event_fn)(Input_MouseEvent **);
typedef void (*set_mouse_event_action_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_display_x_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_display_y_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_button_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_axis_type_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_axis_value_fn)(Input_MouseEvent *, float);

typedef struct InputApi {
    void *library;
    add_key_event_monitor_fn add_key_event_monitor;
    remove_key_event_monitor_fn remove_key_event_monitor;
    add_mouse_event_monitor_fn add_mouse_event_monitor;
    remove_mouse_event_monitor_fn remove_mouse_event_monitor;
    add_axis_event_monitor_fn add_axis_event_monitor;
    remove_axis_event_monitor_fn remove_axis_event_monitor;

    get_key_event_action_fn get_key_event_action;
    get_key_event_key_code_fn get_key_event_key_code;
    get_key_event_action_time_fn get_key_event_action_time;
    get_mouse_event_action_fn get_mouse_event_action;
    get_mouse_event_display_x_fn get_mouse_event_display_x;
    get_mouse_event_display_y_fn get_mouse_event_display_y;
    get_mouse_event_button_fn get_mouse_event_button;
    get_mouse_event_action_time_fn get_mouse_event_action_time;
    get_axis_event_action_fn get_axis_event_action;
    get_axis_event_action_time_fn get_axis_event_action_time;
    get_axis_event_display_x_fn get_axis_event_display_x;
    get_axis_event_display_y_fn get_axis_event_display_y;
    get_axis_event_axis_value_fn get_axis_event_axis_value;

    inject_key_event_fn inject_key_event;
    inject_mouse_event_fn inject_mouse_event;
    create_key_event_fn create_key_event;
    destroy_key_event_fn destroy_key_event;
    set_key_event_action_fn set_key_event_action;
    set_key_event_keycode_fn set_key_event_keycode;
    create_mouse_event_fn create_mouse_event;
    destroy_mouse_event_fn destroy_mouse_event;
    set_mouse_event_action_fn set_mouse_event_action;
    set_mouse_event_display_x_fn set_mouse_event_display_x;
    set_mouse_event_display_y_fn set_mouse_event_display_y;
    set_mouse_event_button_fn set_mouse_event_button;
    set_mouse_event_axis_type_fn set_mouse_event_axis_type;
    set_mouse_event_axis_value_fn set_mouse_event_axis_value;
} InputApi;

static pthread_once_t api_once = PTHREAD_ONCE_INIT;
static InputApi input_api;
static bool input_api_available = false;

/* POSIX guarantees that the dlsym result can be converted to the function
 * pointer type; memcpy avoids the ISO C object-to-function cast diagnostic. */
static void load_symbol(void *library, const char *name, void *destination) {
    void *symbol = dlsym(library, name);
    memcpy(destination, &symbol, sizeof(symbol));
}

static bool input_api_complete(const InputApi *api) {
    return api->add_key_event_monitor != NULL &&
           api->remove_key_event_monitor != NULL &&
           api->add_mouse_event_monitor != NULL &&
           api->remove_mouse_event_monitor != NULL &&
           api->add_axis_event_monitor != NULL &&
           api->remove_axis_event_monitor != NULL &&
           api->get_key_event_action != NULL &&
           api->get_key_event_key_code != NULL &&
           api->get_key_event_action_time != NULL &&
           api->get_mouse_event_action != NULL &&
           api->get_mouse_event_display_x != NULL &&
           api->get_mouse_event_display_y != NULL &&
           api->get_mouse_event_button != NULL &&
           api->get_mouse_event_action_time != NULL &&
           api->get_axis_event_action != NULL &&
           api->get_axis_event_action_time != NULL &&
           api->get_axis_event_display_x != NULL &&
           api->get_axis_event_display_y != NULL &&
           api->get_axis_event_axis_value != NULL &&
           api->inject_key_event != NULL &&
           api->inject_mouse_event != NULL &&
           api->create_key_event != NULL &&
           api->destroy_key_event != NULL &&
           api->set_key_event_action != NULL &&
           api->set_key_event_keycode != NULL &&
           api->create_mouse_event != NULL &&
           api->destroy_mouse_event != NULL &&
           api->set_mouse_event_action != NULL &&
           api->set_mouse_event_display_x != NULL &&
           api->set_mouse_event_display_y != NULL &&
           api->set_mouse_event_button != NULL &&
           api->set_mouse_event_axis_type != NULL &&
           api->set_mouse_event_axis_value != NULL;
}

static void load_input_api_once(void) {
    const char *library_names[] = {"libohinput.so", "libohinput.z.so"};
    const size_t library_count = sizeof(library_names) / sizeof(library_names[0]);

    for (size_t index = 0; index < library_count; index++) {
        void *library = dlopen(library_names[index], RTLD_NOW | RTLD_LOCAL);
        if (library == NULL) {
            continue;
        }

        InputApi candidate;
        memset(&candidate, 0, sizeof(candidate));
        candidate.library = library;
        load_symbol(library, "OH_Input_AddKeyEventMonitor", &candidate.add_key_event_monitor);
        load_symbol(library, "OH_Input_RemoveKeyEventMonitor", &candidate.remove_key_event_monitor);
        load_symbol(library, "OH_Input_AddMouseEventMonitor", &candidate.add_mouse_event_monitor);
        load_symbol(library, "OH_Input_RemoveMouseEventMonitor", &candidate.remove_mouse_event_monitor);
        load_symbol(library, "OH_Input_AddAxisEventMonitor", &candidate.add_axis_event_monitor);
        load_symbol(library, "OH_Input_RemoveAxisEventMonitor", &candidate.remove_axis_event_monitor);
        load_symbol(library, "OH_Input_GetKeyEventAction", &candidate.get_key_event_action);
        load_symbol(library, "OH_Input_GetKeyEventKeyCode", &candidate.get_key_event_key_code);
        load_symbol(library, "OH_Input_GetKeyEventActionTime", &candidate.get_key_event_action_time);
        load_symbol(library, "OH_Input_GetMouseEventAction", &candidate.get_mouse_event_action);
        load_symbol(library, "OH_Input_GetMouseEventDisplayX", &candidate.get_mouse_event_display_x);
        load_symbol(library, "OH_Input_GetMouseEventDisplayY", &candidate.get_mouse_event_display_y);
        load_symbol(library, "OH_Input_GetMouseEventButton", &candidate.get_mouse_event_button);
        load_symbol(library, "OH_Input_GetMouseEventActionTime", &candidate.get_mouse_event_action_time);
        load_symbol(library, "OH_Input_GetAxisEventAction", &candidate.get_axis_event_action);
        load_symbol(library, "OH_Input_GetAxisEventActionTime", &candidate.get_axis_event_action_time);
        load_symbol(library, "OH_Input_GetAxisEventDisplayX", &candidate.get_axis_event_display_x);
        load_symbol(library, "OH_Input_GetAxisEventDisplayY", &candidate.get_axis_event_display_y);
        load_symbol(library, "OH_Input_GetAxisEventAxisValue", &candidate.get_axis_event_axis_value);
        load_symbol(library, "OH_Input_InjectKeyEvent", &candidate.inject_key_event);
        load_symbol(library, "OH_Input_InjectMouseEvent", &candidate.inject_mouse_event);
        load_symbol(library, "OH_Input_CreateKeyEvent", &candidate.create_key_event);
        load_symbol(library, "OH_Input_DestroyKeyEvent", &candidate.destroy_key_event);
        load_symbol(library, "OH_Input_SetKeyEventAction", &candidate.set_key_event_action);
        load_symbol(library, "OH_Input_SetKeyEventKeyCode", &candidate.set_key_event_keycode);
        load_symbol(library, "OH_Input_CreateMouseEvent", &candidate.create_mouse_event);
        load_symbol(library, "OH_Input_DestroyMouseEvent", &candidate.destroy_mouse_event);
        load_symbol(library, "OH_Input_SetMouseEventAction", &candidate.set_mouse_event_action);
        load_symbol(library, "OH_Input_SetMouseEventDisplayX", &candidate.set_mouse_event_display_x);
        load_symbol(library, "OH_Input_SetMouseEventDisplayY", &candidate.set_mouse_event_display_y);
        load_symbol(library, "OH_Input_SetMouseEventButton", &candidate.set_mouse_event_button);
        load_symbol(library, "OH_Input_SetMouseEventAxisType", &candidate.set_mouse_event_axis_type);
        load_symbol(library, "OH_Input_SetMouseEventAxisValue", &candidate.set_mouse_event_axis_value);

        if (input_api_complete(&candidate)) {
            input_api = candidate;
            input_api_available = true;
            return;
        }
        dlclose(library);
    }
}

static InputApi *get_input_api(void) {
    pthread_once(&api_once, load_input_api_once);
    return input_api_available ? &input_api : NULL;
}

typedef struct KeyMapping {
    int32_t oh_keycode;
    uint16_t virtual_keycode;
} KeyMapping;

static const KeyMapping key_mappings[] = {
    {KEYCODE_ESCAPE, VC_ESCAPE},
    {KEYCODE_F1, VC_F1},
    {KEYCODE_F2, VC_F2},
    {KEYCODE_F3, VC_F3},
    {KEYCODE_F4, VC_F4},
    {KEYCODE_F5, VC_F5},
    {KEYCODE_F6, VC_F6},
    {KEYCODE_F7, VC_F7},
    {KEYCODE_F8, VC_F8},
    {KEYCODE_F9, VC_F9},
    {KEYCODE_F10, VC_F10},
    {KEYCODE_F11, VC_F11},
    {KEYCODE_F12, VC_F12},
    {KEYCODE_F13, VC_F13},
    {KEYCODE_F14, VC_F14},
    {KEYCODE_F15, VC_F15},
    {KEYCODE_F16, VC_F16},
    {KEYCODE_F17, VC_F17},
    {KEYCODE_F18, VC_F18},
    {KEYCODE_F19, VC_F19},
    {KEYCODE_F20, VC_F20},
    {KEYCODE_F21, VC_F21},
    {KEYCODE_F22, VC_F22},
    {KEYCODE_F23, VC_F23},
    {KEYCODE_F24, VC_F24},
    {KEYCODE_GRAVE, VC_BACKQUOTE},
    {KEYCODE_0, VC_0},
    {KEYCODE_1, VC_1},
    {KEYCODE_2, VC_2},
    {KEYCODE_3, VC_3},
    {KEYCODE_4, VC_4},
    {KEYCODE_5, VC_5},
    {KEYCODE_6, VC_6},
    {KEYCODE_7, VC_7},
    {KEYCODE_8, VC_8},
    {KEYCODE_9, VC_9},
    {KEYCODE_MINUS, VC_MINUS},
    {KEYCODE_EQUALS, VC_EQUALS},
    {KEYCODE_DEL, VC_BACKSPACE},
    {KEYCODE_TAB, VC_TAB},
    {KEYCODE_CAPS_LOCK, VC_CAPS_LOCK},
    {KEYCODE_A, VC_A},
    {KEYCODE_B, VC_B},
    {KEYCODE_C, VC_C},
    {KEYCODE_D, VC_D},
    {KEYCODE_E, VC_E},
    {KEYCODE_F, VC_F},
    {KEYCODE_G, VC_G},
    {KEYCODE_H, VC_H},
    {KEYCODE_I, VC_I},
    {KEYCODE_J, VC_J},
    {KEYCODE_K, VC_K},
    {KEYCODE_L, VC_L},
    {KEYCODE_M, VC_M},
    {KEYCODE_N, VC_N},
    {KEYCODE_O, VC_O},
    {KEYCODE_P, VC_P},
    {KEYCODE_Q, VC_Q},
    {KEYCODE_R, VC_R},
    {KEYCODE_S, VC_S},
    {KEYCODE_T, VC_T},
    {KEYCODE_U, VC_U},
    {KEYCODE_V, VC_V},
    {KEYCODE_W, VC_W},
    {KEYCODE_X, VC_X},
    {KEYCODE_Y, VC_Y},
    {KEYCODE_Z, VC_Z},
    {KEYCODE_LEFT_BRACKET, VC_OPEN_BRACKET},
    {KEYCODE_RIGHT_BRACKET, VC_CLOSE_BRACKET},
    {KEYCODE_BACKSLASH, VC_BACK_SLASH},
    {KEYCODE_SEMICOLON, VC_SEMICOLON},
    {KEYCODE_APOSTROPHE, VC_QUOTE},
    {KEYCODE_ENTER, VC_ENTER},
    {KEYCODE_COMMA, VC_COMMA},
    {KEYCODE_PERIOD, VC_PERIOD},
    {KEYCODE_SLASH, VC_SLASH},
    {KEYCODE_SPACE, VC_SPACE},
    {KEYCODE_SYSRQ, VC_PRINTSCREEN},
    {KEYCODE_SCROLL_LOCK, VC_SCROLL_LOCK},
    {KEYCODE_BREAK, VC_PAUSE},
    {KEYCODE_INSERT, VC_INSERT},
    {KEYCODE_FORWARD_DEL, VC_DELETE},
    {KEYCODE_MOVE_HOME, VC_HOME},
    {KEYCODE_MOVE_END, VC_END},
    {KEYCODE_PAGE_UP, VC_PAGE_UP},
    {KEYCODE_PAGE_DOWN, VC_PAGE_DOWN},
    {KEYCODE_DPAD_UP, VC_UP},
    {KEYCODE_DPAD_LEFT, VC_LEFT},
    {KEYCODE_DPAD_RIGHT, VC_RIGHT},
    {KEYCODE_DPAD_DOWN, VC_DOWN},
    {KEYCODE_NUM_LOCK, VC_NUM_LOCK},
    {KEYCODE_NUMPAD_DIVIDE, VC_KP_DIVIDE},
    {KEYCODE_NUMPAD_MULTIPLY, VC_KP_MULTIPLY},
    {KEYCODE_NUMPAD_SUBTRACT, VC_KP_SUBTRACT},
    {KEYCODE_NUMPAD_ADD, VC_KP_ADD},
    {KEYCODE_NUMPAD_ENTER, VC_KP_ENTER},
    {KEYCODE_NUMPAD_DOT, VC_KP_SEPARATOR},
    {KEYCODE_NUMPAD_COMMA, VC_KP_COMMA},
    {KEYCODE_NUMPAD_EQUALS, VC_KP_EQUALS},
    {KEYCODE_NUMPAD_0, VC_KP_0},
    {KEYCODE_NUMPAD_1, VC_KP_1},
    {KEYCODE_NUMPAD_1, VC_KP_END},
    {KEYCODE_NUMPAD_2, VC_KP_2},
    {KEYCODE_NUMPAD_2, VC_KP_DOWN},
    {KEYCODE_NUMPAD_3, VC_KP_3},
    {KEYCODE_NUMPAD_3, VC_KP_PAGE_DOWN},
    {KEYCODE_NUMPAD_4, VC_KP_4},
    {KEYCODE_NUMPAD_4, VC_KP_LEFT},
    {KEYCODE_NUMPAD_5, VC_KP_5},
    {KEYCODE_NUMPAD_5, VC_KP_CLEAR},
    {KEYCODE_NUMPAD_6, VC_KP_6},
    {KEYCODE_NUMPAD_6, VC_KP_RIGHT},
    {KEYCODE_NUMPAD_7, VC_KP_7},
    {KEYCODE_NUMPAD_7, VC_KP_HOME},
    {KEYCODE_NUMPAD_8, VC_KP_8},
    {KEYCODE_NUMPAD_8, VC_KP_UP},
    {KEYCODE_NUMPAD_9, VC_KP_9},
    {KEYCODE_NUMPAD_9, VC_KP_PAGE_UP},
    {KEYCODE_NUMPAD_0, VC_KP_INSERT},
    {KEYCODE_NUMPAD_DOT, VC_KP_DELETE},
    {KEYCODE_SHIFT_LEFT, VC_SHIFT_L},
    {KEYCODE_SHIFT_RIGHT, VC_SHIFT_R},
    {KEYCODE_CTRL_LEFT, VC_CONTROL_L},
    {KEYCODE_CTRL_RIGHT, VC_CONTROL_R},
    {KEYCODE_ALT_LEFT, VC_ALT_L},
    {KEYCODE_ALT_RIGHT, VC_ALT_R},
    {KEYCODE_META_LEFT, VC_META_L},
    {KEYCODE_META_RIGHT, VC_META_R},
    {KEYCODE_MENU, VC_CONTEXT_MENU},
    {KEYCODE_APPSELECT, VC_CONTEXT_MENU},
    {KEYCODE_VOLUME_MUTE, VC_VOLUME_MUTE},
    {KEYCODE_VOLUME_UP, VC_VOLUME_UP},
    {KEYCODE_VOLUME_DOWN, VC_VOLUME_DOWN},
    {KEYCODE_POWER, VC_POWER},
    {KEYCODE_SLEEP, VC_SLEEP},
    {KEYCODE_WAKEUP, VC_WAKE},
    {KEYCODE_MEDIA_PLAY, VC_MEDIA_PLAY},
    {KEYCODE_MEDIA_STOP, VC_MEDIA_STOP},
    {KEYCODE_MEDIA_NEXT, VC_MEDIA_NEXT},
    {KEYCODE_MEDIA_PREVIOUS, VC_MEDIA_PREVIOUS},
    {KEYCODE_MEDIA_EJECT, VC_MEDIA_EJECT},
    {KEYCODE_ENVELOPE, VC_APP_MAIL},
    {KEYCODE_EXPLORER, VC_BROWSER_HOME},
    {KEYCODE_CALC, VC_APP_CALCULATOR},
    {KEYCODE_YEN, VC_YEN},
};

static uint16_t map_oh_keycode(int32_t oh_keycode) {
    const size_t mapping_count = sizeof(key_mappings) / sizeof(key_mappings[0]);
    for (size_t index = 0; index < mapping_count; index++) {
        if (key_mappings[index].oh_keycode == oh_keycode) {
            return key_mappings[index].virtual_keycode;
        }
    }
    return VC_UNDEFINED;
}

static int32_t map_virtual_keycode(uint16_t virtual_keycode) {
    const size_t mapping_count = sizeof(key_mappings) / sizeof(key_mappings[0]);
    for (size_t index = 0; index < mapping_count; index++) {
        if (key_mappings[index].virtual_keycode == virtual_keycode) {
            return key_mappings[index].oh_keycode;
        }
    }
    return KEYCODE_UNKNOWN;
}

static uint16_t apply_numlock(uint16_t virtual_keycode, uint16_t mask) {
    if ((mask & MASK_NUM_LOCK) != 0) {
        return virtual_keycode;
    }
    switch (virtual_keycode) {
        case VC_KP_SEPARATOR:
        case VC_KP_1:
        case VC_KP_2:
        case VC_KP_3:
        case VC_KP_4:
        case VC_KP_5:
        case VC_KP_6:
        case VC_KP_7:
        case VC_KP_8:
        case VC_KP_9:
            return (uint16_t)(virtual_keycode | 0xEE00);
        default:
            return virtual_keycode;
    }
}

static uint16_t button_for_oh_button(int32_t oh_button) {
    switch (oh_button) {
        case MOUSE_BUTTON_LEFT:
            return MOUSE_BUTTON1;
        case MOUSE_BUTTON_RIGHT:
            return MOUSE_BUTTON2;
        case MOUSE_BUTTON_MIDDLE:
            return MOUSE_BUTTON3;
        case MOUSE_BUTTON_BACK:
            return MOUSE_BUTTON4;
        case MOUSE_BUTTON_FORWARD:
            return MOUSE_BUTTON5;
        default:
            return MOUSE_NOBUTTON;
    }
}

static int32_t oh_button_for_button(uint16_t button) {
    switch (button) {
        case MOUSE_BUTTON1:
            return MOUSE_BUTTON_LEFT;
        case MOUSE_BUTTON2:
            return MOUSE_BUTTON_RIGHT;
        case MOUSE_BUTTON3:
            return MOUSE_BUTTON_MIDDLE;
        case MOUSE_BUTTON4:
            return MOUSE_BUTTON_BACK;
        case MOUSE_BUTTON5:
            return MOUSE_BUTTON_FORWARD;
        default:
            return MOUSE_BUTTON_NONE;
    }
}

static uint16_t button_mask(uint16_t button) {
    switch (button) {
        case MOUSE_BUTTON1:
            return MASK_BUTTON1;
        case MOUSE_BUTTON2:
            return MASK_BUTTON2;
        case MOUSE_BUTTON3:
            return MASK_BUTTON3;
        case MOUSE_BUTTON4:
            return MASK_BUTTON4;
        case MOUSE_BUTTON5:
            return MASK_BUTTON5;
        default:
            return 0;
    }
}

static void update_key_modifier(uint16_t virtual_keycode, uint16_t *mask, bool pressed) {
    uint16_t flag = 0;
    switch (virtual_keycode) {
        case VC_SHIFT_L:
            flag = MASK_SHIFT_L;
            break;
        case VC_SHIFT_R:
            flag = MASK_SHIFT_R;
            break;
        case VC_CONTROL_L:
            flag = MASK_CTRL_L;
            break;
        case VC_CONTROL_R:
            flag = MASK_CTRL_R;
            break;
        case VC_ALT_L:
            flag = MASK_ALT_L;
            break;
        case VC_ALT_R:
            flag = MASK_ALT_R;
            break;
        case VC_META_L:
            flag = MASK_META_L;
            break;
        case VC_META_R:
            flag = MASK_META_R;
            break;
        default:
            return;
    }
    if (pressed) {
        *mask |= flag;
    } else {
        *mask &= (uint16_t)~flag;
    }
}

static uint64_t monotonic_milliseconds(void) {
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) {
        return 0;
    }
    return (uint64_t)now.tv_sec * 1000ULL + (uint64_t)(now.tv_nsec / 1000000L);
}

static uint64_t event_time_milliseconds(int64_t action_time_microseconds) {
    if (action_time_microseconds > 0) {
        return (uint64_t)action_time_microseconds / 1000ULL;
    }
    return monotonic_milliseconds();
}

static double absolute_double(double value) {
    return value < 0.0 ? -value : value;
}

static pthread_mutex_t state_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t stop_condition = PTHREAD_COND_INITIALIZER;
static bool accept_events = false;
static bool hook_running = false;
static bool stop_requested = false;
static bool mouse_monitor_registered = false;
static bool axis_monitor_registered = false;
static bool key_monitor_registered = false;
static dispatcher_t dispatcher = NULL;
static uint16_t modifier_mask = 0;
static bool mouse_dragged = false;
static uint16_t click_button = MOUSE_NOBUTTON;
static uint16_t click_count = 0;
static uint64_t click_time = 0;
static bool axis_sequence_active = false;
static double last_axis_vertical = 0.0;
static double last_axis_horizontal = 0.0;

static void dispatch_event(uiohook_event *event) {
    if (dispatcher != NULL) {
        dispatcher(event);
    } else {
        logger(LOG_LEVEL_WARN, "%s [%u]: No dispatch callback set!\n",
               __FUNCTION__, __LINE__);
    }
}

static void openharmony_key_callback(const Input_KeyEvent *key_event) {
    if (key_event == NULL) {
        return;
    }
    InputApi *api = get_input_api();
    if (api == NULL) {
        return;
    }

    int32_t action = api->get_key_event_action(key_event);
    int32_t oh_keycode = api->get_key_event_key_code(key_event);
    uint16_t virtual_keycode = map_oh_keycode(oh_keycode);
    if (virtual_keycode == VC_UNDEFINED) {
        logger(LOG_LEVEL_DEBUG, "%s [%u]: Ignoring unmapped key code %d.\n",
               __FUNCTION__, __LINE__, oh_keycode);
        return;
    }

    uint64_t timestamp = event_time_milliseconds(api->get_key_event_action_time(key_event));
    uiohook_event event;
    memset(&event, 0, sizeof(event));
    bool accepted = false;

    pthread_mutex_lock(&state_mutex);
    if (accept_events) {
        bool pressed = action == KEY_ACTION_DOWN;
        if (pressed) {
            update_key_modifier(virtual_keycode, &modifier_mask, true);
            if (virtual_keycode == VC_CAPS_LOCK) {
                modifier_mask ^= MASK_CAPS_LOCK;
            } else if (virtual_keycode == VC_NUM_LOCK) {
                modifier_mask ^= MASK_NUM_LOCK;
            } else if (virtual_keycode == VC_SCROLL_LOCK) {
                modifier_mask ^= MASK_SCROLL_LOCK;
            }
        } else {
            update_key_modifier(virtual_keycode, &modifier_mask, false);
        }

        uint16_t reported_keycode = apply_numlock(virtual_keycode, modifier_mask);
        event.type = pressed ? EVENT_KEY_PRESSED : EVENT_KEY_RELEASED;
        event.time = timestamp;
        event.mask = modifier_mask;
        event.data.keyboard.keycode = reported_keycode;
        event.data.keyboard.rawcode = (uint16_t)oh_keycode;
        event.data.keyboard.keychar = CHAR_UNDEFINED;
        accepted = true;
    }
    pthread_mutex_unlock(&state_mutex);

    if (accepted) {
        dispatch_event(&event);
    }
}

static void openharmony_mouse_callback(const Input_MouseEvent *mouse_event) {
    if (mouse_event == NULL) {
        return;
    }
    InputApi *api = get_input_api();
    if (api == NULL) {
        return;
    }

    int32_t action = api->get_mouse_event_action(mouse_event);
    int32_t x = api->get_mouse_event_display_x(mouse_event);
    int32_t y = api->get_mouse_event_display_y(mouse_event);
    int32_t oh_button = api->get_mouse_event_button(mouse_event);
    uint64_t timestamp = event_time_milliseconds(api->get_mouse_event_action_time(mouse_event));
    uiohook_event events[2];
    memset(events, 0, sizeof(events));
    int event_count = 0;

    pthread_mutex_lock(&state_mutex);
    if (accept_events) {
        if (action == MOUSE_ACTION_MOVE) {
            if (click_count != 0 && timestamp > click_time &&
                timestamp - click_time > 200ULL) {
                click_count = 0;
            }
            mouse_dragged = (modifier_mask & 0x1F00) != 0;
            events[0].type = mouse_dragged ? EVENT_MOUSE_DRAGGED : EVENT_MOUSE_MOVED;
            events[0].time = timestamp;
            events[0].mask = modifier_mask;
            events[0].data.mouse.button = MOUSE_NOBUTTON;
            events[0].data.mouse.clicks = click_count;
            events[0].data.mouse.x = (int16_t)x;
            events[0].data.mouse.y = (int16_t)y;
            event_count = 1;
        } else if (action == MOUSE_ACTION_BUTTON_DOWN) {
            uint16_t button = button_for_oh_button(oh_button);
            if (button == MOUSE_NOBUTTON) {
                pthread_mutex_unlock(&state_mutex);
                return;
            }
            if (button == click_button && timestamp >= click_time &&
                timestamp - click_time <= 200ULL) {
                if (click_count < UINT16_MAX) {
                    click_count++;
                }
            } else {
                click_count = 1;
                click_button = button;
            }
            click_time = timestamp;
            mouse_dragged = false;
            modifier_mask |= button_mask(button);
            events[0].type = EVENT_MOUSE_PRESSED;
            events[0].time = timestamp;
            events[0].mask = modifier_mask;
            events[0].data.mouse.button = button;
            events[0].data.mouse.clicks = click_count;
            events[0].data.mouse.x = (int16_t)x;
            events[0].data.mouse.y = (int16_t)y;
            event_count = 1;
        } else if (action == MOUSE_ACTION_BUTTON_UP) {
            uint16_t button = button_for_oh_button(oh_button);
            if (button == MOUSE_NOBUTTON) {
                pthread_mutex_unlock(&state_mutex);
                return;
            }
            modifier_mask &= (uint16_t)~button_mask(button);
            events[0].type = EVENT_MOUSE_RELEASED;
            events[0].time = timestamp;
            events[0].mask = modifier_mask;
            events[0].data.mouse.button = button;
            events[0].data.mouse.clicks = click_count;
            events[0].data.mouse.x = (int16_t)x;
            events[0].data.mouse.y = (int16_t)y;
            event_count = 1;
            if (!mouse_dragged) {
                events[1] = events[0];
                events[1].type = EVENT_MOUSE_CLICKED;
                event_count = 2;
            }
            if (click_count != 0 && timestamp > click_time &&
                timestamp - click_time > 200ULL) {
                click_count = 0;
            }
        }
    }
    pthread_mutex_unlock(&state_mutex);

    for (int index = 0; index < event_count; index++) {
        dispatch_event(&events[index]);
    }
}

static void openharmony_axis_callback(const Input_AxisEvent *axis_event) {
    if (axis_event == NULL) {
        return;
    }
    InputApi *api = get_input_api();
    if (api == NULL) {
        return;
    }

    InputEvent_AxisAction action = AXIS_ACTION_CANCEL;
    if (api->get_axis_event_action(axis_event, &action) != INPUT_SUCCESS) {
        return;
    }

    double vertical = 0.0;
    double horizontal = 0.0;
    api->get_axis_event_axis_value(axis_event, AXIS_TYPE_SCROLL_VERTICAL, &vertical);
    api->get_axis_event_axis_value(axis_event, AXIS_TYPE_SCROLL_HORIZONTAL, &horizontal);

    float display_x = 0.0f;
    float display_y = 0.0f;
    api->get_axis_event_display_x(axis_event, &display_x);
    api->get_axis_event_display_y(axis_event, &display_y);

    int64_t action_time = 0;
    api->get_axis_event_action_time(axis_event, &action_time);
    uint64_t timestamp = event_time_milliseconds(action_time);

    uiohook_event event;
    memset(&event, 0, sizeof(event));
    bool should_emit = false;

    pthread_mutex_lock(&state_mutex);
    if (accept_events) {
        if (action == AXIS_ACTION_BEGIN) {
            axis_sequence_active = true;
            last_axis_vertical = 0.0;
            last_axis_horizontal = 0.0;
            should_emit = vertical != 0.0 || horizontal != 0.0;
        } else if (action == AXIS_ACTION_UPDATE) {
            should_emit = vertical != 0.0 || horizontal != 0.0;
            if (axis_sequence_active &&
                vertical == last_axis_vertical &&
                horizontal == last_axis_horizontal) {
                should_emit = false;
            }
        } else {
            axis_sequence_active = false;
            last_axis_vertical = 0.0;
            last_axis_horizontal = 0.0;
        }

        if (should_emit) {
            bool use_horizontal =
                horizontal != 0.0 &&
                (vertical == 0.0 ||
                 absolute_double(horizontal) > absolute_double(vertical));
            double value = use_horizontal ? horizontal : vertical;
            event.type = EVENT_MOUSE_WHEEL;
            event.time = timestamp;
            event.mask = modifier_mask;
            event.data.wheel.clicks = 1;
            event.data.wheel.x = (int16_t)display_x;
            event.data.wheel.y = (int16_t)display_y;
            event.data.wheel.type = WHEEL_UNIT_SCROLL;
            event.data.wheel.amount = 3;
            event.data.wheel.rotation = value > 0.0 ? -1 : 1;
            event.data.wheel.direction = use_horizontal
                ? WHEEL_HORIZONTAL_DIRECTION
                : WHEEL_VERTICAL_DIRECTION;
            click_count = 1;
            click_button = MOUSE_NOBUTTON;
            last_axis_vertical = vertical;
            last_axis_horizontal = horizontal;
            event.reserved = 0;
        }
    }
    pthread_mutex_unlock(&state_mutex);

    if (should_emit) {
        dispatch_event(&event);
    }
}

UIOHOOK_API void hook_set_dispatch_proc(dispatcher_t dispatch_proc) {
    logger(LOG_LEVEL_DEBUG, "%s [%u]: Setting new dispatch callback to %#p.\n",
           __FUNCTION__, __LINE__, dispatch_proc);
    dispatcher = dispatch_proc;
}

UIOHOOK_API int hook_run(void) {
    InputApi *api = get_input_api();
    if (api == NULL) {
        logger(LOG_LEVEL_ERROR, "%s [%u]: OpenHarmony Input Kit library is unavailable.\n",
               __FUNCTION__, __LINE__);
        return UIOHOOK_ERROR_OPENHARMONY_INPUT_UNAVAILABLE;
    }

    pthread_mutex_lock(&state_mutex);
    if (hook_running) {
        pthread_mutex_unlock(&state_mutex);
        return UIOHOOK_FAILURE;
    }
    accept_events = true;
    stop_requested = false;
    modifier_mask = 0;
    mouse_dragged = false;
    click_button = MOUSE_NOBUTTON;
    click_count = 0;
    click_time = 0;
    axis_sequence_active = false;
    last_axis_vertical = 0.0;
    last_axis_horizontal = 0.0;
    pthread_mutex_unlock(&state_mutex);

    Input_Result result = api->add_key_event_monitor(openharmony_key_callback);
    if (result != INPUT_SUCCESS) {
        pthread_mutex_lock(&state_mutex);
        accept_events = false;
        pthread_mutex_unlock(&state_mutex);
        logger(LOG_LEVEL_ERROR, "%s [%u]: Failed to register key event monitor (%d).\n",
               __FUNCTION__, __LINE__, (int)result);
        if (result == INPUT_PERMISSION_DENIED ||
            result == INPUT_NOT_SYSTEM_APPLICATION) {
            return UIOHOOK_ERROR_OPENHARMONY_PERMISSION_DENIED;
        }
        return UIOHOOK_FAILURE;
    }
    key_monitor_registered = true;

    result = api->add_mouse_event_monitor(openharmony_mouse_callback);
    if (result == INPUT_SUCCESS) {
        mouse_monitor_registered = true;
    } else {
        logger(LOG_LEVEL_WARN, "%s [%u]: Mouse event monitor unavailable (%d).\n",
               __FUNCTION__, __LINE__, (int)result);
    }

    result = api->add_axis_event_monitor(AXIS_EVENT_TYPE_SCROLL, openharmony_axis_callback);
    if (result == INPUT_SUCCESS) {
        axis_monitor_registered = true;
    } else {
        logger(LOG_LEVEL_WARN, "%s [%u]: Scroll axis event monitor unavailable (%d).\n",
               __FUNCTION__, __LINE__, (int)result);
    }

    pthread_mutex_lock(&state_mutex);
    hook_running = true;
    pthread_mutex_unlock(&state_mutex);

    uiohook_event event;
    memset(&event, 0, sizeof(event));
    event.type = EVENT_HOOK_ENABLED;
    event.time = monotonic_milliseconds();
    dispatch_event(&event);

    pthread_mutex_lock(&state_mutex);
    while (!stop_requested) {
        pthread_cond_wait(&stop_condition, &state_mutex);
    }
    stop_requested = false;
    hook_running = false;
    accept_events = false;
    pthread_mutex_unlock(&state_mutex);

    if (key_monitor_registered) {
        api->remove_key_event_monitor(openharmony_key_callback);
        key_monitor_registered = false;
    }
    if (mouse_monitor_registered) {
        api->remove_mouse_event_monitor(openharmony_mouse_callback);
        mouse_monitor_registered = false;
    }
    if (axis_monitor_registered) {
        api->remove_axis_event_monitor(AXIS_EVENT_TYPE_SCROLL, openharmony_axis_callback);
        axis_monitor_registered = false;
    }

    memset(&event, 0, sizeof(event));
    event.type = EVENT_HOOK_DISABLED;
    event.time = monotonic_milliseconds();
    dispatch_event(&event);
    return UIOHOOK_SUCCESS;
}

UIOHOOK_API int hook_stop(void) {
    pthread_mutex_lock(&state_mutex);
    if (!hook_running) {
        pthread_mutex_unlock(&state_mutex);
        return UIOHOOK_FAILURE;
    }
    stop_requested = true;
    pthread_cond_signal(&stop_condition);
    pthread_mutex_unlock(&state_mutex);
    return UIOHOOK_SUCCESS;
}

static void post_key_event(InputApi *api, const uiohook_event *event) {
    int32_t oh_keycode = map_virtual_keycode(event->data.keyboard.keycode);
    if (oh_keycode == KEYCODE_UNKNOWN) {
        logger(LOG_LEVEL_WARN, "%s [%u]: Unable to map virtual key code %#X.\n",
               __FUNCTION__, __LINE__, event->data.keyboard.keycode);
        return;
    }
    Input_KeyEvent *key_event = api->create_key_event();
    if (key_event == NULL) {
        return;
    }
    api->set_key_event_keycode(key_event, oh_keycode);
    api->set_key_event_action(
        key_event,
        event->type == EVENT_KEY_PRESSED ? KEY_ACTION_DOWN : KEY_ACTION_UP);
    int32_t status = api->inject_key_event(key_event);
    api->destroy_key_event(&key_event);
    if (status != INPUT_SUCCESS) {
        logger(LOG_LEVEL_WARN, "%s [%u]: Key injection failed (%d).\n",
               __FUNCTION__, __LINE__, status);
    }
}

static void post_mouse_button_event(InputApi *api, const uiohook_event *event) {
    int32_t oh_button = oh_button_for_button(event->data.mouse.button);
    if (oh_button == MOUSE_BUTTON_NONE) {
        logger(LOG_LEVEL_WARN, "%s [%u]: Unable to map mouse button %u.\n",
               __FUNCTION__, __LINE__, event->data.mouse.button);
        return;
    }
    Input_MouseEvent *mouse_event = api->create_mouse_event();
    if (mouse_event == NULL) {
        return;
    }
    api->set_mouse_event_action(
        mouse_event,
        event->type == EVENT_MOUSE_PRESSED
            ? MOUSE_ACTION_BUTTON_DOWN
            : MOUSE_ACTION_BUTTON_UP);
    api->set_mouse_event_button(mouse_event, oh_button);
    api->set_mouse_event_display_x(mouse_event, event->data.mouse.x);
    api->set_mouse_event_display_y(mouse_event, event->data.mouse.y);
    int32_t status = api->inject_mouse_event(mouse_event);
    api->destroy_mouse_event(&mouse_event);
    if (status != INPUT_SUCCESS) {
        logger(LOG_LEVEL_WARN, "%s [%u]: Mouse button injection failed (%d).\n",
               __FUNCTION__, __LINE__, status);
    }
}

static void post_mouse_motion_event(InputApi *api, const uiohook_event *event) {
    Input_MouseEvent *mouse_event = api->create_mouse_event();
    if (mouse_event == NULL) {
        return;
    }
    api->set_mouse_event_action(mouse_event, MOUSE_ACTION_MOVE);
    api->set_mouse_event_display_x(mouse_event, event->data.mouse.x);
    api->set_mouse_event_display_y(mouse_event, event->data.mouse.y);
    int32_t status = api->inject_mouse_event(mouse_event);
    api->destroy_mouse_event(&mouse_event);
    if (status != INPUT_SUCCESS) {
        logger(LOG_LEVEL_WARN, "%s [%u]: Mouse motion injection failed (%d).\n",
               __FUNCTION__, __LINE__, status);
    }
}

static void post_mouse_wheel_event(InputApi *api, const uiohook_event *event) {
    Input_MouseEvent *mouse_event = api->create_mouse_event();
    if (mouse_event == NULL) {
        return;
    }
    bool horizontal =
        event->data.wheel.direction == WHEEL_HORIZONTAL_DIRECTION;
    api->set_mouse_event_action(mouse_event, MOUSE_ACTION_AXIS_BEGIN);
    api->set_mouse_event_display_x(mouse_event, event->data.wheel.x);
    api->set_mouse_event_display_y(mouse_event, event->data.wheel.y);
    api->set_mouse_event_axis_type(
        mouse_event,
        horizontal ? MOUSE_AXIS_SCROLL_HORIZONTAL : MOUSE_AXIS_SCROLL_VERTICAL);
    api->set_mouse_event_axis_value(
        mouse_event,
        event->data.wheel.rotation < 0 ? 1.0f : -1.0f);
    int32_t status = api->inject_mouse_event(mouse_event);
    api->destroy_mouse_event(&mouse_event);
    if (status != INPUT_SUCCESS) {
        logger(LOG_LEVEL_WARN, "%s [%u]: Mouse wheel injection failed (%d).\n",
               __FUNCTION__, __LINE__, status);
    }
}

UIOHOOK_API void hook_post_event(uiohook_event *const event) {
    if (event == NULL) {
        return;
    }
    InputApi *api = get_input_api();
    if (api == NULL) {
        logger(LOG_LEVEL_ERROR, "%s [%u]: OpenHarmony Input Kit library is unavailable.\n",
               __FUNCTION__, __LINE__);
        return;
    }

    switch (event->type) {
        case EVENT_KEY_PRESSED:
        case EVENT_KEY_RELEASED:
            post_key_event(api, event);
            break;
        case EVENT_MOUSE_PRESSED:
        case EVENT_MOUSE_RELEASED:
            post_mouse_button_event(api, event);
            break;
        case EVENT_MOUSE_WHEEL:
            post_mouse_wheel_event(api, event);
            break;
        case EVENT_MOUSE_MOVED:
        case EVENT_MOUSE_DRAGGED:
            post_mouse_motion_event(api, event);
            break;
        default:
            logger(LOG_LEVEL_DEBUG, "%s [%u]: Ignoring post event type %#X.\n",
                   __FUNCTION__, __LINE__, event->type);
            break;
    }
}

UIOHOOK_API screen_data *hook_create_screen_info(unsigned char *count) {
    if (count != NULL) {
        *count = 0;
    }
    return NULL;
}

UIOHOOK_API long int hook_get_auto_repeat_rate(void) {
    return -1;
}

UIOHOOK_API long int hook_get_auto_repeat_delay(void) {
    return -1;
}

UIOHOOK_API long int hook_get_pointer_acceleration_multiplier(void) {
    return -1;
}

UIOHOOK_API long int hook_get_pointer_acceleration_threshold(void) {
    return -1;
}

UIOHOOK_API long int hook_get_pointer_sensitivity(void) {
    return -1;
}

UIOHOOK_API long int hook_get_multi_click_time(void) {
    return 200;
}
