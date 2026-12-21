#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct OH_PixelmapNative OH_PixelmapNative;
#include <multimodalinput/oh_input_manager.h>

/* Test-only libohinput.so shim. It records Input Kit injection calls and
 * maintains a pointer position so the installed OpenHarmony addon can be
 * exercised without a live multimodal input service. */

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
    int32_t axis_type;
    float axis_value;
    int64_t action_time;
};

static int pointer_x = 64;
static int pointer_y = 37;
static bool pointer_initialized = false;

static void shim_log(const char *format, ...) {
    const char *path = getenv("ROBOTJS_TEST_LOG");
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

static bool input_fails(void) {
    const char *mode = getenv("ROBOTJS_TEST_INPUT_FAIL");
    return mode != NULL && strcmp(mode, "permission") == 0;
}

static void initialize_pointer(void) {
    if (pointer_initialized) {
        return;
    }
    pointer_initialized = true;
    const char *x = getenv("ROBOTJS_TEST_POINTER_X");
    const char *y = getenv("ROBOTJS_TEST_POINTER_Y");
    if (x != NULL && x[0] != '\0') {
        pointer_x = atoi(x);
    }
    if (y != NULL && y[0] != '\0') {
        pointer_y = atoi(y);
    }
}

Input_KeyEvent *OH_Input_CreateKeyEvent(void) {
    Input_KeyEvent *event = calloc(1, sizeof(Input_KeyEvent));
    if (event != NULL) {
        event->action = KEY_ACTION_CANCEL;
        event->key_code = KEYCODE_UNKNOWN;
    }
    return event;
}

void OH_Input_DestroyKeyEvent(Input_KeyEvent **event) {
    if (event != NULL) {
        free(*event);
        *event = NULL;
    }
}

void OH_Input_SetKeyEventAction(Input_KeyEvent *event, int32_t action) {
    if (event != NULL) {
        event->action = action;
    }
}

void OH_Input_SetKeyEventKeyCode(Input_KeyEvent *event, int32_t key_code) {
    if (event != NULL) {
        event->key_code = key_code;
    }
}

int32_t OH_Input_InjectKeyEvent(const Input_KeyEvent *event) {
    if (event == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    shim_log("key action=%d keyCode=%d", event->action, event->key_code);
    if (input_fails()) {
        return INPUT_PERMISSION_DENIED;
    }
    return INPUT_SUCCESS;
}

Input_MouseEvent *OH_Input_CreateMouseEvent(void) {
    Input_MouseEvent *event = calloc(1, sizeof(Input_MouseEvent));
    if (event != NULL) {
        event->action = MOUSE_ACTION_CANCEL;
        event->button = MOUSE_BUTTON_NONE;
        event->axis_type = -1;
    }
    return event;
}

void OH_Input_DestroyMouseEvent(Input_MouseEvent **event) {
    if (event != NULL) {
        free(*event);
        *event = NULL;
    }
}

void OH_Input_SetMouseEventAction(Input_MouseEvent *event, int32_t action) {
    if (event != NULL) {
        event->action = action;
    }
}

void OH_Input_SetMouseEventDisplayX(Input_MouseEvent *event, int32_t display_x) {
    if (event != NULL) {
        event->display_x = display_x;
    }
}

void OH_Input_SetMouseEventDisplayY(Input_MouseEvent *event, int32_t display_y) {
    if (event != NULL) {
        event->display_y = display_y;
    }
}

void OH_Input_SetMouseEventButton(Input_MouseEvent *event, int32_t button) {
    if (event != NULL) {
        event->button = button;
    }
}

void OH_Input_SetMouseEventAxisType(Input_MouseEvent *event, int32_t axis_type) {
    if (event != NULL) {
        event->axis_type = axis_type;
    }
}

void OH_Input_SetMouseEventAxisValue(Input_MouseEvent *event, float axis_value) {
    if (event != NULL) {
        event->axis_value = axis_value;
    }
}

int32_t OH_Input_InjectMouseEvent(const Input_MouseEvent *event) {
    if (event == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    shim_log("mouse action=%d button=%d x=%d y=%d axisType=%d axisValue=%.2f",
             event->action, event->button, event->display_x, event->display_y,
             event->axis_type, (double)event->axis_value);
    if (input_fails()) {
        return INPUT_PERMISSION_DENIED;
    }
    if (event->action == MOUSE_ACTION_MOVE) {
        pointer_x = event->display_x;
        pointer_y = event->display_y;
    }
    return INPUT_SUCCESS;
}

Input_Result OH_Input_GetPointerLocation(int32_t *display_id, double *display_x,
                                         double *display_y) {
    const char *fail = getenv("ROBOTJS_TEST_POINTER_FAIL");
    if (fail != NULL && fail[0] != '\0') {
        shim_log("pointer failure");
        return INPUT_APP_NOT_FOCUSED;
    }
    if (display_id == NULL || display_x == NULL || display_y == NULL) {
        return INPUT_PARAMETER_ERROR;
    }
    initialize_pointer();
    *display_id = 7;
    *display_x = (double)pointer_x;
    *display_y = (double)pointer_y;
    shim_log("pointer display=7 x=%d y=%d", pointer_x, pointer_y);
    return INPUT_SUCCESS;
}
