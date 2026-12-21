#ifndef NODE_MIDI_OHOS_MIDI_H
#define NODE_MIDI_OHOS_MIDI_H

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include <ohmidi/native_midi_base.h>

#include "RtMidi.h"

struct OhosMidiState;

class MidiInOhos : public MidiInApi
{
public:
    MidiInOhos(const std::string &clientName, unsigned int queueSizeLimit);
    ~MidiInOhos() override;

    RtMidi::Api getCurrentApi() override { return RtMidi::OHOS_MIDI; }
    void openPort(unsigned int portNumber, const std::string &portName) override;
    void openVirtualPort(const std::string &portName) override;
    void closePort() override;
    void setClientName(const std::string &clientName) override;
    void setPortName(const std::string &portName) override;
    unsigned int getPortCount() override;
    std::string getPortName(unsigned int portNumber) override;

protected:
    void initialize(const std::string &clientName) override;

private:
    static void onReceived(void *userData, const OH_MIDIEvent *events, size_t eventCount);
    void handleEvents(const OH_MIDIEvent *events, size_t eventCount);
    void deliverMessage(const std::vector<unsigned char> &bytes, uint64_t timestampNs);
    double deltaTime(uint64_t timestampNs);

    std::unique_ptr<OhosMidiState> state_;
    std::vector<unsigned char> sysexBuffer_;
    uint64_t lastTimestampNs_ = 0;
    unsigned char sysexGroup_ = 0;
    bool sysexActive_ = false;
    bool active_ = false;
};

class MidiOutOhos : public MidiOutApi
{
public:
    explicit MidiOutOhos(const std::string &clientName);
    ~MidiOutOhos() override;

    RtMidi::Api getCurrentApi() override { return RtMidi::OHOS_MIDI; }
    void openPort(unsigned int portNumber, const std::string &portName) override;
    void openVirtualPort(const std::string &portName) override;
    void closePort() override;
    void setClientName(const std::string &clientName) override;
    void setPortName(const std::string &portName) override;
    unsigned int getPortCount() override;
    std::string getPortName(unsigned int portNumber) override;
    void sendMessage(const unsigned char *message, size_t size) override;

protected:
    void initialize(const std::string &clientName) override;

private:
    std::unique_ptr<OhosMidiState> state_;
    bool sysexInProgress_ = false;
    unsigned char runningStatus_ = 0;
};

#endif
