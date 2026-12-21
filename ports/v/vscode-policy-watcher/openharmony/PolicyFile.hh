#ifndef OPENHARMONY_POLICY_FILE_HH
#define OPENHARMONY_POLICY_FILE_HH

#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <variant>

namespace vscode_policy_watcher {

using FilePolicyValue = std::variant<bool, double, std::string>;

namespace detail {

inline void AppendUtf8(std::string &out, uint32_t codepoint)
{
  if (codepoint <= 0x7F)
  {
    out.push_back(static_cast<char>(codepoint));
  }
  else if (codepoint <= 0x7FF)
  {
    out.push_back(static_cast<char>(0xC0 | (codepoint >> 6)));
    out.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
  }
  else if (codepoint <= 0xFFFF)
  {
    out.push_back(static_cast<char>(0xE0 | (codepoint >> 12)));
    out.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
  }
  else
  {
    out.push_back(static_cast<char>(0xF0 | (codepoint >> 18)));
    out.push_back(static_cast<char>(0x80 | ((codepoint >> 12) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
  }
}

class FlatJsonParser
{
public:
  explicit FlatJsonParser(const std::string &text)
      : text_(text)
  {
  }

  bool Parse(std::map<std::string, FilePolicyValue> &out)
  {
    SkipWhitespace();
    if (!Consume('{'))
    {
      return false;
    }
    SkipWhitespace();
    if (Consume('}'))
    {
      SkipWhitespace();
      return pos_ == text_.size();
    }

    while (true)
    {
      SkipWhitespace();
      std::string key;
      if (!ParseString(key))
      {
        return false;
      }
      SkipWhitespace();
      if (!Consume(':'))
      {
        return false;
      }
      SkipWhitespace();

      FilePolicyValue value;
      bool hasValue = false;
      if (!ParseValue(value, hasValue, 0))
      {
        return false;
      }
      if (hasValue)
      {
        out[std::move(key)] = std::move(value);
      }
      else
      {
        out.erase(key);
      }

      SkipWhitespace();
      if (Consume('}'))
      {
        break;
      }
      if (!Consume(','))
      {
        return false;
      }
    }

    SkipWhitespace();
    return pos_ == text_.size();
  }

private:
  bool ParseValue(FilePolicyValue &value, bool &hasValue, int depth)
  {
    if (pos_ >= text_.size())
    {
      return false;
    }
    const char current = text_[pos_];
    if (current == '"')
    {
      std::string stringValue;
      if (!ParseString(stringValue))
      {
        return false;
      }
      value = std::move(stringValue);
      hasValue = true;
      return true;
    }
    if (current == 't')
    {
      if (!ConsumeLiteral("true"))
      {
        return false;
      }
      value = true;
      hasValue = true;
      return true;
    }
    if (current == 'f')
    {
      if (!ConsumeLiteral("false"))
      {
        return false;
      }
      value = false;
      hasValue = true;
      return true;
    }
    if (current == 'n')
    {
      if (!ConsumeLiteral("null"))
      {
        return false;
      }
      hasValue = false;
      return true;
    }
    if (current == '-' || (current >= '0' && current <= '9'))
    {
      double numberValue = 0;
      if (!ParseNumber(numberValue))
      {
        return false;
      }
      value = numberValue;
      hasValue = true;
      return true;
    }
    if (current == '[')
    {
      hasValue = false;
      return SkipArray(depth + 1);
    }
    if (current == '{')
    {
      hasValue = false;
      return SkipObject(depth + 1);
    }
    return false;
  }

  bool SkipArray(int depth)
  {
    if (depth > 128 || !Consume('['))
    {
      return false;
    }
    SkipWhitespace();
    if (Consume(']'))
    {
      return true;
    }
    while (true)
    {
      SkipWhitespace();
      FilePolicyValue ignored;
      bool hasValue = false;
      if (!ParseValue(ignored, hasValue, depth))
      {
        return false;
      }
      SkipWhitespace();
      if (Consume(']'))
      {
        return true;
      }
      if (!Consume(','))
      {
        return false;
      }
    }
  }

  bool SkipObject(int depth)
  {
    if (depth > 128 || !Consume('{'))
    {
      return false;
    }
    SkipWhitespace();
    if (Consume('}'))
    {
      return true;
    }
    while (true)
    {
      SkipWhitespace();
      std::string key;
      if (!ParseString(key))
      {
        return false;
      }
      SkipWhitespace();
      if (!Consume(':'))
      {
        return false;
      }
      SkipWhitespace();
      FilePolicyValue ignored;
      bool hasValue = false;
      if (!ParseValue(ignored, hasValue, depth))
      {
        return false;
      }
      SkipWhitespace();
      if (Consume('}'))
      {
        return true;
      }
      if (!Consume(','))
      {
        return false;
      }
    }
  }

  bool ParseString(std::string &out)
  {
    if (!Consume('"'))
    {
      return false;
    }
    out.clear();
    while (pos_ < text_.size())
    {
      const unsigned char current = static_cast<unsigned char>(text_[pos_++]);
      if (current == '"')
      {
        return true;
      }
      if (current < 0x20)
      {
        return false;
      }
      if (current != '\\')
      {
        out.push_back(static_cast<char>(current));
        continue;
      }
      if (pos_ >= text_.size())
      {
        return false;
      }
      const char escaped = text_[pos_++];
      switch (escaped)
      {
      case '"':
        out.push_back('"');
        break;
      case '\\':
        out.push_back('\\');
        break;
      case '/':
        out.push_back('/');
        break;
      case 'b':
        out.push_back('\b');
        break;
      case 'f':
        out.push_back('\f');
        break;
      case 'n':
        out.push_back('\n');
        break;
      case 'r':
        out.push_back('\r');
        break;
      case 't':
        out.push_back('\t');
        break;
      case 'u':
      {
        uint32_t codepoint = 0;
        if (!ParseHex4(codepoint))
        {
          return false;
        }
        if (codepoint >= 0xD800 && codepoint <= 0xDBFF)
        {
          if (pos_ + 1 >= text_.size() || text_[pos_] != '\\' || text_[pos_ + 1] != 'u')
          {
            return false;
          }
          pos_ += 2;
          uint32_t low = 0;
          if (!ParseHex4(low) || low < 0xDC00 || low > 0xDFFF)
          {
            return false;
          }
          codepoint = 0x10000 + ((codepoint - 0xD800) << 10) + (low - 0xDC00);
        }
        else if (codepoint >= 0xDC00 && codepoint <= 0xDFFF)
        {
          return false;
        }
        AppendUtf8(out, codepoint);
        break;
      }
      default:
        return false;
      }
    }
    return false;
  }

  bool ParseNumber(double &out)
  {
    const size_t start = pos_;
    if (pos_ < text_.size() && text_[pos_] == '-')
    {
      ++pos_;
    }
    if (pos_ >= text_.size())
    {
      return false;
    }
    if (text_[pos_] == '0')
    {
      ++pos_;
    }
    else if (text_[pos_] >= '1' && text_[pos_] <= '9')
    {
      while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9')
      {
        ++pos_;
      }
    }
    else
    {
      return false;
    }
    if (pos_ < text_.size() && text_[pos_] == '.')
    {
      ++pos_;
      if (pos_ >= text_.size() || text_[pos_] < '0' || text_[pos_] > '9')
      {
        return false;
      }
      while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9')
      {
        ++pos_;
      }
    }
    if (pos_ < text_.size() && (text_[pos_] == 'e' || text_[pos_] == 'E'))
    {
      ++pos_;
      if (pos_ < text_.size() && (text_[pos_] == '+' || text_[pos_] == '-'))
      {
        ++pos_;
      }
      if (pos_ >= text_.size() || text_[pos_] < '0' || text_[pos_] > '9')
      {
        return false;
      }
      while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9')
      {
        ++pos_;
      }
    }

    const std::string token = text_.substr(start, pos_ - start);
    char *end = nullptr;
    errno = 0;
    const double parsed = std::strtod(token.c_str(), &end);
    if (errno == ERANGE || end != token.c_str() + token.size() || !std::isfinite(parsed))
    {
      return false;
    }
    out = parsed;
    return true;
  }

  bool ParseHex4(uint32_t &out)
  {
    if (pos_ + 4 > text_.size())
    {
      return false;
    }
    uint32_t value = 0;
    for (int index = 0; index < 4; ++index)
    {
      const char current = text_[pos_++];
      value <<= 4;
      if (current >= '0' && current <= '9')
      {
        value |= static_cast<uint32_t>(current - '0');
      }
      else if (current >= 'a' && current <= 'f')
      {
        value |= static_cast<uint32_t>(current - 'a' + 10);
      }
      else if (current >= 'A' && current <= 'F')
      {
        value |= static_cast<uint32_t>(current - 'A' + 10);
      }
      else
      {
        return false;
      }
    }
    out = value;
    return true;
  }

  bool ConsumeLiteral(std::string_view literal)
  {
    if (text_.compare(pos_, literal.size(), literal) != 0)
    {
      return false;
    }
    pos_ += literal.size();
    return true;
  }

  bool Consume(char expected)
  {
    if (pos_ >= text_.size() || text_[pos_] != expected)
    {
      return false;
    }
    ++pos_;
    return true;
  }

  void SkipWhitespace()
  {
    while (pos_ < text_.size())
    {
      const char current = text_[pos_];
      if (current != ' ' && current != '\t' && current != '\n' && current != '\r')
      {
        return;
      }
      ++pos_;
    }
  }

  const std::string &text_;
  size_t pos_ = 0;
};

inline bool ParseFlatJson(const std::string &text, std::map<std::string, FilePolicyValue> &out)
{
  FlatJsonParser parser(text);
  return parser.Parse(out);
}

} // namespace detail

class PolicyFileStore
{
public:
  explicit PolicyFileStore(std::string overridePath)
      : overridePath_(std::move(overridePath))
  {
  }

  void Reload()
  {
    std::string path = ResolvePath();
    if (path.empty())
    {
      Reset();
      currentPath_.clear();
      return;
    }

    std::ifstream input(path, std::ios::binary);
    if (!input)
    {
      Reset();
      currentPath_ = std::move(path);
      return;
    }

    std::string content((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
    if (loaded_ && path == currentPath_ && content == rawContent_)
    {
      return;
    }

    std::map<std::string, FilePolicyValue> parsed;
    if (!detail::ParseFlatJson(content, parsed))
    {
      parsed.clear();
    }
    rawContent_ = std::move(content);
    values_ = std::move(parsed);
    currentPath_ = std::move(path);
    loaded_ = true;
  }

  std::optional<FilePolicyValue> Find(const std::string &name) const
  {
    const auto iterator = values_.find(name);
    if (iterator == values_.end())
    {
      return std::nullopt;
    }
    return iterator->second;
  }

private:
  static bool CanRead(const char *path)
  {
    std::ifstream input(path, std::ios::binary);
    return input.good();
  }

  std::string ResolvePath() const
  {
    if (!overridePath_.empty())
    {
      return overridePath_;
    }
    static const char *const candidates[] = {
        "/sys_pod/etc/vscode/policy.json",
        "/system/etc/vscode/policy.json",
        "/etc/vscode/policy.json",
    };
    for (const char *candidate : candidates)
    {
      if (CanRead(candidate))
      {
        return candidate;
      }
    }
    return {};
  }

  void Reset()
  {
    rawContent_.clear();
    values_.clear();
    loaded_ = true;
  }

  std::string overridePath_;
  std::string currentPath_;
  std::string rawContent_;
  std::map<std::string, FilePolicyValue> values_;
  bool loaded_ = false;
};

} // namespace vscode_policy_watcher

#endif
