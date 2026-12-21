#include "apps/icon.h"

namespace nativekit::platform {

std::optional<std::string> app_icon(
    const std::string& app_path,
    int pixels) {
  // OpenHarmony resolves application icons through ArkUI resources rather than
  // filesystem executable paths, and the NDK exposes no equivalent lookup for
  // an arbitrary application path. Keep the API contract by reporting that no
  // icon is available instead of inventing image data.
  (void)app_path;
  (void)pixels;
  return std::nullopt;
}

}  // namespace nativekit::platform
