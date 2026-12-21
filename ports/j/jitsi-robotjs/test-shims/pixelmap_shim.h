#ifndef ROBOTJS_PIXELMAP_SHIM_H
#define ROBOTJS_PIXELMAP_SHIM_H

#include <stdint.h>

#define SHIM_PIXEL_FORMAT_RGB_565 2
#define SHIM_PIXEL_FORMAT_RGBA_8888 3
#define SHIM_PIXEL_FORMAT_BGRA_8888 4
#define SHIM_PIXEL_FORMAT_RGB_888 5

struct OH_PixelmapNative {
    uint32_t width;
    uint32_t height;
    uint32_t row_stride;
    int32_t pixel_format;
    uint8_t *pixels;
};
typedef struct OH_PixelmapNative OH_PixelmapNative;

struct OH_Pixelmap_ImageInfo {
    uint32_t width;
    uint32_t height;
    uint32_t row_stride;
    int32_t pixel_format;
};
typedef struct OH_Pixelmap_ImageInfo OH_Pixelmap_ImageInfo;

#endif
