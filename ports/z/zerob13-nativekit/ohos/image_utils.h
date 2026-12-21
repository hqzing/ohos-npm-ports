#pragma once

#include <cstddef>
#include <string>

namespace nativekit::platform {

struct ImageDimensions {
  int width = 0;
  int height = 0;
};

struct ImageValidationLimits {
  std::size_t max_data_url_length = 0;
  int max_dimension = 0;
  bool png_only = false;
};

// Validates a base64 PNG/JPEG data URL and returns its declared dimensions.
// Throws std::invalid_argument for malformed or oversized image data.
ImageDimensions validate_image_data_url(
    const std::string& data_url,
    const ImageValidationLimits& limits);

}  // namespace nativekit::platform
