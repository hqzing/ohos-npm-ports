#include "common/openharmony/image_utils.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>

namespace nativekit::platform {
namespace {

constexpr std::uint64_t kMaximumDecodedBytes = 64 * 1024 * 1024;

std::string lower_ascii(std::string value) {
  std::transform(
      value.begin(),
      value.end(),
      value.begin(),
      [](unsigned char character) {
        return static_cast<char>(std::tolower(character));
      });
  return value;
}

int base64_value(char character) {
  if (character >= 'A' && character <= 'Z') return character - 'A';
  if (character >= 'a' && character <= 'z') return character - 'a' + 26;
  if (character >= '0' && character <= '9') return character - '0' + 52;
  if (character == '+') return 62;
  if (character == '/') return 63;
  return -1;
}

bool decode_base64(
    const std::string& encoded,
    std::vector<std::uint8_t>& output) {
  if (encoded.empty() || encoded.size() % 4 != 0) return false;
  const std::size_t padding = encoded[encoded.size() - 1] == '='
      ? (encoded[encoded.size() - 2] == '=' ? 2 : 1)
      : 0;
  if (encoded.find('=') != std::string::npos &&
      encoded.find('=') != encoded.size() - padding) {
    return false;
  }
  output.clear();
  output.reserve(encoded.size() / 4 * 3 - padding);
  for (std::size_t index = 0; index < encoded.size(); index += 4) {
    const int first = base64_value(encoded[index]);
    const int second = base64_value(encoded[index + 1]);
    const bool third_padding = encoded[index + 2] == '=';
    const bool fourth_padding = encoded[index + 3] == '=';
    if (first < 0 || second < 0 || (third_padding && !fourth_padding)) {
      return false;
    }
    const int third = third_padding ? 0 : base64_value(encoded[index + 2]);
    const int fourth = fourth_padding ? 0 : base64_value(encoded[index + 3]);
    if ((!third_padding && third < 0) || (!fourth_padding && fourth < 0)) {
      return false;
    }
    if ((third_padding || fourth_padding) &&
        index + 4 != encoded.size()) {
      return false;
    }
    output.push_back(static_cast<std::uint8_t>(
        (first << 2) | (second >> 4)));
    if (!third_padding) {
      output.push_back(static_cast<std::uint8_t>(
          ((second & 0x0F) << 4) | (third >> 2)));
    }
    if (!fourth_padding) {
      output.push_back(static_cast<std::uint8_t>(
          ((third & 0x03) << 6) | fourth));
    }
  }
  return true;
}

std::uint32_t read_be32(
    const std::vector<std::uint8_t>& bytes,
    std::size_t offset) {
  return (static_cast<std::uint32_t>(bytes[offset]) << 24) |
      (static_cast<std::uint32_t>(bytes[offset + 1]) << 16) |
      (static_cast<std::uint32_t>(bytes[offset + 2]) << 8) |
      static_cast<std::uint32_t>(bytes[offset + 3]);
}

std::uint16_t read_be16(
    const std::vector<std::uint8_t>& bytes,
    std::size_t offset) {
  return static_cast<std::uint16_t>(
      (static_cast<std::uint16_t>(bytes[offset]) << 8) |
      static_cast<std::uint16_t>(bytes[offset + 1]));
}

std::uint32_t crc32(const std::uint8_t* data, std::size_t length) {
  static const std::array<std::uint32_t, 256> table = [] {
    std::array<std::uint32_t, 256> values{};
    for (std::uint32_t index = 0; index < 256; ++index) {
      std::uint32_t value = index;
      for (int bit = 0; bit < 8; ++bit) {
        value = (value & 1U) != 0
            ? 0xEDB88320U ^ (value >> 1U)
            : value >> 1U;
      }
      values[index] = value;
    }
    return values;
  }();
  std::uint32_t value = 0xFFFFFFFFU;
  for (std::size_t index = 0; index < length; ++index) {
    value = table[(value ^ data[index]) & 0xFFU] ^ (value >> 8U);
  }
  return value ^ 0xFFFFFFFFU;
}

void validate_dimensions(
    std::uint32_t width,
    std::uint32_t height,
    int maximum_dimension) {
  const std::uint64_t pixels =
      static_cast<std::uint64_t>(width) * static_cast<std::uint64_t>(height);
  if (width == 0 || height == 0 ||
      width > static_cast<std::uint32_t>(maximum_dimension) ||
      height > static_cast<std::uint32_t>(maximum_dimension) ||
      pixels > kMaximumDecodedBytes / 4) {
    throw std::invalid_argument(
        "image dimensions exceed the supported limits");
  }
}

ImageDimensions validate_png(
    const std::vector<std::uint8_t>& bytes,
    int maximum_dimension) {
  static constexpr std::array<std::uint8_t, 8> signature = {
      0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
  if (bytes.size() < 8 ||
      !std::equal(signature.begin(), signature.end(), bytes.begin())) {
    throw std::invalid_argument("imageData does not contain valid PNG data");
  }
  bool saw_header = false;
  bool saw_data = false;
  bool saw_end = false;
  ImageDimensions dimensions;
  std::size_t offset = 8;
  while (offset + 12 <= bytes.size()) {
    const std::uint32_t length = read_be32(bytes, offset);
    if (length > bytes.size() - offset - 12) {
      throw std::invalid_argument("PNG image data is truncated");
    }
    const std::uint8_t* type = bytes.data() + offset + 4;
    const std::uint32_t expected_crc = read_be32(bytes, offset + 8 + length);
    if (crc32(type, static_cast<std::size_t>(length) + 4) != expected_crc) {
      throw std::invalid_argument("PNG image data is corrupt");
    }
    if (offset == 8) {
      if (length != 13 || std::memcmp(type, "IHDR", 4) != 0) {
        throw std::invalid_argument("PNG image data is missing IHDR");
      }
      const std::uint32_t width = read_be32(bytes, offset + 8);
      const std::uint32_t height = read_be32(bytes, offset + 12);
      validate_dimensions(width, height, maximum_dimension);
      dimensions.width = static_cast<int>(width);
      dimensions.height = static_cast<int>(height);
      saw_header = true;
    } else if (std::memcmp(type, "IDAT", 4) == 0) {
      saw_data = true;
    } else if (std::memcmp(type, "IEND", 4) == 0) {
      if (length != 0) {
        throw std::invalid_argument("PNG image data has an invalid IEND");
      }
      saw_end = true;
      offset += 12 + length;
      break;
    }
    offset += 12 + length;
  }
  if (!saw_header || !saw_data || !saw_end) {
    throw std::invalid_argument("PNG image data is incomplete");
  }
  return dimensions;
}

bool is_jpeg_sof_marker(std::uint8_t marker) {
  if (marker < 0xC0 || marker > 0xCF) return false;
  return marker != 0xC4 && marker != 0xC8 && marker != 0xCC;
}

ImageDimensions validate_jpeg(
    const std::vector<std::uint8_t>& bytes,
    int maximum_dimension) {
  if (bytes.size() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8) {
    throw std::invalid_argument("imageData does not contain valid JPEG data");
  }
  bool saw_frame = false;
  bool saw_end = false;
  ImageDimensions dimensions;
  std::size_t offset = 2;
  while (offset < bytes.size()) {
    if (bytes[offset] != 0xFF) {
      throw std::invalid_argument("JPEG marker stream is invalid");
    }
    while (offset < bytes.size() && bytes[offset] == 0xFF) ++offset;
    if (offset >= bytes.size()) break;
    const std::uint8_t marker = bytes[offset++];
    if (marker == 0xD9) {
      saw_end = true;
      break;
    }
    if (marker == 0xD8 || marker == 0x01 ||
        (marker >= 0xD0 && marker <= 0xD7)) {
      continue;
    }
    if (marker == 0xDA) {
      if (offset + 2 > bytes.size()) {
        throw std::invalid_argument("JPEG image data is truncated");
      }
      const std::uint16_t length = read_be16(bytes, offset);
      if (length < 2 || length > bytes.size() - offset) {
        throw std::invalid_argument("JPEG image data is truncated");
      }
      for (offset += length; offset + 1 < bytes.size(); ++offset) {
        if (bytes[offset] == 0xFF && bytes[offset + 1] == 0xD9) {
          saw_end = true;
          break;
        }
      }
      break;
    }
    if (offset + 2 > bytes.size()) {
      throw std::invalid_argument("JPEG image data is truncated");
    }
    const std::uint16_t length = read_be16(bytes, offset);
    if (length < 2 || length > bytes.size() - offset) {
      throw std::invalid_argument("JPEG image data is truncated");
    }
    if (is_jpeg_sof_marker(marker)) {
      if (length < 7) {
        throw std::invalid_argument("JPEG frame header is invalid");
      }
      const std::uint32_t height = read_be16(bytes, offset + 3);
      const std::uint32_t width = read_be16(bytes, offset + 5);
      validate_dimensions(width, height, maximum_dimension);
      dimensions.width = static_cast<int>(width);
      dimensions.height = static_cast<int>(height);
      saw_frame = true;
    }
    offset += length;
  }
  if (!saw_frame || !saw_end) {
    throw std::invalid_argument("JPEG image data is incomplete");
  }
  return dimensions;
}

}  // namespace

ImageDimensions validate_image_data_url(
    const std::string& data_url,
    const ImageValidationLimits& limits) {
  if (data_url.size() > limits.max_data_url_length) {
    throw std::invalid_argument(
        "imageData exceeds the supported size limit");
  }
  const std::size_t comma = data_url.find(',');
  if (comma == std::string::npos) {
    throw std::invalid_argument("imageData must be a base64 data URL");
  }
  const std::string header = lower_ascii(data_url.substr(0, comma));
  const bool png = header == "data:image/png;base64";
  const bool jpeg = header == "data:image/jpeg;base64" ||
      header == "data:image/jpg;base64";
  if (!png && (limits.png_only || !jpeg)) {
    throw std::invalid_argument(
        limits.png_only
            ? "imageData must be a PNG data URL"
            : "imageData must be a PNG or JPEG data URL");
  }
  std::vector<std::uint8_t> bytes;
  if (!decode_base64(data_url.substr(comma + 1), bytes)) {
    throw std::invalid_argument("imageData contains invalid base64 data");
  }
  if (bytes.size() > kMaximumDecodedBytes) {
    throw std::invalid_argument(
        "imageData exceeds the supported decoded size limit");
  }
  if (png) return validate_png(bytes, limits.max_dimension);
  return validate_jpeg(bytes, limits.max_dimension);
}

}  // namespace nativekit::platform
