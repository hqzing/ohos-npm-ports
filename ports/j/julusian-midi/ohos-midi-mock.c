#include <ohmidi/native_midi.h>

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int mock_client_storage;
static int mock_device_storage;
static OH_MIDIDevice_OnReceived mock_callback;
static void *mock_callback_user_data;

struct MockInputThreadArgs
{
    OH_MIDIDevice_OnReceived callback;
    void *user_data;
};

static void *mock_input_thread(void *raw_args)
{
    struct MockInputThreadArgs *args = (struct MockInputThreadArgs *)raw_args;
    OH_MIDIDevice_OnReceived callback = args->callback;
    void *user_data = args->user_data;
    free(args);
    usleep(10000);

    uint32_t note_on[1] = {0x20903C64u};
    uint32_t sysex_start[2] = {0x30167D01u, 0x02030405u};
    uint32_t realtime_clock[1] = {0x10F80000u};
    uint32_t sysex_end[2] = {0x30320607u, 0x00000000u};
    uint32_t active_sensing[1] = {0x10FE0000u};
    const uint64_t base = 1000000000ull;

    OH_MIDIEvent events[5];
    memset(events, 0, sizeof(events));
    events[0].timestamp = base;
    events[0].length = 1;
    events[0].data = note_on;
    events[1].timestamp = base + 10000000ull;
    events[1].length = 2;
    events[1].data = sysex_start;
    events[2].timestamp = base + 20000000ull;
    events[2].length = 1;
    events[2].data = realtime_clock;
    events[3].timestamp = base + 30000000ull;
    events[3].length = 2;
    events[3].data = sysex_end;
    events[4].timestamp = base + 40000000ull;
    events[4].length = 1;
    events[4].data = active_sensing;

    if (callback != NULL) {
        callback(user_data, events, 5);
    }
    return NULL;
}

OH_MIDIStatusCode OH_MIDIClient_Create(OH_MIDIClient **client, OH_MIDICallbacks callbacks, void *userData)
{
    (void)callbacks;
    (void)userData;
    if (client == NULL) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    *client = (OH_MIDIClient *)&mock_client_storage;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_Destroy(OH_MIDIClient *client)
{
    if (client != (OH_MIDIClient *)&mock_client_storage) {
        return OH_MIDI_STATUS_INVALID_CLIENT;
    }
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_GetDeviceCount(const OH_MIDIClient *client, size_t *count)
{
    if (client != (const OH_MIDIClient *)&mock_client_storage) {
        return OH_MIDI_STATUS_INVALID_CLIENT;
    }
    if (count == NULL) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    *count = 1;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_GetDeviceInfos(const OH_MIDIClient *client,
                                               OH_MIDIDeviceInformation *infos,
                                               size_t capacity,
                                               size_t *actualDeviceCount)
{
    if (client != (const OH_MIDIClient *)&mock_client_storage) {
        return OH_MIDI_STATUS_INVALID_CLIENT;
    }
    if (infos == NULL || actualDeviceCount == NULL) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    if (capacity == 0) {
        *actualDeviceCount = 0;
        return OH_MIDI_STATUS_OK;
    }
    memset(&infos[0], 0, sizeof(infos[0]));
    infos[0].midiDeviceId = 100;
    infos[0].deviceType = OH_MIDI_DEVICE_TYPE_USB;
    infos[0].nativeProtocol = OH_MIDI_PROTOCOL_1_0;
    strcpy(infos[0].deviceName, "Mock MIDI");
    *actualDeviceCount = 1;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_OpenDevice(OH_MIDIClient *client, int64_t deviceId, OH_MIDIDevice **device)
{
    if (client != (OH_MIDIClient *)&mock_client_storage) {
        return OH_MIDI_STATUS_INVALID_CLIENT;
    }
    if (device == NULL || deviceId != 100) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    *device = (OH_MIDIDevice *)&mock_device_storage;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_OpenBLEDevice(OH_MIDIClient *client,
                                              const char *deviceAddr,
                                              OH_MIDIClient_OnDeviceOpened callback,
                                              void *userData)
{
    (void)client;
    (void)deviceAddr;
    (void)callback;
    (void)userData;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_CloseDevice(OH_MIDIClient *client, OH_MIDIDevice *device)
{
    if (client != (OH_MIDIClient *)&mock_client_storage) {
        return OH_MIDI_STATUS_INVALID_CLIENT;
    }
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_GetPortCount(const OH_MIDIClient *client, int64_t deviceId, size_t *count)
{
    if (client != (const OH_MIDIClient *)&mock_client_storage) {
        return OH_MIDI_STATUS_INVALID_CLIENT;
    }
    if (count == NULL || deviceId != 100) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    *count = 2;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIClient_GetPortInfos(const OH_MIDIClient *client,
                                             int64_t deviceId,
                                             OH_MIDIPortInformation *infos,
                                             size_t capacity,
                                             size_t *actualPortCount)
{
    if (client != (const OH_MIDIClient *)&mock_client_storage) {
        return OH_MIDI_STATUS_INVALID_CLIENT;
    }
    if (infos == NULL || actualPortCount == NULL || deviceId != 100) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    memset(infos, 0, sizeof(infos[0]) * capacity);
    size_t count = 0;
    if (capacity > 0) {
        infos[0].portIndex = 0;
        infos[0].deviceId = 100;
        infos[0].direction = OH_MIDI_PORT_DIRECTION_INPUT;
        strcpy(infos[0].name, "Mock Input");
        count = 1;
    }
    if (capacity > 1) {
        infos[1].portIndex = 1;
        infos[1].deviceId = 100;
        infos[1].direction = OH_MIDI_PORT_DIRECTION_OUTPUT;
        strcpy(infos[1].name, "Mock Output");
        count = 2;
    }
    *actualPortCount = count;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIDevice_OpenInputPort(OH_MIDIDevice *device,
                                              OH_MIDIPortDescriptor descriptor,
                                              OH_MIDIDevice_OnReceived callback,
                                              void *userData)
{
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    if (descriptor.portIndex != 0 || descriptor.protocol != OH_MIDI_PROTOCOL_1_0) {
        return OH_MIDI_STATUS_INVALID_PORT;
    }
    if (callback == NULL) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    mock_callback = callback;
    mock_callback_user_data = userData;
    struct MockInputThreadArgs *args = (struct MockInputThreadArgs *)malloc(sizeof(*args));
    if (args == NULL) {
        return OH_MIDI_STATUS_SYSTEM_ERROR;
    }
    args->callback = callback;
    args->user_data = userData;
    pthread_t thread;
    if (pthread_create(&thread, NULL, mock_input_thread, args) != 0) {
        free(args);
        return OH_MIDI_STATUS_SYSTEM_ERROR;
    }
    pthread_detach(thread);
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIDevice_OpenOutputPort(OH_MIDIDevice *device, OH_MIDIPortDescriptor descriptor)
{
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    if (descriptor.portIndex != 1 || descriptor.protocol != OH_MIDI_PROTOCOL_1_0) {
        return OH_MIDI_STATUS_INVALID_PORT;
    }
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIDevice_CloseInputPort(OH_MIDIDevice *device, uint32_t portIndex)
{
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    if (portIndex != 0) {
        return OH_MIDI_STATUS_INVALID_PORT;
    }
    mock_callback = NULL;
    mock_callback_user_data = NULL;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIDevice_CloseOutputPort(OH_MIDIDevice *device, uint32_t portIndex)
{
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    if (portIndex != 1) {
        return OH_MIDI_STATUS_INVALID_PORT;
    }
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIDevice_Send(OH_MIDIDevice *device,
                                     uint32_t portIndex,
                                     const OH_MIDIEvent *events,
                                     uint32_t eventCount,
                                     uint32_t *eventsWritten)
{
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    if (portIndex != 1) {
        return OH_MIDI_STATUS_INVALID_PORT;
    }
    if (events == NULL || eventsWritten == NULL) {
        return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
    }
    const char *log_path = getenv("OHMIDI_MOCK_LOG");
    FILE *log = log_path != NULL ? fopen(log_path, "a") : NULL;
    for (uint32_t i = 0; i < eventCount; ++i) {
        if (events[i].data == NULL || events[i].length == 0) {
            return OH_MIDI_STATUS_GENERIC_INVALID_ARGUMENT;
        }
        uint32_t word0 = events[i].data[0];
        uint32_t word1 = events[i].length > 1 ? events[i].data[1] : 0;
        if (log != NULL) {
            fprintf(log, "EVENT %zu %u %u\n", events[i].length, word0, word1);
        }
    }
    if (log != NULL) {
        fclose(log);
    }
    *eventsWritten = eventCount;
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIDevice_SendSysEx(OH_MIDIDevice *device,
                                          uint32_t portIndex,
                                          const uint8_t *data,
                                          uint32_t byteSize)
{
    (void)data;
    (void)byteSize;
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    if (portIndex != 1) {
        return OH_MIDI_STATUS_INVALID_PORT;
    }
    return OH_MIDI_STATUS_OK;
}

OH_MIDIStatusCode OH_MIDIDevice_FlushOutputPort(OH_MIDIDevice *device, uint32_t portIndex)
{
    if (device != (OH_MIDIDevice *)&mock_device_storage) {
        return OH_MIDI_STATUS_INVALID_DEVICE_HANDLE;
    }
    if (portIndex != 1) {
        return OH_MIDI_STATUS_INVALID_PORT;
    }
    return OH_MIDI_STATUS_OK;
}
