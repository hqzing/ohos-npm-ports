#pragma once
#ifndef OPENHARMONY_INPUT_H
#define OPENHARMONY_INPUT_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define OPENHARMONY_MOD_NONE 0u
#define OPENHARMONY_MOD_ALT 1u
#define OPENHARMONY_MOD_CONTROL 2u
#define OPENHARMONY_MOD_SHIFT 4u
#define OPENHARMONY_MOD_META 8u
#define OPENHARMONY_MOD_ALTGR 16u

/* These results are internal to the OpenHarmony backend. The JavaScript API
 * keeps the upstream robotjs void/return conventions while failed injections
 * are ignored gracefully so that programs can still use image helpers when
 * the Input Kit service or permission is unavailable. */
typedef enum OpenHarmonyInputResult {
	OPENHARMONY_INPUT_OK = 0,
	OPENHARMONY_INPUT_UNAVAILABLE = -1,
	OPENHARMONY_INPUT_PERMISSION_DENIED = -2,
	OPENHARMONY_INPUT_FAILED = -3
} OpenHarmonyInputResult;

OpenHarmonyInputResult openharmony_move_mouse(int32_t x, int32_t y);
OpenHarmonyInputResult openharmony_toggle_mouse_button(bool down, unsigned int button);
OpenHarmonyInputResult openharmony_scroll_mouse(int x, int y);
void openharmony_get_mouse_position(int32_t *x, int32_t *y);

int32_t openharmony_key_code_for_char(const char c, unsigned int *modifiers);
OpenHarmonyInputResult openharmony_toggle_key_code(int32_t encoded_key_code, bool down, unsigned int modifiers);
OpenHarmonyInputResult openharmony_unicode_tap(unsigned int value);

#ifdef __cplusplus
}
#endif

#endif /* OPENHARMONY_INPUT_H */
