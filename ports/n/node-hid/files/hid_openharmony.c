/*******************************************************
 HIDAPI - Multi-Platform library for
 communication with HID devices.

 OpenHarmony backend.

 This backend supports the host-side OpenHarmony HID DDK
 (libhid.z.so + libusb_ndk.z.so) through dlopen so that the
 addon can still load on systems without the DDK service or
 without the DDK permissions. When the DDK is unavailable or
 a device is not a USB HID interface, it falls back to the
 kernel hidraw class interface using direct sysfs traversal.
 The direct traversal avoids libudev, which OpenHarmony does
 not provide.
********************************************************/

#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <libgen.h>
#include <limits.h>
#include <locale.h>
#include <poll.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>
#include <wchar.h>

#include <linux/hidraw.h>
#include <linux/input.h>
#include <hid/hid_ddk_api.h>
#include <hid/hid_ddk_types.h>
#include <usb/usb_ddk_api.h>
#include <usb/usb_ddk_types.h>

#include "hidapi.h"

#ifndef HID_MAX_DESCRIPTOR_SIZE
#define HID_MAX_DESCRIPTOR_SIZE 4096
#endif

#ifndef HIDIOCGINPUT
#define HIDIOCGINPUT(len)    _IOC(_IOC_WRITE|_IOC_READ, 'H', 0x0A, len)
#endif
#ifndef HIDIOCSOUTPUT
#define HIDIOCSOUTPUT(len)   _IOC(_IOC_WRITE|_IOC_READ, 'H', 0x0B, len)
#endif

#define DDK_PATH_PREFIX "ohosddk:"
#define DDK_PATH_PREFIX_LEN 8
#define SYSFS_HIDRAW_CLASS "/class/hidraw"
#define USB_INTERFACE_CLASS_HID 3
#define DDK_MAX_USB_DEVICES 128
#define DDK_MAX_INTERFACES 32

struct hid_ddk_api {
    int loaded;
    int initialized;
    void *usb_library;
    void *hid_library;
    int32_t (*usb_init)(void);
    void (*usb_release)(void);
    int32_t (*usb_get_devices)(struct Usb_DeviceArray *);
    int32_t (*usb_get_device_descriptor)(uint64_t, struct UsbDeviceDescriptor *);
    int32_t (*usb_get_config_descriptor)(uint64_t, uint8_t, struct UsbDdkConfigDescriptor ** const);
    void (*usb_free_config_descriptor)(struct UsbDdkConfigDescriptor * const);
    int32_t (*hid_init)(void);
    int32_t (*hid_release)(void);
    int32_t (*hid_open)(uint64_t, uint8_t, Hid_DeviceHandle **);
    int32_t (*hid_close)(Hid_DeviceHandle **);
    int32_t (*hid_write)(Hid_DeviceHandle *, uint8_t *, uint32_t, uint32_t *);
    int32_t (*hid_read_timeout)(Hid_DeviceHandle *, uint8_t *, uint32_t, int, uint32_t *);
    int32_t (*hid_read)(Hid_DeviceHandle *, uint8_t *, uint32_t, uint32_t *);
    int32_t (*hid_set_nonblocking)(Hid_DeviceHandle *, int);
    int32_t (*hid_get_raw_info)(Hid_DeviceHandle *, Hid_RawDevInfo *);
    int32_t (*hid_get_raw_name)(Hid_DeviceHandle *, char *, uint32_t);
    int32_t (*hid_send_report)(Hid_DeviceHandle *, Hid_ReportType, const uint8_t *, uint32_t);
    int32_t (*hid_get_report)(Hid_DeviceHandle *, Hid_ReportType, uint8_t *, uint32_t);
    int32_t (*hid_get_report_descriptor)(Hid_DeviceHandle *, uint8_t *, uint32_t, uint32_t *);
};

struct hid_device_ {
    int device_handle;
    int is_ddk;
    int blocking;
    Hid_DeviceHandle *ddk_handle;
    uint64_t ddk_device_id;
    uint8_t ddk_interface;
    char *path;
    wchar_t *last_error_str;
    wchar_t *last_read_error_str;
    struct hid_device_info *device_info;
};

static struct hid_ddk_api g_ddk;
static wchar_t *g_last_global_error = NULL;
static int g_ddk_init_attempted = 0;

static const struct hid_api_version api_version = {
    .major = HID_API_VERSION_MAJOR,
    .minor = HID_API_VERSION_MINOR,
    .patch = HID_API_VERSION_PATCH
};

static char *duplicate_string(const char *value)
{
    size_t length;
    char *copy;

    if (!value)
        return NULL;
    length = strlen(value);
    copy = (char *) malloc(length + 1);
    if (!copy)
        return NULL;
    memcpy(copy, value, length + 1);
    return copy;
}

static wchar_t *duplicate_wide(const wchar_t *value)
{
    size_t length;
    wchar_t *copy;

    if (!value)
        return NULL;
    length = wcslen(value);
    copy = (wchar_t *) malloc((length + 1) * sizeof(wchar_t));
    if (!copy)
        return NULL;
    memcpy(copy, value, (length + 1) * sizeof(wchar_t));
    return copy;
}

/* The caller must free the returned string with free(). */
static wchar_t *utf8_to_wchar_t(const char *utf8)
{
    wchar_t *ret = NULL;

    if (utf8) {
        size_t wlen = mbstowcs(NULL, utf8, 0);
        if ((size_t) -1 == wlen) {
            return duplicate_wide(L"");
        }
        ret = (wchar_t *) calloc(wlen + 1, sizeof(wchar_t));
        if (!ret)
            return NULL;
        mbstowcs(ret, utf8, wlen + 1);
        ret[wlen] = 0;
    }

    return ret;
}

static void register_error_str(wchar_t **error_str, const char *msg)
{
    free(*error_str);
    *error_str = msg ? utf8_to_wchar_t(msg) : NULL;
}

static void register_error_str_vformat(wchar_t **error_str, const char *format, va_list args)
{
    char msg[512];

    vsnprintf(msg, sizeof(msg), format, args);
    register_error_str(error_str, msg);
}

static void register_global_error(const char *msg)
{
    register_error_str(&g_last_global_error, msg);
}

static void register_global_error_format(const char *format, ...)
{
    va_list args;

    va_start(args, format);
    register_error_str_vformat(&g_last_global_error, format, args);
    va_end(args);
}

static void register_device_error(hid_device *dev, const char *msg)
{
    register_error_str(&dev->last_error_str, msg);
}

static void register_device_error_format(hid_device *dev, const char *format, ...)
{
    va_list args;

    va_start(args, format);
    register_error_str_vformat(&dev->last_error_str, format, args);
    va_end(args);
}

static void register_read_error(hid_device *dev, const char *msg)
{
    register_error_str(&dev->last_read_error_str, msg);
}

static void register_read_error_format(hid_device *dev, const char *format, ...)
{
    va_list args;

    va_start(args, format);
    register_error_str_vformat(&dev->last_read_error_str, format, args);
    va_end(args);
}

static const char *ddk_error_name(int32_t code)
{
    switch (code) {
        case HID_DDK_SUCCESS:
            return "success";
        case HID_DDK_NO_PERM:
            return "permission denied (ohos.permission.ACCESS_DDK_HID)";
        case HID_DDK_INVALID_PARAMETER:
            return "invalid parameter";
        case HID_DDK_FAILURE:
            return "device failure";
        case HID_DDK_NULL_PTR:
            return "null pointer";
        case HID_DDK_INVALID_OPERATION:
            return "invalid operation";
        case HID_DDK_TIMEOUT:
            return "timeout";
        case HID_DDK_INIT_ERROR:
            return "DDK not initialized";
        case HID_DDK_SERVICE_ERROR:
            return "DDK service error";
        case HID_DDK_MEMORY_ERROR:
            return "memory error";
        case HID_DDK_IO_ERROR:
            return "I/O error";
        case HID_DDK_DEVICE_NOT_FOUND:
            return "device not found";
        default:
            return "unknown HID DDK error";
    }
}

static void load_symbol(void *library, const char *name, void *destination, size_t size)
{
    void *symbol = dlsym(library, name);

    if (symbol)
        memcpy(destination, &symbol, size < sizeof(symbol) ? size : sizeof(symbol));
    else
        memset(destination, 0, size);
}

static int load_ddk_libraries(void)
{
    if (g_ddk.loaded)
        return 1;

    memset(&g_ddk, 0, sizeof(g_ddk));
    g_ddk.usb_library = dlopen("libusb_ndk.z.so", RTLD_NOW | RTLD_LOCAL);
    if (!g_ddk.usb_library)
        g_ddk.usb_library = dlopen("libusb_ndk.so", RTLD_NOW | RTLD_LOCAL);
    g_ddk.hid_library = dlopen("libhid.z.so", RTLD_NOW | RTLD_LOCAL);
    if (!g_ddk.hid_library) {
        if (g_ddk.usb_library)
            dlclose(g_ddk.usb_library);
        memset(&g_ddk, 0, sizeof(g_ddk));
        return 0;
    }

    load_symbol(g_ddk.usb_library, "OH_Usb_Init", &g_ddk.usb_init, sizeof(g_ddk.usb_init));
    load_symbol(g_ddk.usb_library, "OH_Usb_Release", &g_ddk.usb_release, sizeof(g_ddk.usb_release));
    load_symbol(g_ddk.usb_library, "OH_Usb_GetDevices", &g_ddk.usb_get_devices, sizeof(g_ddk.usb_get_devices));
    load_symbol(g_ddk.usb_library, "OH_Usb_GetDeviceDescriptor", &g_ddk.usb_get_device_descriptor,
        sizeof(g_ddk.usb_get_device_descriptor));
    load_symbol(g_ddk.usb_library, "OH_Usb_GetConfigDescriptor", &g_ddk.usb_get_config_descriptor,
        sizeof(g_ddk.usb_get_config_descriptor));
    load_symbol(g_ddk.usb_library, "OH_Usb_FreeConfigDescriptor", &g_ddk.usb_free_config_descriptor,
        sizeof(g_ddk.usb_free_config_descriptor));

    load_symbol(g_ddk.hid_library, "OH_Hid_Init", &g_ddk.hid_init, sizeof(g_ddk.hid_init));
    load_symbol(g_ddk.hid_library, "OH_Hid_Release", &g_ddk.hid_release, sizeof(g_ddk.hid_release));
    load_symbol(g_ddk.hid_library, "OH_Hid_Open", &g_ddk.hid_open, sizeof(g_ddk.hid_open));
    load_symbol(g_ddk.hid_library, "OH_Hid_Close", &g_ddk.hid_close, sizeof(g_ddk.hid_close));
    load_symbol(g_ddk.hid_library, "OH_Hid_Write", &g_ddk.hid_write, sizeof(g_ddk.hid_write));
    load_symbol(g_ddk.hid_library, "OH_Hid_ReadTimeout", &g_ddk.hid_read_timeout, sizeof(g_ddk.hid_read_timeout));
    load_symbol(g_ddk.hid_library, "OH_Hid_Read", &g_ddk.hid_read, sizeof(g_ddk.hid_read));
    load_symbol(g_ddk.hid_library, "OH_Hid_SetNonBlocking", &g_ddk.hid_set_nonblocking,
        sizeof(g_ddk.hid_set_nonblocking));
    load_symbol(g_ddk.hid_library, "OH_Hid_GetRawInfo", &g_ddk.hid_get_raw_info, sizeof(g_ddk.hid_get_raw_info));
    load_symbol(g_ddk.hid_library, "OH_Hid_GetRawName", &g_ddk.hid_get_raw_name, sizeof(g_ddk.hid_get_raw_name));
    load_symbol(g_ddk.hid_library, "OH_Hid_SendReport", &g_ddk.hid_send_report, sizeof(g_ddk.hid_send_report));
    load_symbol(g_ddk.hid_library, "OH_Hid_GetReport", &g_ddk.hid_get_report, sizeof(g_ddk.hid_get_report));
    load_symbol(g_ddk.hid_library, "OH_Hid_GetReportDescriptor", &g_ddk.hid_get_report_descriptor,
        sizeof(g_ddk.hid_get_report_descriptor));

    if (!g_ddk.usb_init || !g_ddk.usb_release || !g_ddk.usb_get_devices ||
        !g_ddk.usb_get_device_descriptor || !g_ddk.usb_get_config_descriptor ||
        !g_ddk.usb_free_config_descriptor || !g_ddk.hid_init || !g_ddk.hid_release ||
        !g_ddk.hid_open || !g_ddk.hid_close || !g_ddk.hid_write || !g_ddk.hid_read_timeout ||
        !g_ddk.hid_read || !g_ddk.hid_set_nonblocking || !g_ddk.hid_get_raw_info ||
        !g_ddk.hid_get_raw_name || !g_ddk.hid_send_report || !g_ddk.hid_get_report ||
        !g_ddk.hid_get_report_descriptor) {
        dlclose(g_ddk.hid_library);
        dlclose(g_ddk.usb_library);
        memset(&g_ddk, 0, sizeof(g_ddk));
        return 0;
    }

    g_ddk.loaded = 1;
    return 1;
}

static int ensure_ddk_ready(void)
{
    int32_t status;

    if (g_ddk.initialized)
        return 1;
    if (!g_ddk_init_attempted) {
        g_ddk_init_attempted = 1;
        if (!load_ddk_libraries())
            return 0;
    }
    if (!g_ddk.loaded)
        return 0;

    status = g_ddk.usb_init();
    if (status != USB_DDK_SUCCESS)
        return 0;
    status = g_ddk.hid_init();
    if (status != HID_DDK_SUCCESS) {
        g_ddk.usb_release();
        return 0;
    }
    g_ddk.initialized = 1;
    return 1;
}

static void release_ddk(void)
{
    if (g_ddk.initialized) {
        g_ddk.hid_release();
        g_ddk.usb_release();
        g_ddk.initialized = 0;
    }
}

static int parse_ddk_path(const char *path, uint64_t *device_id, uint8_t *interface_index)
{
    const char *start;
    char *end = NULL;
    unsigned long long parsed_id;
    unsigned long parsed_interface;

    if (!path || strncmp(path, DDK_PATH_PREFIX, DDK_PATH_PREFIX_LEN) != 0)
        return 0;
    start = path + DDK_PATH_PREFIX_LEN;
    if (*start < '0' || *start > '9')
        return 0;
    parsed_id = strtoull(start, &end, 10);
    if (!end || *end != ':')
        return 0;
    start = end + 1;
    if (*start < '0' || *start > '9')
        return 0;
    parsed_interface = strtoul(start, &end, 10);
    if (!end || *end != '\0' || parsed_interface > 255)
        return 0;
    *device_id = (uint64_t) parsed_id;
    *interface_index = (uint8_t) parsed_interface;
    return 1;
}

static const char *sysfs_root(void)
{
    const char *value = getenv("NODE_HID_SYSFS_ROOT");

    return (value && value[0]) ? value : "/sys";
}

static const char *dev_root(void)
{
    const char *value = getenv("NODE_HID_DEV_ROOT");

    return (value && value[0]) ? value : "/dev";
}

static int join_path(char *buffer, size_t size, const char *base, const char *relative)
{
    int written;
    size_t base_length;

    if (!base || !relative)
        return -1;
    base_length = strlen(base);
    if (base_length > 0 && base[base_length - 1] == '/')
        written = snprintf(buffer, size, "%s%s", base, relative);
    else
        written = snprintf(buffer, size, "%s/%s", base, relative);
    if (written < 0 || (size_t) written >= size)
        return -1;
    return 0;
}

static int read_text_file(const char *path, char *buffer, size_t size)
{
    int descriptor;
    ssize_t length;
    size_t end;

    if (!size)
        return -1;
    descriptor = open(path, O_RDONLY | O_CLOEXEC);
    if (descriptor < 0)
        return -1;
    length = read(descriptor, buffer, size - 1);
    close(descriptor);
    if (length < 0)
        return -1;
    buffer[length] = '\0';
    end = (size_t) length;
    while (end > 0 && (buffer[end - 1] == '\n' || buffer[end - 1] == '\r'))
        buffer[--end] = '\0';
    return (int) end;
}

static int read_sysfs_attribute(const char *directory, const char *name, char *buffer, size_t size)
{
    char path[PATH_MAX];

    if (join_path(path, sizeof(path), directory, name) != 0)
        return -1;
    return read_text_file(path, buffer, size);
}

static int parse_hid_id(const char *value, unsigned *bus_type, unsigned short *vendor_id,
    unsigned short *product_id)
{
    unsigned parsed_bus = 0;
    unsigned parsed_vendor = 0;
    unsigned parsed_product = 0;

    if (sscanf(value, "%x:%x:%x", &parsed_bus, &parsed_vendor, &parsed_product) != 3)
        return 0;
    *bus_type = parsed_bus;
    *vendor_id = (unsigned short) parsed_vendor;
    *product_id = (unsigned short) parsed_product;
    return 1;
}

static int parse_uevent_info(const char *uevent, unsigned *bus_type, unsigned short *vendor_id,
    unsigned short *product_id, char **serial_number_utf8, char **product_name_utf8)
{
    char buffer[1024];
    char *saveptr = NULL;
    char *line;
    int found_id = 0;

    if (!uevent)
        return 0;
    snprintf(buffer, sizeof(buffer), "%s", uevent);
    line = strtok_r(buffer, "\n", &saveptr);
    while (line != NULL) {
        char *value = strchr(line, '=');
        if (value) {
            *value = '\0';
            value++;
            if (strcmp(line, "HID_ID") == 0) {
                found_id = parse_hid_id(value, bus_type, vendor_id, product_id);
            } else if (strcmp(line, "HID_NAME") == 0) {
                free(*product_name_utf8);
                *product_name_utf8 = duplicate_string(value);
            } else if (strcmp(line, "HID_UNIQ") == 0) {
                free(*serial_number_utf8);
                *serial_number_utf8 = duplicate_string(value);
            }
        }
        line = strtok_r(NULL, "\n", &saveptr);
    }
    return found_id;
}

static hid_bus_type map_bus_type(unsigned bus_type)
{
    switch (bus_type) {
        case BUS_USB:
            return HID_API_BUS_USB;
        case BUS_BLUETOOTH:
            return HID_API_BUS_BLUETOOTH;
        case BUS_I2C:
            return HID_API_BUS_I2C;
        case BUS_SPI:
            return HID_API_BUS_SPI;
        default:
            return HID_API_BUS_UNKNOWN;
    }
}

/*
 * The following report descriptor helpers are shared with the
 * upstream hidraw implementation and parse the top-level usage pairs.
 */
static int get_hid_item_size(const uint8_t *report_descriptor, uint32_t size, unsigned int pos,
    int *data_len, int *key_size)
{
    int key = report_descriptor[pos];
    int size_code;

    if ((key & 0xf0) == 0xf0) {
        if (pos + 1 < size) {
            *data_len = report_descriptor[pos + 1];
            *key_size = 3;
            return 1;
        }
        *data_len = 0;
        *key_size = 0;
    }

    size_code = key & 0x3;
    switch (size_code) {
        case 0:
        case 1:
        case 2:
            *data_len = size_code;
            *key_size = 1;
            return 1;
        case 3:
            *data_len = 4;
            *key_size = 1;
            return 1;
        default:
            *data_len = 0;
            *key_size = 0;
            break;
    }
    return 0;
}

static uint32_t get_hid_report_bytes(const uint8_t *rpt, size_t len, size_t num_bytes, size_t cur)
{
    if (cur + num_bytes >= len)
        return 0;
    if (num_bytes == 0)
        return 0;
    if (num_bytes == 1)
        return rpt[cur + 1];
    if (num_bytes == 2)
        return (uint32_t) (rpt[cur + 2] * 256 + rpt[cur + 1]);
    if (num_bytes == 4)
        return ((uint32_t) rpt[cur + 4] * 0x01000000U +
            (uint32_t) rpt[cur + 3] * 0x00010000U +
            (uint32_t) rpt[cur + 2] * 0x00000100U +
            (uint32_t) rpt[cur + 1] * 0x00000001U);
    return 0;
}

static int hid_iterate_over_collection(const uint8_t *report_descriptor, uint32_t size,
    unsigned int *pos, int *data_len, int *key_size)
{
    int collection_level = 0;

    while (*pos < size) {
        int key = report_descriptor[*pos];
        int key_cmd = key & 0xfc;

        if (!get_hid_item_size(report_descriptor, size, *pos, data_len, key_size))
            return 0;

        switch (key_cmd) {
            case 0xa0:
                collection_level++;
                break;
            case 0xc0:
                collection_level--;
                break;
            default:
                break;
        }

        if (collection_level < 0)
            return 0;
        if (collection_level == 0)
            return 1;
        *pos += *data_len + *key_size;
    }
    return 0;
}

struct hid_usage_iterator {
    unsigned int pos;
    int usage_page_found;
    unsigned short usage_page;
};

static int get_next_hid_usage(const uint8_t *report_descriptor, uint32_t size,
    struct hid_usage_iterator *ctx, unsigned short *usage_page, unsigned short *usage)
{
    int data_len;
    int key_size;
    int initial = ctx->pos == 0;
    int usage_found = 0;

    while (ctx->pos < size) {
        int key = report_descriptor[ctx->pos];
        int key_cmd = key & 0xfc;

        if (!get_hid_item_size(report_descriptor, size, ctx->pos, &data_len, &key_size))
            return -1;

        switch (key_cmd) {
            case 0x4:
                ctx->usage_page = (unsigned short) get_hid_report_bytes(report_descriptor, size,
                    (size_t) data_len, ctx->pos);
                ctx->usage_page_found = 1;
                break;
            case 0x8:
                if (data_len == 4) {
                    ctx->usage_page = (unsigned short) get_hid_report_bytes(report_descriptor, size,
                        2, ctx->pos + 2);
                    ctx->usage_page_found = 1;
                    *usage = (unsigned short) get_hid_report_bytes(report_descriptor, size, 2,
                        ctx->pos);
                    usage_found = 1;
                } else {
                    *usage = (unsigned short) get_hid_report_bytes(report_descriptor, size,
                        (size_t) data_len, ctx->pos);
                    usage_found = 1;
                }
                break;
            case 0xa0:
                if (!hid_iterate_over_collection(report_descriptor, size, &ctx->pos, &data_len,
                        &key_size)) {
                    return -1;
                }
                if (usage_found && ctx->usage_page_found) {
                    *usage_page = ctx->usage_page;
                    return 0;
                }
                break;
            default:
                break;
        }

        ctx->pos += (unsigned int) (data_len + key_size);
    }

    if (initial && usage_found && ctx->usage_page_found) {
        *usage_page = ctx->usage_page;
        return 0;
    }
    return 1;
}

/* Read the report descriptor from the sysfs HID device directory. */
static int read_sysfs_report_descriptor(const char *device_directory, uint8_t *descriptor,
    size_t size)
{
    char path[PATH_MAX];
    int descriptor_fd;
    ssize_t length;

    if (join_path(path, sizeof(path), device_directory, "report_descriptor") != 0)
        return -1;
    descriptor_fd = open(path, O_RDONLY | O_CLOEXEC);
    if (descriptor_fd < 0)
        return -1;
    length = read(descriptor_fd, descriptor, size);
    close(descriptor_fd);
    if (length < 0)
        return -1;
    return (int) length;
}

static struct hid_device_info *new_device_info(void)
{
    return (struct hid_device_info *) calloc(1, sizeof(struct hid_device_info));
}

static struct hid_device_info *clone_device_info(const struct hid_device_info *source)
{
    struct hid_device_info *copy = new_device_info();

    if (!copy)
        return NULL;
    if (source->path)
        copy->path = duplicate_string(source->path);
    copy->vendor_id = source->vendor_id;
    copy->product_id = source->product_id;
    if (source->serial_number)
        copy->serial_number = duplicate_wide(source->serial_number);
    copy->release_number = source->release_number;
    if (source->manufacturer_string)
        copy->manufacturer_string = duplicate_wide(source->manufacturer_string);
    if (source->product_string)
        copy->product_string = duplicate_wide(source->product_string);
    copy->usage_page = source->usage_page;
    copy->usage = source->usage;
    copy->interface_number = source->interface_number;
    copy->bus_type = source->bus_type;
    copy->next = NULL;
    return copy;
}

static int append_device_info(struct hid_device_info **head, struct hid_device_info **tail,
    struct hid_device_info *entry)
{
    if (!entry)
        return -1;
    if (*tail)
        (*tail)->next = entry;
    else
        *head = entry;
    while (entry->next)
        entry = entry->next;
    *tail = entry;
    return 0;
}

static void append_extra_usages(struct hid_device_info *root, struct hid_device_info **tail,
    const uint8_t *descriptor, int descriptor_length)
{
    struct hid_device_info *cur_dev = root;
    struct hid_usage_iterator iterator;
    unsigned short page = 0;
    unsigned short usage = 0;

    memset(&iterator, 0, sizeof(iterator));
    if (descriptor_length <= 0)
        return;

    if (get_next_hid_usage(descriptor, (uint32_t) descriptor_length, &iterator, &page, &usage) != 0)
        return;
    cur_dev->usage_page = page;
    cur_dev->usage = usage;

    while (get_next_hid_usage(descriptor, (uint32_t) descriptor_length, &iterator, &page, &usage) == 0) {
        struct hid_device_info *extra = new_device_info();
        if (!extra)
            break;
        extra->path = cur_dev->path ? duplicate_string(cur_dev->path) : NULL;
        extra->vendor_id = cur_dev->vendor_id;
        extra->product_id = cur_dev->product_id;
        extra->serial_number = cur_dev->serial_number ? duplicate_wide(cur_dev->serial_number) : NULL;
        extra->release_number = cur_dev->release_number;
        extra->interface_number = cur_dev->interface_number;
        extra->manufacturer_string = cur_dev->manufacturer_string
            ? duplicate_wide(cur_dev->manufacturer_string) : NULL;
        extra->product_string = cur_dev->product_string
            ? duplicate_wide(cur_dev->product_string) : NULL;
        extra->usage_page = page;
        extra->usage = usage;
        extra->bus_type = cur_dev->bus_type;
        extra->next = NULL;
        cur_dev->next = extra;
        cur_dev = extra;
        if (tail)
            *tail = extra;
    }
}

static int read_entry_metadata(const char *device_directory, unsigned *bus_type,
    unsigned short *vendor_id, unsigned short *product_id, char **serial_utf8,
    char **product_utf8)
{
    char path[PATH_MAX];
    char uevent[1024];
    int result = 0;

    if (join_path(path, sizeof(path), device_directory, "uevent") != 0)
        return 0;
    if (read_text_file(path, uevent, sizeof(uevent)) < 0)
        return 0;
    result = parse_uevent_info(uevent, bus_type, vendor_id, product_id, serial_utf8, product_utf8);
    return result;
}

static int read_usb_ancestor_metadata(const char *device_directory, int *interface_number,
    char **manufacturer_utf8, char **usb_product_utf8, unsigned short *release_number)
{
    char resolved[PATH_MAX];
    char interface_copy[PATH_MAX];
    char usb_copy[PATH_MAX];
    char *interface_dir;
    char *usb_dir;
    char value[256];

    if (!realpath(device_directory, resolved))
        return 0;
    snprintf(interface_copy, sizeof(interface_copy), "%s", resolved);
    interface_dir = dirname(interface_copy);
    snprintf(usb_copy, sizeof(usb_copy), "%s", interface_dir);
    usb_dir = dirname(usb_copy);

    if (read_sysfs_attribute(interface_dir, "bInterfaceNumber", value, sizeof(value)) >= 0) {
        char *end = NULL;
        unsigned long parsed = strtoul(value, &end, 16);
        if (end != value)
            *interface_number = (int) parsed;
    }
    if (read_sysfs_attribute(usb_dir, "manufacturer", value, sizeof(value)) >= 0) {
        free(*manufacturer_utf8);
        *manufacturer_utf8 = duplicate_string(value);
    }
    if (read_sysfs_attribute(usb_dir, "product", value, sizeof(value)) >= 0) {
        free(*usb_product_utf8);
        *usb_product_utf8 = duplicate_string(value);
    }
    if (read_sysfs_attribute(usb_dir, "bcdDevice", value, sizeof(value)) >= 0) {
        char *end = NULL;
        unsigned long parsed = strtoul(value, &end, 16);
        if (end != value)
            *release_number = (unsigned short) parsed;
    }
    return 1;
}

static int collect_sysfs_devices(const char *sys_root, const char *device_root,
    unsigned short filter_vendor, unsigned short filter_product,
    struct hid_device_info **head, struct hid_device_info **tail)
{
    char class_directory[PATH_MAX];
    DIR *directory;
    struct dirent *entry;
    char **names = NULL;
    size_t name_count = 0;
    size_t name_capacity = 0;
    struct hid_device_info *local_head = NULL;
    struct hid_device_info *local_tail = NULL;

    if (join_path(class_directory, sizeof(class_directory), sys_root, SYSFS_HIDRAW_CLASS) != 0)
        return 0;
    directory = opendir(class_directory);
    if (!directory)
        return 0;

    while ((entry = readdir(directory)) != NULL) {
        char *end = NULL;
        long index;
        if (strncmp(entry->d_name, "hidraw", 6) != 0)
            continue;
        index = strtol(entry->d_name + 6, &end, 10);
        if (end == entry->d_name + 6 || *end != '\0' || index < 0)
            continue;
        if (name_count == name_capacity) {
            size_t new_capacity = name_capacity ? name_capacity * 2 : 8;
            char **new_names = (char **) realloc(names, new_capacity * sizeof(char *));
            if (!new_names)
                continue;
            names = new_names;
            name_capacity = new_capacity;
        }
        names[name_count] = duplicate_string(entry->d_name);
        if (names[name_count])
            name_count++;
    }
    closedir(directory);

    /* Sort by hidraw index so enumeration order is deterministic. */
    if (name_count > 1) {
        size_t i;
        for (i = 1; i < name_count; i++) {
            char *current = names[i];
            size_t j = i;
            while (j > 0) {
                long left = strtol(names[j - 1] + 6, NULL, 10);
                long right = strtol(current + 6, NULL, 10);
                if (left <= right)
                    break;
                names[j] = names[j - 1];
                j--;
            }
            names[j] = current;
        }
    }

    for (size_t i = 0; i < name_count; i++) {
        char entry_path[PATH_MAX];
        char device_link[PATH_MAX];
        char device_directory[PATH_MAX];
        char dev_node[PATH_MAX];
        unsigned bus_type = 0;
        unsigned short vendor_id = 0;
        unsigned short product_id = 0;
        unsigned short release_number = 0;
        int interface_number = -1;
        char *serial_utf8 = NULL;
        char *product_utf8 = NULL;
        char *manufacturer_utf8 = NULL;
        char *usb_product_utf8 = NULL;
        struct hid_device_info *info;
        uint8_t *report_descriptor = NULL;
        int report_length = -1;

        if (join_path(entry_path, sizeof(entry_path), class_directory, names[i]) != 0)
            goto next_entry;
        if (join_path(device_link, sizeof(device_link), entry_path, "device") != 0)
            goto next_entry;
        if (!realpath(device_link, device_directory))
            goto next_entry;
        if (!read_entry_metadata(device_directory, &bus_type, &vendor_id, &product_id,
                &serial_utf8, &product_utf8))
            goto next_entry;
        if (filter_vendor && vendor_id != filter_vendor)
            goto next_entry;
        if (filter_product && product_id != filter_product)
            goto next_entry;

        if (bus_type == BUS_USB) {
            read_usb_ancestor_metadata(device_directory, &interface_number, &manufacturer_utf8,
                &usb_product_utf8, &release_number);
        }
        if (join_path(dev_node, sizeof(dev_node), device_root, names[i]) != 0)
            goto next_entry;

        info = new_device_info();
        if (!info)
            goto next_entry;
        info->path = duplicate_string(dev_node);
        info->vendor_id = vendor_id;
        info->product_id = product_id;
        info->serial_number = utf8_to_wchar_t(serial_utf8 ? serial_utf8 : "");
        info->release_number = release_number;
        info->manufacturer_string = utf8_to_wchar_t(manufacturer_utf8 ? manufacturer_utf8 : "");
        info->product_string = utf8_to_wchar_t(usb_product_utf8 ? usb_product_utf8
            : (product_utf8 ? product_utf8 : ""));
        info->interface_number = interface_number;
        info->bus_type = map_bus_type(bus_type);

        report_descriptor = (uint8_t *) malloc(HID_MAX_DESCRIPTOR_SIZE);
        if (report_descriptor) {
            report_length = read_sysfs_report_descriptor(device_directory, report_descriptor,
                HID_MAX_DESCRIPTOR_SIZE);
        }
        if (report_length > 0) {
            struct hid_device_info *tail_for_entry = info;
            append_extra_usages(info, &tail_for_entry, report_descriptor, report_length);
            if (append_device_info(&local_head, &local_tail, info) != 0) {
                /* Avoid leaking an entry that could not be linked. */
                hid_free_enumeration(info);
            }
        } else {
            if (append_device_info(&local_head, &local_tail, info) != 0)
                hid_free_enumeration(info);
        }
        free(report_descriptor);

next_entry:
        free(serial_utf8);
        free(product_utf8);
        free(manufacturer_utf8);
        free(usb_product_utf8);
        free(names[i]);
    }
    free(names);

    if (local_head) {
        if (*tail)
            (*tail)->next = local_head;
        else
            *head = local_head;
        *tail = local_tail;
    }
    return 0;
}

static int append_ddk_device(struct hid_device_info **head, struct hid_device_info **tail,
    uint64_t device_id, const struct UsbDeviceDescriptor *device_descriptor,
    uint8_t interface_number, unsigned short filter_vendor, unsigned short filter_product)
{
    char path[64];
    struct hid_device_info *info;

    if (filter_vendor && device_descriptor->idVendor != filter_vendor)
        return 0;
    if (filter_product && device_descriptor->idProduct != filter_product)
        return 0;

    snprintf(path, sizeof(path), DDK_PATH_PREFIX "%" PRIu64 ":%u", device_id,
        (unsigned) interface_number);
    info = new_device_info();
    if (!info)
        return -1;
    info->path = duplicate_string(path);
    info->vendor_id = device_descriptor->idVendor;
    info->product_id = device_descriptor->idProduct;
    info->serial_number = utf8_to_wchar_t("");
    info->release_number = device_descriptor->bcdDevice;
    info->manufacturer_string = utf8_to_wchar_t("");
    info->product_string = utf8_to_wchar_t("");
    info->interface_number = interface_number;
    info->bus_type = HID_API_BUS_USB;
    return append_device_info(head, tail, info);
}

static int collect_ddk_devices(unsigned short filter_vendor, unsigned short filter_product,
    struct hid_device_info **head, struct hid_device_info **tail)
{
    uint64_t device_ids[DDK_MAX_USB_DEVICES];
    struct Usb_DeviceArray device_array;
    int32_t status;
    uint32_t device_count;
    uint32_t device_index;

    if (!ensure_ddk_ready())
        return 0;

    memset(device_ids, 0, sizeof(device_ids));
    memset(&device_array, 0, sizeof(device_array));
    device_array.deviceIds = device_ids;
    device_array.num = DDK_MAX_USB_DEVICES;
    status = g_ddk.usb_get_devices(&device_array);
    if (status != USB_DDK_SUCCESS)
        return 0;
    device_count = device_array.num;
    if (device_count > DDK_MAX_USB_DEVICES)
        device_count = DDK_MAX_USB_DEVICES;

    for (device_index = 0; device_index < device_count; device_index++) {
        uint64_t device_id = device_ids[device_index];
        struct UsbDeviceDescriptor device_descriptor;
        struct UsbDdkConfigDescriptor *config = NULL;
        uint8_t interface_index;
        uint32_t interface_count;

        memset(&device_descriptor, 0, sizeof(device_descriptor));
        status = g_ddk.usb_get_device_descriptor(device_id, &device_descriptor);
        if (status != USB_DDK_SUCCESS)
            continue;
        if (filter_vendor && device_descriptor.idVendor != filter_vendor)
            continue;
        if (filter_product && device_descriptor.idProduct != filter_product)
            continue;
        if (device_descriptor.bNumConfigurations == 0)
            continue;

        status = g_ddk.usb_get_config_descriptor(device_id, 1, &config);
        if (status != USB_DDK_SUCCESS || !config)
            continue;
        interface_count = config->configDescriptor.bNumInterfaces;
        if (interface_count > DDK_MAX_INTERFACES)
            interface_count = DDK_MAX_INTERFACES;
        for (interface_index = 0; interface_index < interface_count; interface_index++) {
            struct UsbDdkInterface *usb_interface = &config->interface[interface_index];
            struct UsbDdkInterfaceDescriptor *altsetting;
            if (!usb_interface || usb_interface->numAltsetting == 0 || !usb_interface->altsetting)
                continue;
            altsetting = &usb_interface->altsetting[0];
            if (altsetting->interfaceDescriptor.bInterfaceClass != USB_INTERFACE_CLASS_HID)
                continue;
            append_ddk_device(head, tail, device_id, &device_descriptor,
                altsetting->interfaceDescriptor.bInterfaceNumber, filter_vendor, filter_product);
        }
        g_ddk.usb_free_config_descriptor(config);
    }
    return 0;
}

static struct hid_device_info *filter_sysfs_duplicates(struct hid_device_info *ddk_head,
    struct hid_device_info *sysfs_head)
{
    struct hid_device_info **link = &sysfs_head;

    while (*link) {
        struct hid_device_info *current = *link;
        struct hid_device_info *ddk = NULL;
        int duplicate = 0;

        if (current->bus_type == HID_API_BUS_USB) {
            for (ddk = ddk_head; ddk; ddk = ddk->next) {
                if (ddk->bus_type == HID_API_BUS_USB &&
                    ddk->vendor_id == current->vendor_id &&
                    ddk->product_id == current->product_id &&
                    ddk->interface_number == current->interface_number) {
                    duplicate = 1;
                    break;
                }
            }
        }
        if (duplicate) {
            if (current->release_number && !ddk->release_number)
                ddk->release_number = current->release_number;
            if (current->interface_number >= 0 && ddk->interface_number < 0)
                ddk->interface_number = current->interface_number;
            if (current->usage_page && !ddk->usage_page) {
                ddk->usage_page = current->usage_page;
                ddk->usage = current->usage;
            }
            if (current->serial_number &&
                (!ddk->serial_number || !ddk->serial_number[0])) {
                free(ddk->serial_number);
                ddk->serial_number = duplicate_wide(current->serial_number);
            }
            if (current->manufacturer_string &&
                (!ddk->manufacturer_string || !ddk->manufacturer_string[0])) {
                free(ddk->manufacturer_string);
                ddk->manufacturer_string = duplicate_wide(current->manufacturer_string);
            }
            if (current->product_string &&
                (!ddk->product_string || !ddk->product_string[0])) {
                free(ddk->product_string);
                ddk->product_string = duplicate_wide(current->product_string);
            }
            *link = current->next;
            current->next = NULL;
            hid_free_enumeration(current);
        } else {
            link = &current->next;
        }
    }
    return sysfs_head;
}

HID_API_EXPORT const struct hid_api_version *HID_API_CALL hid_version(void)
{
    return &api_version;
}

HID_API_EXPORT const char *HID_API_CALL hid_version_str(void)
{
    return HID_API_VERSION_STR;
}

int HID_API_EXPORT hid_init(void)
{
    const char *locale;

    register_global_error(NULL);
    locale = setlocale(LC_CTYPE, NULL);
    if (!locale)
        setlocale(LC_CTYPE, "");
    (void) ensure_ddk_ready();
    return 0;
}

int HID_API_EXPORT hid_exit(void)
{
    register_global_error(NULL);
    release_ddk();
    return 0;
}

struct hid_device_info HID_API_EXPORT *hid_enumerate(unsigned short vendor_id,
    unsigned short product_id)
{
    struct hid_device_info *ddk_head = NULL;
    struct hid_device_info *ddk_tail = NULL;
    struct hid_device_info *sysfs_head = NULL;
    struct hid_device_info *sysfs_tail = NULL;
    struct hid_device_info *head;

    hid_init();
    register_global_error(NULL);

    collect_ddk_devices(vendor_id, product_id, &ddk_head, &ddk_tail);
    collect_sysfs_devices(sysfs_root(), dev_root(), vendor_id, product_id, &sysfs_head,
        &sysfs_tail);
    if (ddk_head)
        sysfs_head = filter_sysfs_duplicates(ddk_head, sysfs_head);
    if (ddk_head) {
        head = ddk_head;
        if (sysfs_head) {
            ddk_tail = head;
            while (ddk_tail->next)
                ddk_tail = ddk_tail->next;
            ddk_tail->next = sysfs_head;
        }
    } else {
        head = sysfs_head;
    }

    if (!head) {
        if (vendor_id == 0 && product_id == 0)
            register_global_error("No HID devices found in the system.");
        else
            register_global_error("No HID devices with requested VID/PID found in the system.");
    }
    (void) sysfs_tail;
    return head;
}

void HID_API_EXPORT hid_free_enumeration(struct hid_device_info *devs)
{
    struct hid_device_info *current = devs;
    while (current) {
        struct hid_device_info *next = current->next;
        free(current->path);
        free(current->serial_number);
        free(current->manufacturer_string);
        free(current->product_string);
        free(current);
        current = next;
    }
}

static hid_device *new_hid_device(void)
{
    hid_device *dev = (hid_device *) calloc(1, sizeof(hid_device));
    if (!dev)
        return NULL;
    dev->device_handle = -1;
    dev->blocking = 1;
    return dev;
}

static const char *basename_of_path(const char *path)
{
    const char *slash = strrchr(path, '/');
    return slash ? slash + 1 : path;
}

static int sysfs_info_matches_path(const struct hid_device_info *info, const char *path)
{
    if (!info->path || !path)
        return 0;
    return strcmp(basename_of_path(info->path), basename_of_path(path)) == 0;
}

static struct hid_device_info *create_device_info_for_sysfs(hid_device *dev)
{
    struct hid_device_info *head = NULL;
    struct hid_device_info *tail = NULL;
    struct hid_device_info *current;
    struct hid_device_info *found = NULL;

    register_device_error(dev, NULL);
    collect_sysfs_devices(sysfs_root(), dev_root(), 0, 0, &head, &tail);
    for (current = head; current; current = current->next) {
        if (sysfs_info_matches_path(current, dev->path)) {
            found = clone_device_info(current);
            break;
        }
    }
    hid_free_enumeration(head);
    if (!found)
        register_device_error_format(dev, "Couldn't read hidraw device info for '%s'", dev->path);
    return found;
}

static struct hid_device_info *create_device_info_for_ddk(hid_device *dev)
{
    struct hid_device_info *info = new_device_info();
    Hid_RawDevInfo raw_info;
    struct UsbDeviceDescriptor descriptor;
    char raw_name[1024];
    uint8_t *report_descriptor;
    uint32_t descriptor_length = 0;
    int32_t status;

    register_device_error(dev, NULL);
    if (!info)
        return NULL;
    info->path = duplicate_string(dev->path);
    info->interface_number = dev->ddk_interface;
    info->release_number = 0;
    info->bus_type = HID_API_BUS_USB;
    info->serial_number = utf8_to_wchar_t("");
    info->manufacturer_string = utf8_to_wchar_t("");
    info->product_string = utf8_to_wchar_t("");

    memset(&descriptor, 0, sizeof(descriptor));
    status = g_ddk.usb_get_device_descriptor(dev->ddk_device_id, &descriptor);
    if (status == USB_DDK_SUCCESS) {
        info->vendor_id = descriptor.idVendor;
        info->product_id = descriptor.idProduct;
        info->release_number = descriptor.bcdDevice;
    }

    memset(&raw_info, 0, sizeof(raw_info));
    status = g_ddk.hid_get_raw_info(dev->ddk_handle, &raw_info);
    if (status == HID_DDK_SUCCESS) {
        info->vendor_id = raw_info.vendor;
        info->product_id = raw_info.product;
        info->bus_type = map_bus_type(raw_info.busType);
    }

    memset(raw_name, 0, sizeof(raw_name));
    status = g_ddk.hid_get_raw_name(dev->ddk_handle, raw_name, sizeof(raw_name) - 1);
    if (status == HID_DDK_SUCCESS && raw_name[0] != '\0') {
        free(info->product_string);
        info->product_string = utf8_to_wchar_t(raw_name);
    }

    report_descriptor = (uint8_t *) malloc(HID_MAX_DESCRIPTOR_SIZE);
    if (report_descriptor) {
        status = g_ddk.hid_get_report_descriptor(dev->ddk_handle, report_descriptor,
            HID_MAX_DESCRIPTOR_SIZE, &descriptor_length);
        if (status == HID_DDK_SUCCESS && descriptor_length > 0) {
            struct hid_usage_iterator iterator;
            unsigned short page = 0;
            unsigned short usage = 0;
            if (descriptor_length > HID_MAX_DESCRIPTOR_SIZE)
                descriptor_length = HID_MAX_DESCRIPTOR_SIZE;
            memset(&iterator, 0, sizeof(iterator));
            if (get_next_hid_usage(report_descriptor, descriptor_length, &iterator, &page,
                    &usage) == 0) {
                info->usage_page = page;
                info->usage = usage;
            }
        }
        free(report_descriptor);
    }
    return info;
}

hid_device *HID_API_EXPORT hid_open_path(const char *path)
{
    hid_device *dev;
    uint64_t device_id = 0;
    uint8_t interface_index = 0;

    hid_init();
    register_global_error(NULL);
    if (!path) {
        errno = EINVAL;
        register_global_error("Device path is null");
        return NULL;
    }
    dev = new_hid_device();
    if (!dev) {
        errno = ENOMEM;
        register_global_error("Couldn't allocate memory");
        return NULL;
    }
    dev->path = duplicate_string(path);

    if (parse_ddk_path(path, &device_id, &interface_index)) {
        int32_t status;
        if (!ensure_ddk_ready()) {
            free(dev->path);
            free(dev);
            register_global_error("OpenHarmony HID DDK is unavailable "
                "(libhid.z.so/libusb_ndk.z.so or DDK permission missing)");
            return NULL;
        }
        status = g_ddk.hid_open(device_id, interface_index, &dev->ddk_handle);
        if (status != HID_DDK_SUCCESS || !dev->ddk_handle) {
            free(dev->path);
            free(dev);
            register_global_error_format("OH_Hid_Open (HID DDK) failed for '%s': %s (%d)", path,
                ddk_error_name(status), (int) status);
            return NULL;
        }
        dev->is_ddk = 1;
        dev->device_handle = -1;
        dev->ddk_device_id = device_id;
        dev->ddk_interface = interface_index;
        return dev;
    }

    dev->device_handle = open(path, O_RDWR | O_CLOEXEC);
    if (dev->device_handle >= 0) {
        int descriptor_size = 0;
        int result = ioctl(dev->device_handle, HIDIOCGRDESCSIZE, &descriptor_size);
        if (result < 0) {
            register_global_error_format("ioctl(GRDESCSIZE) error for '%s', not a HIDRAW device?: %s",
                path, strerror(errno));
            close(dev->device_handle);
            free(dev->path);
            free(dev);
            return NULL;
        }
        return dev;
    }
    register_global_error_format("Failed to open a device with path '%s': %s", path,
        strerror(errno));
    free(dev->path);
    free(dev);
    return NULL;
}

hid_device *hid_open(unsigned short vendor_id, unsigned short product_id,
    const wchar_t *serial_number)
{
    struct hid_device_info *devs;
    struct hid_device_info *current;
    const char *path_to_open = NULL;
    hid_device *handle = NULL;

    devs = hid_enumerate(vendor_id, product_id);
    if (!devs)
        return NULL;
    for (current = devs; current; current = current->next) {
        if (current->vendor_id == vendor_id && current->product_id == product_id) {
            if (serial_number) {
                if (current->serial_number && wcscmp(serial_number, current->serial_number) == 0) {
                    path_to_open = current->path;
                    break;
                }
            } else {
                path_to_open = current->path;
                break;
            }
        }
    }
    if (path_to_open)
        handle = hid_open_path(path_to_open);
    else
        register_global_error("Device with requested VID/PID/(SerialNumber) not found");
    hid_free_enumeration(devs);
    return handle;
}

int HID_API_EXPORT hid_write(hid_device *dev, const unsigned char *data, size_t length)
{
    if (!data || length == 0) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    if (dev->is_ddk) {
        uint32_t bytes_written = 0;
        int32_t status;
        if (length > HID_MAX_REPORT_BUFFER_SIZE) {
            register_device_error(dev, "Report length exceeds HID_MAX_REPORT_BUFFER_SIZE");
            return -1;
        }
        register_device_error(dev, NULL);
        status = g_ddk.hid_write(dev->ddk_handle, (uint8_t *) data, (uint32_t) length,
            &bytes_written);
        if (status != HID_DDK_SUCCESS) {
            register_device_error_format(dev, "OH_Hid_Write failed: %s (%d)", ddk_error_name(status),
                (int) status);
            return -1;
        }
        return (int) bytes_written;
    }
    {
        ssize_t bytes_written = write(dev->device_handle, data, length);
        register_device_error(dev, bytes_written == -1 ? strerror(errno) : NULL);
        return (int) bytes_written;
    }
}

int HID_API_EXPORT hid_read_timeout(hid_device *dev, unsigned char *data, size_t length,
    int milliseconds)
{
    if (!data || length == 0) {
        errno = EINVAL;
        register_read_error(dev, "Zero buffer/length");
        return -1;
    }
    register_read_error(dev, NULL);

    if (dev->is_ddk) {
        uint32_t bytes_read = 0;
        int32_t status;
        if (length > HID_MAX_REPORT_BUFFER_SIZE) {
            register_read_error(dev, "Report length exceeds HID_MAX_REPORT_BUFFER_SIZE");
            return -1;
        }
        if (milliseconds < 0) {
            status = g_ddk.hid_read(dev->ddk_handle, data, (uint32_t) length, &bytes_read);
        } else {
            status = g_ddk.hid_read_timeout(dev->ddk_handle, data, (uint32_t) length, milliseconds,
                &bytes_read);
        }
        if (status == HID_DDK_SUCCESS)
            return (int) bytes_read;
        if (status == HID_DDK_TIMEOUT)
            return 0;
        register_read_error_format(dev, "OH_Hid_Read failed: %s (%d)", ddk_error_name(status),
            (int) status);
        return -1;
    }

    if (milliseconds >= 0) {
        int result;
        struct pollfd fds;
        fds.fd = dev->device_handle;
        fds.events = POLLIN;
        fds.revents = 0;
        result = poll(&fds, 1, milliseconds);
        if (result == 0)
            return 0;
        if (result == -1) {
            register_read_error(dev, strerror(errno));
            return -1;
        }
        if (fds.revents & (POLLERR | POLLHUP | POLLNVAL)) {
            errno = EIO;
            register_read_error(dev, "hid_read_timeout: unexpected poll error (device disconnected)");
            return -1;
        }
    }

    {
        ssize_t bytes_read = read(dev->device_handle, data, length);
        if (bytes_read < 0) {
            if (errno == EAGAIN || errno == EINPROGRESS)
                return 0;
            register_read_error(dev, strerror(errno));
        }
        return (int) bytes_read;
    }
}

int HID_API_EXPORT hid_read(hid_device *dev, unsigned char *data, size_t length)
{
    return hid_read_timeout(dev, data, length, dev->blocking ? -1 : 0);
}

HID_API_EXPORT const wchar_t *HID_API_CALL hid_read_error(hid_device *dev)
{
    if (!dev)
        return L"Success";
    if (!dev->last_read_error_str)
        return L"Success";
    return dev->last_read_error_str;
}

int HID_API_EXPORT hid_set_nonblocking(hid_device *dev, int nonblock)
{
    dev->blocking = !nonblock;
    if (dev->is_ddk) {
        int32_t status = g_ddk.hid_set_nonblocking(dev->ddk_handle, nonblock ? 1 : 0);
        if (status != HID_DDK_SUCCESS) {
            register_device_error_format(dev, "OH_Hid_SetNonBlocking failed: %s (%d)",
                ddk_error_name(status), (int) status);
            return -1;
        }
    }
    return 0;
}

int HID_API_EXPORT hid_send_feature_report(hid_device *dev, const unsigned char *data,
    size_t length)
{
    if (!data || length == 0) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    register_device_error(dev, NULL);
    if (dev->is_ddk) {
        int32_t status;
        if (length > HID_MAX_REPORT_BUFFER_SIZE) {
            register_device_error(dev, "Report length exceeds HID_MAX_REPORT_BUFFER_SIZE");
            return -1;
        }
        status = g_ddk.hid_send_report(dev->ddk_handle, HID_FEATURE_REPORT, data,
            (uint32_t) length);
        if (status != HID_DDK_SUCCESS) {
            register_device_error_format(dev, "OH_Hid_SendReport(FEATURE) failed: %s (%d)",
                ddk_error_name(status), (int) status);
            return -1;
        }
        return (int) length;
    }
    {
        int result = ioctl(dev->device_handle, HIDIOCSFEATURE(length), data);
        if (result < 0)
            register_device_error_format(dev, "ioctl (SFEATURE): %s", strerror(errno));
        return result;
    }
}

int HID_API_EXPORT hid_get_feature_report(hid_device *dev, unsigned char *data, size_t length)
{
    if (!data || length == 0) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    register_device_error(dev, NULL);
    if (dev->is_ddk) {
        int32_t status;
        if (length > HID_MAX_REPORT_BUFFER_SIZE) {
            register_device_error(dev, "Report length exceeds HID_MAX_REPORT_BUFFER_SIZE");
            return -1;
        }
        status = g_ddk.hid_get_report(dev->ddk_handle, HID_FEATURE_REPORT, data,
            (uint32_t) length);
        if (status != HID_DDK_SUCCESS) {
            register_device_error_format(dev, "OH_Hid_GetReport(FEATURE) failed: %s (%d)",
                ddk_error_name(status), (int) status);
            return -1;
        }
        return (int) length;
    }
    {
        int result = ioctl(dev->device_handle, HIDIOCGFEATURE(length), data);
        if (result < 0)
            register_device_error_format(dev, "ioctl (GFEATURE): %s", strerror(errno));
        return result;
    }
}

int HID_API_EXPORT HID_API_CALL hid_send_output_report(hid_device *dev,
    const unsigned char *data, size_t length)
{
    if (!data || length == 0) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    register_device_error(dev, NULL);
    if (dev->is_ddk) {
        int32_t status;
        if (length > HID_MAX_REPORT_BUFFER_SIZE) {
            register_device_error(dev, "Report length exceeds HID_MAX_REPORT_BUFFER_SIZE");
            return -1;
        }
        status = g_ddk.hid_send_report(dev->ddk_handle, HID_OUTPUT_REPORT, data,
            (uint32_t) length);
        if (status != HID_DDK_SUCCESS) {
            register_device_error_format(dev, "OH_Hid_SendReport(OUTPUT) failed: %s (%d)",
                ddk_error_name(status), (int) status);
            return -1;
        }
        return (int) length;
    }
    {
        int result = ioctl(dev->device_handle, HIDIOCSOUTPUT(length), data);
        if (result < 0)
            register_device_error_format(dev, "ioctl (SOUTPUT): %s", strerror(errno));
        return result;
    }
}

int HID_API_EXPORT HID_API_CALL hid_get_input_report(hid_device *dev, unsigned char *data,
    size_t length)
{
    if (!data || length == 0) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    register_device_error(dev, NULL);
    if (dev->is_ddk) {
        int32_t status;
        if (length > HID_MAX_REPORT_BUFFER_SIZE) {
            register_device_error(dev, "Report length exceeds HID_MAX_REPORT_BUFFER_SIZE");
            return -1;
        }
        status = g_ddk.hid_get_report(dev->ddk_handle, HID_INPUT_REPORT, data,
            (uint32_t) length);
        if (status != HID_DDK_SUCCESS) {
            register_device_error_format(dev, "OH_Hid_GetReport(INPUT) failed: %s (%d)",
                ddk_error_name(status), (int) status);
            return -1;
        }
        return (int) length;
    }
    {
        int result = ioctl(dev->device_handle, HIDIOCGINPUT(length), data);
        if (result < 0)
            register_device_error_format(dev, "ioctl (GINPUT): %s", strerror(errno));
        return result;
    }
}

void HID_API_EXPORT hid_close(hid_device *dev)
{
    if (!dev)
        return;
    if (dev->is_ddk) {
        if (dev->ddk_handle)
            g_ddk.hid_close(&dev->ddk_handle);
    } else if (dev->device_handle >= 0) {
        close(dev->device_handle);
    }
    free(dev->path);
    free(dev->last_error_str);
    free(dev->last_read_error_str);
    hid_free_enumeration(dev->device_info);
    free(dev);
}

static int copy_wide_string(const wchar_t *source, wchar_t *destination, size_t maxlen)
{
    size_t length;

    if (!destination || !maxlen)
        return -1;
    if (!source) {
        destination[0] = L'\0';
        return 0;
    }
    length = wcslen(source);
    if (length >= maxlen)
        length = maxlen - 1;
    memcpy(destination, source, length * sizeof(wchar_t));
    destination[length] = L'\0';
    return 0;
}

int HID_API_EXPORT_CALL hid_get_manufacturer_string(hid_device *dev, wchar_t *string,
    size_t maxlen)
{
    struct hid_device_info *info;
    if (!string || !maxlen) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    info = hid_get_device_info(dev);
    if (!info)
        return -1;
    return copy_wide_string(info->manufacturer_string, string, maxlen);
}

int HID_API_EXPORT_CALL hid_get_product_string(hid_device *dev, wchar_t *string, size_t maxlen)
{
    struct hid_device_info *info;
    if (!string || !maxlen) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    info = hid_get_device_info(dev);
    if (!info)
        return -1;
    return copy_wide_string(info->product_string, string, maxlen);
}

int HID_API_EXPORT_CALL hid_get_serial_number_string(hid_device *dev, wchar_t *string,
    size_t maxlen)
{
    struct hid_device_info *info;
    if (!string || !maxlen) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    info = hid_get_device_info(dev);
    if (!info)
        return -1;
    return copy_wide_string(info->serial_number, string, maxlen);
}

HID_API_EXPORT struct hid_device_info *HID_API_CALL hid_get_device_info(hid_device *dev)
{
    if (dev->device_info) {
        register_device_error(dev, NULL);
        return dev->device_info;
    }
    if (dev->is_ddk)
        dev->device_info = create_device_info_for_ddk(dev);
    else
        dev->device_info = create_device_info_for_sysfs(dev);
    return dev->device_info;
}

int HID_API_EXPORT_CALL hid_get_indexed_string(hid_device *dev, int string_index,
    wchar_t *string, size_t maxlen)
{
    (void) string_index;
    (void) string;
    (void) maxlen;
    errno = ENOSYS;
    register_device_error(dev, "hid_get_indexed_string: not supported by OpenHarmony backend");
    return -1;
}

int HID_API_EXPORT_CALL hid_get_report_descriptor(hid_device *dev, unsigned char *buf,
    size_t buf_size)
{
    if (!buf || !buf_size) {
        errno = EINVAL;
        register_device_error(dev, "Zero buffer/length");
        return -1;
    }
    register_device_error(dev, NULL);
    if (dev->is_ddk) {
        uint32_t bytes_read = 0;
        int32_t status;
        if (buf_size > HID_MAX_REPORT_BUFFER_SIZE)
            buf_size = HID_MAX_REPORT_BUFFER_SIZE;
        status = g_ddk.hid_get_report_descriptor(dev->ddk_handle, buf, (uint32_t) buf_size,
            &bytes_read);
        if (status != HID_DDK_SUCCESS) {
            register_device_error_format(dev, "OH_Hid_GetReportDescriptor failed: %s (%d)",
                ddk_error_name(status), (int) status);
            return -1;
        }
        return (int) bytes_read;
    }
    {
        struct hidraw_report_descriptor report_descriptor;
        int descriptor_size = 0;
        int result = ioctl(dev->device_handle, HIDIOCGRDESCSIZE, &descriptor_size);
        if (result < 0) {
            register_device_error_format(dev, "ioctl(GRDESCSIZE): %s", strerror(errno));
            return -1;
        }
        if (descriptor_size <= 0 || descriptor_size > HID_MAX_DESCRIPTOR_SIZE) {
            errno = EINVAL;
            register_device_error_format(dev,
                "ioctl(GRDESCSIZE): invalid descriptor size %d", descriptor_size);
            return -1;
        }
        memset(&report_descriptor, 0, sizeof(report_descriptor));
        report_descriptor.size = (uint32_t) descriptor_size;
        result = ioctl(dev->device_handle, HIDIOCGRDESC, &report_descriptor);
        if (result < 0) {
            register_device_error_format(dev, "ioctl(GRDESC): %s", strerror(errno));
            return -1;
        }
        if (report_descriptor.size > HID_MAX_DESCRIPTOR_SIZE)
            report_descriptor.size = HID_MAX_DESCRIPTOR_SIZE;
        if (report_descriptor.size < buf_size)
            buf_size = report_descriptor.size;
        memcpy(buf, report_descriptor.value, buf_size);
        return (int) buf_size;
    }
}

HID_API_EXPORT const wchar_t *HID_API_CALL hid_error(hid_device *dev)
{
    if (dev) {
        if (!dev->last_error_str)
            return L"Success";
        return dev->last_error_str;
    }
    if (!g_last_global_error)
        return L"Success";
    return g_last_global_error;
}
