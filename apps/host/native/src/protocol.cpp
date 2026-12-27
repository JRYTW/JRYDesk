#include "../protocol.h"

#include <algorithm>
#include <cstring>

namespace {
constexpr uint32_t kMaxSide = 16384;
constexpr int64_t kMaxPosition = 1 << 20;

uint32_t read32(const uint8_t* p) { return p[0] | p[1] << 8 | p[2] << 16 | static_cast<uint32_t>(p[3]) << 24; }
void write32(uint8_t* p, uint32_t v) {
  for (int i = 0; i < 4; i++) p[i] = static_cast<uint8_t>(v >> 8 * i);
}

const std::string* text(const Json& j, const char* key, size_t min, size_t max) {
  const Json* v = j.get(key);
  const std::string* s = v ? v->string() : nullptr;
  return s && s->size() >= min && s->size() <= max ? s : nullptr;
}

std::optional<uint32_t> screenId(const Json* j) {
  const auto n = j ? j->integer(0, UINT32_MAX) : std::nullopt;
  return n ? std::optional(static_cast<uint32_t>(*n)) : std::nullopt;
}
}  // namespace

std::optional<MessageHeader> parseHeader(const uint8_t (&raw)[kHeaderBytes], bool frames) {
  const MessageHeader h{read32(raw), raw[4]};
  return h.size <= maxContent(h.type, frames) ? std::optional(h) : std::nullopt;
}

void writeHeader(uint8_t (&raw)[kHeaderBytes], MessageHeader h) {
  write32(raw, h.size);
  raw[4] = h.type;
}

size_t frameBytes(uint32_t width, uint32_t height) {
  if (width == 0 || height == 0 || width > kMaxSide || height > kMaxSide || width % 2 || height % 2) return 0;
  const size_t bytes = kFrameHeaderBytes + static_cast<size_t>(width) * height / 2 * 3;
  return bytes <= kMaxFrameBytes ? bytes : 0;
}

void writeFrameHeader(uint8_t* out, const FrameHeader& h) {
  write32(out, static_cast<uint32_t>(kFrameHeaderBytes) | 1u << 16);
  write32(out + 4, h.screen);
  write32(out + 8, h.width);
  write32(out + 12, h.height);
}

std::optional<FrameHeader> parseFrameHeader(const uint8_t* data, size_t size) {
  if (size < kFrameHeaderBytes) return std::nullopt;
  const uint32_t first = read32(data);
  const FrameHeader h{read32(data + 4), read32(data + 8), read32(data + 12)};
  const size_t header = first & 0xFFFF;
  const size_t expected = frameBytes(h.width, h.height);
  if (header < kFrameHeaderBytes || first >> 16 != 1 || expected == 0 || size != expected - kFrameHeaderBytes + header) return std::nullopt;
  return h;
}

std::optional<HostMessage> parseHostMessage(std::string_view json) {
  using Kind = HostMessage::Kind;
  const auto j = Json::parse(json);
  const std::string* t = j ? text(*j, "t", 1, 32) : nullptr;
  if (!t) return std::nullopt;

  const auto withText = [&](Kind kind, const char* key, size_t min, size_t max) -> std::optional<HostMessage> {
    const std::string* s = text(*j, key, min, max);
    return s ? std::optional(HostMessage{.kind = kind, .text = *s}) : std::nullopt;
  };
  if (*t == "hello") {
    auto m = withText(Kind::hello, "version", 1, 64);
    const std::string* role = text(*j, "role", 1, 16);
    if (!m || !role || (*role != "app" && *role != "prelogin")) return std::nullopt;
    m->role = *role == "app" ? Role::app : Role::prelogin;
    return m;
  }
  if (*t == "watch") {
    HostMessage m{.kind = Kind::watch};
    const Json* on = j->get("on");
    if (!on || !on->boolean()) return std::nullopt;
    m.on = *on->boolean();
    if (const Json* list = j->get("screens")) {
      const Json::Array* a = list->array();
      if (!a || a->size() > kMaxScreens) return std::nullopt;
      m.screens.emplace();
      for (const Json& v : *a) {
        const auto id = screenId(&v);
        if (!id) return std::nullopt;
        m.screens->push_back(*id);
      }
    }
    return m;
  }
  if (*t == "next") {
    const auto id = screenId(j->get("screen"));
    return id ? std::optional(HostMessage{.kind = Kind::next, .screen = *id}) : std::nullopt;
  }
  if (*t == "input") {
    auto m = withText(Kind::input, "events", 4, (kMaxInputEvents * sizeof(INPUT) + 2) / 3 * 4);
    return m && parseInput(m->text) ? m : std::nullopt;
  }
  if (*t == "sas") return HostMessage{.kind = Kind::sas};
  if (*t == "power") {
    const std::string* action = text(*j, "action", 1, 16);
    if (!action || (*action != "restart" && *action != "shutdown")) return std::nullopt;
    return HostMessage{.kind = Kind::power, .power = *action == "restart" ? PowerAction::restart : PowerAction::shutdown};
  }
  if (*t == "privacy") {
    HostMessage m{.kind = Kind::privacy};
    const Json *on = j->get("on"), *names = j->get("names");
    const auto id = screenId(j->get("id"));
    if (!on || !on->boolean() || !id || *id == 0) return std::nullopt;
    m.on = *on->boolean();
    m.id = *id;
    if (!m.on) return m;
    const Json::Array* a = names ? names->array() : nullptr;
    if (!a || a->size() > kMaxNames) return std::nullopt;
    for (const Json& v : *a) {
      if (!v.string() || v.string()->size() > kMaxNameBytes) return std::nullopt;
      m.names.push_back(*v.string());
    }
    return m;
  }
  if (*t == "store") return withText(Kind::store, "blob", 0, kMaxStoreBytes);
  if (*t == "handoff") return withText(Kind::handoff, "blob", 1, kMaxHandoffBytes);
  return std::nullopt;
}

Json toJson(const std::vector<Screen>& screens) {
  Json::Array out;
  for (const Screen& s : screens) {
    out.push_back(Json::Object{{"id", s.id}, {"name", s.name}, {"x", s.x}, {"y", s.y}, {"width", s.width}, {"height", s.height}, {"primary", s.primary}});
  }
  return out;
}

std::optional<std::vector<Screen>> parseScreens(const Json* json) {
  const Json::Array* a = json ? json->array() : nullptr;
  if (!a || a->size() > kMaxScreens) return std::nullopt;
  std::vector<Screen> out;
  for (const Json& v : *a) {
    const auto number = [&](const char* key, int64_t min, int64_t max) {
      const Json* n = v.get(key);
      return n ? n->integer(min, max) : std::nullopt;
    };
    const auto id = screenId(v.get("id"));
    const std::string* name = text(v, "name", 0, 64);
    const auto x = number("x", -kMaxPosition, kMaxPosition), y = number("y", -kMaxPosition, kMaxPosition);
    const auto w = number("width", 1, kMaxSide), h = number("height", 1, kMaxSide);
    const Json* primary = v.get("primary");
    if (!id || !name || !x || !y || !w || !h || !primary || !primary->boolean()) return std::nullopt;
    out.push_back({*id, *name, static_cast<int32_t>(*x), static_cast<int32_t>(*y), static_cast<uint32_t>(*w), static_cast<uint32_t>(*h),
                   *primary->boolean()});
  }
  return out;
}

std::optional<AgentMessage> parseAgentMessage(std::string_view json) {
  using Kind = AgentMessage::Kind;
  const auto j = Json::parse(json);
  const std::string* t = j ? text(*j, "t", 1, 32) : nullptr;
  if (!t) return std::nullopt;
  if (*t == "desk") {
    const Json* secure = j->get("secure");
    auto screens = parseScreens(j->get("screens"));
    if (!secure || !secure->boolean() || !screens) return std::nullopt;
    return AgentMessage{.kind = Kind::desk, .secure = *secure->boolean(), .screens = std::move(*screens)};
  }
  if (*t == "cursor") {
    const Json *x = j->get("x"), *y = j->get("y");
    if (!x || !y || !x->integer(-kMaxPosition, kMaxPosition) || !y->integer(-kMaxPosition, kMaxPosition)) return std::nullopt;
    return AgentMessage{Kind::cursor};
  }
  if (*t == "inputFailed") return AgentMessage{Kind::inputFailed};
  if (*t == "privacy") {
    const std::string* what = text(*j, "what", 1, 16);
    const auto id = screenId(j->get("id"));
    if (!id || !what || (*what != "on" && *what != "exit" && *what != "gone" && *what != "refused")) return std::nullopt;
    return AgentMessage{.kind = Kind::privacy, .id = *id, .covered = *what == "on" || *what == "exit"};
  }
  return std::nullopt;
}

std::optional<Bytes> fromBase64(std::string_view s) {
  static constexpr std::string_view alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  static const auto table = [] {
    std::vector<int8_t> t(256, -1);
    for (size_t i = 0; i < alphabet.size(); i++) t[static_cast<uint8_t>(alphabet[i])] = static_cast<int8_t>(i);
    return t;
  }();
  if (s.size() % 4 || s.empty()) return std::nullopt;
  const size_t padding = s.ends_with("==") ? 2 : s.ends_with("=") ? 1 : 0;
  Bytes out;
  out.reserve(s.size() / 4 * 3);
  uint32_t bits = 0;
  for (size_t i = 0; i < s.size(); i++) {
    const int v = i >= s.size() - padding ? 0 : table[static_cast<uint8_t>(s[i])];
    if (v < 0) return std::nullopt;
    bits = bits << 6 | static_cast<uint32_t>(v);
    if (i % 4 == 3) {
      for (int shift = 16; shift >= 0; shift -= 8) out.push_back(static_cast<uint8_t>(bits >> shift));
      bits = 0;
    }
  }
  out.resize(out.size() - padding);
  return out;
}

std::optional<std::vector<INPUT>> parseInput(std::string_view base64) {
  constexpr DWORD kMouse = MOUSEEVENTF_MOVE | MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP | MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_RIGHTUP |
                           MOUSEEVENTF_MIDDLEDOWN | MOUSEEVENTF_MIDDLEUP | MOUSEEVENTF_WHEEL | MOUSEEVENTF_HWHEEL |
                           MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_ABSOLUTE;
  constexpr DWORD kKeyboard = KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP | KEYEVENTF_UNICODE | KEYEVENTF_SCANCODE;
  static_assert(sizeof(INPUT) == 40);
  const auto raw = fromBase64(base64);
  if (!raw || raw->size() % sizeof(INPUT) || raw->size() / sizeof(INPUT) > kMaxInputEvents) return std::nullopt;
  // All zero, also between the fields, and it stays so because only single fields are written.
  std::vector<INPUT> out(raw->size() / sizeof(INPUT));
  for (size_t i = 0; i < out.size(); i++) {
    INPUT in;
    memcpy(&in, raw->data() + i * sizeof in, sizeof in);
    INPUT& e = out[i];
    e.type = in.type;
    if (in.type == INPUT_MOUSE && !(in.mi.dwFlags & ~kMouse)) {
      e.mi.dx = in.mi.dx;
      e.mi.dy = in.mi.dy;
      e.mi.mouseData = in.mi.mouseData;
      e.mi.dwFlags = in.mi.dwFlags;
    } else if (in.type == INPUT_KEYBOARD && !(in.ki.dwFlags & ~kKeyboard)) {
      e.ki.wVk = in.ki.wVk;
      e.ki.wScan = in.ki.wScan;
      e.ki.dwFlags = in.ki.dwFlags;
    } else {
      return std::nullopt;
    }
  }
  return out;
}

std::optional<Json> privacyReport(uint32_t id, std::string_view line) {
  const auto j = Json::parse(line);
  const std::string* t = j ? text(*j, "t", 1, 16) : nullptr;
  if (!t) return std::nullopt;
  const auto yes = [&](const char* key) {
    const Json* v = j->get(key);
    return v && v->boolean().value_or(false);
  };
  if (*t == "on") return message("privacy", {{"id", id}, {"what", "on"}, {"above", yes("above")}, {"touch", yes("touch")}});
  if (*t == "exit") return message("privacy", {{"id", id}, {"what", "exit"}});
  if (*t != "refused") return std::nullopt;
  const std::string* reason = text(*j, "reason", 1, 16);
  const bool known = reason && (*reason == "unsupported" || *reason == "capture" || *reason == "input");
  return message("privacy", {{"id", id}, {"what", "refused"}, {"reason", known ? *reason : "start"}});
}

Json message(const char* type, Json::Object fields) {
  fields.insert_or_assign("t", type);
  return fields;
}
