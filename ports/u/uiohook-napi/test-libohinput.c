#define _POSIX_C_SOURCE 200809L

/* Test-only libohinput.so shim used by the port's installed-package test.
 * It records monitor registration and injection calls and emits a scripted
 * key, mouse, and wheel sequence so the OpenHarmony backend can be verified
 * without a live input service or physical input devices.
 */

#include <pthread.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

typedef struct OH_PixelmapNative OH_PixelmapNative;
#include <multimodalinput/oh_input_manager.h>

struct Input_KeyEvent {
    int32_t action;
    int32_t key_code;
    int64_t action_time;
};

struct Input_MouseEvent {
    int32_t action;
    int32_t display_x;
    int32_t display_y;
    int32_t button;
    int64_t action_time;
    int32_t axis_type;
    float axis_value;
};

struct Input_AxisEvent {
    InputEvent_AxisAction action;
    int64_t action_time;
    float display_x;
    float display_y;
    double vertical;
    double horizontal;
};

static Input_KeyEventCallback key_callback = NULL;
static Input_MouseEventCallback mouse_callback = NULL;
static Input_AxisEventCallback axis_callback = NULL;
static bool emitter_started = false;

static void shim_log(const char *format, ...) {
    const char *path = getenv("UIOHOOK_TEST_SHIM_LOG");
    if (path == NULL || path[0] == '\0') {
        return;
    }
    FILE *file = fopen(path, "a");
    if (file == NULL) {
        return;
    }
    va_list args;
    va_start(args, format);
    vfprintf(file, format, args);
    va_end(args);
    fputc('\n', file);
    fclose(file);
}

static bool fail_permission(void) {
    const char *mode = getenv("UIOHOOK_TEST_SHIM_FAIL");
    return mode != NULL && strcmp(mode, "permission") == 0;
}

static void emit_key(int32_t action, int32_t key_code, int64_t action_time) {
    if (key_callback == NULL) {
        return;
    }
    struct Input_KeyEvent event;
    memset(&event, 0, sizeof(event));
    event.action = action;
    event.key_code = key_code;
    event.action_time = action_time;
    key_callback(&event);
}

static void emit_mouse(int32_t action, int32_t x, int32_t y, int32_t button, int64_t action_time) {
    if (mouse_callback == NULL) {
        return;
    }
    struct Input_MouseEvent event;
    memset(&event, 0, sizeof(event));
    event.action = action;
    event.display_x = x;
    event.display_y = y;
    event.button = button;
    event.action_time = action_time;
    mouse_callback(&event);
}

static void emit_axis(InputEvent_AxisAction action, float x, float y, double vertical,
                      double horizontal, int64_t action_time) {
    if (axis_callback == NULL) {
        return;
    }
    struct Input_AxisEvent event;
    memset(&event, 0, sizeof(event));
    event.action = action;
    event.action_time = action_time;
    event.display_x = x;
    event.display_y = y;
    event.vertical = vertical;
    event.horizontal = horizontal;
    axis_callback(&event);
}

static void *emit_events(void *unused) {
    (void)unused;
    struct timespec delay = {0, 150000000L};
    nanosleep(&delay, NULL);

    emit_key(KEY_ACTION_DOWN, KEYCODE_SHIFT_LEFT, 1000000);
    emit_key(KEY_ACTION_DOWN, KEYCODE_A, 1010000);
    emit_key(KEY_ACTION_UP, KEYCODE_A, 1020000);
    emit_key(KEY_ACTION_UP, KEYCODE_SHIFT_LEFT, 1030000);

    emit_mouse(MOUSE_ACTION_MOVE, 123, 456, MOUSE_BUTTON_NONE, 1040000);
    emit_mouse(MOUSE_ACTION_BUTTON_DOWN, 200, 300, MOUSE_BUTTON_LEFT, 1050000);
    emit_mouse(MOUSE_ACTION_MOVE, 210, 310, MOUSE_BUTTON_NONE, 1060000);
    emit_mouse(MOUSE_ACTION_BUTTON_UP, 210, 310, MOUSE_BUTTON_LEFT, 1070000);
    emit_mouse(MOUSE_ACTION_MOVE, 211, 311, MOUSE_BUTTON_NONE, 1080000);
    emit_mouse(MOUSE_ACTION_BUTTON_DOWN, 220, 320, MOUSE_BUTTON_LEFT, 1300000);
    emit_mouse(MOUSE_ACTION_BUTTON_UP, 220, 320, MOUSE_BUTTON_LEFT, 1310000);

    emit_axis(AXIS_ACTION_BEGIN, 400.9f, 500.2f, 1.0, 0.0, 1320000);
    emit_axis(AXIS_ACTION_UPDATE, 400.9f, 500.2f, 1.0, 0.0, 1321000);
    emit_axis(AXIS_ACTION_END, 400.9f, 500.2f, 0.0, 0.0, 1322000);

    emit_axis(AXIS_ACTION_BEGIN, 10.0f, 20.0f, 0.0, -2.0, 1330000);
    emit_axis(AXIS_ACTION_END, 10.0f, 20.0f, 0.0, 0.0, 1331000);
    return NULL;
}

Input_Result OH_Input_AddKeyEventMonitor(Input_KeyEventCallback callback) {
    if (fail_permission()) {
        shim_log("add-key-denied");
        return INPUT_PERMISSION_DENIED;
    }
    key_callback = callback;
    shim_log("add-key");
    return INPUT_SUCCESS;
}

Input_Result OH_Input_RemoveKeyEventMonitor(Input_KeyEventCallback callback) {
    if (key_callback == callback) {
        key_callback = NULL;
    }
    shim_log("remove-key");
    return INPUT_SUCCESS;
}

Input_Result OH_Input_AddMouseEventMonitor(Input_MouseEventCallback callback) {
    mouse_callback = callback;
    shim_log("add-mouse");
    return INPUT_SUCCESS;
}

Input_Result OH_Input_RemoveMouseEventMonitor(Input_MouseEventCallback callback) {
    if (mouse_callback == callback) {
        mouse_callback = NULL;
    }
    shim_log("remove-mouse");
    return INPUT_SUCCESS;
}

Input_Result OH_Input_AddAxisEventMonitor(InputEvent_AxisEventType axis_event_type,
                                          Input_AxisEventCallback callback) {
    if (axis_event_type != AXIS_EVENT_TYPE_SCROLL) {
        return INPUT_PARAMETER_ERROR;
    }
    axis_callback = callback;
    shim_log("add-axis");
    if (!emitter_started && key_callback != NULL && mouse_callback != NULL) {
        emitter_started = true;
        pthread_t thread;
        if (pthread_create(&thread, NULL, emit_events, NULL) == 0) {
            pthread_detach(thread);
        }
    }
    return INPUT_SUCCESS;
}

Input_Result OH_Input_RemoveAxisEventMonitor(InputEvent_AxisEventType axis_event_type,
                                             Input_AxisEventCallback callback) {
    if (axis_event_type != AXIS_EVENT_TYPE_SCROLL) {
        return INPUT_PARAMETER_ERROR;
    }
    if (axis_callback == callback) {
        axis_callback = NULL;
    }
    shim_log("remove-axis");
    return INPUT_SUCCESS;
}

int32_t OH_Input_GetKeyEventAction(const struct Input_KeyEvent *key_event) {
    return key_event == NULL ? KEY_ACTION_CANCEL : key_event->action;
}

int32_t OH_Input_GetKeyEventKeyCode(const struct Input_KeyEvent *key_event) {
    return key_event == NULL ? KEYCODE_UNKNOWN : key_event->key_code;
}

int64_t OH_Input_GetKeyEventActionTime(const struct Input_KeyEvent *key_event) {
    return key_event == NULL ? 0 : key_event->action_time;
}

int32_t OH_Input_GetMouseEventAction(const struct Input_MouseEvent *mouse_event) {
    return mouse_event == NULL ? MOUSE_ACTION_CANCEL : mouse_event->action;
}

int32_t OH_Input_GetMouseEventDisplayX(const struct Input_MouseEvent *mouse_event) {
    return mouse_event == NULL ? 0 : mouse_event->display_x;
}

int32_t OH_Input_GetMouseEventDisplayY(const struct Input_MouseEvent *mouse_event) {
    return mouse_event == NULL ? 0 : mouse_event->display_y;
}

int32_t OH_Input_GetMouseEventButton(const struct Input_MouseEvent *mouse_event) {
    return mouse_event == NULL ? MOUSE_BUTTON_NONE : mouse_event->button;
}

int64_t OH_Input_GetMouseEventActionTime(const struct Input_MouseEvent *mouse_event) {
    return mouse_event == NULL ? 0 : mouse_event->action_time;
}

Input_Result OH_Input_GetAxisEventAction(const Input_AxisEvent *axis_event,
                                         InputEvent_AxisAction *action) {
    if (axis_event == NULL || action == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    *action = axis_event->action;
    return INPUT_SUCCESS;
}

Input_Result OH_Input_GetAxisEventActionTime(const Input_AxisEvent *axis_event,
                                             int64_t *action_time) {
    if (axis_event == NULL || action_time == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    *action_time = axis_event->action_time;
    return INPUT_SUCCESS;
}

Input_Result OH_Input_GetAxisEventDisplayX(const Input_AxisEvent *axis_event, float *display_x) {
    if (axis_event == NULL || display_x == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    *display_x = axis_event->display_x;
    return INPUT_SUCCESS;
}

Input_Result OH_Input_GetAxisEventDisplayY(const Input_AxisEvent *axis_event, float *display_y) {
    if (axis_event == NULL || display_y == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    *display_y = axis_event->display_y;
    return INPUT_SUCCESS;
}

Input_Result OH_Input_GetAxisEventAxisValue(const Input_AxisEvent *axis_event,
                                            InputEvent_AxisType axis_type, double *axis_value) {
    if (axis_event == NULL || axis_value == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    if (axis_type == AXIS_TYPE_SCROLL_VERTICAL) {
        *axis_value = axis_event->vertical;
    } else if (axis_type == AXIS_TYPE_SCROLL_HORIZONTAL) {
        *axis_value = axis_event->horizontal;
    } else {
        *axis_value = 0.0;
    }
    return INPUT_SUCCESS;
}

Input_KeyEvent *OH_Input_CreateKeyEvent(void) {
    return calloc(1, sizeof(struct Input_KeyEvent));
}

void OH_Input_DestroyKeyEvent(struct Input_KeyEvent **key_event) {
    if (key_event != NULL) {
        free(*key_event);
        *key_event = NULL;
    }
}

void OH_Input_SetKeyEventAction(struct Input_KeyEvent *key_event, int32_t action) {
    if (key_event != NULL) {
        key_event->action = action;
    }
}

void OH_Input_SetKeyEventKeyCode(struct Input_KeyEvent *key_event, int32_t key_code) {
    if (key_event != NULL) {
        key_event->key_code = key_code;
    }
}

int32_t OH_Input_InjectKeyEvent(const struct Input_KeyEvent *key_event) {
    if (key_event == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    shim_log("inject-key %d %d", key_event->action, key_event->key_code);
    return INPUT_SUCCESS;
}

Input_MouseEvent *OH_Input_CreateMouseEvent(void) {
    return calloc(1, sizeof(struct Input_MouseEvent));
}

void OH_Input_DestroyMouseEvent(struct Input_MouseEvent **mouse_event) {
    if (mouse_event != NULL) {
        free(*mouse_event);
        *mouse_event = NULL;
    }
}

void OH_Input_SetMouseEventAction(struct Input_MouseEvent *mouse_event, int32_t action) {
    if (mouse_event != NULL) {
        mouse_event->action = action;
    }
}

void OH_Input_SetMouseEventDisplayX(struct Input_MouseEvent *mouse_event, int32_t display_x) {
    if (mouse_event != NULL) {
        mouse_event->display_x = display_x;
    }
}

void OH_Input_SetMouseEventDisplayY(struct Input_MouseEvent *mouse_event, int32_t display_y) {
    if (mouse_event != NULL) {
        mouse_event->display_y = display_y;
    }
}

void OH_Input_SetMouseEventButton(struct Input_MouseEvent *mouse_event, int32_t button) {
    if (mouse_event != NULL) {
        mouse_event->button = button;
    }
}

void OH_Input_SetMouseEventAxisType(struct Input_MouseEvent *mouse_event, int32_t axis_type) {
    if (mouse_event != NULL) {
        mouse_event->axis_type = axis_type;
    }
}

void OH_Input_SetMouseEventAxisValue(struct Input_MouseEvent *mouse_event, float axis_value) {
    if (mouse_event != NULL) {
        mouse_event->axis_value = axis_value;
    }
}

int32_t OH_Input_InjectMouseEvent(const struct Input_MouseEvent *mouse_event) {
    if (mouse_event == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    shim_log("inject-mouse %d %d %d %d %d %.2f", mouse_event->action,
             mouse_event->button, mouse_event->display_x, mouse_event->display_y,
             mouse_event->axis_type, (double)mouse_event->axis_value);
    return INPUT_SUCCESS;
}
