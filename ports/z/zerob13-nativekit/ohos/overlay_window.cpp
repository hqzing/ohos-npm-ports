#include "overlay/overlay_manager.h"

#include <cstddef>
#include <memory>
#include <stdexcept>

#include "common/openharmony/image_utils.h"

namespace nativekit::platform {
namespace {

constexpr std::size_t kMaximumImageDataLength = 32 * 1024 * 1024;
constexpr std::size_t kMaximumControlImageDataLength = 512 * 1024;
constexpr int kMaximumImageDimension = 8192;
constexpr int kMaximumControlImageDimension = 256;

class OpenHarmonyOverlayPlatform final : public OverlayPlatform {
 public:
  explicit OpenHarmonyOverlayPlatform(OverlayPlatformEvents events) {
    (void)events;
  }

  void update(const OverlaySnapshot& snapshot) override {
    // OpenHarmony does not expose a top-level floating-window API to a plain
    // Node-API addon; ArkUI owns panel creation. Validate every frame and
    // toolbar asset here so the shared overlay manager keeps transactional
    // state semantics and rejects malformed images before publishing them.
    for (const auto& control : snapshot.options.controls) {
      if (!control.image_data.has_value()) continue;
      validate_image_data_url(
          *control.image_data,
          ImageValidationLimits{
              kMaximumControlImageDataLength,
              kMaximumControlImageDimension,
              true,
          });
    }
    for (const auto& presentation : snapshot.presentations) {
      validate_image_data_url(
          presentation.image_data,
          ImageValidationLimits{
              kMaximumImageDataLength,
              kMaximumImageDimension,
              false,
          });
    }
    snapshot_ = snapshot;
  }

  void stop() override {
    snapshot_ = OverlaySnapshot{};
  }

 private:
  OverlaySnapshot snapshot_;
};

}  // namespace

std::unique_ptr<OverlayPlatform> create_overlay_platform(
    OverlayPlatformEvents events) {
  return std::make_unique<OpenHarmonyOverlayPlatform>(std::move(events));
}

}  // namespace nativekit::platform
