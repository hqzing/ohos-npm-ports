#include <node_api.h>

#include <ohaudio/native_audio_common.h>
#include <ohaudio/native_audio_device_base.h>
#include <ohaudio/native_audio_manager.h>
#include <ohaudio/native_audio_routing_manager.h>
#include <ohaudio/native_audiostream_base.h>

#include <dlfcn.h>

#include <cstdint>
#include <cstring>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

namespace
{
    using node_map = std::map<std::string, std::string>;

    struct link_options
    {
        std::vector<node_map> include;
        std::vector<node_map> exclude;
        std::vector<node_map> workaround;
        bool mute{true};
        bool ignore_devices{true};
        bool only_speakers{true};
        bool only_default_speakers{true};
    };

    template <typename T>
    bool load_symbol(void *handle, const char *name, T &target)
    {
        void *symbol = dlsym(handle, name);
        if (!symbol)
        {
            return false;
        }
        static_assert(sizeof(T) == sizeof(symbol));
        std::memcpy(&target, &symbol, sizeof(T));
        return true;
    }

    struct ohaudio_api
    {
        bool attempted{false};
        bool devices_ready{false};
        void *handle{nullptr};

        decltype(&OH_GetAudioManager) get_audio_manager{nullptr};
        decltype(&OH_AudioManager_GetAudioRoutingManager) get_routing_manager{nullptr};
        decltype(&OH_AudioRoutingManager_GetDevices) get_devices{nullptr};
        decltype(&OH_AudioRoutingManager_GetPreferredOutputDevice) get_preferred_output_device{nullptr};
        decltype(&OH_AudioRoutingManager_GetPreferredInputDevice) get_preferred_input_device{nullptr};
        decltype(&OH_AudioRoutingManager_ReleaseDevices) release_devices{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceRole) get_device_role{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceType) get_device_type{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceId) get_device_id{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceName) get_device_name{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceDisplayName) get_device_display_name{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceAddress) get_device_address{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceSampleRates) get_device_sample_rates{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceChannelCounts) get_device_channel_counts{nullptr};
        decltype(&OH_AudioDeviceDescriptor_GetDeviceEncodingTypes) get_device_encoding_types{nullptr};
    };

    ohaudio_api &audio_api_storage()
    {
        static ohaudio_api api;
        return api;
    }

    ohaudio_api &audio_api()
    {
        auto &api = audio_api_storage();
        static std::once_flag once;

        std::call_once(once,
                       []()
                       {
                           auto &state = audio_api_storage();
                           state.attempted = true;
                           state.handle = dlopen("libohaudio.so", RTLD_LAZY | RTLD_LOCAL);
                           if (!state.handle)
                           {
                               return;
                           }

                           const bool required =
                               load_symbol(state.handle, "OH_GetAudioManager", state.get_audio_manager) &&
                               load_symbol(state.handle, "OH_AudioManager_GetAudioRoutingManager",
                                           state.get_routing_manager) &&
                               load_symbol(state.handle, "OH_AudioRoutingManager_GetDevices", state.get_devices) &&
                               load_symbol(state.handle, "OH_AudioRoutingManager_ReleaseDevices",
                                           state.release_devices);
                           if (!required)
                           {
                               dlclose(state.handle);
                               state.handle = nullptr;
                               return;
                           }

                           load_symbol(state.handle, "OH_AudioRoutingManager_GetPreferredOutputDevice",
                                       state.get_preferred_output_device);
                           load_symbol(state.handle, "OH_AudioRoutingManager_GetPreferredInputDevice",
                                       state.get_preferred_input_device);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceRole",
                                       state.get_device_role);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceType",
                                       state.get_device_type);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceId",
                                       state.get_device_id);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceName",
                                       state.get_device_name);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceDisplayName",
                                       state.get_device_display_name);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceAddress",
                                       state.get_device_address);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceSampleRates",
                                       state.get_device_sample_rates);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceChannelCounts",
                                       state.get_device_channel_counts);
                           load_symbol(state.handle, "OH_AudioDeviceDescriptor_GetDeviceEncodingTypes",
                                       state.get_device_encoding_types);
                           state.devices_ready = true;
                       });

        return api;
    }

    template <typename Fn>
    std::string read_string_field(OH_AudioDeviceDescriptor *descriptor, Fn getter)
    {
        if (!getter)
        {
            return {};
        }
        char *raw = nullptr;
        if (getter(descriptor, &raw) != AUDIOCOMMON_RESULT_SUCCESS || !raw || raw[0] == '\0')
        {
            return {};
        }
        return std::string(raw);
    }

    template <typename Fn, typename Enum>
    bool read_enum_field(OH_AudioDeviceDescriptor *descriptor, Fn getter, Enum &value)
    {
        if (!getter)
        {
            return false;
        }
        return getter(descriptor, &value) == AUDIOCOMMON_RESULT_SUCCESS;
    }

    template <typename Value, typename Fn>
    std::vector<Value> read_array_field(OH_AudioDeviceDescriptor *descriptor, Fn getter)
    {
        std::vector<Value> result;
        if (!getter)
        {
            return result;
        }
        Value *raw = nullptr;
        uint32_t size = 0;
        if (getter(descriptor, &raw, &size) != AUDIOCOMMON_RESULT_SUCCESS || !raw || size == 0)
        {
            return result;
        }
        result.assign(raw, raw + size);
        return result;
    }

    std::string role_name(OH_AudioDevice_Role role)
    {
        switch (role)
        {
        case AUDIO_DEVICE_ROLE_INPUT:
            return "input";
        case AUDIO_DEVICE_ROLE_OUTPUT:
            return "output";
        default:
            return "unknown";
        }
    }

    std::string device_type_name(OH_AudioDevice_Type type)
    {
        switch (type)
        {
        case AUDIO_DEVICE_TYPE_EARPIECE:
            return "earpiece";
        case AUDIO_DEVICE_TYPE_SPEAKER:
            return "speaker";
        case AUDIO_DEVICE_TYPE_WIRED_HEADSET:
            return "wired-headset";
        case AUDIO_DEVICE_TYPE_WIRED_HEADPHONES:
            return "wired-headphones";
        case AUDIO_DEVICE_TYPE_BLUETOOTH_SCO:
            return "bluetooth-sco";
        case AUDIO_DEVICE_TYPE_BLUETOOTH_A2DP:
            return "bluetooth-a2dp";
        case AUDIO_DEVICE_TYPE_MIC:
            return "mic";
        case AUDIO_DEVICE_TYPE_USB_HEADSET:
            return "usb-headset";
        case AUDIO_DEVICE_TYPE_DISPLAY_PORT:
            return "display-port";
        case AUDIO_DEVICE_TYPE_REMOTE_CAST:
            return "remote-cast";
        case AUDIO_DEVICE_TYPE_USB_DEVICE:
            return "usb-device";
        case AUDIO_DEVICE_TYPE_ACCESSORY:
            return "accessory";
        case AUDIO_DEVICE_TYPE_HDMI:
            return "hdmi";
        case AUDIO_DEVICE_TYPE_LINE_DIGITAL:
            return "line-digital";
        case AUDIO_DEVICE_TYPE_HEARING_AID:
            return "hearing-aid";
        case AUDIO_DEVICE_TYPE_NEARLINK:
            return "nearlink";
        case AUDIO_DEVICE_TYPE_DEFAULT:
            return "default";
        default:
            return "unknown";
        }
    }

    std::string encoding_name(OH_AudioStream_EncodingType encoding)
    {
        switch (encoding)
        {
        case AUDIOSTREAM_ENCODING_TYPE_RAW:
            return "pcm";
        case AUDIOSTREAM_ENCODING_TYPE_AUDIOVIVID:
            return "audiovivid";
        case AUDIOSTREAM_ENCODING_TYPE_E_AC3:
            return "eac3";
        default:
            return "unknown";
        }
    }

    template <typename T, typename ToString>
    std::string join_values(const std::vector<T> &values, ToString to_string)
    {
        std::string result;
        for (const auto &value : values)
        {
            if (!result.empty())
            {
                result += ",";
            }
            result += to_string(value);
        }
        return result;
    }

    std::vector<node_map> enumerate_devices()
    {
        auto &api = audio_api();
        if (!api.devices_ready)
        {
            return {};
        }

        OH_AudioManager *manager = nullptr;
        OH_AudioRoutingManager *routing = nullptr;
        OH_AudioDeviceDescriptorArray *descriptors = nullptr;

        if (api.get_audio_manager(&manager) != AUDIOCOMMON_RESULT_SUCCESS || !manager)
        {
            return {};
        }
        if (api.get_routing_manager(&routing) != AUDIOCOMMON_RESULT_SUCCESS || !routing)
        {
            return {};
        }
        if (api.get_devices(routing, AUDIO_DEVICE_FLAG_ALL, &descriptors) != AUDIOCOMMON_RESULT_SUCCESS ||
            !descriptors)
        {
            if (descriptors)
            {
                api.release_devices(routing, descriptors);
            }
            return {};
        }

        auto preferred_id = [&](auto getter, auto usage_or_source, bool &known) -> uint32_t
        {
            known = false;
            if (!getter || !api.get_device_id)
            {
                return 0;
            }
            OH_AudioDeviceDescriptorArray *preferred = nullptr;
            if (getter(routing, usage_or_source, &preferred) != AUDIOCOMMON_RESULT_SUCCESS || !preferred)
            {
                if (preferred)
                {
                    api.release_devices(routing, preferred);
                }
                return 0;
            }
            uint32_t id = 0;
            if (preferred->size > 0 && preferred->descriptors && preferred->descriptors[0] &&
                api.get_device_id(preferred->descriptors[0], &id) == AUDIOCOMMON_RESULT_SUCCESS)
            {
                known = true;
            }
            api.release_devices(routing, preferred);
            return id;
        };

        bool has_preferred_output = false;
        bool has_preferred_input = false;
        const uint32_t preferred_output =
            preferred_id(api.get_preferred_output_device, AUDIOSTREAM_USAGE_MUSIC, has_preferred_output);
        const uint32_t preferred_input =
            preferred_id(api.get_preferred_input_device, AUDIOSTREAM_SOURCE_TYPE_MIC, has_preferred_input);

        std::vector<node_map> result;
        result.reserve(descriptors->size);

        for (uint32_t index = 0; index < descriptors->size; ++index)
        {
            auto *descriptor = descriptors->descriptors ? descriptors->descriptors[index] : nullptr;
            if (!descriptor)
            {
                continue;
            }

            uint32_t id = index;
            if (api.get_device_id)
            {
                uint32_t parsed = 0;
                if (api.get_device_id(descriptor, &parsed) == AUDIOCOMMON_RESULT_SUCCESS)
                {
                    id = parsed;
                }
            }

            OH_AudioDevice_Role role = AUDIO_DEVICE_ROLE_OUTPUT;
            read_enum_field(descriptor, api.get_device_role, role);
            OH_AudioDevice_Type type = AUDIO_DEVICE_TYPE_DEFAULT;
            read_enum_field(descriptor, api.get_device_type, type);

            const auto name = read_string_field(descriptor, api.get_device_name);
            const auto display_name = read_string_field(descriptor, api.get_device_display_name);
            const auto address = read_string_field(descriptor, api.get_device_address);
            const auto sample_rates = read_array_field<uint32_t>(descriptor, api.get_device_sample_rates);
            const auto channel_counts = read_array_field<uint32_t>(descriptor, api.get_device_channel_counts);
            const auto encodings =
                read_array_field<OH_AudioStream_EncodingType>(descriptor, api.get_device_encoding_types);

            const auto role_text = role_name(role);
            const auto type_text = device_type_name(type);
            const auto id_text = std::to_string(id);
            const auto node_name = name.empty() ? "ohos-" + role_text + "-" + id_text : name;
            const auto description = display_name.empty() ? node_name : display_name;
            const bool preferred =
                (role == AUDIO_DEVICE_ROLE_OUTPUT && has_preferred_output && preferred_output == id) ||
                (role == AUDIO_DEVICE_ROLE_INPUT && has_preferred_input && preferred_input == id);

            node_map props;
            props["application.name"] = description;
            props["device.api"] = "ohaudio";
            props["device.bus"] = "openharmony";
            props["device.id"] = "ohos:" + id_text;
            props["device.name"] = name;
            props["device.description"] = description;
            props["device.nick"] = description;
            props["device.address"] = address;
            props["device.sample.rates"] = join_values(sample_rates, [](uint32_t value)
                                                       { return std::to_string(value); });
            props["device.sample.channels"] = join_values(channel_counts, [](uint32_t value)
                                                          { return std::to_string(value); });
            props["device.encodings"] = join_values(encodings, [](OH_AudioStream_EncodingType value)
                                                    { return encoding_name(value); });
            props["media.class"] = role == AUDIO_DEVICE_ROLE_INPUT ? "Audio/Source" : "Audio/Sink";
            props["node.id"] = id_text;
            props["node.name"] = node_name;
            props["node.description"] = description;
            props["object.id"] = id_text;
            props["object.serial"] = id_text;
            props["ohos.device.preferred"] = preferred ? "true" : "false";
            props["ohos.device.role"] = role_text;
            props["ohos.device.type"] = type_text;

            result.push_back(std::move(props));
        }

        api.release_devices(routing, descriptors);
        return result;
    }

    class audio_backend
    {
      public:
        static audio_backend &get()
        {
            static audio_backend instance;
            return instance;
        }

        std::vector<node_map> list(const std::vector<std::string> &props)
        {
            std::vector<node_map> result;
            for (auto &device : enumerate_devices())
            {
                bool matches = true;
                for (const auto &key : props)
                {
                    const auto it = device.find(key);
                    if (it == device.end() || it->second.empty())
                    {
                        matches = false;
                        break;
                    }
                }
                if (matches)
                {
                    result.push_back(std::move(device));
                }
            }
            return result;
        }

        void link(link_options options)
        {
            std::lock_guard<std::mutex> lock(mutex_);
            options_ = std::move(options);
        }

        void unlink()
        {
            std::lock_guard<std::mutex> lock(mutex_);
            options_.reset();
        }

        void unmute()
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (options_.has_value())
            {
                options_->mute = false;
            }
        }

        bool has_pipewire() const
        {
            return false;
        }

      private:
        std::mutex mutex_;
        std::optional<link_options> options_;
    };

    bool convert_string(napi_env env, napi_value value, std::string &out)
    {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, value, &type) != napi_ok || type != napi_string)
        {
            return false;
        }
        size_t length = 0;
        if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok)
        {
            return false;
        }
        std::vector<char> buffer(length + 1, '\0');
        size_t written = 0;
        if (napi_get_value_string_utf8(env, value, buffer.data(), buffer.size(), &written) != napi_ok)
        {
            return false;
        }
        out.assign(buffer.data(), written);
        return true;
    }

    bool convert_boolean(napi_env env, napi_value value, bool &out)
    {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, value, &type) != napi_ok || type != napi_boolean)
        {
            return false;
        }
        return napi_get_value_bool(env, value, &out) == napi_ok;
    }

    bool is_object_value(napi_env env, napi_value value)
    {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, value, &type) != napi_ok)
        {
            return false;
        }
        return type == napi_object || type == napi_function;
    }

    bool convert_node(napi_env env, napi_value value, node_map &out)
    {
        if (!is_object_value(env, value))
        {
            return false;
        }

        napi_value names = nullptr;
        constexpr auto key_filter =
            static_cast<napi_key_filter>(napi_key_enumerable | napi_key_skip_symbols);
        if (napi_get_all_property_names(env, value, napi_key_own_only, key_filter,
                                        napi_key_numbers_to_strings, &names) != napi_ok)
        {
            return false;
        }
        uint32_t length = 0;
        if (napi_get_array_length(env, names, &length) != napi_ok)
        {
            return false;
        }
        for (uint32_t index = 0; index < length; ++index)
        {
            napi_value key_value = nullptr;
            if (napi_get_element(env, names, index, &key_value) != napi_ok)
            {
                return false;
            }
            std::string key;
            if (!convert_string(env, key_value, key))
            {
                return false;
            }
            napi_value property = nullptr;
            if (napi_get_named_property(env, value, key.c_str(), &property) != napi_ok)
            {
                return false;
            }
            std::string property_value;
            if (!convert_string(env, property, property_value))
            {
                return false;
            }
            out.emplace(std::move(key), std::move(property_value));
        }
        return true;
    }

    template <typename T>
    bool convert_array(napi_env env, napi_value value, std::vector<T> &out)
    {
        bool is_array = false;
        if (napi_is_array(env, value, &is_array) != napi_ok || !is_array)
        {
            return false;
        }
        uint32_t length = 0;
        if (napi_get_array_length(env, value, &length) != napi_ok)
        {
            return false;
        }
        out.clear();
        out.reserve(length);
        for (uint32_t index = 0; index < length; ++index)
        {
            napi_value item = nullptr;
            if (napi_get_element(env, value, index, &item) != napi_ok)
            {
                return false;
            }
            T converted{};
            bool ok = false;
            if constexpr (std::is_same_v<T, std::string>)
            {
                ok = convert_string(env, item, converted);
            }
            else
            {
                ok = convert_node(env, item, converted);
            }
            if (!ok)
            {
                out.clear();
                return false;
            }
            out.push_back(std::move(converted));
        }
        return true;
    }

    napi_value throw_error(napi_env env, const char *message)
    {
        napi_throw_error(env, nullptr, message);
        return nullptr;
    }

    napi_value false_value(napi_env env)
    {
        napi_value value = nullptr;
        napi_get_boolean(env, false, &value);
        return value;
    }

    napi_value undefined_value(napi_env env)
    {
        napi_value value = nullptr;
        napi_get_undefined(env, &value);
        return value;
    }

    napi_value construct_patchbay(napi_env env, napi_callback_info info)
    {
        napi_value new_target = nullptr;
        if (napi_get_new_target(env, info, &new_target) != napi_ok || !new_target)
        {
            napi_throw_type_error(env, nullptr, "Class constructor PatchBay cannot be invoked without 'new'");
            return nullptr;
        }

        size_t argc = 0;
        napi_value self = nullptr;
        if (napi_get_cb_info(env, info, &argc, nullptr, &self, nullptr) != napi_ok)
        {
            return nullptr;
        }
        audio_backend::get();
        return self;
    }

    napi_value patchbay_list(napi_env env, napi_callback_info info)
    {
        size_t argc = 8;
        napi_value argv[8] = {};
        napi_value self = nullptr;
        if (napi_get_cb_info(env, info, &argc, argv, &self, nullptr) != napi_ok)
        {
            return nullptr;
        }

        std::vector<std::string> props;
        if (argc == 1)
        {
            napi_valuetype type = napi_undefined;
            if (napi_typeof(env, argv[0], &type) == napi_ok && type != napi_undefined)
            {
                if (!convert_array(env, argv[0], props))
                {
                    return throw_error(env, "[venmic] expected list of strings");
                }
            }
        }

        const auto nodes = audio_backend::get().list(props);
        napi_value array = nullptr;
        if (napi_create_array_with_length(env, nodes.size(), &array) != napi_ok)
        {
            return nullptr;
        }
        for (size_t index = 0; index < nodes.size(); ++index)
        {
            napi_value object = nullptr;
            if (napi_create_object(env, &object) != napi_ok)
            {
                return nullptr;
            }
            for (const auto &[key, value] : nodes[index])
            {
                napi_value string = nullptr;
                if (napi_create_string_utf8(env, value.c_str(), value.size(), &string) != napi_ok ||
                    napi_set_named_property(env, object, key.c_str(), string) != napi_ok)
                {
                    return nullptr;
                }
            }
            if (napi_set_element(env, array, static_cast<uint32_t>(index), object) != napi_ok)
            {
                return nullptr;
            }
        }
        return array;
    }

    napi_value patchbay_link(napi_env env, napi_callback_info info)
    {
        size_t argc = 8;
        napi_value argv[8] = {};
        napi_value self = nullptr;
        if (napi_get_cb_info(env, info, &argc, argv, &self, nullptr) != napi_ok)
        {
            return nullptr;
        }

        if (argc != 1 || !is_object_value(env, argv[0]))
        {
            throw_error(env, "[venmic] expected link object");
            return false_value(env);
        }
        napi_value data = argv[0];

        bool has_include = false;
        bool has_exclude = false;
        napi_has_named_property(env, data, "include", &has_include);
        napi_has_named_property(env, data, "exclude", &has_exclude);
        if (!has_include && !has_exclude)
        {
            throw_error(env, "[venmic] expected at least one of keys 'include' or 'exclude'");
            return false_value(env);
        }

        std::vector<node_map> include;
        std::vector<node_map> exclude;
        std::vector<node_map> workaround;
        napi_value property = nullptr;

        bool include_valid = false;
        bool exclude_valid = false;
        if (napi_get_named_property(env, data, "include", &property) == napi_ok)
        {
            include_valid = convert_array(env, property, include);
        }
        if (!include_valid)
        {
            include.clear();
        }
        if (napi_get_named_property(env, data, "exclude", &property) == napi_ok)
        {
            exclude_valid = convert_array(env, property, exclude);
        }
        if (!exclude_valid)
        {
            exclude.clear();
        }
        if (!include_valid && !exclude_valid)
        {
            throw_error(env, "[venmic] expected either 'include' or 'exclude' or both to be present and to be "
                             "arrays of key-value pairs");
            return false_value(env);
        }

        if (napi_get_named_property(env, data, "workaround", &property) == napi_ok &&
            !convert_array(env, property, workaround))
        {
            workaround.clear();
        }

        bool mute = false;
        bool ignore_devices = true;
        bool only_speakers = true;
        bool only_default_speakers = true;
        bool parsed = false;
        if (napi_get_named_property(env, data, "mute", &property) == napi_ok &&
            convert_boolean(env, property, parsed))
        {
            mute = parsed;
        }
        if (napi_get_named_property(env, data, "ignore_devices", &property) == napi_ok &&
            convert_boolean(env, property, parsed))
        {
            ignore_devices = parsed;
        }
        if (napi_get_named_property(env, data, "only_speakers", &property) == napi_ok &&
            convert_boolean(env, property, parsed))
        {
            only_speakers = parsed;
        }
        if (napi_get_named_property(env, data, "only_default_speakers", &property) == napi_ok &&
            convert_boolean(env, property, parsed))
        {
            only_default_speakers = parsed;
        }

        link_options options;
        options.include = std::move(include);
        options.exclude = std::move(exclude);
        options.workaround = std::move(workaround);
        options.mute = mute;
        options.ignore_devices = ignore_devices;
        options.only_speakers = only_speakers;
        options.only_default_speakers = only_default_speakers;
        audio_backend::get().link(std::move(options));

        napi_value result = nullptr;
        napi_get_boolean(env, true, &result);
        return result;
    }

    napi_value patchbay_unlink(napi_env env, napi_callback_info info)
    {
        size_t argc = 0;
        napi_value self = nullptr;
        if (napi_get_cb_info(env, info, &argc, nullptr, &self, nullptr) != napi_ok)
        {
            return nullptr;
        }
        audio_backend::get().unlink();
        return undefined_value(env);
    }

    napi_value patchbay_unmute(napi_env env, napi_callback_info info)
    {
        size_t argc = 0;
        napi_value self = nullptr;
        if (napi_get_cb_info(env, info, &argc, nullptr, &self, nullptr) != napi_ok)
        {
            return nullptr;
        }
        audio_backend::get().unmute();
        return undefined_value(env);
    }

    napi_value patchbay_has_pipewire(napi_env env, napi_callback_info info)
    {
        size_t argc = 0;
        if (napi_get_cb_info(env, info, &argc, nullptr, nullptr, nullptr) != napi_ok)
        {
            return nullptr;
        }
        napi_value result = nullptr;
        napi_get_boolean(env, audio_backend::get().has_pipewire(), &result);
        return result;
    }

    napi_property_descriptor method_property(const char *name, napi_callback callback,
                                             napi_property_attributes attributes)
    {
        napi_property_descriptor descriptor{};
        descriptor.utf8name = name;
        descriptor.method = callback;
        descriptor.attributes = attributes;
        return descriptor;
    }

    napi_value init(napi_env env, napi_value exports)
    {
        constexpr auto method_attributes =
            static_cast<napi_property_attributes>(napi_writable | napi_configurable);
        constexpr auto static_attributes =
            static_cast<napi_property_attributes>(napi_writable | napi_configurable | napi_static);

        napi_property_descriptor properties[] = {
            method_property("link", patchbay_link, method_attributes),
            method_property("list", patchbay_list, method_attributes),
            method_property("unlink", patchbay_unlink, method_attributes),
            method_property("unmute", patchbay_unmute, method_attributes),
            method_property("hasPipeWire", patchbay_has_pipewire, static_attributes),
        };

        napi_value constructor = nullptr;
        if (napi_define_class(env, "PatchBay", NAPI_AUTO_LENGTH, construct_patchbay, nullptr,
                              sizeof(properties) / sizeof(properties[0]), properties,
                              &constructor) != napi_ok)
        {
            return nullptr;
        }
        if (napi_set_named_property(env, exports, "PatchBay", constructor) != napi_ok)
        {
            return nullptr;
        }
        return exports;
    }
} // namespace

NAPI_MODULE(venmic, init)
