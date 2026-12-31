#pragma once
// Messages between the service, its agent and the JRYDesk hosts. The other half is src/main/service/protocol.ts;
// test/vectors.json holds the cases that both sides must agree on.
//
// A message is u32 length of the content (little endian), u8 type, content. Type 'J' is a JSON object with `t`,
// 'F' is a picture. Unknown types and unknown `t` are skipped, so versions one apart understand each other.
#include <windows.h>

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "src/json.h"

inline constexpr wchar_t kPipeName[] = L"\\\\.\\pipe\\JRYDesk.Service";
inline constexpr int kProtocolVersion = 1;
inline constexpr uint8_t kJson = 'J';
inline constexpr uint8_t kFrame = 'F';
inline constexpr size_t kHeaderBytes = 5;
inline constexpr uint32_t kMaxJsonBytes = 1024 * 1024;
/** NV12 of 7680 x 4320 is 47.5 MiB. */
inline constexpr uint32_t kMaxFrameBytes = 64 * 1024 * 1024;
inline constexpr size_t kMaxStoreBytes = 700'000;
inline constexpr size_t kMaxHandoffBytes = 64'000;
/** The longest `text` message of the protocol makes 8000 events. */
inline constexpr size_t kMaxInputEvents = 8192;
inline constexpr uint32_t kMaxScreens = 16;
/** People who can be connected at the same time, and the longest name in bytes. */
inline constexpr size_t kMaxNames = 5, kMaxNameBytes = 256;

using Bytes = std::vector<uint8_t>;
using Payload = std::shared_ptr<const Bytes>;

/** The largest content allowed for a type. Pictures only ever travel towards the host. */
constexpr uint32_t maxContent(uint8_t type, bool frames) { return type == kFrame && frames ? kMaxFrameBytes : kMaxJsonBytes; }

struct MessageHeader {
  uint32_t size;
  uint8_t type;
};
/** Nothing when the content would be longer than allowed; the connection must then be closed. */
std::optional<MessageHeader> parseHeader(const uint8_t (&raw)[kHeaderBytes], bool frames);
void writeHeader(uint8_t (&raw)[kHeaderBytes], MessageHeader h);

/** Content of 'F': u16 bytes of this header, u16 format (1 = NV12, BT.709, limited range), u32 screen, u32 width, u32 height. */
struct FrameHeader {
  uint32_t screen;
  uint32_t width;
  uint32_t height;
};
inline constexpr size_t kFrameHeaderBytes = 16;
/** Bytes of a whole 'F' content, or 0 for sizes that are odd, empty or too large. */
size_t frameBytes(uint32_t width, uint32_t height);
void writeFrameHeader(uint8_t* out, const FrameHeader& h);
std::optional<FrameHeader> parseFrameHeader(const uint8_t* data, size_t size);

enum class Role { app, prelogin };
enum class PowerAction { restart, shutdown };

/** host -> service */
struct HostMessage {
  enum class Kind { hello, watch, next, input, sas, power, store, handoff, privacy } kind;
  std::string text;  // hello: version; input: base64 events; store, handoff: blob
  Role role = Role::app;
  bool on = false;
  std::optional<std::vector<uint32_t>> screens;  // watch; absent means every screen
  uint32_t screen = 0;
  PowerAction power = PowerAction::restart;
  std::vector<std::string> names;  // privacy, when on
  uint32_t id = 0;  // privacy: chosen by the host for each time it turns it on, not 0
};
/** Nothing for anything unknown or out of bounds. */
std::optional<HostMessage> parseHostMessage(std::string_view json);

struct Screen {
  uint32_t id;
  std::string name;
  int32_t x, y;
  uint32_t width, height;
  bool primary;
  bool operator==(const Screen&) const = default;
};
Json toJson(const std::vector<Screen>& screens);
std::optional<std::vector<Screen>> parseScreens(const Json* json);

/** agent -> service */
struct AgentMessage {
  enum class Kind { desk, cursor, inputFailed, privacy } kind;
  bool secure = false;
  uint32_t id = 0;  // privacy: that of the host
  bool covered = false;  // privacy: the black windows are still there
  std::vector<Screen> screens;
};
std::optional<AgentMessage> parseAgentMessage(std::string_view json);

/**
 * The `events` of an `input` message: base64 of x64 INPUT structures as input/pack.ts builds them. Rebuilt field by
 * field: only mouse and keyboard, only known flags, no time and no extra information.
 */
std::optional<std::vector<INPUT>> parseInput(std::string_view base64);
std::optional<Bytes> fromBase64(std::string_view s);

/**
 * What the privacy role wrote on stdout, as a `privacy` message: `what` is on, exit or refused. The role runs as the
 * user, so nothing but the known fields is passed on.
 */
std::optional<Json> privacyReport(uint32_t id, std::string_view line);

Json message(const char* type, Json::Object fields = {});
