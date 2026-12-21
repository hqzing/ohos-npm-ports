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

int32_t OH_PixelmapImageInfo_Create(OH_Pixelmap_ImageInfo **info) {
    if (info == NULL) {
        return 401;
    }
    *info = calloc(1, sizeof(OH_Pixelmap_ImageInfo));
    return *info == NULL ? 401 : 0;
}

int32_t OH_PixelmapImageInfo_Release(OH_Pixelmap_ImageInfo *info) {
    free(info);
    return 0;
}

int32_t OH_PixelmapImageInfo_GetWidth(OH_Pixelmap_ImageInfo *info, uint32_t *width) {
    if (info == NULL || width == NULL) {
        return 401;
    }
    *width = info->width;
    return 0;
}

int32_t OH_PixelmapImageInfo_GetHeight(OH_Pixelmap_ImageInfo *info, uint32_t *height) {
    if (info == NULL || height == NULL) {
        return 401;
    }
    *height = info->height;
    return 0;
}

int32_t OH_PixelmapImageInfo_GetRowStride(OH_Pixelmap_ImageInfo *info, uint32_t *row_stride) {
    if (info == NULL || row_stride == NULL) {
        return 401;
    }
    *row_stride = info->row_stride;
    return 0;
}

int32_t OH_PixelmapImageInfo_GetPixelFormat(OH_Pixelmap_ImageInfo *info, int32_t *pixel_format) {
    if (info == NULL || pixel_format == NULL) {
        return 401;
    }
    *pixel_format = info->pixel_format;
    return 0;
}

int32_t OH_PixelmapNative_GetImageInfo(OH_PixelmapNative *pixelmap,
                                       OH_Pixelmap_ImageInfo *info) {
    if (pixelmap == NULL || info == NULL) {
        return 401;
    }
    info->width = pixelmap->width;
    info->height = pixelmap->height;
    info->row_stride = pixelmap->row_stride;
    info->pixel_format = pixelmap->pixel_format;
    return 0;
}

int32_t OH_PixelmapNative_ReadPixels(OH_PixelmapNative *pixelmap, uint8_t *destination,
                                     size_t *buffer_size) {
    size_t total;
    if (pixelmap == NULL || destination == NULL || buffer_size == NULL) {
        return 401;
    }
    total = (size_t)pixelmap->row_stride * pixelmap->height;
    if (*buffer_size < total) {
        return 401;
    }
    memcpy(destination, pixelmap->pixels, total);
    *buffer_size = total;
    shim_log("read-pixels width=%u height=%u stride=%u format=%d",
             pixelmap->width, pixelmap->height, pixelmap->row_stride, pixelmap->pixel_format);
    return 0;
}

int32_t OH_PixelmapNative_Release(OH_PixelmapNative *pixelmap) {
    if (pixelmap != NULL) {
        free(pixelmap->pixels);
        free(pixelmap);
    }
    return 0;
}

int32_t OH_PixelmapNative_Destroy(OH_PixelmapNative **pixelmap) {
    if (pixelmap == NULL || *pixelmap == NULL) {
        return 401;
    }
    free((*pixelmap)->pixels);
    free(*pixelmap);
    *pixelmap = NULL;
    return 0;
}
