#pragma once
#ifndef OPENHARMONY_DISPLAY_H
#define OPENHARMONY_DISPLAY_H

#include "MMBitmap.h"
#include "screen.h"

#ifdef __cplusplus
extern "C" {
#endif

MMSize openharmony_get_main_display_size(void);
MMDisplay *openharmony_get_display_list(size_t *count);
MMBitmapRef openharmony_capture_display_rect(MMDisplay display, MMRect rect);

#ifdef __cplusplus
}
#endif

#endif /* OPENHARMONY_DISPLAY_H */
