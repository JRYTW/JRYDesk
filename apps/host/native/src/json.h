#pragma once
// JSON for small control messages. Strict (RFC 8259), with a limit on nesting; the caller limits the size.
#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

class Json {
 public:
  using Array = std::vector<Json>;
  using Object = std::map<std::string, Json, std::less<>>;

  Json() = default;
  Json(bool b) : v_(b) {}
  Json(double n) : v_(n) {}
  Json(int n) : v_(static_cast<double>(n)) {}
  Json(uint32_t n) : v_(static_cast<double>(n)) {}
  Json(std::string s) : v_(std::move(s)) {}
  Json(const char* s) : v_(std::string(s)) {}
  Json(Array a) : v_(std::move(a)) {}
  Json(Object o) : v_(std::move(o)) {}

  /** Nothing when the text is not exactly one valid value. */
  static std::optional<Json> parse(std::string_view text);
  std::string dump() const;

  /** Member of an object; null for anything else. */
  const Json* get(std::string_view key) const;
  const std::string* string() const { return std::get_if<std::string>(&v_); }
  const Array* array() const { return std::get_if<Array>(&v_); }
  const Object* object() const { return std::get_if<Object>(&v_); }
  std::optional<bool> boolean() const;
  /** A whole number within the limits. */
  std::optional<int64_t> integer(int64_t min, int64_t max) const;

 private:
  void write(std::string& out) const;
  std::variant<std::nullptr_t, bool, double, std::string, Array, Object> v_ = nullptr;
};
