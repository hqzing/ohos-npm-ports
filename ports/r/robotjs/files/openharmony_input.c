#define _POSIX_C_SOURCE 200809L

/* OpenHarmony input backend for robotjs.
 *
 * Upstream robotjs drives mouse and keyboard input through X11/XTest on Linux.
 * OpenHarmony has no X server; this backend dynamically loads the multimodal
 * Input Kit NDK (`libohinput.so`) and injects mouse and key events through
 * OH_Input_InjectMouseEvent and OH_Input_InjectKeyEvent. The library is loaded
 * lazily so the addon still loads on systems without the Input Kit shared
 * library or without injection permission.
 */

#include <dlfcn.h>
#include <math.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* The Input Kit header forward declares struct OH_PixelmapNative but uses it
 * in a pointer parameter; provide the typedef before including the header. */
typedef struct OH_PixelmapNative OH_PixelmapNative;
#include <multimodalinput/oh_input_manager.h>
#include <multimodalinput/oh_key_code.h>

#include "mouse.h"
#include "openharmony_input.h"

typedef Input_KeyEvent *(*create_key_event_fn)(void);
typedef void (*destroy_key_event_fn)(Input_KeyEvent **);
typedef void (*set_key_event_action_fn)(Input_KeyEvent *, int32_t);
typedef void (*set_key_event_key_code_fn)(Input_KeyEvent *, int32_t);
typedef int32_t (*inject_key_event_fn)(const Input_KeyEvent *);

typedef Input_MouseEvent *(*create_mouse_event_fn)(void);
typedef void (*destroy_mouse_event_fn)(Input_MouseEvent **);
typedef void (*set_mouse_event_action_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_display_x_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_display_y_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_button_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_axis_type_fn)(Input_MouseEvent *, int32_t);
typedef void (*set_mouse_event_axis_value_fn)(Input_MouseEvent *, float);
typedef int32_t (*inject_mouse_event_fn)(const Input_MouseEvent *);

typedef Input_Result (*get_pointer_location_fn)(int32_t *, double *, double *);

typedef struct InputApi {
	void *library;
	create_key_event_fn create_key_event;
	destroy_key_event_fn destroy_key_event;
	set_key_event_action_fn set_key_event_action;
	set_key_event_key_code_fn set_key_event_key_code;
	inject_key_event_fn inject_key_event;
	create_mouse_event_fn create_mouse_event;
	destroy_mouse_event_fn destroy_mouse_event;
	set_mouse_event_action_fn set_mouse_event_action;
	set_mouse_event_display_x_fn set_mouse_event_display_x;
	set_mouse_event_display_y_fn set_mouse_event_display_y;
	set_mouse_event_button_fn set_mouse_event_button;
	set_mouse_event_axis_type_fn set_mouse_event_axis_type;
	set_mouse_event_axis_value_fn set_mouse_event_axis_value;
	inject_mouse_event_fn inject_mouse_event;
	get_pointer_location_fn get_pointer_location;
} InputApi;

static pthread_once_t input_api_once = PTHREAD_ONCE_INIT;
static InputApi input_api;
static bool input_api_available = false;
static pthread_mutex_t pointer_mutex = PTHREAD_MUTEX_INITIALIZER;
static int32_t cached_pointer_x = 0;
static int32_t cached_pointer_y = 0;

static void load_symbol(void *library, const char *name, void *destination)
{
	void *symbol = dlsym(library, name);
	memcpy(destination, &symbol, sizeof(symbol));
}

static bool input_api_complete(const InputApi *api)
{
	return api->create_key_event != NULL &&
	       api->destroy_key_event != NULL &&
	       api->set_key_event_action != NULL &&
	       api->set_key_event_key_code != NULL &&
	       api->inject_key_event != NULL &&
	       api->create_mouse_event != NULL &&
	       api->destroy_mouse_event != NULL &&
	       api->set_mouse_event_action != NULL &&
	       api->set_mouse_event_display_x != NULL &&
	       api->set_mouse_event_display_y != NULL &&
	       api->set_mouse_event_button != NULL &&
	       api->set_mouse_event_axis_type != NULL &&
	       api->set_mouse_event_axis_value != NULL &&
	       api->inject_mouse_event != NULL;
}

static void load_input_api_once(void)
{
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
		load_symbol(library, "OH_Input_CreateKeyEvent", &candidate.create_key_event);
		load_symbol(library, "OH_Input_DestroyKeyEvent", &candidate.destroy_key_event);
		load_symbol(library, "OH_Input_SetKeyEventAction", &candidate.set_key_event_action);
		load_symbol(library, "OH_Input_SetKeyEventKeyCode", &candidate.set_key_event_key_code);
		load_symbol(library, "OH_Input_InjectKeyEvent", &candidate.inject_key_event);
		load_symbol(library, "OH_Input_CreateMouseEvent", &candidate.create_mouse_event);
		load_symbol(library, "OH_Input_DestroyMouseEvent", &candidate.destroy_mouse_event);
		load_symbol(library, "OH_Input_SetMouseEventAction", &candidate.set_mouse_event_action);
		load_symbol(library, "OH_Input_SetMouseEventDisplayX", &candidate.set_mouse_event_display_x);
		load_symbol(library, "OH_Input_SetMouseEventDisplayY", &candidate.set_mouse_event_display_y);
		load_symbol(library, "OH_Input_SetMouseEventButton", &candidate.set_mouse_event_button);
		load_symbol(library, "OH_Input_SetMouseEventAxisType", &candidate.set_mouse_event_axis_type);
		load_symbol(library, "OH_Input_SetMouseEventAxisValue", &candidate.set_mouse_event_axis_value);
		load_symbol(library, "OH_Input_InjectMouseEvent", &candidate.inject_mouse_event);
		load_symbol(library, "OH_Input_GetPointerLocation", &candidate.get_pointer_location);

		if (input_api_complete(&candidate)) {
			input_api = candidate;
			input_api_available = true;
			return;
		}
		dlclose(library);
	}
}

static InputApi *get_input_api(void)
{
	pthread_once(&input_api_once, load_input_api_once);
	return input_api_available ? &input_api : NULL;
}

static OpenHarmonyInputResult result_for_status(int32_t status)
{
	if (status == INPUT_SUCCESS) {
		return OPENHARMONY_INPUT_OK;
	}
	if (status == INPUT_PERMISSION_DENIED ||
	    status == INPUT_NOT_SYSTEM_APPLICATION) {
		return OPENHARMONY_INPUT_PERMISSION_DENIED;
	}
	return OPENHARMONY_INPUT_FAILED;
}

static void set_cached_pointer(int32_t x, int32_t y)
{
	pthread_mutex_lock(&pointer_mutex);
	cached_pointer_x = x;
	cached_pointer_y = y;
	pthread_mutex_unlock(&pointer_mutex);
}

static void get_cached_pointer(int32_t *x, int32_t *y)
{
	pthread_mutex_lock(&pointer_mutex);
	*x = cached_pointer_x;
	*y = cached_pointer_y;
	pthread_mutex_unlock(&pointer_mutex);
}

static Input_MouseEvent *new_mouse_event(InputApi *api, int32_t action)
{
	Input_MouseEvent *event = api->create_mouse_event();
	if (event == NULL) {
		return NULL;
	}
	int32_t x;
	int32_t y;
	get_cached_pointer(&x, &y);
	api->set_mouse_event_action(event, action);
	api->set_mouse_event_display_x(event, x);
	api->set_mouse_event_display_y(event, y);
	return event;
}

OpenHarmonyInputResult openharmony_move_mouse(int32_t x, int32_t y)
{
	set_cached_pointer(x, y);
	InputApi *api = get_input_api();
	if (api == NULL) {
		return OPENHARMONY_INPUT_UNAVAILABLE;
	}

	Input_MouseEvent *event = api->create_mouse_event();
	if (event == NULL) {
		return OPENHARMONY_INPUT_FAILED;
	}
	api->set_mouse_event_action(event, MOUSE_ACTION_MOVE);
	api->set_mouse_event_display_x(event, x);
	api->set_mouse_event_display_y(event, y);
	int32_t status = api->inject_mouse_event(event);
	api->destroy_mouse_event(&event);
	return result_for_status(status);
}

OpenHarmonyInputResult openharmony_toggle_mouse_button(bool down, unsigned int button)
{
	int32_t oh_button;
	switch (button) {
		case LEFT_BUTTON:
			oh_button = MOUSE_BUTTON_LEFT;
			break;
		case RIGHT_BUTTON:
			oh_button = MOUSE_BUTTON_RIGHT;
			break;
		case CENTER_BUTTON:
			oh_button = MOUSE_BUTTON_MIDDLE;
			break;
		default:
			return OPENHARMONY_INPUT_FAILED;
	}

	InputApi *api = get_input_api();
	if (api == NULL) {
		return OPENHARMONY_INPUT_UNAVAILABLE;
	}

	Input_MouseEvent *event = new_mouse_event(
		api, down ? MOUSE_ACTION_BUTTON_DOWN : MOUSE_ACTION_BUTTON_UP);
	if (event == NULL) {
		return OPENHARMONY_INPUT_FAILED;
	}
	api->set_mouse_event_button(event, oh_button);
	int32_t status = api->inject_mouse_event(event);
	api->destroy_mouse_event(&event);
	return result_for_status(status);
}

static OpenHarmonyInputResult inject_scroll_axis(InputApi *api, int32_t axis_type, float value)
{
	Input_MouseEvent *event = new_mouse_event(api, MOUSE_ACTION_AXIS_BEGIN);
	if (event == NULL) {
		return OPENHARMONY_INPUT_FAILED;
	}
	api->set_mouse_event_axis_type(event, axis_type);
	api->set_mouse_event_axis_value(event, value);
	int32_t status = api->inject_mouse_event(event);
	api->destroy_mouse_event(&event);
	return result_for_status(status);
}

OpenHarmonyInputResult openharmony_scroll_mouse(int x, int y)
{
	InputApi *api = get_input_api();
	if (api == NULL) {
		return OPENHARMONY_INPUT_UNAVAILABLE;
	}

	OpenHarmonyInputResult result = OPENHARMONY_INPUT_OK;
	if (y != 0) {
		/* The Input Kit uses positive values for forward/up scrolling. */
		result = inject_scroll_axis(api, MOUSE_AXIS_SCROLL_VERTICAL, (float)y);
		if (result != OPENHARMONY_INPUT_OK) {
			return result;
		}
	}
	if (x != 0) {
		/* Positive horizontal values scroll right on the Input Kit. */
		result = inject_scroll_axis(api, MOUSE_AXIS_SCROLL_HORIZONTAL, (float)x);
	}
	return result;
}

void openharmony_get_mouse_position(int32_t *x, int32_t *y)
{
	if (x == NULL || y == NULL) {
		return;
	}
	int32_t cached_x;
	int32_t cached_y;
	get_cached_pointer(&cached_x, &cached_y);

	InputApi *api = get_input_api();
	if (api != NULL && api->get_pointer_location != NULL) {
		int32_t display_id = 0;
		double pointer_x = 0.0;
		double pointer_y = 0.0;
		if (api->get_pointer_location(&display_id, &pointer_x, &pointer_y) == INPUT_SUCCESS) {
			if (isfinite(pointer_x) && isfinite(pointer_y)) {
				cached_x = (int32_t)lround(pointer_x);
				cached_y = (int32_t)lround(pointer_y);
				set_cached_pointer(cached_x, cached_y);
			}
		}
	}

	*x = cached_x;
	*y = cached_y;
}

int32_t openharmony_key_code_for_char(const char c, unsigned int *modifiers)
{
	if (modifiers != NULL) {
		*modifiers = OPENHARMONY_MOD_NONE;
	}

	unsigned char ch = (unsigned char)c;
	if (ch >= 'a' && ch <= 'z') {
		return (int32_t)KEYCODE_A + (int32_t)(ch - 'a');
	}
	if (ch >= 'A' && ch <= 'Z') {
		if (modifiers != NULL) {
			*modifiers = OPENHARMONY_MOD_SHIFT;
		}
		return (int32_t)KEYCODE_A + (int32_t)(ch - 'A');
	}
	if (ch >= '0' && ch <= '9') {
		return (int32_t)KEYCODE_0 + (int32_t)(ch - '0');
	}

	switch (ch) {
		case ' ':
			return KEYCODE_SPACE;
		case '\t':
			return KEYCODE_TAB;
		case '\n':
		case '\r':
			return KEYCODE_ENTER;
		case '\b':
			return KEYCODE_DEL;
		case '!':
		case '@':
		case '#':
		case '$':
		case '%':
		case '^':
		case '&':
		case '*':
		case '(':
		case ')':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			switch (ch) {
				case '!': return KEYCODE_1;
				case '@': return KEYCODE_2;
				case '#': return KEYCODE_3;
				case '$': return KEYCODE_4;
				case '%': return KEYCODE_5;
				case '^': return KEYCODE_6;
				case '&': return KEYCODE_7;
				case '*': return KEYCODE_8;
				case '(': return KEYCODE_9;
				default: return KEYCODE_0;
			}
		case '\'':
			return KEYCODE_APOSTROPHE;
		case '"':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_APOSTROPHE;
		case ',':
			return KEYCODE_COMMA;
		case '<':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_COMMA;
		case '-':
			return KEYCODE_MINUS;
		case '_':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_MINUS;
		case '.':
			return KEYCODE_PERIOD;
		case '>':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_PERIOD;
		case '/':
			return KEYCODE_SLASH;
		case '?':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_SLASH;
		case ';':
			return KEYCODE_SEMICOLON;
		case ':':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_SEMICOLON;
		case '=':
			return KEYCODE_EQUALS;
		case '+':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_EQUALS;
		case '[':
			return KEYCODE_LEFT_BRACKET;
		case '{':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_LEFT_BRACKET;
		case '\\':
			return KEYCODE_BACKSLASH;
		case '|':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_BACKSLASH;
		case ']':
			return KEYCODE_RIGHT_BRACKET;
		case '}':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_RIGHT_BRACKET;
		case '`':
			return KEYCODE_GRAVE;
		case '~':
			if (modifiers != NULL) {
				*modifiers = OPENHARMONY_MOD_SHIFT;
			}
			return KEYCODE_GRAVE;
		default:
			return KEYCODE_UNKNOWN;
	}
}

static OpenHarmonyInputResult inject_key_once(InputApi *api, int32_t key_code, bool down)
{
	/* 9999 is robotjs' K_NOT_A_KEY sentinel; valid Input Kit key codes are
	 * non-negative and currently below 0x8000. */
	if (key_code < 0 || key_code > 0x7FFF || key_code == 9999) {
		return OPENHARMONY_INPUT_FAILED;
	}
	Input_KeyEvent *event = api->create_key_event();
	if (event == NULL) {
		return OPENHARMONY_INPUT_FAILED;
	}
	api->set_key_event_key_code(event, key_code);
	api->set_key_event_action(event, down ? KEY_ACTION_DOWN : KEY_ACTION_UP);
	int32_t status = api->inject_key_event(event);
	api->destroy_key_event(&event);
	return result_for_status(status);
}

static int32_t modifier_key_code(unsigned int modifier)
{
	if ((modifier & OPENHARMONY_MOD_META) != 0u) {
		return KEYCODE_META_LEFT;
	}
	if ((modifier & OPENHARMONY_MOD_ALT) != 0u) {
		return KEYCODE_ALT_LEFT;
	}
	if ((modifier & OPENHARMONY_MOD_CONTROL) != 0u) {
		return KEYCODE_CTRL_LEFT;
	}
	if ((modifier & OPENHARMONY_MOD_SHIFT) != 0u) {
		return KEYCODE_SHIFT_LEFT;
	}
	if ((modifier & OPENHARMONY_MOD_ALTGR) != 0u) {
		return KEYCODE_ALT_RIGHT;
	}
	return KEYCODE_UNKNOWN;
}

static OpenHarmonyInputResult toggle_modifier(InputApi *api, unsigned int modifier, bool down)
{
	int32_t key_code = modifier_key_code(modifier);
	if (key_code == KEYCODE_UNKNOWN) {
		return OPENHARMONY_INPUT_OK;
	}
	return inject_key_once(api, key_code, down);
}

OpenHarmonyInputResult openharmony_toggle_key_code(int32_t encoded_key_code, bool down, unsigned int modifiers)
{
	InputApi *api = get_input_api();
	if (api == NULL) {
		return OPENHARMONY_INPUT_UNAVAILABLE;
	}

	uint32_t raw_code = (uint32_t)encoded_key_code;
	int32_t key_code = (int32_t)(raw_code & 0xFFFFu);
	unsigned int all_modifiers = (raw_code >> 16) | modifiers;
	const unsigned int modifier_order[] = {
		OPENHARMONY_MOD_META,
		OPENHARMONY_MOD_ALT,
		OPENHARMONY_MOD_CONTROL,
		OPENHARMONY_MOD_SHIFT,
		OPENHARMONY_MOD_ALTGR
	};
	const size_t order_count = sizeof(modifier_order) / sizeof(modifier_order[0]);
	OpenHarmonyInputResult result = OPENHARMONY_INPUT_OK;

	if (down) {
		for (size_t index = 0; index < order_count; index++) {
			if ((all_modifiers & modifier_order[index]) != 0u) {
				result = toggle_modifier(api, modifier_order[index], true);
				if (result != OPENHARMONY_INPUT_OK) {
					return result;
				}
			}
		}
		result = inject_key_once(api, key_code, true);
		return result;
	}

	result = inject_key_once(api, key_code, false);
	for (size_t index = order_count; index > 0; index--) {
		if ((all_modifiers & modifier_order[index - 1]) != 0u) {
			result = toggle_modifier(api, modifier_order[index - 1], false);
			if (result != OPENHARMONY_INPUT_OK) {
				return result;
			}
		}
	}
	return result;
}

OpenHarmonyInputResult openharmony_unicode_tap(unsigned int value)
{
	if (value == 0 || value > 0x7Fu) {
		return OPENHARMONY_INPUT_FAILED;
	}
	unsigned int modifiers = 0;
	int32_t key_code = openharmony_key_code_for_char((char)value, &modifiers);
	if (key_code == KEYCODE_UNKNOWN) {
		return OPENHARMONY_INPUT_FAILED;
	}
	int32_t encoded = (int32_t)((uint32_t)key_code | (modifiers << 16));
	OpenHarmonyInputResult result = openharmony_toggle_key_code(encoded, true, OPENHARMONY_MOD_NONE);
	if (result != OPENHARMONY_INPUT_OK) {
		return result;
	}
	return openharmony_toggle_key_code(encoded, false, OPENHARMONY_MOD_NONE);
}
