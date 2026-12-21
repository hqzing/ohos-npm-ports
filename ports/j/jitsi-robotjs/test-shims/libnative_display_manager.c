#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pixelmap_shim.h"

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

static int display_width(void) {
    const char *value = getenv("ROBOTJS_TEST_DISPLAY_WIDTH");
    return value != NULL && value[0] != '\0' ? atoi(value) : 4;
}

static int display_height(void) {
    const char *value = getenv("ROBOTJS_TEST_DISPLAY_HEIGHT");
    return value != NULL && value[0] != '\0' ? atoi(value) : 3;
}

static int pixel_format(void) {
    const char *value = getenv("ROBOTJS_TEST_PIXEL_FORMAT");
    if (value != NULL && strcmp(value, "rgba") == 0) {
        return SHIM_PIXEL_FORMAT_RGBA_8888;
    }
    if (value != NULL && strcmp(value, "rgb888") == 0) {
        return SHIM_PIXEL_FORMAT_RGB_888;
    }
    if (value != NULL && strcmp(value, "rgb565") == 0) {
        return SHIM_PIXEL_FORMAT_RGB_565;
    }
    return SHIM_PIXEL_FORMAT_BGRA_8888;
}

static uint8_t color_value(uint32_t x, uint32_t y, int channel) {
    if (channel == 0) {
        return (uint8_t)((x * 17 + 1) & 0xff);
    }
    if (channel == 1) {
        return (uint8_t)((y * 29 + 2) & 0xff);
    }
    return (uint8_t)(((x + y) * 13 + 3) & 0xff);
}

int32_t OH_NativeDisplayManager_GetDefaultDisplayId(uint64_t *display_id) {
    if (display_id == NULL) {
        return 401;
    }
    *display_id = 7;
    shim_log("display id=7");
    return 0;
}

int32_t OH_NativeDisplayManager_GetDefaultDisplayWidth(int32_t *width) {
    const char *fail = getenv("ROBOTJS_TEST_SIZE_FAIL");
    if (fail != NULL && fail[0] != '\0') {
        return 1400003;
    }
    if (width == NULL) {
        return 401;
    }
    *width = display_width();
    shim_log("display width=%d", *width);
    return 0;
}

int32_t OH_NativeDisplayManager_GetDefaultDisplayHeight(int32_t *height) {
    const char *fail = getenv("ROBOTJS_TEST_SIZE_FAIL");
    if (fail != NULL && fail[0] != '\0') {
        return 1400003;
    }
    if (height == NULL) {
        return 401;
    }
    *height = display_height();
    shim_log("display height=%d", *height);
    return 0;
}

int32_t OH_NativeDisplayManager_CaptureScreenPixelmap(uint32_t display_id,
                                                      OH_PixelmapNative **pixelmap) {
    const char *fail = getenv("ROBOTJS_TEST_CAPTURE_FAIL");
    int format;
    uint32_t bytes_per_pixel;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    OH_PixelmapNative *result;
    if (fail != NULL && fail[0] != '\0') {
        shim_log("display capture-failed %u", display_id);
        return 1400003;
    }
    if (pixelmap == NULL) {
        return 401;
    }
    format = pixel_format();
    if (format == SHIM_PIXEL_FORMAT_RGBA_8888 || format == SHIM_PIXEL_FORMAT_BGRA_8888) {
        bytes_per_pixel = 4;
    } else if (format == SHIM_PIXEL_FORMAT_RGB_888) {
        bytes_per_pixel = 3;
    } else {
        bytes_per_pixel = 2;
    }
    width = (uint32_t)display_width();
    height = (uint32_t)display_height();
    stride = width * bytes_per_pixel + 3;
    result = calloc(1, sizeof(OH_PixelmapNative));
    if (result == NULL) {
        return 401;
    }
    result->width = width;
    result->height = height;
    result->row_stride = stride;
    result->pixel_format = format;
    result->pixels = malloc((size_t)stride * height);
    if (result->pixels == NULL) {
        free(result);
        return 401;
    }
    memset(result->pixels, 0xee, (size_t)stride * height);
    for (uint32_t y = 0; y < height; y++) {
        uint8_t *row = result->pixels + (size_t)y * stride;
        for (uint32_t x = 0; x < width; x++) {
            uint8_t red = color_value(x, y, 0);
            uint8_t green = color_value(x, y, 1);
            uint8_t blue = color_value(x, y, 2);
            uint8_t *pixel = row + x * bytes_per_pixel;
            if (format == SHIM_PIXEL_FORMAT_BGRA_8888) {
                pixel[0] = blue;
                pixel[1] = green;
                pixel[2] = red;
                pixel[3] = 255;
            } else if (format == SHIM_PIXEL_FORMAT_RGBA_8888) {
                pixel[0] = red;
                pixel[1] = green;
                pixel[2] = blue;
                pixel[3] = 255;
            } else if (format == SHIM_PIXEL_FORMAT_RGB_888) {
                pixel[0] = red;
                pixel[1] = green;
                pixel[2] = blue;
            } else {
                uint16_t value = (uint16_t)(((red >> 3) << 11) |
                                            ((green >> 2) << 5) |
                                            (blue >> 3));
                pixel[0] = (uint8_t)(value & 0xff);
                pixel[1] = (uint8_t)(value >> 8);
            }
        }
    }
    shim_log("display capture=%u width=%u height=%u stride=%u format=%d",
             display_id, width, height, stride, format);
    *pixelmap = result;
    return 0;
}
