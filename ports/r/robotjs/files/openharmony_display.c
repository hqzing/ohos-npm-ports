#define _POSIX_C_SOURCE 200809L

/* OpenHarmony display backend for robotjs.
 *
 * Desktop robotjs uses Xlib to query screen dimensions and XGetImage to grab
 * pixels. OpenHarmony exposes the same concepts through the Window Manager
 * display NDK (`libnative_display_manager.so`) and the Image Kit pixelmap NDK.
 * Both shared libraries are loaded with dlopen so the addon remains usable for
 * bitmap APIs on hosts where the display service libraries are absent.
 */

#include <dlfcn.h>
#include <limits.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <multimedia/image_framework/image/image_common.h>
#include <window_manager/oh_display_info.h>
#include <window_manager/oh_display_manager.h>

#include "openharmony_display.h"

/* Keep the pixelmap NDK types opaque here: the public pixelmap_native.h header
 * includes the SDK's N-API header, which cannot be combined with the Node.js
 * N-API headers used to build an addon. Capture and pixelmap calls are resolved
 * through dlopen, so only the ABI-compatible opaque types are required. */
typedef struct OH_PixelmapNative OH_PixelmapNative;
typedef struct OH_Pixelmap_ImageInfo OH_Pixelmap_ImageInfo;

#define OPENHARMONY_PIXEL_FORMAT_UNKNOWN 0
#define OPENHARMONY_PIXEL_FORMAT_RGBA_8888 3
#define OPENHARMONY_PIXEL_FORMAT_BGRA_8888 4
#define OPENHARMONY_PIXEL_FORMAT_RGB_888 5

typedef NativeDisplayManager_ErrorCode (*get_default_id_fn)(uint64_t *);
typedef NativeDisplayManager_ErrorCode (*get_default_width_fn)(int32_t *);
typedef NativeDisplayManager_ErrorCode (*get_default_height_fn)(int32_t *);
typedef NativeDisplayManager_ErrorCode (*create_all_displays_fn)(NativeDisplayManager_DisplaysInfo **);
typedef void (*destroy_all_displays_fn)(NativeDisplayManager_DisplaysInfo *);
typedef NativeDisplayManager_ErrorCode (*get_display_position_fn)(uint64_t, int32_t *, int32_t *);
typedef NativeDisplayManager_ErrorCode (*capture_screen_pixelmap_fn)(uint32_t, OH_PixelmapNative **);

typedef struct DisplayApi {
	void *library;
	get_default_id_fn get_default_id;
	get_default_width_fn get_default_width;
	get_default_height_fn get_default_height;
	create_all_displays_fn create_all_displays;
	destroy_all_displays_fn destroy_all_displays;
	get_display_position_fn get_display_position;
	capture_screen_pixelmap_fn capture_screen_pixelmap;
} DisplayApi;

typedef Image_ErrorCode (*image_info_create_fn)(OH_Pixelmap_ImageInfo **);
typedef Image_ErrorCode (*image_info_release_fn)(OH_Pixelmap_ImageInfo *);
typedef Image_ErrorCode (*image_info_get_width_fn)(OH_Pixelmap_ImageInfo *, uint32_t *);
typedef Image_ErrorCode (*image_info_get_height_fn)(OH_Pixelmap_ImageInfo *, uint32_t *);
typedef Image_ErrorCode (*image_info_get_row_stride_fn)(OH_Pixelmap_ImageInfo *, uint32_t *);
typedef Image_ErrorCode (*image_info_get_pixel_format_fn)(OH_Pixelmap_ImageInfo *, int32_t *);
typedef Image_ErrorCode (*pixelmap_get_image_info_fn)(OH_PixelmapNative *, OH_Pixelmap_ImageInfo *);
typedef Image_ErrorCode (*pixelmap_read_pixels_fn)(OH_PixelmapNative *, uint8_t *, size_t *);
typedef Image_ErrorCode (*pixelmap_release_fn)(OH_PixelmapNative *);
typedef Image_ErrorCode (*pixelmap_destroy_fn)(OH_PixelmapNative **);

typedef struct PixelmapApi {
	void *library;
	image_info_create_fn image_info_create;
	image_info_release_fn image_info_release;
	image_info_get_width_fn image_info_get_width;
	image_info_get_height_fn image_info_get_height;
	image_info_get_row_stride_fn image_info_get_row_stride;
	image_info_get_pixel_format_fn image_info_get_pixel_format;
	pixelmap_get_image_info_fn get_image_info;
	pixelmap_read_pixels_fn read_pixels;
	pixelmap_release_fn release;
	pixelmap_destroy_fn destroy;
} PixelmapApi;

static pthread_once_t display_api_once = PTHREAD_ONCE_INIT;
static DisplayApi display_api;
static bool display_api_available = false;

static pthread_once_t pixelmap_api_once = PTHREAD_ONCE_INIT;
static PixelmapApi pixelmap_api;
static bool pixelmap_api_available = false;

static void load_symbol(void *library, const char *name, void *destination)
{
	void *symbol = dlsym(library, name);
	memcpy(destination, &symbol, sizeof(symbol));
}

static bool display_api_complete(const DisplayApi *api)
{
	return api->get_default_id != NULL &&
	       api->get_default_width != NULL &&
	       api->get_default_height != NULL &&
	       api->capture_screen_pixelmap != NULL;
}

static void load_display_api_once(void)
{
	const char *library_names[] = {"libnative_display_manager.so", "libnative_display_manager.z.so"};
	const size_t library_count = sizeof(library_names) / sizeof(library_names[0]);

	for (size_t index = 0; index < library_count; index++) {
		void *library = dlopen(library_names[index], RTLD_NOW | RTLD_LOCAL);
		if (library == NULL) {
			continue;
		}

		DisplayApi candidate;
		memset(&candidate, 0, sizeof(candidate));
		candidate.library = library;
		load_symbol(library, "OH_NativeDisplayManager_GetDefaultDisplayId", &candidate.get_default_id);
		load_symbol(library, "OH_NativeDisplayManager_GetDefaultDisplayWidth", &candidate.get_default_width);
		load_symbol(library, "OH_NativeDisplayManager_GetDefaultDisplayHeight", &candidate.get_default_height);
		load_symbol(library, "OH_NativeDisplayManager_CreateAllDisplays", &candidate.create_all_displays);
		load_symbol(library, "OH_NativeDisplayManager_DestroyAllDisplays", &candidate.destroy_all_displays);
		load_symbol(library, "OH_NativeDisplayManager_GetDisplayPosition", &candidate.get_display_position);
		load_symbol(library, "OH_NativeDisplayManager_CaptureScreenPixelmap", &candidate.capture_screen_pixelmap);

		if (display_api_complete(&candidate)) {
			display_api = candidate;
			display_api_available = true;
			return;
		}
		dlclose(library);
	}
}

static DisplayApi *get_display_api(void)
{
	pthread_once(&display_api_once, load_display_api_once);
	return display_api_available ? &display_api : NULL;
}

static bool pixelmap_api_complete(const PixelmapApi *api)
{
	return api->image_info_create != NULL &&
	       api->image_info_release != NULL &&
	       api->image_info_get_width != NULL &&
	       api->image_info_get_height != NULL &&
	       api->image_info_get_row_stride != NULL &&
	       api->image_info_get_pixel_format != NULL &&
	       api->get_image_info != NULL &&
	       api->read_pixels != NULL &&
	       api->release != NULL;
}

static void load_pixelmap_api_once(void)
{
	const char *library_names[] = {
		"libpixelmap.so",
		"libpixelmap.z.so",
		"libpixelmap_ndk.z.so"
	};
	const size_t library_count = sizeof(library_names) / sizeof(library_names[0]);

	for (size_t index = 0; index < library_count; index++) {
		void *library = dlopen(library_names[index], RTLD_NOW | RTLD_LOCAL);
		if (library == NULL) {
			continue;
		}

		PixelmapApi candidate;
		memset(&candidate, 0, sizeof(candidate));
		candidate.library = library;
		load_symbol(library, "OH_PixelmapImageInfo_Create", &candidate.image_info_create);
		load_symbol(library, "OH_PixelmapImageInfo_Release", &candidate.image_info_release);
		load_symbol(library, "OH_PixelmapImageInfo_GetWidth", &candidate.image_info_get_width);
		load_symbol(library, "OH_PixelmapImageInfo_GetHeight", &candidate.image_info_get_height);
		load_symbol(library, "OH_PixelmapImageInfo_GetRowStride", &candidate.image_info_get_row_stride);
		load_symbol(library, "OH_PixelmapImageInfo_GetPixelFormat", &candidate.image_info_get_pixel_format);
		load_symbol(library, "OH_PixelmapNative_GetImageInfo", &candidate.get_image_info);
		load_symbol(library, "OH_PixelmapNative_ReadPixels", &candidate.read_pixels);
		load_symbol(library, "OH_PixelmapNative_Release", &candidate.release);
		load_symbol(library, "OH_PixelmapNative_Destroy", &candidate.destroy);

		if (pixelmap_api_complete(&candidate)) {
			pixelmap_api = candidate;
			pixelmap_api_available = true;
			return;
		}
		dlclose(library);
	}
}

static PixelmapApi *get_pixelmap_api(void)
{
	pthread_once(&pixelmap_api_once, load_pixelmap_api_once);
	return pixelmap_api_available ? &pixelmap_api : NULL;
}

MMSize openharmony_get_main_display_size(void)
{
	DisplayApi *api = get_display_api();
	if (api == NULL) {
		return MMSizeMake(0, 0);
	}

	int32_t width = 0;
	int32_t height = 0;
	if (api->get_default_width(&width) != DISPLAY_MANAGER_OK ||
	    api->get_default_height(&height) != DISPLAY_MANAGER_OK ||
	    width <= 0 || height <= 0) {
		return MMSizeMake(0, 0);
	}
	return MMSizeMake((size_t)width, (size_t)height);
}

MMDisplay *openharmony_get_display_list(size_t *count)
{
	if (count == NULL) {
		return NULL;
	}
	*count = 0;

	DisplayApi *api = get_display_api();
	if (api == NULL) {
		return NULL;
	}

	uint64_t default_id = 0;
	if (api->get_default_id(&default_id) != DISPLAY_MANAGER_OK) {
		default_id = 0;
	}

	if (api->create_all_displays != NULL && api->destroy_all_displays != NULL) {
		NativeDisplayManager_DisplaysInfo *all_displays = NULL;
		if (api->create_all_displays(&all_displays) == DISPLAY_MANAGER_OK &&
		    all_displays != NULL) {
			size_t active_count = 0;
			for (uint32_t index = 0; index < all_displays->displaysLength; index++) {
				NativeDisplayManager_DisplayInfo *info = &all_displays->displaysInfo[index];
				if (info->width > 0 && info->height > 0) {
					active_count++;
				}
			}
			if (active_count > 0) {
				MMDisplay *list = calloc(active_count, sizeof(MMDisplay));
				if (list != NULL) {
					size_t position = 0;
					bool main_assigned = false;
					for (uint32_t index = 0; index < all_displays->displaysLength; index++) {
						NativeDisplayManager_DisplayInfo *info =
							&all_displays->displaysInfo[index];
						if (info->width <= 0 || info->height <= 0) {
							continue;
						}
						list[position].id = info->id;
						list[position].x = 0;
						list[position].y = 0;
						if (api->get_display_position != NULL) {
							int32_t x = 0;
							int32_t y = 0;
							if (api->get_display_position((uint64_t)info->id,
							                              &x, &y) == DISPLAY_MANAGER_OK) {
								list[position].x = x;
								list[position].y = y;
							}
						}
						list[position].width = (size_t)info->width;
						list[position].height = (size_t)info->height;
						list[position].isMain = (uint64_t)info->id == default_id;
						if (list[position].isMain) {
							main_assigned = true;
						}
						position++;
					}
					if (!main_assigned && position > 0) {
						list[0].isMain = true;
					}
					*count = position;
					api->destroy_all_displays(all_displays);
					return list;
				}
			}
			api->destroy_all_displays(all_displays);
		}
	}

	MMSize main_size = openharmony_get_main_display_size();
	if (main_size.width == 0 || main_size.height == 0) {
		return NULL;
	}

	MMDisplay *list = calloc(1, sizeof(MMDisplay));
	if (list == NULL) {
		return NULL;
	}
	list[0].id = (uint32_t)default_id;
	list[0].x = 0;
	list[0].y = 0;
	list[0].width = main_size.width;
	list[0].height = main_size.height;
	list[0].isMain = true;
	*count = 1;
	return list;
}

static size_t bytes_per_pixel_for_format(int32_t format)
{
	switch (format) {
		case OPENHARMONY_PIXEL_FORMAT_BGRA_8888:
		case OPENHARMONY_PIXEL_FORMAT_RGBA_8888:
			return 4;
		case OPENHARMONY_PIXEL_FORMAT_RGB_888:
			return 3;
		default:
			return 0;
	}
}

static void fill_bgra_pixel(uint8_t *destination, int32_t format, const uint8_t *source)
{
	switch (format) {
		case OPENHARMONY_PIXEL_FORMAT_BGRA_8888:
			destination[0] = source[0];
			destination[1] = source[1];
			destination[2] = source[2];
			break;
		case OPENHARMONY_PIXEL_FORMAT_RGBA_8888:
		case OPENHARMONY_PIXEL_FORMAT_RGB_888:
			destination[0] = source[2];
			destination[1] = source[1];
			destination[2] = source[0];
			break;
		default:
			break;
	}
	destination[3] = 0xFF;
}

static void release_pixelmap(PixelmapApi *api, OH_PixelmapNative **pixelmap)
{
	if (pixelmap == NULL || *pixelmap == NULL) {
		return;
	}
	if (api->destroy != NULL) {
		api->destroy(pixelmap);
		*pixelmap = NULL;
	} else if (api->release != NULL) {
		api->release(*pixelmap);
		*pixelmap = NULL;
	}
}

MMBitmapRef openharmony_capture_display_rect(MMDisplay display, MMRect rect)
{
	if (rect.size.width == 0 || rect.size.height == 0) {
		return NULL;
	}
	if (rect.size.width > (size_t)INT32_MAX ||
	    rect.size.height > (size_t)INT32_MAX ||
	    rect.origin.x > (size_t)INT32_MAX ||
	    rect.origin.y > (size_t)INT32_MAX) {
		return NULL;
	}

	DisplayApi *display_bound = get_display_api();
	PixelmapApi *pixelmap_bound = get_pixelmap_api();
	if (display_bound == NULL || pixelmap_bound == NULL) {
		return NULL;
	}

	OH_PixelmapNative *pixelmap = NULL;
	if (display_bound->capture_screen_pixelmap(display.id, &pixelmap) != DISPLAY_MANAGER_OK ||
	    pixelmap == NULL) {
		return NULL;
	}

	OH_Pixelmap_ImageInfo *image_info = NULL;
	if (pixelmap_bound->image_info_create(&image_info) != IMAGE_SUCCESS ||
	    image_info == NULL) {
		release_pixelmap(pixelmap_bound, &pixelmap);
		return NULL;
	}

	uint32_t width = 0;
	uint32_t height = 0;
	uint32_t row_stride = 0;
	int32_t pixel_format = OPENHARMONY_PIXEL_FORMAT_UNKNOWN;
	bool info_ok =
		pixelmap_bound->get_image_info(pixelmap, image_info) == IMAGE_SUCCESS &&
		pixelmap_bound->image_info_get_width(image_info, &width) == IMAGE_SUCCESS &&
		pixelmap_bound->image_info_get_height(image_info, &height) == IMAGE_SUCCESS &&
		pixelmap_bound->image_info_get_row_stride(image_info, &row_stride) == IMAGE_SUCCESS &&
		pixelmap_bound->image_info_get_pixel_format(image_info, &pixel_format) == IMAGE_SUCCESS;
	pixelmap_bound->image_info_release(image_info);
	if (!info_ok || width == 0 || height == 0) {
		release_pixelmap(pixelmap_bound, &pixelmap);
		return NULL;
	}

	size_t bytes_per_pixel = bytes_per_pixel_for_format(pixel_format);
	if (bytes_per_pixel == 0) {
		release_pixelmap(pixelmap_bound, &pixelmap);
		return NULL;
	}
	if (row_stride == 0) {
		if (width > SIZE_MAX / bytes_per_pixel) {
			release_pixelmap(pixelmap_bound, &pixelmap);
			return NULL;
		}
		row_stride = (uint32_t)(width * bytes_per_pixel);
	}
	if (row_stride < width * bytes_per_pixel) {
		release_pixelmap(pixelmap_bound, &pixelmap);
		return NULL;
	}
	if (height > SIZE_MAX / row_stride) {
		release_pixelmap(pixelmap_bound, &pixelmap);
		return NULL;
	}

	if (rect.origin.x >= width || rect.origin.y >= height ||
	    rect.size.width > (size_t)width - rect.origin.x ||
	    rect.size.height > (size_t)height - rect.origin.y) {
		release_pixelmap(pixelmap_bound, &pixelmap);
		return NULL;
	}

	size_t source_size = (size_t)row_stride * height;
	uint8_t *source = malloc(source_size);
	if (source == NULL) {
		release_pixelmap(pixelmap_bound, &pixelmap);
		return NULL;
	}
	size_t requested_size = source_size;
	Image_ErrorCode read_result =
		pixelmap_bound->read_pixels(pixelmap, source, &requested_size);
	release_pixelmap(pixelmap_bound, &pixelmap);
	if (read_result != IMAGE_SUCCESS) {
		free(source);
		return NULL;
	}

	const size_t width_out = rect.size.width;
	const size_t height_out = rect.size.height;
	const size_t bytewidth = width_out * 4;
	if (height_out > SIZE_MAX / bytewidth) {
		free(source);
		return NULL;
	}
	uint8_t *destination = calloc(height_out, bytewidth);
	if (destination == NULL) {
		free(source);
		return NULL;
	}

	for (size_t y = 0; y < height_out; y++) {
		const uint8_t *source_row = source +
			((size_t)(rect.origin.y + y) * row_stride) +
			((size_t)rect.origin.x * bytes_per_pixel);
		uint8_t *destination_row = destination + y * bytewidth;
		for (size_t x = 0; x < width_out; x++) {
			fill_bgra_pixel(destination_row + x * 4,
			                pixel_format,
			                source_row + x * bytes_per_pixel);
		}
	}
	free(source);

	return createMMBitmap(destination, width_out, height_out, bytewidth, 32, 4);
}
