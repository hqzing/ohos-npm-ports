#define _POSIX_C_SOURCE 200809L

/*
 * OpenHarmony backend for robotjs.
 *
 * Upstream robotjs uses X11/XTest on Linux. OpenHarmony has no X11 server;
 * this backend loads the multimodal Input Kit NDK (libohinput.so), the
 * Display Manager NDK (libnative_display_manager.so), and the PixelMap NDK
 * (libpixelmap.so) with dlopen so the addon loads on hosts where the services
 * are absent and reports graceful failures instead of crashing.
 */

#include "ohos_backend.h"
#include "MMBitmap.h"
#include "rgb.h"

#include <dlfcn.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* Define the opaque typedef before the Input Kit header because the C header
 * uses OH_PixelmapNative before its own forward declaration. */
typedef struct OH_PixelmapNative OH_PixelmapNative;
#include <multimodalinput/oh_input_manager.h>

typedef struct OH_PixelmapNative OH_PixelmapNative;
typedef struct OH_Pixelmap_ImageInfo OH_Pixelmap_ImageInfo;

/* Pixel formats from multimedia/image_framework/image/pixelmap_native.h. */
#define OHOS_PIXEL_FORMAT_RGB_565 2
#define OHOS_PIXEL_FORMAT_RGBA_8888 3
#define OHOS_PIXEL_FORMAT_BGRA_8888 4
#define OHOS_PIXEL_FORMAT_RGB_888 5

typedef Input_KeyEvent *(*oh_create_key_event_fn)(void);
typedef void (*oh_destroy_key_event_fn)(Input_KeyEvent **key_event);
typedef void (*oh_set_key_event_action_fn)(Input_KeyEvent *key_event, int32_t action);
typedef void (*oh_set_key_event_key_code_fn)(Input_KeyEvent *key_event, int32_t key_code);
typedef int32_t (*oh_inject_key_event_fn)(const Input_KeyEvent *key_event);
typedef Input_MouseEvent *(*oh_create_mouse_event_fn)(void);
typedef void (*oh_destroy_mouse_event_fn)(Input_MouseEvent **mouse_event);
typedef void (*oh_set_mouse_event_action_fn)(Input_MouseEvent *mouse_event, int32_t action);
typedef void (*oh_set_mouse_event_display_x_fn)(Input_MouseEvent *mouse_event, int32_t display_x);
typedef void (*oh_set_mouse_event_display_y_fn)(Input_MouseEvent *mouse_event, int32_t display_y);
typedef void (*oh_set_mouse_event_button_fn)(Input_MouseEvent *mouse_event, int32_t button);
typedef void (*oh_set_mouse_event_axis_type_fn)(Input_MouseEvent *mouse_event, int32_t axis_type);
typedef void (*oh_set_mouse_event_axis_value_fn)(Input_MouseEvent *mouse_event, float axis_value);
typedef int32_t (*oh_inject_mouse_event_fn)(const Input_MouseEvent *mouse_event);
typedef Input_Result (*oh_get_pointer_location_fn)(int32_t *display_id, double *display_x,
                                                   double *display_y);

typedef int32_t (*oh_get_display_width_fn)(int32_t *width);
typedef int32_t (*oh_get_display_height_fn)(int32_t *height);
typedef int32_t (*oh_get_display_id_fn)(uint64_t *display_id);
typedef int32_t (*oh_capture_screen_fn)(uint32_t display_id, OH_PixelmapNative **pixelmap);

typedef int32_t (*oh_image_info_create_fn)(OH_Pixelmap_ImageInfo **info);
typedef int32_t (*oh_image_info_release_fn)(OH_Pixelmap_ImageInfo *info);
typedef int32_t (*oh_image_info_get_width_fn)(OH_Pixelmap_ImageInfo *info, uint32_t *width);
typedef int32_t (*oh_image_info_get_height_fn)(OH_Pixelmap_ImageInfo *info, uint32_t *height);
typedef int32_t (*oh_image_info_get_row_stride_fn)(OH_Pixelmap_ImageInfo *info, uint32_t *stride);
typedef int32_t (*oh_image_info_get_pixel_format_fn)(OH_Pixelmap_ImageInfo *info, int32_t *format);
typedef int32_t (*oh_pixelmap_get_image_info_fn)(OH_PixelmapNative *pixelmap, OH_Pixelmap_ImageInfo *info);
typedef int32_t (*oh_pixelmap_read_pixels_fn)(OH_PixelmapNative *pixelmap, uint8_t *destination,
                                              size_t *buffer_size);
typedef int32_t (*oh_pixelmap_release_fn)(OH_PixelmapNative *pixelmap);
typedef int32_t (*oh_pixelmap_destroy_fn)(OH_PixelmapNative **pixelmap);

typedef struct OhInputApi {
    void *library;
    oh_create_key_event_fn create_key_event;
    oh_destroy_key_event_fn destroy_key_event;
    oh_set_key_event_action_fn set_key_event_action;
    oh_set_key_event_key_code_fn set_key_event_key_code;
    oh_inject_key_event_fn inject_key_event;
    oh_create_mouse_event_fn create_mouse_event;
    oh_destroy_mouse_event_fn destroy_mouse_event;
    oh_set_mouse_event_action_fn set_mouse_event_action;
    oh_set_mouse_event_display_x_fn set_mouse_event_display_x;
    oh_set_mouse_event_display_y_fn set_mouse_event_display_y;
    oh_set_mouse_event_button_fn set_mouse_event_button;
    oh_set_mouse_event_axis_type_fn set_mouse_event_axis_type;
    oh_set_mouse_event_axis_value_fn set_mouse_event_axis_value;
    oh_inject_mouse_event_fn inject_mouse_event;
    oh_get_pointer_location_fn get_pointer_location;
} OhInputApi;

typedef struct OhDisplayApi {
    void *library;
    oh_get_display_width_fn get_width;
    oh_get_display_height_fn get_height;
    oh_get_display_id_fn get_id;
    oh_capture_screen_fn capture;
} OhDisplayApi;

typedef struct OhPixelmapApi {
    void *library;
    oh_image_info_create_fn image_info_create;
    oh_image_info_release_fn image_info_release;
    oh_image_info_get_width_fn image_info_get_width;
    oh_image_info_get_height_fn image_info_get_height;
    oh_image_info_get_row_stride_fn image_info_get_row_stride;
    oh_image_info_get_pixel_format_fn image_info_get_pixel_format;
    oh_pixelmap_get_image_info_fn get_image_info;
    oh_pixelmap_read_pixels_fn read_pixels;
    oh_pixelmap_release_fn release_native;
    oh_pixelmap_destroy_fn destroy_native;
} OhPixelmapApi;

static pthread_once_t input_once = PTHREAD_ONCE_INIT;
static pthread_once_t display_once = PTHREAD_ONCE_INIT;
static pthread_once_t pixelmap_once = PTHREAD_ONCE_INIT;
static OhInputApi input_api;
static OhDisplayApi display_api;
static OhPixelmapApi pixelmap_api;
static bool input_available = false;
static bool display_available = false;
static bool pixelmap_available = false;

static int32_t pointer_x = 0;
static int32_t pointer_y = 0;

static void *open_ohos_library(const char *name, const char *fallback_name) {
    void *library = dlopen(name, RTLD_NOW | RTLD_LOCAL);
    if (library == NULL && fallback_name != NULL) {
        library = dlopen(fallback_name, RTLD_NOW | RTLD_LOCAL);
    }
    return library;
}

static void load_symbol(void *library, const char *name, void *destination) {
    void *symbol = dlsym(library, name);
    memcpy(destination, &symbol, sizeof(symbol));
}

static void load_input_once(void) {
    void *library = open_ohos_library("libohinput.so", "libohinput.z.so");
    if (library == NULL) {
        return;
    }

    OhInputApi candidate;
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

    if (candidate.create_key_event == NULL || candidate.destroy_key_event == NULL ||
        candidate.set_key_event_action == NULL || candidate.set_key_event_key_code == NULL ||
        candidate.inject_key_event == NULL || candidate.create_mouse_event == NULL ||
        candidate.destroy_mouse_event == NULL || candidate.set_mouse_event_action == NULL ||
        candidate.set_mouse_event_display_x == NULL || candidate.set_mouse_event_display_y == NULL ||
        candidate.set_mouse_event_button == NULL || candidate.set_mouse_event_axis_type == NULL ||
        candidate.set_mouse_event_axis_value == NULL || candidate.inject_mouse_event == NULL) {
        dlclose(library);
        return;
    }

    input_api = candidate;
    input_available = true;
}

static void load_display_once(void) {
    void *library = open_ohos_library("libnative_display_manager.so",
                                      "libnative_display_manager.z.so");
    if (library == NULL) {
        return;
    }

    OhDisplayApi candidate;
    memset(&candidate, 0, sizeof(candidate));
    candidate.library = library;
    load_symbol(library, "OH_NativeDisplayManager_GetDefaultDisplayWidth", &candidate.get_width);
    load_symbol(library, "OH_NativeDisplayManager_GetDefaultDisplayHeight", &candidate.get_height);
    load_symbol(library, "OH_NativeDisplayManager_GetDefaultDisplayId", &candidate.get_id);
    load_symbol(library, "OH_NativeDisplayManager_CaptureScreenPixelmap", &candidate.capture);

    if (candidate.get_width == NULL || candidate.get_height == NULL) {
        dlclose(library);
        return;
    }

    display_api = candidate;
    display_available = true;
}

static void load_pixelmap_once(void) {
    void *library = open_ohos_library("libpixelmap.so", "libpixelmap.z.so");
    if (library == NULL) {
        return;
    }

    OhPixelmapApi candidate;
    memset(&candidate, 0, sizeof(candidate));
    candidate.library = library;
    load_symbol(library, "OH_PixelmapImageInfo_Create", &candidate.image_info_create);
    load_symbol(library, "OH_PixelmapImageInfo_Release", &candidate.image_info_release);
    load_symbol(library, "OH_PixelmapImageInfo_GetWidth", &candidate.image_info_get_width);
    load_symbol(library, "OH_PixelmapImageInfo_GetHeight", &candidate.image_info_get_height);
    load_symbol(library, "OH_PixelmapImageInfo_GetRowStride", &candidate.image_info_get_row_stride);
    load_symbol(library, "OH_PixelmapImageInfo_GetPixelFormat",
                &candidate.image_info_get_pixel_format);
    load_symbol(library, "OH_PixelmapNative_GetImageInfo", &candidate.get_image_info);
    load_symbol(library, "OH_PixelmapNative_ReadPixels", &candidate.read_pixels);
    load_symbol(library, "OH_PixelmapNative_Release", &candidate.release_native);
    load_symbol(library, "OH_PixelmapNative_Destroy", &candidate.destroy_native);

    if (candidate.image_info_create == NULL || candidate.image_info_release == NULL ||
        candidate.image_info_get_width == NULL || candidate.image_info_get_height == NULL ||
        candidate.image_info_get_row_stride == NULL ||
        candidate.image_info_get_pixel_format == NULL || candidate.get_image_info == NULL ||
        candidate.read_pixels == NULL ||
        (candidate.release_native == NULL && candidate.destroy_native == NULL)) {
        dlclose(library);
        return;
    }

    pixelmap_api = candidate;
    pixelmap_available = true;
}

static OhInputApi *get_input_api(void) {
    pthread_once(&input_once, load_input_once);
    return input_available ? &input_api : NULL;
}

static OhDisplayApi *get_display_api(void) {
    pthread_once(&display_once, load_display_once);
    return display_available ? &display_api : NULL;
}

static OhPixelmapApi *get_pixelmap_api(void) {
    pthread_once(&pixelmap_once, load_pixelmap_once);
    return pixelmap_available ? &pixelmap_api : NULL;
}

bool ohos_backend_get_display_size(size_t *width, size_t *height) {
    OhDisplayApi *api = get_display_api();
    int32_t display_width = 0;
    int32_t display_height = 0;

    if (api == NULL || width == NULL || height == NULL) {
        return false;
    }
    if (api->get_width(&display_width) != 0 || api->get_height(&display_height) != 0) {
        return false;
    }
    if (display_width <= 0 || display_height <= 0) {
        return false;
    }

    *width = (size_t)display_width;
    *height = (size_t)display_height;
    return true;
}

bool ohos_backend_get_mouse_pos(int32_t *x, int32_t *y) {
    OhInputApi *api = get_input_api();

    if (x == NULL || y == NULL) {
        return false;
    }
    if (api != NULL && api->get_pointer_location != NULL) {
        int32_t display_id = 0;
        double display_x = 0.0;
        double display_y = 0.0;
        if (api->get_pointer_location(&display_id, &display_x, &display_y) == INPUT_SUCCESS) {
            pointer_x = (int32_t)display_x;
            pointer_y = (int32_t)display_y;
        }
    }
    *x = pointer_x;
    *y = pointer_y;
    return true;
}

static bool inject_mouse_event(OhInputApi *api, int32_t action, int32_t x, int32_t y,
                               int32_t button, int32_t axis_type, float axis_value) {
    Input_MouseEvent *event = api->create_mouse_event();
    int32_t result;

    if (event == NULL) {
        return false;
    }
    api->set_mouse_event_action(event, action);
    api->set_mouse_event_display_x(event, x);
    api->set_mouse_event_display_y(event, y);
    if (button >= 0) {
        api->set_mouse_event_button(event, button);
    }
    if (axis_type >= 0) {
        api->set_mouse_event_axis_type(event, axis_type);
    }
    if (axis_type >= 0 || axis_value != 0.0f) {
        api->set_mouse_event_axis_value(event, axis_value);
    }
    result = api->inject_mouse_event(event);
    api->destroy_mouse_event(&event);
    return result == INPUT_SUCCESS;
}

bool ohos_backend_move_mouse(int32_t x, int32_t y) {
    OhInputApi *api = get_input_api();
    bool injected;

    if (api == NULL) {
        return false;
    }
    injected = inject_mouse_event(api, MOUSE_ACTION_MOVE, x, y, MOUSE_BUTTON_NONE, -1, 0.0f);
    if (injected) {
        pointer_x = x;
        pointer_y = y;
    }
    return injected;
}

static int32_t robot_button_to_ohos(int32_t robot_button) {
    switch (robot_button) {
        case 1:
            return MOUSE_BUTTON_LEFT;
        case 2:
            return MOUSE_BUTTON_MIDDLE;
        case 3:
            return MOUSE_BUTTON_RIGHT;
        default:
            return MOUSE_BUTTON_NONE;
    }
}

bool ohos_backend_toggle_mouse(bool down, int32_t robot_button) {
    OhInputApi *api = get_input_api();
    int32_t button = robot_button_to_ohos(robot_button);
    int32_t x = 0;
    int32_t y = 0;

    if (api == NULL || button == MOUSE_BUTTON_NONE) {
        return false;
    }
    ohos_backend_get_mouse_pos(&x, &y);
    return inject_mouse_event(api, down ? MOUSE_ACTION_BUTTON_DOWN : MOUSE_ACTION_BUTTON_UP,
                              x, y, button, -1, 0.0f);
}

bool ohos_backend_scroll_mouse(int x, int y) {
    OhInputApi *api = get_input_api();
    int32_t pointer_pos_x = 0;
    int32_t pointer_pos_y = 0;
    bool ok = true;

    if (api == NULL || (x == 0 && y == 0)) {
        return false;
    }
    ohos_backend_get_mouse_pos(&pointer_pos_x, &pointer_pos_y);
    if (y != 0) {
        ok = inject_mouse_event(api, MOUSE_ACTION_AXIS_BEGIN, pointer_pos_x, pointer_pos_y,
                                MOUSE_BUTTON_NONE, MOUSE_AXIS_SCROLL_VERTICAL, (float)y) && ok;
    }
    if (x != 0) {
        ok = inject_mouse_event(api, MOUSE_ACTION_AXIS_BEGIN, pointer_pos_x, pointer_pos_y,
                                MOUSE_BUTTON_NONE, MOUSE_AXIS_SCROLL_HORIZONTAL, (float)x) && ok;
    }
    return ok;
}

bool ohos_backend_inject_key(int32_t key_code, bool down) {
    OhInputApi *api = get_input_api();
    Input_KeyEvent *event;
    int32_t result;

    if (api == NULL) {
        return false;
    }
    event = api->create_key_event();
    if (event == NULL) {
        return false;
    }
    api->set_key_event_action(event, down ? KEY_ACTION_DOWN : KEY_ACTION_UP);
    api->set_key_event_key_code(event, key_code);
    result = api->inject_key_event(event);
    api->destroy_key_event(&event);
    return result == INPUT_SUCCESS;
}

static bool convert_pixel_buffer(const uint8_t *raw, uint32_t row_stride, int32_t format,
                                 uint32_t screen_width, uint32_t screen_height, MMRect rect,
                                 uint8_t *output) {
    size_t output_bytewidth = rect.size.width * 4;
    size_t pixel_size;

    (void)screen_height;
    switch (format) {
        case OHOS_PIXEL_FORMAT_RGBA_8888:
        case OHOS_PIXEL_FORMAT_BGRA_8888:
            pixel_size = 4;
            break;
        case OHOS_PIXEL_FORMAT_RGB_888:
            pixel_size = 3;
            break;
        case OHOS_PIXEL_FORMAT_RGB_565:
            pixel_size = 2;
            break;
        default:
            return false;
    }
    if (screen_width < rect.origin.x + rect.size.width) {
        return false;
    }
    if ((size_t)row_stride < (size_t)screen_width * pixel_size) {
        return false;
    }

    for (size_t row = 0; row < rect.size.height; row++) {
        const uint8_t *source_row =
            raw + ((rect.origin.y + row) * (size_t)row_stride) +
            (rect.origin.x * pixel_size);
        uint8_t *target_row = output + (row * output_bytewidth);
        for (size_t column = 0; column < rect.size.width; column++) {
            const uint8_t *pixel = source_row + (column * pixel_size);
            uint8_t *target = target_row + (column * 4);
            uint8_t red;
            uint8_t green;
            uint8_t blue;
            if (format == OHOS_PIXEL_FORMAT_BGRA_8888) {
                blue = pixel[0];
                green = pixel[1];
                red = pixel[2];
            } else if (format == OHOS_PIXEL_FORMAT_RGBA_8888) {
                red = pixel[0];
                green = pixel[1];
                blue = pixel[2];
            } else if (format == OHOS_PIXEL_FORMAT_RGB_888) {
                red = pixel[0];
                green = pixel[1];
                blue = pixel[2];
            } else {
                uint16_t value = (uint16_t)(pixel[0] | ((uint16_t)pixel[1] << 8));
                uint8_t red5 = (uint8_t)((value >> 11) & 0x1f);
                uint8_t green6 = (uint8_t)((value >> 5) & 0x3f);
                uint8_t blue5 = (uint8_t)(value & 0x1f);
                red = (uint8_t)((red5 * 255 + 15) / 31);
                green = (uint8_t)((green6 * 255 + 31) / 63);
                blue = (uint8_t)((blue5 * 255 + 15) / 31);
            }
            target[0] = blue;
            target[1] = green;
            target[2] = red;
            target[3] = 255;
        }
    }
    return true;
}

MMBitmapRef ohos_backend_capture_screen(MMRect rect) {
    OhDisplayApi *display = get_display_api();
    OhPixelmapApi *pixelmap_api_ptr = get_pixelmap_api();
    OH_PixelmapNative *pixelmap = NULL;
    OH_Pixelmap_ImageInfo *image_info = NULL;
    uint64_t display_id = 0;
    uint32_t width = 0;
    uint32_t height = 0;
    uint32_t row_stride = 0;
    int32_t pixel_format = 0;
    uint8_t *raw = NULL;
    uint8_t *output = NULL;
    size_t output_bytewidth;
    bool converted = false;

    if (display == NULL || display->capture == NULL || pixelmap_api_ptr == NULL ||
        rect.size.width == 0 || rect.size.height == 0) {
        return NULL;
    }
    {
        size_t screen_width = 0;
        size_t screen_height = 0;
        if (!ohos_backend_get_display_size(&screen_width, &screen_height)) {
            return NULL;
        }
        if (rect.origin.x > screen_width || rect.origin.y > screen_height ||
            rect.size.width > screen_width - rect.origin.x ||
            rect.size.height > screen_height - rect.origin.y) {
            return NULL;
        }
    }
    if (display->get_id != NULL) {
        if (display->get_id(&display_id) != 0) {
            display_id = 0;
        }
    }
    if (display->capture((uint32_t)display_id, &pixelmap) != 0 || pixelmap == NULL) {
        return NULL;
    }
    if (pixelmap_api_ptr->image_info_create(&image_info) != 0 || image_info == NULL) {
        if (pixelmap_api_ptr->destroy_native != NULL) {
            pixelmap_api_ptr->destroy_native(&pixelmap);
        } else {
            pixelmap_api_ptr->release_native(pixelmap);
        }
        return NULL;
    }
    if (pixelmap_api_ptr->get_image_info(pixelmap, image_info) == 0 &&
        pixelmap_api_ptr->image_info_get_width(image_info, &width) == 0 &&
        pixelmap_api_ptr->image_info_get_height(image_info, &height) == 0 &&
        pixelmap_api_ptr->image_info_get_row_stride(image_info, &row_stride) == 0 &&
        pixelmap_api_ptr->image_info_get_pixel_format(image_info, &pixel_format) == 0 &&
        width > 0 && height > 0 && row_stride > 0 &&
        rect.origin.x + rect.size.width <= width &&
        rect.origin.y + rect.size.height <= height) {
        size_t raw_size = (size_t)row_stride * height;
        raw = (uint8_t *)malloc(raw_size);
        if (raw != NULL) {
            size_t buffer_size = raw_size;
            if (pixelmap_api_ptr->read_pixels(pixelmap, raw, &buffer_size) == 0) {
                output_bytewidth = rect.size.width * 4;
                output = (uint8_t *)malloc(output_bytewidth * rect.size.height);
                if (output != NULL) {
                    converted = convert_pixel_buffer(raw, row_stride, pixel_format, width, height,
                                                     rect, output);
                }
            }
        }
    }
    pixelmap_api_ptr->image_info_release(image_info);
    if (pixelmap_api_ptr->destroy_native != NULL) {
        pixelmap_api_ptr->destroy_native(&pixelmap);
    } else {
        pixelmap_api_ptr->release_native(pixelmap);
    }
    free(raw);
    if (!converted) {
        free(output);
        return NULL;
    }
    {
        MMBitmapRef bitmap = createMMBitmap(output, rect.size.width, rect.size.height,
                                            output_bytewidth, 32, 4);
        if (bitmap == NULL) {
            free(output);
        }
        return bitmap;
    }
}
