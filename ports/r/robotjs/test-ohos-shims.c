#define _POSIX_C_SOURCE 200809L

/* Test-only OpenHarmony service shims used by the port's installed-package
 * test. This single source is compiled into libohinput.so,
 * libnative_display_manager.so, and libpixelmap.so in a temporary directory
 * and loaded through LD_LIBRARY_PATH so the addon's real dlopen paths, key and
 * mouse injection calls, display enumeration, and screen capture conversion
 * can be exercised without a live OpenHarmony desktop session.
 */

#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct OH_PixelmapNative OH_PixelmapNative;
#include <multimodalinput/oh_input_manager.h>
#include <window_manager/oh_display_capture.h>
#include <window_manager/oh_display_info.h>
#include <window_manager/oh_display_manager.h>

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
};

struct OH_Pixelmap_ImageInfo {
	uint32_t width;
	uint32_t height;
	uint32_t row_stride;
	int32_t pixel_format;
};

struct OH_PixelmapNative {
	uint32_t width;
	uint32_t height;
	uint32_t row_stride;
	int32_t pixel_format;
	uint8_t *pixels;
};

static void shim_log(const char *format, ...)
{
	const char *path = getenv("TEST_ROBOTJS_SHIM_LOG");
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

static int env_int(const char *name, int fallback)
{
	const char *value = getenv(name);
	if (value == NULL || value[0] == '\0') {
		return fallback;
	}
	return atoi(value);
}

static int32_t env_pixel_format(void)
{
	const char *value = getenv("TEST_ROBOTJS_PIXEL_FORMAT");
	if (value != NULL && strcmp(value, "BGRA_8888") == 0) {
		return PIXEL_FORMAT_BGRA_8888;
	}
	if (value != NULL && strcmp(value, "RGB_888") == 0) {
		return PIXEL_FORMAT_RGB_888;
	}
	return PIXEL_FORMAT_RGBA_8888;
}

static size_t bytes_for_format(int32_t pixel_format)
{
	if (pixel_format == PIXEL_FORMAT_BGRA_8888 ||
	    pixel_format == PIXEL_FORMAT_RGBA_8888) {
		return 4;
	}
	if (pixel_format == PIXEL_FORMAT_RGB_888) {
		return 3;
	}
	return 0;
}

static double pointer_x = 10.0;
static double pointer_y = 20.0;
static bool pointer_initialized = false;

static void initialize_pointer(void)
{
	if (pointer_initialized) {
		return;
	}
	pointer_initialized = true;
	pointer_x = (double)env_int("TEST_ROBOTJS_POINTER_X", 10);
	pointer_y = (double)env_int("TEST_ROBOTJS_POINTER_Y", 20);
}

/* Input Kit shim. */

struct Input_KeyEvent *OH_Input_CreateKeyEvent(void)
{
	return calloc(1, sizeof(struct Input_KeyEvent));
}

void OH_Input_DestroyKeyEvent(struct Input_KeyEvent **key_event)
{
	if (key_event != NULL) {
		free(*key_event);
		*key_event = NULL;
	}
}

void OH_Input_SetKeyEventAction(struct Input_KeyEvent *key_event, int32_t action)
{
	if (key_event != NULL) {
		key_event->action = action;
	}
}

void OH_Input_SetKeyEventKeyCode(struct Input_KeyEvent *key_event, int32_t key_code)
{
	if (key_event != NULL) {
		key_event->key_code = key_code;
	}
}

int32_t OH_Input_InjectKeyEvent(const struct Input_KeyEvent *key_event)
{
	if (key_event == NULL) {
		return INPUT_PARAMETER_ERROR;
	}
	shim_log("inject-key %d %d", key_event->action, key_event->key_code);
	return INPUT_SUCCESS;
}

struct Input_MouseEvent *OH_Input_CreateMouseEvent(void)
{
	struct Input_MouseEvent *event = calloc(1, sizeof(struct Input_MouseEvent));
	if (event != NULL) {
		event->button = MOUSE_BUTTON_NONE;
		event->axis_type = -1;
	}
	return event;
}

void OH_Input_DestroyMouseEvent(struct Input_MouseEvent **mouse_event)
{
	if (mouse_event != NULL) {
		free(*mouse_event);
		*mouse_event = NULL;
	}
}

void OH_Input_SetMouseEventAction(struct Input_MouseEvent *mouse_event, int32_t action)
{
	if (mouse_event != NULL) {
		mouse_event->action = action;
	}
}

void OH_Input_SetMouseEventDisplayX(struct Input_MouseEvent *mouse_event, int32_t display_x)
{
	if (mouse_event != NULL) {
		mouse_event->display_x = display_x;
	}
}

void OH_Input_SetMouseEventDisplayY(struct Input_MouseEvent *mouse_event, int32_t display_y)
{
	if (mouse_event != NULL) {
		mouse_event->display_y = display_y;
	}
}

void OH_Input_SetMouseEventButton(struct Input_MouseEvent *mouse_event, int32_t button)
{
	if (mouse_event != NULL) {
		mouse_event->button = button;
	}
}

void OH_Input_SetMouseEventAxisType(struct Input_MouseEvent *mouse_event, int32_t axis_type)
{
	if (mouse_event != NULL) {
		mouse_event->axis_type = axis_type;
	}
}

void OH_Input_SetMouseEventAxisValue(struct Input_MouseEvent *mouse_event, float axis_value)
{
	if (mouse_event != NULL) {
		mouse_event->axis_value = axis_value;
	}
}

int32_t OH_Input_InjectMouseEvent(const struct Input_MouseEvent *mouse_event)
{
	if (mouse_event == NULL) {
		return INPUT_PARAMETER_ERROR;
	}
	initialize_pointer();
	if (mouse_event->action == MOUSE_ACTION_MOVE) {
		pointer_x = (double)mouse_event->display_x;
		pointer_y = (double)mouse_event->display_y;
	}
	shim_log("inject-mouse %d %d %d %d %d %.2f",
	         mouse_event->action,
	         mouse_event->button,
	         mouse_event->display_x,
	         mouse_event->display_y,
	         mouse_event->axis_type,
	         (double)mouse_event->axis_value);
	return INPUT_SUCCESS;
}

Input_Result OH_Input_GetPointerLocation(int32_t *display_id, double *display_x, double *display_y)
{
	if (display_id == NULL || display_x == NULL || display_y == NULL) {
		return INPUT_PARAMETER_ERROR;
	}
	initialize_pointer();
	*display_id = 7;
	*display_x = pointer_x;
	*display_y = pointer_y;
	return INPUT_SUCCESS;
}

/* Display manager shim. */

static void main_display_size(uint32_t *width, uint32_t *height)
{
	*width = (uint32_t)env_int("TEST_ROBOTJS_DISPLAY_WIDTH", 8);
	*height = (uint32_t)env_int("TEST_ROBOTJS_DISPLAY_HEIGHT", 4);
}

NativeDisplayManager_ErrorCode OH_NativeDisplayManager_GetDefaultDisplayId(uint64_t *display_id)
{
	if (display_id == NULL) {
		return DISPLAY_MANAGER_ERROR_INVALID_PARAM;
	}
	*display_id = 7;
	return DISPLAY_MANAGER_OK;
}

NativeDisplayManager_ErrorCode OH_NativeDisplayManager_GetDefaultDisplayWidth(int32_t *width)
{
	if (width == NULL) {
		return DISPLAY_MANAGER_ERROR_INVALID_PARAM;
	}
	uint32_t value = 0;
	uint32_t height = 0;
	main_display_size(&value, &height);
	*width = (int32_t)value;
	return DISPLAY_MANAGER_OK;
}

NativeDisplayManager_ErrorCode OH_NativeDisplayManager_GetDefaultDisplayHeight(int32_t *height)
{
	if (height == NULL) {
		return DISPLAY_MANAGER_ERROR_INVALID_PARAM;
	}
	uint32_t width = 0;
	uint32_t value = 0;
	main_display_size(&width, &value);
	*height = (int32_t)value;
	return DISPLAY_MANAGER_OK;
}

NativeDisplayManager_ErrorCode OH_NativeDisplayManager_CreateAllDisplays(
	NativeDisplayManager_DisplaysInfo **all_displays)
{
	if (all_displays == NULL) {
		return DISPLAY_MANAGER_ERROR_INVALID_PARAM;
	}
	uint32_t main_width = 0;
	uint32_t main_height = 0;
	main_display_size(&main_width, &main_height);
	uint32_t count = (uint32_t)env_int("TEST_ROBOTJS_DISPLAY_COUNT", 2);
	if (count == 0) {
		count = 1;
	}
	NativeDisplayManager_DisplaysInfo *info = calloc(1, sizeof(*info));
	if (info == NULL) {
		return DISPLAY_MANAGER_ERROR_SYSTEM_ABNORMAL;
	}
	info->displaysInfo = calloc(count, sizeof(*info->displaysInfo));
	if (info->displaysInfo == NULL) {
		free(info);
		return DISPLAY_MANAGER_ERROR_SYSTEM_ABNORMAL;
	}
	info->displaysLength = count;
	for (uint32_t index = 0; index < count; index++) {
		NativeDisplayManager_DisplayInfo *display = &info->displaysInfo[index];
		display->id = index == 0 ? 7u : (uint32_t)(9u + index - 1u);
		snprintf(display->name, sizeof(display->name), "shim-display-%u", index);
		display->isAlive = true;
		display->width = index == 0 ? (int32_t)main_width : 4;
		display->height = index == 0 ? (int32_t)main_height : 4;
		display->physicalWidth = display->width;
		display->physicalHeight = display->height;
		display->availableWidth = (uint32_t)display->width;
		display->availableHeight = (uint32_t)display->height;
	}
	*all_displays = info;
	return DISPLAY_MANAGER_OK;
}

void OH_NativeDisplayManager_DestroyAllDisplays(NativeDisplayManager_DisplaysInfo *all_displays)
{
	if (all_displays != NULL) {
		free(all_displays->displaysInfo);
		free(all_displays);
	}
}

NativeDisplayManager_ErrorCode OH_NativeDisplayManager_GetDisplayPosition(
	uint64_t display_id, int32_t *x, int32_t *y)
{
	if (x == NULL || y == NULL) {
		return DISPLAY_MANAGER_ERROR_INVALID_PARAM;
	}
	uint32_t main_width = 0;
	uint32_t main_height = 0;
	main_display_size(&main_width, &main_height);
	if (display_id == 7) {
		*x = 0;
		*y = 0;
		return DISPLAY_MANAGER_OK;
	}
	*x = (int32_t)main_width + (int32_t)(display_id - 9u) * 4;
	*y = 0;
	return DISPLAY_MANAGER_OK;
}

static uint8_t channel_value(size_t x, size_t y, unsigned int channel)
{
	if (channel == 0) {
		return (uint8_t)((x * 40u + 10u) & 0xFFu);
	}
	if (channel == 1) {
		return (uint8_t)((y * 50u + 20u) & 0xFFu);
	}
	return (uint8_t)(((x + y) * 30u + 30u) & 0xFFu);
}

NativeDisplayManager_ErrorCode OH_NativeDisplayManager_CaptureScreenPixelmap(
	uint32_t display_id, OH_PixelmapNative **pixelmap)
{
	if (pixelmap == NULL) {
		return DISPLAY_MANAGER_ERROR_INVALID_PARAM;
	}
	uint32_t width = 0;
	uint32_t height = 0;
	main_display_size(&width, &height);
	if (display_id != 7u && display_id != 0u) {
		width = 4;
		height = 4;
	}
	int32_t pixel_format = env_pixel_format();
	size_t bytes_per_pixel = bytes_for_format(pixel_format);
	if (bytes_per_pixel == 0) {
		return DISPLAY_MANAGER_ERROR_SYSTEM_ABNORMAL;
	}
	OH_PixelmapNative *result = calloc(1, sizeof(*result));
	if (result == NULL) {
		return DISPLAY_MANAGER_ERROR_SYSTEM_ABNORMAL;
	}
	result->width = width;
	result->height = height;
	result->row_stride = width * (uint32_t)bytes_per_pixel;
	result->pixel_format = pixel_format;
	result->pixels = calloc(result->height, result->row_stride);
	if (result->pixels == NULL) {
		free(result);
		return DISPLAY_MANAGER_ERROR_SYSTEM_ABNORMAL;
	}
	for (uint32_t y = 0; y < height; y++) {
		for (uint32_t x = 0; x < width; x++) {
			uint8_t *pixel = result->pixels + (size_t)y * result->row_stride +
			                 (size_t)x * bytes_per_pixel;
			uint8_t red = channel_value(x, y, 0);
			uint8_t green = channel_value(x, y, 1);
			uint8_t blue = channel_value(x, y, 2);
			if (pixel_format == PIXEL_FORMAT_BGRA_8888) {
				pixel[0] = blue;
				pixel[1] = green;
				pixel[2] = red;
				pixel[3] = 0xFF;
			} else if (pixel_format == PIXEL_FORMAT_RGBA_8888) {
				pixel[0] = red;
				pixel[1] = green;
				pixel[2] = blue;
				pixel[3] = 0xFF;
			} else {
				pixel[0] = red;
				pixel[1] = green;
				pixel[2] = blue;
			}
		}
	}
	shim_log("capture %u %u %u %d", display_id, width, height, pixel_format);
	*pixelmap = result;
	return DISPLAY_MANAGER_OK;
}

/* Pixelmap shim. */

Image_ErrorCode OH_PixelmapImageInfo_Create(OH_Pixelmap_ImageInfo **info)
{
	if (info == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	*info = calloc(1, sizeof(**info));
	return *info == NULL ? IMAGE_ALLOC_FAILED : IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapImageInfo_Release(OH_Pixelmap_ImageInfo *info)
{
	free(info);
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapImageInfo_GetWidth(OH_Pixelmap_ImageInfo *info, uint32_t *width)
{
	if (info == NULL || width == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	*width = info->width;
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapImageInfo_GetHeight(OH_Pixelmap_ImageInfo *info, uint32_t *height)
{
	if (info == NULL || height == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	*height = info->height;
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapImageInfo_GetRowStride(OH_Pixelmap_ImageInfo *info, uint32_t *row_stride)
{
	if (info == NULL || row_stride == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	*row_stride = info->row_stride;
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapImageInfo_GetPixelFormat(OH_Pixelmap_ImageInfo *info, int32_t *pixel_format)
{
	if (info == NULL || pixel_format == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	*pixel_format = info->pixel_format;
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapNative_GetImageInfo(
	OH_PixelmapNative *pixelmap, OH_Pixelmap_ImageInfo *image_info)
{
	if (pixelmap == NULL || image_info == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	image_info->width = pixelmap->width;
	image_info->height = pixelmap->height;
	image_info->row_stride = pixelmap->row_stride;
	image_info->pixel_format = pixelmap->pixel_format;
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapNative_ReadPixels(
	OH_PixelmapNative *pixelmap, uint8_t *destination, size_t *buffer_size)
{
	if (pixelmap == NULL || destination == NULL || buffer_size == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	size_t required = (size_t)pixelmap->height * pixelmap->row_stride;
	if (*buffer_size < required) {
		return IMAGE_BAD_PARAMETER;
	}
	memcpy(destination, pixelmap->pixels, required);
	*buffer_size = required;
	shim_log("read-pixels %u %u %u %d",
	         pixelmap->width, pixelmap->height, pixelmap->row_stride, pixelmap->pixel_format);
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapNative_Release(OH_PixelmapNative *pixelmap)
{
	if (pixelmap != NULL) {
		free(pixelmap->pixels);
		free(pixelmap);
	}
	return IMAGE_SUCCESS;
}

Image_ErrorCode OH_PixelmapNative_Destroy(OH_PixelmapNative **pixelmap)
{
	if (pixelmap == NULL || *pixelmap == NULL) {
		return IMAGE_BAD_PARAMETER;
	}
	free((*pixelmap)->pixels);
	free(*pixelmap);
	*pixelmap = NULL;
	return IMAGE_SUCCESS;
}
