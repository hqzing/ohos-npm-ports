#include "ohos-midi.h"

#include <dlfcn.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cstring>
#include <iostream>
#include <sstream>
#include <thread>

#include <ohmidi/native_midi.h>

namespace
{
using ClientCreateFn = OH_MIDIStatusCode (*)(OH_MIDIClient **, OH_MIDICallbacks, void *);
using ClientDestroyFn = OH_MIDIStatusCode (*)(OH_MIDIClient *);
using ClientGetDeviceCountFn = OH_MIDIStatusCode (*)(const OH_MIDIClient *, size_t *);
using ClientGetDeviceInfosFn = OH_MIDIStatusCode (*)(const OH_MIDIClient *, OH_MIDIDeviceInformation *, size_t, size_t *);
using ClientOpenDeviceFn = OH_MIDIStatusCode (*)(OH_MIDIClient *, int64_t, OH_MIDIDevice **);
using ClientCloseDeviceFn = OH_MIDIStatusCode (*)(OH_MIDIClient *, OH_MIDIDevice *);
using ClientGetPortCountFn = OH_MIDIStatusCode (*)(const OH_MIDIClient *, int64_t, size_t *);
using ClientGetPortInfosFn = OH_MIDIStatusCode (*)(const OH_MIDIClient *, int64_t, OH_MIDIPortInformation *, size_t, size_t *);
using DeviceOpenInputPortFn = OH_MIDIStatusCode (*)(OH_MIDIDevice *, OH_MIDIPortDescriptor, OH_MIDIDevice_OnReceived, void *);
using DeviceOpenOutputPortFn = OH_MIDIStatusCode (*)(OH_MIDIDevice *, OH_MIDIPortDescriptor);
using DeviceCloseInputPortFn = OH_MIDIStatusCode (*)(OH_MIDIDevice *, uint32_t);
using DeviceCloseOutputPortFn = OH_MIDIStatusCode (*)(OH_MIDIDevice *, uint32_t);
using DeviceSendFn = OH_MIDIStatusCode (*)(OH_MIDIDevice *, uint32_t, const OH_MIDIEvent *, uint32_t, uint32_t *);

struct OhosMidiLibrary
{
    void *handle = nullptr;
    bool loaded = false;
    std::string error;

    ClientCreateFn client_create = nullptr;
    ClientDestroyFn client_destroy = nullptr;
    ClientGetDeviceCountFn client_get_device_count = nullptr;
    ClientGetDeviceInfosFn client_get_device_infos = nullptr;
    ClientOpenDeviceFn client_open_device = nullptr;
    ClientCloseDeviceFn client_close_device = nullptr;
    ClientGetPortCountFn client_get_port_count = nullptr;
    ClientGetPortInfosFn client_get_port_infos = nullptr;
    DeviceOpenInputPortFn device_open_input_port = nullptr;
    DeviceOpenOutputPortFn device_open_output_port = nullptr;
    DeviceCloseInputPortFn device_close_input_port = nullptr;
    DeviceCloseOutputPortFn device_close_output_port = nullptr;
    DeviceSendFn device_send = nullptr;
};

template <typename T>
bool resolveSymbol(void *handle, const char *name, T &target)
{
    target = reinterpret_cast<T>(dlsym(handle, name));
    return target != nullptr;
}

bool resolveOhosMidiSymbols(void *handle, OhosMidiLibrary &library)
{
    bool ok = true;
    ok = resolveSymbol(handle, "OH_MIDIClient_Create", library.client_create) && ok;
    ok = resolveSymbol(handle, "OH_MIDIClient_Destroy", library.client_destroy) && ok;
    ok = resolveSymbol(handle, "OH_MIDIClient_GetDeviceCount", library.client_get_device_count) && ok;
    ok = resolveSymbol(handle, "OH_MIDIClient_GetDeviceInfos", library.client_get_device_infos) && ok;
    ok = resolveSymbol(handle, "OH_MIDIClient_OpenDevice", library.client_open_device) && ok;
    ok = resolveSymbol(handle, "OH_MIDIClient_CloseDevice", library.client_close_device) && ok;
    ok = resolveSymbol(handle, "OH_MIDIClient_GetPortCount", library.client_get_port_count) && ok;
    ok = resolveSymbol(handle, "OH_MIDIClient_GetPortInfos", library.client_get_port_infos) && ok;
    ok = resolveSymbol(handle, "OH_MIDIDevice_OpenInputPort", library.device_open_input_port) && ok;
    ok = resolveSymbol(handle, "OH_MIDIDevice_OpenOutputPort", library.device_open_output_port) && ok;
    ok = resolveSymbol(handle, "OH_MIDIDevice_CloseInputPort", library.device_close_input_port) && ok;
    ok = resolveSymbol(handle, "OH_MIDIDevice_CloseOutputPort", library.device_close_output_port) && ok;
    ok = resolveSymbol(handle, "OH_MIDIDevice_Send", library.device_send) && ok;
    return ok;
}

const OhosMidiLibrary &ohosMidiLibrary()
{
    static const OhosMidiLibrary *library = []() {
        auto *result = new OhosMidiLibrary();
        const char *candidates[] = {"libohmidi.so", "libohmidi.z.so"};
        std::string lastError;
        for (const char *candidate : candidates) {
            void *handle = dlopen(candidate, RTLD_NOW | RTLD_LOCAL);
            if (handle == nullptr) {
                const char *error = dlerror();
                lastError = error != nullptr ? error : "unknown loader error";
                continue;
            }
            OhosMidiLibrary candidateLibrary;
            candidateLibrary.handle = handle;
            if (resolveOhosMidiSymbols(handle, candidateLibrary)) {
                candidateLibrary.loaded = true;
                *result = candidateLibrary;
                return result;
            }
            dlclose(handle);
            lastError = "required OHMIDI symbols are missing";
        }
        result->error = "libohmidi.so is unavailable";
        if (!lastError.empty()) {
            result->error += ": " + lastError;
        }
        return result;
    }();
    return *library;
}

struct OhosMidiPort
{
    int64_t deviceId = 0;
    uint32_t portIndex = 0;
    std::string name;
};

struct OhosUmpEvent
{
    uint32_t words[2] = {0, 0};
    size_t length = 1;
};

std::string fixedString(const char *data, size_t capacity)
{
    size_t length = strnlen(data, capacity);
    return std::string(data, length);
}

std::string statusText(OH_MIDIStatusCode status)
{
    return std::to_string(static_cast<int>(status));
}
} // namespace

struct OhosMidiState
{
    const OhosMidiLibrary *library = nullptr;
    OH_MIDIClient *client = nullptr;
    OH_MIDIDevice *device = nullptr;
    uint32_t portIndex = 0;
    bool portOpen = false;
    bool portIsInput = false;
    std::string clientName;
    std::string portName;
    std::atomic<OH_MIDIStatusCode> lastServiceError{OH_MIDI_STATUS_OK};

    ~OhosMidiState() { shutdown(); }

    void closeDevice()
    {
        if (device != nullptr && library != nullptr && library->loaded) {
            if (portOpen) {
                if (portIsInput) {
                    library->device_close_input_port(device, portIndex);
                } else {
                    library->device_close_output_port(device, portIndex);
                }
            }
            if (client != nullptr) {
                library->client_close_device(client, device);
            }
        }
        device = nullptr;
        portIndex = 0;
        portOpen = false;
        portIsInput = false;
    }

    void shutdown()
    {
        closeDevice();
        if (client != nullptr && library != nullptr && library->loaded) {
            library->client_destroy(client);
        }
        client = nullptr;
    }

    bool ensureClient(std::string &error)
    {
        if (client != nullptr) {
            return true;
        }
        const OhosMidiLibrary &lib = ohosMidiLibrary();
        library = &lib;
        if (!lib.loaded) {
            error = lib.error;
            return false;
        }
        OH_MIDICallbacks callbacks{};
        callbacks.onDeviceChange = [](void *, OH_MIDIDeviceChangeAction, OH_MIDIDeviceInformation) {};
        callbacks.onError = [](void *userData, OH_MIDIStatusCode code) {
            if (userData != nullptr) {
                static_cast<OhosMidiState *>(userData)->lastServiceError.store(code);
            }
        };
        OH_MIDIClient *created = nullptr;
        OH_MIDIStatusCode status = lib.client_create(&created, callbacks, this);
        if (status != OH_MIDI_STATUS_OK || created == nullptr) {
            error = "OH_MIDIClient_Create failed with status " + statusText(status);
            return false;
        }
        client = created;
        return true;
    }

    bool enumerate(bool input, std::vector<OhosMidiPort> &ports, std::string &error)
    {
        ports.clear();
        if (!ensureClient(error)) {
            return false;
        }
        size_t deviceCount = 0;
        OH_MIDIStatusCode status = library->client_get_device_count(client, &deviceCount);
        if (status != OH_MIDI_STATUS_OK) {
            error = "OH_MIDIClient_GetDeviceCount failed with status " + statusText(status);
            return false;
        }
        if (deviceCount == 0) {
            return true;
        }
        std::vector<OH_MIDIDeviceInformation> devices(deviceCount);
        size_t actualDevices = 0;
        status = library->client_get_device_infos(client, devices.data(), devices.size(), &actualDevices);
        if (status != OH_MIDI_STATUS_OK) {
            error = "OH_MIDIClient_GetDeviceInfos failed with status " + statusText(status);
            return false;
        }
        if (actualDevices < devices.size()) {
            devices.resize(actualDevices);
        }
        for (const OH_MIDIDeviceInformation &deviceInfo : devices) {
            size_t portCount = 0;
            status = library->client_get_port_count(client, deviceInfo.midiDeviceId, &portCount);
            if (status != OH_MIDI_STATUS_OK || portCount == 0) {
                continue;
            }
            std::vector<OH_MIDIPortInformation> portInfos(portCount);
            size_t actualPorts = 0;
            status = library->client_get_port_infos(
                client, deviceInfo.midiDeviceId, portInfos.data(), portInfos.size(), &actualPorts);
            if (status != OH_MIDI_STATUS_OK) {
                continue;
            }
            if (actualPorts < portInfos.size()) {
                portInfos.resize(actualPorts);
            }
            std::string deviceName = fixedString(deviceInfo.deviceName, sizeof(deviceInfo.deviceName));
            if (deviceName.empty()) {
                deviceName = "MIDI Device " + std::to_string(static_cast<long long>(deviceInfo.midiDeviceId));
            }
            for (const OH_MIDIPortInformation &portInfo : portInfos) {
                if (input && portInfo.direction != OH_MIDI_PORT_DIRECTION_INPUT) {
                    continue;
                }
                if (!input && portInfo.direction != OH_MIDI_PORT_DIRECTION_OUTPUT) {
                    continue;
                }
                std::string portName = fixedString(portInfo.name, sizeof(portInfo.name));
                OhosMidiPort port;
                port.deviceId = deviceInfo.midiDeviceId;
                port.portIndex = portInfo.portIndex;
                if (portName.empty() || portName == deviceName) {
                    port.name = deviceName;
                } else {
                    port.name = deviceName + ":" + portName;
                }
                ports.push_back(port);
            }
        }
        return true;
    }

    bool openInputPort(const OhosMidiPort &port, OH_MIDIDevice_OnReceived callback, void *userData, std::string &error)
    {
        std::string clientError;
        if (!ensureClient(clientError)) {
            error = clientError;
            return false;
        }
        closeDevice();
        OH_MIDIDevice *opened = nullptr;
        OH_MIDIStatusCode status = library->client_open_device(client, port.deviceId, &opened);
        if (status != OH_MIDI_STATUS_OK || opened == nullptr) {
            error = "OH_MIDIClient_OpenDevice failed with status " + statusText(status);
            return false;
        }
        OH_MIDIPortDescriptor descriptor{};
        descriptor.portIndex = port.portIndex;
        descriptor.protocol = OH_MIDI_PROTOCOL_1_0;
        status = library->device_open_input_port(opened, descriptor, callback, userData);
        if (status != OH_MIDI_STATUS_OK) {
            library->client_close_device(client, opened);
            error = "OH_MIDIDevice_OpenInputPort failed with status " + statusText(status);
            return false;
        }
        device = opened;
        portIndex = port.portIndex;
        portIsInput = true;
        portOpen = true;
        return true;
    }

    bool openOutputPort(const OhosMidiPort &port, std::string &error)
    {
        std::string clientError;
        if (!ensureClient(clientError)) {
            error = clientError;
            return false;
        }
        closeDevice();
        OH_MIDIDevice *opened = nullptr;
        OH_MIDIStatusCode status = library->client_open_device(client, port.deviceId, &opened);
        if (status != OH_MIDI_STATUS_OK || opened == nullptr) {
            error = "OH_MIDIClient_OpenDevice failed with status " + statusText(status);
            return false;
        }
        OH_MIDIPortDescriptor descriptor{};
        descriptor.portIndex = port.portIndex;
        descriptor.protocol = OH_MIDI_PROTOCOL_1_0;
        status = library->device_open_output_port(opened, descriptor);
        if (status != OH_MIDI_STATUS_OK) {
            library->client_close_device(client, opened);
            error = "OH_MIDIDevice_OpenOutputPort failed with status " + statusText(status);
            return false;
        }
        device = opened;
        portIndex = port.portIndex;
        portIsInput = false;
        portOpen = true;
        return true;
    }

    bool sendEvents(const std::vector<OhosUmpEvent> &packets, std::string &error)
    {
        if (packets.empty()) {
            return true;
        }
        if (device == nullptr || !portOpen || library == nullptr || !library->loaded) {
            error = "no output port is open";
            return false;
        }
        std::vector<OH_MIDIEvent> events(packets.size());
        for (size_t i = 0; i < packets.size(); ++i) {
            events[i].timestamp = 0;
            events[i].length = packets[i].length;
            events[i].data = const_cast<uint32_t *>(packets[i].words);
        }
        size_t offset = 0;
        unsigned int retries = 0;
        while (offset < events.size()) {
            uint32_t written = 0;
            uint32_t remaining = static_cast<uint32_t>(events.size() - offset);
            OH_MIDIStatusCode status = library->device_send(device, portIndex, events.data() + offset, remaining, &written);
            if (status == OH_MIDI_STATUS_OK) {
                offset = events.size();
                break;
            }
            if (status == OH_MIDI_STATUS_WOULD_BLOCK) {
                if (written > 0) {
                    size_t advance = written;
                    if (advance > events.size() - offset) {
                        advance = events.size() - offset;
                    }
                    offset += advance;
                }
                if (offset >= events.size()) {
                    break;
                }
                ++retries;
                if (retries > 500) {
                    error = "OH_MIDIDevice_Send timed out with a full output buffer";
                    return false;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(2));
                continue;
            }
            error = "OH_MIDIDevice_Send failed with status " + statusText(status);
            return false;
        }
        return true;
    }
};

namespace
{
void pushChannelVoice(std::vector<OhosUmpEvent> &out, unsigned char status, unsigned char data1, unsigned char data2)
{
    OhosUmpEvent event;
    event.length = 1;
    event.words[0] = (2u << 28) |
                     (static_cast<uint32_t>(status) << 16) |
                     (static_cast<uint32_t>(data1 & 0x7F) << 8) |
                     static_cast<uint32_t>(data2 & 0x7F);
    out.push_back(event);
}

void pushSystemMessage(std::vector<OhosUmpEvent> &out, unsigned char status, unsigned char data1, unsigned char data2)
{
    OhosUmpEvent event;
    event.length = 1;
    event.words[0] = (1u << 28) |
                     (static_cast<uint32_t>(status) << 16) |
                     (static_cast<uint32_t>(data1 & 0x7F) << 8) |
                     static_cast<uint32_t>(data2 & 0x7F);
    out.push_back(event);
}

void pushSysEx7Packet(std::vector<OhosUmpEvent> &out, unsigned char status,
                      const unsigned char *data, size_t count)
{
    uint64_t bits = (3ull << 60) |
                    (static_cast<uint64_t>(status & 0x0F) << 52) |
                    (static_cast<uint64_t>(count & 0x0F) << 48);
    for (size_t i = 0; i < count && i < 6; ++i) {
        bits |= static_cast<uint64_t>(data[i] & 0x7F) << (40 - 8 * i);
    }
    OhosUmpEvent event;
    event.length = 2;
    event.words[0] = static_cast<uint32_t>(bits >> 32);
    event.words[1] = static_cast<uint32_t>(bits);
    out.push_back(event);
}

bool buildUmpPackets(const unsigned char *message, size_t size,
                     bool initialSysex, bool &nextSysex,
                     unsigned char initialRunningStatus, unsigned char &nextRunningStatus,
                     std::vector<OhosUmpEvent> &out, std::string &error)
{
    bool inSysex = initialSysex;
    bool continuingMessage = initialSysex;
    unsigned char runningStatus = initialRunningStatus;
    std::vector<unsigned char> sysexChunk;

    auto emitSysexPacket = [&](unsigned char status, const unsigned char *data, size_t count) {
        pushSysEx7Packet(out, status, data, count);
    };

    auto emitSysex = [&](bool endOfMessage) {
        if (endOfMessage) {
            if (!continuingMessage) {
                if (sysexChunk.size() <= 6) {
                    emitSysexPacket(0, sysexChunk.data(), sysexChunk.size());
                } else {
                    size_t offset = 0;
                    bool first = true;
                    while (offset < sysexChunk.size()) {
                        size_t count = sysexChunk.size() - offset;
                        if (count > 6) {
                            count = 6;
                        }
                        bool last = offset + count == sysexChunk.size();
                        unsigned char status = last ? 3 : (first ? 1 : 2);
                        emitSysexPacket(status, sysexChunk.data() + offset, count);
                        offset += count;
                        first = false;
                    }
                }
            } else if (sysexChunk.empty()) {
                emitSysexPacket(3, nullptr, 0);
            } else {
                size_t offset = 0;
                while (offset < sysexChunk.size()) {
                    size_t count = sysexChunk.size() - offset;
                    if (count > 6) {
                        count = 6;
                    }
                    bool last = offset + count == sysexChunk.size();
                    emitSysexPacket(last ? 3 : 2, sysexChunk.data() + offset, count);
                    offset += count;
                }
            }
            continuingMessage = false;
            sysexChunk.clear();
            return;
        }
        if (sysexChunk.empty()) {
            if (!continuingMessage) {
                emitSysexPacket(1, nullptr, 0);
                continuingMessage = true;
            }
            return;
        }
        size_t offset = 0;
        while (offset < sysexChunk.size()) {
            size_t count = sysexChunk.size() - offset;
            if (count > 6) {
                count = 6;
            }
            unsigned char status = continuingMessage ? 2 : 1;
            emitSysexPacket(status, sysexChunk.data() + offset, count);
            continuingMessage = true;
            offset += count;
        }
        sysexChunk.clear();
    };

    auto readDataBytes = [&](size_t need, unsigned char *data, size_t &offset, std::string &parseError) -> bool {
        size_t got = 0;
        while (got < need) {
            if (offset >= size) {
                parseError = "incomplete MIDI message";
                return false;
            }
            unsigned char byte = message[offset];
            if (byte >= 0xF8) {
                pushSystemMessage(out, byte, 0, 0);
                ++offset;
                continue;
            }
            if (byte >= 0x80) {
                parseError = "incomplete MIDI message";
                return false;
            }
            data[got++] = static_cast<unsigned char>(byte & 0x7F);
            ++offset;
        }
        return true;
    };

    size_t index = 0;
    while (index < size) {
        unsigned char byte = message[index];
        if (inSysex) {
            if (byte >= 0xF8) {
                emitSysex(false);
                pushSystemMessage(out, byte, 0, 0);
                ++index;
                continue;
            }
            if (byte == 0xF7) {
                inSysex = false;
                emitSysex(true);
                ++index;
                continue;
            }
            if (byte == 0xF0) {
                emitSysex(true);
                ++index;
                continue;
            }
            if (byte < 0x80) {
                sysexChunk.push_back(byte);
                ++index;
                continue;
            }
            inSysex = false;
            emitSysex(true);
        }
        if (byte >= 0xF8) {
            pushSystemMessage(out, byte, 0, 0);
            ++index;
            continue;
        }
        if (byte == 0xF0) {
            inSysex = true;
            continuingMessage = false;
            sysexChunk.clear();
            ++index;
            continue;
        }
        if (byte == 0xF7) {
            ++index;
            continue;
        }
        if (byte >= 0x80 && byte <= 0xEF) {
            unsigned char status = byte;
            size_t need = ((status & 0xF0) == 0xC0 || (status & 0xF0) == 0xD0) ? 1 : 2;
            unsigned char data[2] = {0, 0};
            ++index;
            if (!readDataBytes(need, data, index, error)) {
                return false;
            }
            pushChannelVoice(out, status, data[0], data[1]);
            runningStatus = status;
            continue;
        }
        if (byte >= 0xF1 && byte <= 0xF6) {
            unsigned char status = byte;
            size_t need = 0;
            if (status == 0xF1 || status == 0xF3) {
                need = 1;
            } else if (status == 0xF2) {
                need = 2;
            } else if (status != 0xF6) {
                error = "unsupported MIDI system status byte " + std::to_string(static_cast<unsigned>(status));
                return false;
            }
            unsigned char data[2] = {0, 0};
            ++index;
            if (!readDataBytes(need, data, index, error)) {
                return false;
            }
            pushSystemMessage(out, status, data[0], data[1]);
            runningStatus = 0;
            continue;
        }
        if (byte >= 0x80) {
            error = "unsupported MIDI status byte " + std::to_string(static_cast<unsigned>(byte));
            return false;
        }
        if (runningStatus >= 0x80 && runningStatus <= 0xEF) {
            unsigned char status = runningStatus;
            size_t need = ((status & 0xF0) == 0xC0 || (status & 0xF0) == 0xD0) ? 1 : 2;
            unsigned char data[2] = {0, 0};
            data[0] = static_cast<unsigned char>(byte & 0x7F);
            ++index;
            if (need > 1) {
                if (!readDataBytes(need - 1, data + 1, index, error)) {
                    return false;
                }
            }
            pushChannelVoice(out, status, data[0], data[1]);
            continue;
        }
        error = "unexpected MIDI data byte without running status";
        return false;
    }

    if (inSysex) {
        emitSysex(false);
        nextSysex = true;
    } else {
        nextSysex = false;
    }
    nextRunningStatus = runningStatus;
    return true;
}

uint64_t eventTimestampNs(const OH_MIDIEvent &event)
{
    if (event.timestamp != 0) {
        return event.timestamp;
    }
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) == 0) {
        return static_cast<uint64_t>(now.tv_sec) * 1000000000ull + static_cast<uint64_t>(now.tv_nsec);
    }
    return 0;
}
} // namespace

MidiInOhos::MidiInOhos(const std::string &clientName, unsigned int queueSizeLimit)
    : MidiInApi(queueSizeLimit), state_(new OhosMidiState())
{
    initialize(clientName);
}

MidiInOhos::~MidiInOhos()
{
    active_ = false;
    closePort();
    if (state_) {
        state_->shutdown();
    }
}

void MidiInOhos::initialize(const std::string &clientName)
{
    state_->clientName = clientName;
    apiData_ = state_.get();
    inputData_.apiData = state_.get();
    std::string error;
    if (!state_->ensureClient(error)) {
        errorString_ = "MidiInOhos::initialize: " + error;
    }
}

void MidiInOhos::openPort(unsigned int portNumber, const std::string &portName)
{
    if (connected_) {
        errorString_ = "MidiInOhos::openPort: a valid connection already exists!";
        error(RtMidiError::WARNING, errorString_);
        return;
    }
    std::vector<OhosMidiPort> ports;
    std::string errorText;
    if (!state_->enumerate(true, ports, errorText)) {
        errorString_ = "MidiInOhos::openPort: " + errorText;
        error(RtMidiError::DRIVER_ERROR, errorString_);
        return;
    }
    if (ports.empty()) {
        errorString_ = "MidiInOhos::openPort: no MIDI input sources found!";
        error(RtMidiError::NO_DEVICES_FOUND, errorString_);
        return;
    }
    if (portNumber >= ports.size()) {
        errorString_ = "MidiInOhos::openPort: the 'portNumber' argument (" +
                       std::to_string(portNumber) + ") is invalid.";
        error(RtMidiError::INVALID_PARAMETER, errorString_);
        return;
    }
    inputData_.message.bytes.clear();
    inputData_.continueSysex = false;
    inputData_.firstMessage = true;
    sysexActive_ = false;
    sysexBuffer_.clear();
    lastTimestampNs_ = 0;
    active_ = true;
    if (!state_->openInputPort(ports[portNumber], &MidiInOhos::onReceived, this, errorText)) {
        active_ = false;
        errorString_ = "MidiInOhos::openPort: " + errorText;
        error(RtMidiError::DRIVER_ERROR, errorString_);
        return;
    }
    state_->portName = portName;
    inputData_.doInput = true;
    connected_ = true;
}

void MidiInOhos::openVirtualPort(const std::string &)
{
    errorString_ = "MidiInOhos::openVirtualPort: virtual MIDI ports are not supported by the OpenHarmony OHMIDI API!";
    error(RtMidiError::WARNING, errorString_);
}

void MidiInOhos::closePort()
{
    active_ = false;
    if (state_) {
        state_->closeDevice();
    }
    inputData_.doInput = false;
    sysexActive_ = false;
    sysexBuffer_.clear();
    connected_ = false;
}

void MidiInOhos::setClientName(const std::string &clientName)
{
    if (state_) {
        state_->clientName = clientName;
    }
}

void MidiInOhos::setPortName(const std::string &portName)
{
    if (state_) {
        state_->portName = portName;
    }
}

unsigned int MidiInOhos::getPortCount()
{
    std::vector<OhosMidiPort> ports;
    std::string errorText;
    if (!state_ || !state_->enumerate(true, ports, errorText)) {
        return 0;
    }
    return static_cast<unsigned int>(ports.size());
}

std::string MidiInOhos::getPortName(unsigned int portNumber)
{
    std::vector<OhosMidiPort> ports;
    std::string errorText;
    if (state_ && state_->enumerate(true, ports, errorText) && portNumber < ports.size()) {
        return ports[portNumber].name;
    }
    errorString_ = "MidiInOhos::getPortName: error looking for port name!";
    error(RtMidiError::WARNING, errorString_);
    return "";
}

void MidiInOhos::onReceived(void *userData, const OH_MIDIEvent *events, size_t eventCount)
{
    if (userData == nullptr) {
        return;
    }
    static_cast<MidiInOhos *>(userData)->handleEvents(events, eventCount);
}

double MidiInOhos::deltaTime(uint64_t timestampNs)
{
    if (inputData_.firstMessage) {
        inputData_.firstMessage = false;
        lastTimestampNs_ = timestampNs;
        return 0.0;
    }
    double delta = 0.0;
    if (timestampNs >= lastTimestampNs_) {
        delta = static_cast<double>(timestampNs - lastTimestampNs_) * 1e-9;
    }
    lastTimestampNs_ = timestampNs;
    return delta;
}

void MidiInOhos::deliverMessage(const std::vector<unsigned char> &bytes, uint64_t timestampNs)
{
    if (!active_ || bytes.empty()) {
        return;
    }
    double delta = deltaTime(timestampNs);
    MidiInApi::MidiMessage message;
    message.bytes = bytes;
    message.timeStamp = delta;
    if (!inputData_.callUserCallback(delta, &message.bytes) && !inputData_.queue.push(message)) {
        std::cerr << "\nMidiInOhos: message queue limit reached!!\n\n";
    }
}

void MidiInOhos::handleEvents(const OH_MIDIEvent *events, size_t eventCount)
{
    if (!active_ || events == nullptr) {
        return;
    }
    for (size_t i = 0; i < eventCount; ++i) {
        const OH_MIDIEvent &event = events[i];
        if (event.data == nullptr || event.length == 0) {
            continue;
        }
        uint32_t word0 = event.data[0];
        unsigned char messageType = static_cast<unsigned char>((word0 >> 28) & 0x0F);
        unsigned char group = static_cast<unsigned char>((word0 >> 24) & 0x0F);
        uint64_t timestampNs = eventTimestampNs(event);

        if (messageType == 0x2) {
            if (sysexActive_) {
                sysexActive_ = false;
                sysexBuffer_.clear();
            }
            unsigned char status = static_cast<unsigned char>((word0 >> 16) & 0xFF);
            unsigned char data1 = static_cast<unsigned char>((word0 >> 8) & 0x7F);
            unsigned char data2 = static_cast<unsigned char>(word0 & 0x7F);
            std::vector<unsigned char> message;
            message.reserve(3);
            message.push_back(status);
            message.push_back(data1);
            if ((status & 0xF0) != 0xC0 && (status & 0xF0) != 0xD0) {
                message.push_back(data2);
            }
            deliverMessage(message, timestampNs);
        } else if (messageType == 0x1) {
            unsigned char status = static_cast<unsigned char>((word0 >> 16) & 0xFF);
            if (status >= 0xF8) {
                if ((status == 0xF8 || status == 0xF9) && (inputData_.ignoreFlags & 0x02)) {
                    continue;
                }
                if (status == 0xFE && (inputData_.ignoreFlags & 0x04)) {
                    continue;
                }
                std::vector<unsigned char> message(1, status);
                deliverMessage(message, timestampNs);
            } else {
                if (sysexActive_) {
                    sysexActive_ = false;
                    sysexBuffer_.clear();
                }
                if (status == 0xF1 && (inputData_.ignoreFlags & 0x02)) {
                    continue;
                }
                unsigned char data1 = static_cast<unsigned char>((word0 >> 8) & 0x7F);
                unsigned char data2 = static_cast<unsigned char>(word0 & 0x7F);
                std::vector<unsigned char> message;
                message.push_back(status);
                if (status == 0xF1 || status == 0xF3) {
                    message.push_back(data1);
                } else if (status == 0xF2) {
                    message.push_back(data1);
                    message.push_back(data2);
                } else if (status != 0xF6) {
                    continue;
                }
                deliverMessage(message, timestampNs);
            }
        } else if (messageType == 0x3) {
            if (event.length < 2) {
                continue;
            }
            uint32_t word1 = event.data[1];
            unsigned char status = static_cast<unsigned char>((word0 >> 20) & 0x0F);
            unsigned char count = static_cast<unsigned char>((word0 >> 16) & 0x0F);
            if (count > 6) {
                continue;
            }
            unsigned char payload[6] = {0, 0, 0, 0, 0, 0};
            payload[0] = static_cast<unsigned char>((word0 >> 8) & 0x7F);
            payload[1] = static_cast<unsigned char>(word0 & 0x7F);
            payload[2] = static_cast<unsigned char>((word1 >> 24) & 0x7F);
            payload[3] = static_cast<unsigned char>((word1 >> 16) & 0x7F);
            payload[4] = static_cast<unsigned char>((word1 >> 8) & 0x7F);
            payload[5] = static_cast<unsigned char>(word1 & 0x7F);
            bool ignoreSysex = (inputData_.ignoreFlags & 0x01) != 0;
            if (status == 0x0) {
                sysexActive_ = false;
                if (!ignoreSysex) {
                    std::vector<unsigned char> message;
                    message.reserve(count + 2);
                    message.push_back(0xF0);
                    message.insert(message.end(), payload, payload + count);
                    message.push_back(0xF7);
                    deliverMessage(message, timestampNs);
                }
            } else if (status == 0x1) {
                sysexActive_ = true;
                sysexGroup_ = group;
                sysexBuffer_.clear();
                if (!ignoreSysex) {
                    sysexBuffer_.push_back(0xF0);
                    sysexBuffer_.insert(sysexBuffer_.end(), payload, payload + count);
                }
            } else if (status == 0x2) {
                if (sysexActive_ && group == sysexGroup_ && !ignoreSysex) {
                    sysexBuffer_.insert(sysexBuffer_.end(), payload, payload + count);
                }
            } else if (status == 0x3) {
                if (sysexActive_ && group == sysexGroup_) {
                    if (!ignoreSysex) {
                        sysexBuffer_.insert(sysexBuffer_.end(), payload, payload + count);
                        sysexBuffer_.push_back(0xF7);
                        deliverMessage(sysexBuffer_, timestampNs);
                    }
                }
                sysexActive_ = false;
                sysexBuffer_.clear();
            }
        }
    }
}

MidiOutOhos::MidiOutOhos(const std::string &clientName)
    : MidiOutApi(), state_(new OhosMidiState())
{
    initialize(clientName);
}

MidiOutOhos::~MidiOutOhos()
{
    closePort();
    if (state_) {
        state_->shutdown();
    }
}

void MidiOutOhos::initialize(const std::string &clientName)
{
    state_->clientName = clientName;
    apiData_ = state_.get();
    std::string error;
    if (!state_->ensureClient(error)) {
        errorString_ = "MidiOutOhos::initialize: " + error;
    }
}

void MidiOutOhos::openPort(unsigned int portNumber, const std::string &portName)
{
    if (connected_) {
        errorString_ = "MidiOutOhos::openPort: a valid connection already exists!";
        error(RtMidiError::WARNING, errorString_);
        return;
    }
    std::vector<OhosMidiPort> ports;
    std::string errorText;
    if (!state_->enumerate(false, ports, errorText)) {
        errorString_ = "MidiOutOhos::openPort: " + errorText;
        error(RtMidiError::DRIVER_ERROR, errorString_);
        return;
    }
    if (ports.empty()) {
        errorString_ = "MidiOutOhos::openPort: no MIDI output sources found!";
        error(RtMidiError::NO_DEVICES_FOUND, errorString_);
        return;
    }
    if (portNumber >= ports.size()) {
        errorString_ = "MidiOutOhos::openPort: the 'portNumber' argument (" +
                       std::to_string(portNumber) + ") is invalid.";
        error(RtMidiError::INVALID_PARAMETER, errorString_);
        return;
    }
    if (!state_->openOutputPort(ports[portNumber], errorText)) {
        errorString_ = "MidiOutOhos::openPort: " + errorText;
        error(RtMidiError::DRIVER_ERROR, errorString_);
        return;
    }
    state_->portName = portName;
    sysexInProgress_ = false;
    runningStatus_ = 0;
    connected_ = true;
}

void MidiOutOhos::openVirtualPort(const std::string &)
{
    errorString_ = "MidiOutOhos::openVirtualPort: virtual MIDI ports are not supported by the OpenHarmony OHMIDI API!";
    error(RtMidiError::WARNING, errorString_);
}

void MidiOutOhos::closePort()
{
    if (state_) {
        state_->closeDevice();
    }
    sysexInProgress_ = false;
    runningStatus_ = 0;
    connected_ = false;
}

void MidiOutOhos::setClientName(const std::string &clientName)
{
    if (state_) {
        state_->clientName = clientName;
    }
}

void MidiOutOhos::setPortName(const std::string &portName)
{
    if (state_) {
        state_->portName = portName;
    }
}

unsigned int MidiOutOhos::getPortCount()
{
    std::vector<OhosMidiPort> ports;
    std::string errorText;
    if (!state_ || !state_->enumerate(false, ports, errorText)) {
        return 0;
    }
    return static_cast<unsigned int>(ports.size());
}

std::string MidiOutOhos::getPortName(unsigned int portNumber)
{
    std::vector<OhosMidiPort> ports;
    std::string errorText;
    if (state_ && state_->enumerate(false, ports, errorText) && portNumber < ports.size()) {
        return ports[portNumber].name;
    }
    errorString_ = "MidiOutOhos::getPortName: error looking for port name!";
    error(RtMidiError::WARNING, errorString_);
    return "";
}

void MidiOutOhos::sendMessage(const unsigned char *message, size_t size)
{
    if (!connected_ || !state_ || state_->device == nullptr || !state_->portOpen) {
        errorString_ = "MidiOutOhos::sendMessage: no port is open.";
        error(RtMidiError::WARNING, errorString_);
        return;
    }
    if (message == nullptr || size == 0) {
        errorString_ = "MidiOutOhos::sendMessage: no data in message argument!";
        error(RtMidiError::WARNING, errorString_);
        return;
    }
    std::vector<OhosUmpEvent> packets;
    std::string errorText;
    bool nextSysex = sysexInProgress_;
    unsigned char nextRunningStatus = runningStatus_;
    if (!buildUmpPackets(message, size, sysexInProgress_, nextSysex, runningStatus_, nextRunningStatus, packets, errorText)) {
        errorString_ = "MidiOutOhos::sendMessage: " + errorText;
        error(RtMidiError::WARNING, errorString_);
        return;
    }
    if (!state_->sendEvents(packets, errorText)) {
        errorString_ = "MidiOutOhos::sendMessage: " + errorText;
        error(RtMidiError::WARNING, errorString_);
        return;
    }
    sysexInProgress_ = nextSysex;
    runningStatus_ = nextRunningStatus;
}
