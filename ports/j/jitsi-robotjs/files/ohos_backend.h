#pragma once
#ifndef OHOS_BACKEND_H
#define OHOS_BACKEND_H

#include <stdbool.h>
#include <stdint.h>

#include "MMBitmap.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Queries the default OpenHarmony display size in pixels. */
bool ohos_backend_get_display_size(size_t *width, size_t *height);

/* Captures a rectangle of the default OpenHarmony display. */
MMBitmapRef ohos_backend_capture_screen(MMRect rect);

/* Input Kit mouse and keyboard injection helpers. */
bool ohos_backend_move_mouse(int32_t x, int32_t y);
bool ohos_backend_get_mouse_pos(int32_t *x, int32_t *y);
bool ohos_backend_toggle_mouse(bool down, int32_t robot_button);
bool ohos_backend_scroll_mouse(int x, int y);
bool ohos_backend_inject_key(int32_t key_code, bool down);

#ifdef __cplusplus
}
#endif

#endif /* OHOS_BACKEND_H */
