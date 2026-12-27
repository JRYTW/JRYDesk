#include "json.h"

#include <charconv>
#include <cmath>

namespace {
constexpr int kMaxDepth = 16;

/** Bytes of the well-formed UTF-8 sequence at the start of `s`, or 0. */
size_t utf8Length(std::string_view s) {
  const auto at = [&](size_t i) { return i < s.size() ? static_cast<unsigned char>(s[i]) : 0; };
  const auto tail = [&](size_t i, int lo = 0x80, int hi = 0xBF) { return at(i) >= lo && at(i) <= hi; };
  const int c = at(0);
  if (c < 0x80) return 1;
  if (c >= 0xC2 && c <= 0xDF) return tail(1) ? 2 : 0;
  if (c >= 0xE0 && c <= 0xEF) return tail(1, c == 0xE0 ? 0xA0 : 0x80, c == 0xED ? 0x9F : 0xBF) && tail(2) ? 3 : 0;
  if (c >= 0xF0 && c <= 0xF4) return tail(1, c == 0xF0 ? 0x90 : 0x80, c == 0xF4 ? 0x8F : 0xBF) && tail(2) && tail(3) ? 4 : 0;
  return 0;
}

void appendUtf8(std::string& out, uint32_t c) {
  const auto add = [&](uint32_t b) { out += static_cast<char>(b); };
  if (c < 0x80) return add(c);
  if (c < 0x800) return add(0xC0 | c >> 6), add(0x80 | (c & 63));
  if (c < 0x10000) return add(0xE0 | c >> 12), add(0x80 | (c >> 6 & 63)), add(0x80 | (c & 63));
  add(0xF0 | c >> 18), add(0x80 | (c >> 12 & 63)), add(0x80 | (c >> 6 & 63)), add(0x80 | (c & 63));
}

class Parser {
 public:
  explicit Parser(std::string_view s) : s_(s) {}

  std::optional<Json> document() {
    auto v = value(0);
    space();
    return v && s_.empty() ? std::move(v) : std::nullopt;
  }

 private:
  void space() {
    const size_t n = s_.find_first_not_of(" \t\r\n");
    s_.remove_prefix(n == s_.npos ? s_.size() : n);
  }
  bool take(std::string_view word) {
    if (!s_.starts_with(word)) return false;
    s_.remove_prefix(word.size());
    return true;
  }
  bool token(char c) {
    space();
    return take(std::string_view(&c, 1));
  }

  std::optional<Json> value(int depth) {
    space();
    if (s_.empty() || depth > kMaxDepth) return std::nullopt;
    switch (s_[0]) {
      case '{': return object(depth);
      case '[': return array(depth);
      case '"': {
        auto str = string();
        return str ? std::optional<Json>(std::move(*str)) : std::nullopt;
      }
      case 't': return take("true") ? std::optional<Json>(true) : std::nullopt;
      case 'f': return take("false") ? std::optional<Json>(false) : std::nullopt;
      case 'n': return take("null") ? std::optional<Json>(Json()) : std::nullopt;
      default: return number();
    }
  }

  std::optional<Json> number() {
    size_t n = 0;
    const auto digits = [&] {
      const size_t from = n;
      while (n < s_.size() && s_[n] >= '0' && s_[n] <= '9') n++;
      return n - from;
    };
    if (s_[0] == '-') n++;
    const size_t first = n;
    const size_t whole = digits();
    if (whole == 0 || (whole > 1 && s_[first] == '0')) return std::nullopt;
    if (n < s_.size() && s_[n] == '.' && (n++, digits() == 0)) return std::nullopt;
    if (n < s_.size() && (s_[n] == 'e' || s_[n] == 'E')) {
      n++;
      if (n < s_.size() && (s_[n] == '+' || s_[n] == '-')) n++;
      if (digits() == 0) return std::nullopt;
    }
    double d = 0;
    if (std::from_chars(s_.data(), s_.data() + n, d).ec != std::errc()) return std::nullopt;
    s_.remove_prefix(n);
    return Json(d);
  }

  std::optional<uint32_t> hex4() {
    if (s_.size() < 4) return std::nullopt;
    uint32_t v = 0;
    const auto r = std::from_chars(s_.data(), s_.data() + 4, v, 16);
    if (r.ec != std::errc() || r.ptr != s_.data() + 4) return std::nullopt;
    s_.remove_prefix(4);
    return v;
  }

  std::optional<std::string> string() {
    if (!token('"')) return std::nullopt;
    std::string out;
    while (!s_.empty()) {
      const unsigned char c = s_[0];
      if (c == '"') return s_.remove_prefix(1), out;
      if (c < 0x20) return std::nullopt;
      if (c != '\\') {
        const size_t n = utf8Length(s_);
        if (n == 0) return std::nullopt;
        out.append(s_.substr(0, n));
        s_.remove_prefix(n);
        continue;
      }
      if (s_.size() < 2) return std::nullopt;
      const char e = s_[1];
      s_.remove_prefix(2);
      static constexpr std::string_view from = "\"\\/bfnrt", to = "\"\\/\b\f\n\r\t";
      if (const size_t i = from.find(e); i != from.npos) {
        out += to[i];
        continue;
      }
      if (e != 'u') return std::nullopt;
      auto u = hex4();
      if (!u) return std::nullopt;
      if (*u >= 0xD800 && *u < 0xDC00) {
        if (!take("\\u")) return std::nullopt;
        const auto low = hex4();
        if (!low || *low < 0xDC00 || *low > 0xDFFF) return std::nullopt;
        u = 0x10000 + ((*u - 0xD800) << 10) + (*low - 0xDC00);
      } else if (*u >= 0xDC00 && *u <= 0xDFFF) {
        return std::nullopt;
      }
      appendUtf8(out, *u);
    }
    return std::nullopt;
  }

  std::optional<Json> array(int depth) {
    s_.remove_prefix(1);
    Json::Array out;
    if (token(']')) return Json(std::move(out));
    do {
      auto v = value(depth + 1);
      if (!v) return std::nullopt;
      out.push_back(std::move(*v));
    } while (token(','));
    return token(']') ? std::optional<Json>(std::move(out)) : std::nullopt;
  }

  std::optional<Json> object(int depth) {
    s_.remove_prefix(1);
    Json::Object out;
    if (token('}')) return Json(std::move(out));
    do {
      space();
      auto key = string();
      if (!key || !token(':')) return std::nullopt;
      auto v = value(depth + 1);
      if (!v) return std::nullopt;
      out.insert_or_assign(std::move(*key), std::move(*v));
    } while (token(','));
    return token('}') ? std::optional<Json>(std::move(out)) : std::nullopt;
  }

  std::string_view s_;
};

void writeString(std::string& out, const std::string& s) {
  static constexpr char hex[] = "0123456789abcdef";
  static constexpr std::string_view special = "\"\\\b\f\n\r\t", letters = "\"\\bfnrt";
  out += '"';
  for (const char c : s) {
    // As short as JSON.stringify writes it, so that what fitted into a message once fits again.
    if (const size_t i = special.find(c); i != special.npos) out += '\\', out += letters[i];
    else if (static_cast<unsigned char>(c) < 0x20) out += "\\u00", out += hex[c >> 4 & 15], out += hex[c & 15];
    else out += c;
  }
  out += '"';
}
}  // namespace

std::optional<Json> Json::parse(std::string_view text) { return Parser(text).document(); }

std::string Json::dump() const {
  std::string out;
  write(out);
  return out;
}

const Json* Json::get(std::string_view key) const {
  const Object* o = object();
  if (!o) return nullptr;
  const auto it = o->find(key);
  return it == o->end() ? nullptr : &it->second;
}

std::optional<bool> Json::boolean() const {
  const bool* b = std::get_if<bool>(&v_);
  return b ? std::optional(*b) : std::nullopt;
}

std::optional<int64_t> Json::integer(int64_t min, int64_t max) const {
  const double* d = std::get_if<double>(&v_);
  if (!d || *d != std::floor(*d) || *d < static_cast<double>(min) || *d > static_cast<double>(max)) return std::nullopt;
  return static_cast<int64_t>(*d);
}

void Json::write(std::string& out) const {
  if (std::holds_alternative<std::nullptr_t>(v_)) out += "null";
  else if (const bool* b = std::get_if<bool>(&v_)) out += *b ? "true" : "false";
  else if (const double* d = std::get_if<double>(&v_)) {
    char buf[32];
    out.append(buf, std::to_chars(buf, buf + sizeof buf, *d).ptr);
  } else if (const std::string* s = string()) writeString(out, *s);
  else if (const Array* a = array()) {
    out += '[';
    for (size_t i = 0; i < a->size(); i++) {
      if (i) out += ',';
      (*a)[i].write(out);
    }
    out += ']';
  } else {
    out += '{';
    bool first = true;
    for (const auto& [k, v] : *object()) {
      if (!first) out += ',';
      first = false;
      writeString(out, k);
      out += ':';
      v.write(out);
    }
    out += '}';
  }
}
