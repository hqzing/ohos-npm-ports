#include <node_api.h>

#include <cstddef>
#include <string>

namespace {

constexpr const char* kUnavailableMessage =
    "Apple Speech transcription is unavailable on OpenHarmony: the Apple Speech framework is not available.";

bool IsTranscriber(const std::string& transcriber) {
  return transcriber == "automatic" || transcriber == "dictation" ||
         transcriber == "speech";
}

bool ReadString(napi_env env, napi_value value, std::string& output) {
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_string) {
    return false;
  }

  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) {
    return false;
  }

  output.resize(length + 1);
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, value, output.data(), output.size(),
                                 &copied) != napi_ok) {
    return false;
  }
  output.resize(copied);
  return true;
}

bool ReadOptionalString(napi_env env, napi_value value, bool& present) {
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, value, &type) != napi_ok) {
    return false;
  }
  if (type == napi_undefined || type == napi_null) {
    present = false;
    return true;
  }
  if (type != napi_string) {
    return false;
  }
  std::string ignored;
  present = true;
  return ReadString(env, value, ignored);
}

bool IsTypedArray(napi_env env, napi_value value,
                  napi_typedarray_type expected_type) {
  bool is_typed_array = false;
  if (napi_is_typedarray(env, value, &is_typed_array) != napi_ok ||
      !is_typed_array) {
    return false;
  }

  napi_typedarray_type array_type = napi_uint8_array;
  size_t length = 0;
  void* data = nullptr;
  napi_value array_buffer = nullptr;
  size_t byte_offset = 0;
  if (napi_get_typedarray_info(env, value, &array_type, &length, &data,
                               &array_buffer, &byte_offset) != napi_ok) {
    return false;
  }
  return array_type == expected_type;
}

bool IsFunction(napi_env env, napi_value value) {
  napi_valuetype type = napi_undefined;
  return napi_typeof(env, value, &type) == napi_ok && type == napi_function;
}

napi_value ThrowTypeError(napi_env env, const char* message) {
  napi_throw_type_error(env, nullptr, message);
  return nullptr;
}

napi_value CreatePromise(napi_env env, napi_deferred* deferred) {
  napi_value promise = nullptr;
  if (napi_create_promise(env, deferred, &promise) != napi_ok) {
    return nullptr;
  }
  return promise;
}

napi_value ResolveUndefined(napi_env env) {
  napi_deferred deferred = nullptr;
  napi_value promise = CreatePromise(env, &deferred);
  if (promise == nullptr) {
    return nullptr;
  }
  napi_value undefined = nullptr;
  napi_get_undefined(env, &undefined);
  if (napi_resolve_deferred(env, deferred, undefined) != napi_ok) {
    return nullptr;
  }
  return promise;
}

napi_value ResolveString(napi_env env, const char* value) {
  napi_deferred deferred = nullptr;
  napi_value promise = CreatePromise(env, &deferred);
  if (promise == nullptr) {
    return nullptr;
  }
  napi_value result = nullptr;
  if (napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &result) !=
      napi_ok) {
    return nullptr;
  }
  if (napi_resolve_deferred(env, deferred, result) != napi_ok) {
    return nullptr;
  }
  return promise;
}

napi_value RejectError(napi_env env, const char* message) {
  napi_deferred deferred = nullptr;
  napi_value promise = CreatePromise(env, &deferred);
  if (promise == nullptr) {
    return nullptr;
  }
  napi_value text = nullptr;
  if (napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &text) !=
      napi_ok) {
    return nullptr;
  }
  napi_value error = nullptr;
  if (napi_create_error(env, nullptr, text, &error) != napi_ok) {
    return nullptr;
  }
  if (napi_reject_deferred(env, deferred, error) != napi_ok) {
    return nullptr;
  }
  return promise;
}

napi_value RejectInvalidTranscriber(napi_env env) {
  return RejectError(
      env, "The transcriber must be automatic, dictation, or speech.");
}

napi_value UnavailablePromise(napi_env env) {
  return RejectError(env, kUnavailableMessage);
}

napi_value IsAvailable(napi_env env, napi_callback_info info) {
  size_t argument_count = 1;
  napi_value arguments[1] = {nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string transcriber;
  if (argument_count != 1 ||
      !ReadString(env, arguments[0], transcriber)) {
    return ThrowTypeError(env, "isAvailable expects a transcriber.");
  }
  if (!IsTranscriber(transcriber)) {
    return RejectInvalidTranscriber(env);
  }
  return ResolveString(env, "false");
}

napi_value GetLocales(napi_env env, napi_callback_info info) {
  size_t argument_count = 1;
  napi_value arguments[1] = {nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string transcriber;
  if (argument_count != 1 ||
      !ReadString(env, arguments[0], transcriber)) {
    return ThrowTypeError(env, "getLocales expects a transcriber.");
  }
  if (!IsTranscriber(transcriber)) {
    return RejectInvalidTranscriber(env);
  }
  return UnavailablePromise(env);
}

napi_value Load(napi_env env, napi_callback_info info) {
  size_t argument_count = 4;
  napi_value arguments[4] = {nullptr, nullptr, nullptr, nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string operation_id;
  std::string locale;
  std::string transcriber;
  if (argument_count != 4 ||
      !ReadString(env, arguments[0], operation_id) ||
      !ReadString(env, arguments[1], locale) ||
      !ReadString(env, arguments[2], transcriber) ||
      !IsFunction(env, arguments[3])) {
    return ThrowTypeError(
        env,
        "load expects an operation identifier, locale, transcriber, and "
        "progress callback.");
  }
  if (!IsTranscriber(transcriber)) {
    return RejectInvalidTranscriber(env);
  }
  return UnavailablePromise(env);
}

napi_value CancelLoad(napi_env env, napi_callback_info info) {
  size_t argument_count = 1;
  napi_value arguments[1] = {nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string operation_id;
  if (argument_count != 1 ||
      !ReadString(env, arguments[0], operation_id)) {
    return ThrowTypeError(env, "cancelLoad expects an operation identifier.");
  }
  return ResolveUndefined(env);
}

napi_value Generate(napi_env env, napi_callback_info info) {
  size_t argument_count = 6;
  napi_value arguments[6] = {nullptr, nullptr, nullptr,
                             nullptr, nullptr, nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string operation_id;
  std::string locale;
  std::string configuration;
  bool has_file_name = false;
  bool has_media_type = false;
  if (argument_count != 6 ||
      !ReadString(env, arguments[0], operation_id) ||
      !IsTypedArray(env, arguments[1], napi_uint8_array) ||
      !ReadString(env, arguments[2], locale) ||
      !ReadString(env, arguments[3], configuration) ||
      !ReadOptionalString(env, arguments[4], has_file_name) ||
      !ReadOptionalString(env, arguments[5], has_media_type)) {
    return ThrowTypeError(
        env,
        "generate expects an operation identifier, Uint8Array audio, locale, "
        "configuration, file name, and media type.");
  }
  return UnavailablePromise(env);
}

napi_value CancelOperation(napi_env env, napi_callback_info info) {
  size_t argument_count = 1;
  napi_value arguments[1] = {nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string operation_id;
  if (argument_count != 1 ||
      !ReadString(env, arguments[0], operation_id)) {
    return ThrowTypeError(env,
                          "cancelOperation expects an operation identifier.");
  }
  return ResolveUndefined(env);
}

napi_value StartStream(napi_env env, napi_callback_info info) {
  size_t argument_count = 5;
  napi_value arguments[5] = {nullptr, nullptr, nullptr, nullptr, nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string session_id;
  std::string locale;
  std::string configuration;
  double sample_rate = 0;
  if (argument_count != 5 ||
      !ReadString(env, arguments[0], session_id) ||
      !ReadString(env, arguments[1], locale) ||
      napi_get_value_double(env, arguments[2], &sample_rate) != napi_ok ||
      !ReadString(env, arguments[3], configuration) ||
      !IsFunction(env, arguments[4])) {
    return ThrowTypeError(
        env,
        "startStream expects a session identifier, locale, sample rate, "
        "configuration, and partial callback.");
  }
  return UnavailablePromise(env);
}

napi_value WriteStream(napi_env env, napi_callback_info info) {
  size_t argument_count = 2;
  napi_value arguments[2] = {nullptr, nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string session_id;
  if (argument_count != 2 ||
      !ReadString(env, arguments[0], session_id) ||
      !IsTypedArray(env, arguments[1], napi_float32_array)) {
    return ThrowTypeError(
        env,
        "writeStream expects a session identifier and Float32Array samples.");
  }
  return UnavailablePromise(env);
}

napi_value FinishStream(napi_env env, napi_callback_info info) {
  size_t argument_count = 1;
  napi_value arguments[1] = {nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string session_id;
  if (argument_count != 1 ||
      !ReadString(env, arguments[0], session_id)) {
    return ThrowTypeError(env, "finishStream expects a session identifier.");
  }
  return UnavailablePromise(env);
}

napi_value CancelStream(napi_env env, napi_callback_info info) {
  size_t argument_count = 1;
  napi_value arguments[1] = {nullptr};
  napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr);

  std::string session_id;
  if (argument_count != 1 ||
      !ReadString(env, arguments[0], session_id)) {
    return ThrowTypeError(env, "cancelStream expects a session identifier.");
  }
  return ResolveUndefined(env);
}

napi_value Initialize(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"cancelLoad", nullptr, CancelLoad, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"cancelOperation", nullptr, CancelOperation, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"cancelStream", nullptr, CancelStream, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"finishStream", nullptr, FinishStream, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"generate", nullptr, Generate, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"getLocales", nullptr, GetLocales, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"isAvailable", nullptr, IsAvailable, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"load", nullptr, Load, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"startStream", nullptr, StartStream, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"writeStream", nullptr, WriteStream, nullptr, nullptr, nullptr,
       napi_default, nullptr},
  };
  napi_define_properties(env, exports,
                         sizeof(properties) / sizeof(properties[0]),
                         properties);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Initialize)
