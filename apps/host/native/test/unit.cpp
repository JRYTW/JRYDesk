// Tests of everything that needs no rights and changes nothing on the computer: jrydesk-native-test.exe unit vectors.json
#include "../src/base.h"

#include <aclapi.h>
#include <shellapi.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <functional>
#include <thread>

#include "../protocol.h"
#include "../src/capture.h"
#include "../src/channel.h"
#include "../src/coordinator.h"
#include "../src/nv12.h"
#include "../src/roles.h"
#include "../src/safefs.h"
#include "../src/security.h"
#include "test.h"

namespace {
int checks = 0, failures = 0;

void check(bool ok, const char* what, int line, const std::string& detail = {}) {
  checks++;
  if (ok) return;
  failures++;
  print("FAIL unit.cpp:%d %s %s\n", line, what, detail.c_str());
}
#define CHECK(x) check(static_cast<bool>(x), #x, __LINE__)
#define CHECK_FOR(x, detail) check(static_cast<bool>(x), #x, __LINE__, detail)

Bytes fromHex(const std::string& s) {
  Bytes out;
  for (size_t i = 0; i + 1 < s.size(); i += 2) out.push_back(static_cast<uint8_t>(std::stoi(s.substr(i, 2), nullptr, 16)));
  return out;
}

void testJson() {
  for (const char* s : {"0", "-0", "1.5e3", "true", "null", "\"\\u00e9\\ud83d\\ude00\"", " { \"a\" : [ 1 , 2 ] } ", "[]", "{}"}) CHECK_FOR(Json::parse(s), s);
  for (const char* s : {"01", "1.", ".5", "+1", "1e", "--1", "nul", "tru", "\"\n\"", "\"\\x\"", "\"\\u12\"", "\"\\udc00\"", "\"\\ud800x\"", "[1,]", "[1 2]", "{1:2}", "{\"a\"}", "[", "\"", "\"\\", "1 1", "NaN",
                        "Infinity", "1e999", "\xff", "\"\xc0\x80\"", "\"\xed\xa0\x80\"", "\"\xf4\x90\x80\x80\"", "\"\xe2\x82\""}) {
    CHECK_FOR(!Json::parse(s), s);
  }
  CHECK(!Json::parse(std::string(100'000, '[')));
  CHECK(!Json::parse(std::string_view("\"a\0b\"", 5)));
  const std::string text = "{\"a\":\"\\\"\\\\\\u0001\\u001f\xE4\xB8\xAD\",\"b\":[true,null,-1.5,4294967295]}";
  CHECK_FOR(Json::parse(text)->dump() == text, Json::parse(text)->dump());
  CHECK(Json("\b\f\n\r\t/").dump() == "\"\\b\\f\\n\\r\\t/\"");
  CHECK(Json::parse("{\"a\":1,\"a\":2}")->get("a")->integer(0, 9) == 2);
  CHECK(!Json::parse("1.5")->integer(0, 9));
  CHECK(!Json::parse("1e300")->integer(INT64_MIN, INT64_MAX - 1));
}

void testVectors(const Json& v) {
  for (const Json& c : *v.get("headers")->array()) {
    const Bytes raw = fromHex(*c.get("hex")->string());
    uint8_t header[kHeaderBytes];
    std::copy_n(raw.begin(), kHeaderBytes, header);
    const auto h = parseHeader(header, *c.get("frames")->boolean());
    const auto size = c.get("size")->integer(0, UINT32_MAX);
    CHECK_FOR(h.has_value() == size.has_value(), c.dump());
    if (!h || !size) continue;
    CHECK_FOR(h->size == *size && h->type == c.get("type")->integer(0, 255), c.dump());
    uint8_t again[kHeaderBytes];
    writeHeader(again, *h);
    CHECK_FOR(std::equal(again, again + kHeaderBytes, header), c.dump());
  }
  for (const Json& c : *v.get("frames")->array()) {
    Bytes raw = fromHex(*c.get("hex")->string());
    raw.resize(static_cast<size_t>(*c.get("size")->integer(0, 1 << 20)));
    const auto h = parseFrameHeader(raw.data(), raw.size());
    const Json* want = c.get("frame");
    CHECK_FOR(h.has_value() == (want->object() != nullptr), c.dump());
    if (h && want->object()) {
      CHECK_FOR(h->screen == want->get("screen")->integer(0, 99) && h->width == want->get("width")->integer(0, 99) && h->height == want->get("height")->integer(0, 99), c.dump());
    }
  }
  const Json& fromHost = *v.get("fromHost");
  for (const Json& m : *fromHost.get("valid")->array()) CHECK_FOR(parseHostMessage(*m.string()), *m.string());
  for (const Json& m : *fromHost.get("invalid")->array()) CHECK_FOR(!parseHostMessage(*m.string()), *m.string());

  const Json& input = *v.get("input");
  const auto events = parseInput(*input.get("events")->string());
  const Bytes clean = fromHex(*input.get("clean")->string());
  CHECK(events && events->size() == 1 && clean.size() == sizeof(INPUT) && memcmp(events->data(), clean.data(), sizeof(INPUT)) == 0);
  CHECK(!parseInput(std::string((kMaxInputEvents + 3) * sizeof(INPUT) / 3 * 4, 'A')));

  // What the service sends must be what the TypeScript side expects.
  for (const Json& m : *v.get("toHost")->get("valid")->array()) {
    const auto j = Json::parse(*m.string());
    if (const Json* screens = j ? j->get("screens") : nullptr) {
      const auto parsed = parseScreens(screens);
      CHECK_FOR(parsed && toJson(*parsed).dump() == screens->dump(), *m.string());
    }
  }
}

void testPrivacyReport() {
  const auto report = [](std::string_view line) {
    const auto m = privacyReport(7, line);
    return m ? m->dump() : "";
  };
  CHECK_FOR(report(R"({"t":"on","above":true,"touch":false,"x":"y"})") == R"({"above":true,"id":7,"t":"privacy","touch":false,"what":"on"})", report(R"({"t":"on","above":true})"));
  CHECK(report(R"({"t":"on","above":1})") == R"({"above":false,"id":7,"t":"privacy","touch":false,"what":"on"})");
  CHECK(report(R"({"t":"exit","id":9})") == R"({"id":7,"t":"privacy","what":"exit"})");
  CHECK(report(R"({"t":"refused","reason":"capture"})") == R"({"id":7,"reason":"capture","t":"privacy","what":"refused"})");
  CHECK(report(R"({"t":"refused","reason":"<script>"})") == R"({"id":7,"reason":"start","t":"privacy","what":"refused"})");
  for (const char* s : {"", "{", "[]", R"({"t":"gone"})", R"({"t":"input"})", R"({"t":1})"}) CHECK_FOR(report(s).empty(), s);

  const auto agent = [](const char* s) { return parseAgentMessage(s); };
  CHECK(agent(R"({"t":"privacy","id":7,"what":"on"})")->covered && agent(R"({"t":"privacy","id":7,"what":"exit"})")->covered);
  CHECK(!agent(R"({"t":"privacy","id":7,"what":"gone"})")->covered && !agent(R"({"t":"privacy","id":7,"what":"refused"})")->covered);
  CHECK(!agent(R"({"t":"privacy","what":"on"})") && !agent(R"({"t":"privacy","id":7,"what":"x"})"));
}

void testBase64() {
  CHECK(fromBase64("TWFu") == Bytes({'M', 'a', 'n'}));
  CHECK(fromBase64("TWE=") == Bytes({'M', 'a'}));
  CHECK(fromBase64("TQ==") == Bytes({'M'}));
  for (const char* s : {"", "T", "TWF", "T===", "TQ=a", "TW\nu", "TW-_"}) CHECK_FOR(!fromBase64(s), s);
}

void testNv12() {
  const auto color = [](uint8_t r, uint8_t g, uint8_t b) {
    uint8_t in[2 * 2 * 4], out[6];
    for (int i = 0; i < 4; i++) in[4 * i] = b, in[4 * i + 1] = g, in[4 * i + 2] = r, in[4 * i + 3] = 7;
    bgraToNv12(in, 8, 2, 2, out);
    CHECK(out[0] == out[1] && out[0] == out[2] && out[0] == out[3]);
    return std::vector<int>{out[0], out[4], out[5]};
  };
  // BT.709 limited range, from the standard.
  CHECK(color(0, 0, 0) == std::vector({16, 128, 128}));
  CHECK(color(255, 255, 255) == std::vector({235, 128, 128}));
  CHECK(color(255, 0, 0) == std::vector({63, 102, 240}));
  CHECK(color(0, 255, 0) == std::vector({173, 42, 26}));
  CHECK(color(0, 0, 255) == std::vector({32, 240, 118}));

  // Rows wider than the picture, and nothing written beyond the end.
  constexpr uint32_t w = 6, h = 4;
  constexpr size_t stride = 40;
  Bytes in(stride * h, 200), out(w * h * 3 / 2 + 8, 0xEE);
  for (uint32_t y = 0; y < h; y++) std::fill_n(in.begin() + static_cast<ptrdiff_t>(y * stride), w * 4, static_cast<uint8_t>(0));
  bgraToNv12(in.data(), stride, w, h, out.data());
  CHECK(std::all_of(out.begin(), out.begin() + w * h, [](uint8_t v) { return v == 16; }));
  CHECK(std::all_of(out.begin() + w * h, out.begin() + w * h * 3 / 2, [](uint8_t v) { return v == 128; }));
  CHECK(std::all_of(out.begin() + w * h * 3 / 2, out.end(), [](uint8_t v) { return v == 0xEE; }));

  Bytes screen(3840u * 2160 * 4, 90), big(3840u * 2160 * 3 / 2);
  const auto start = std::chrono::steady_clock::now();
  for (int i = 0; i < 10; i++) bgraToNv12(screen.data(), 3840 * 4, 3840, 2160, big.data());
  const auto us = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - start).count();
  print("NV12 of 3840 x 2160: %.1f ms\n", static_cast<double>(us) / 10'000);

  CHECK(frameBytes(1920, 1080) == 16 + 1920 * 1080 * 3 / 2);
  CHECK(frameBytes(7680, 4320) != 0 && frameBytes(16384, 16384) == 0 && frameBytes(3, 2) == 0 && frameBytes(0, 2) == 0 && frameBytes(0xFFFFFFFE, 0xFFFFFFFE) == 0);
}

void testPointer() {
  const HCURSOR arrow = LoadCursorW(nullptr, IDC_ARROW), hand = LoadCursorW(nullptr, IDC_HAND);
  const auto shown = [](DWORD flags, HCURSOR shape, bool secure, bool mouse) -> HCURSOR {
    CURSORINFO c{sizeof(CURSORINFO), flags, shape, {5, 6}};
    revealPointer(c, secure, mouse);
    CHECK(c.ptScreenPos.x == 5 && c.ptScreenPos.y == 6);
    return c.flags & CURSOR_SHOWING ? c.hCursor : nullptr;
  };
  // No mouse on the lock screen, with and without a shape.
  CHECK(shown(0, nullptr, true, false) == arrow && shown(0, hand, true, false) == hand);
  // Hidden by a program, or by the lock screen while there is a mouse.
  CHECK(!shown(0, hand, false, false) && !shown(0, hand, false, true) && !shown(0, hand, true, true));
  for (const bool secure : {false, true}) {
    CHECK(shown(CURSOR_SUPPRESSED, nullptr, secure, true) == arrow);
    CHECK(shown(CURSOR_SHOWING, hand, secure, true) == hand);
  }
}

void testPaths() {
  CHECK(isUnder(L"C:\\Program Files\\X", L"c:\\program files\\x\\app\\a.exe"));
  CHECK(isUnder(L"C:\\X\\", L"C:\\X"));
  CHECK(!isUnder(L"C:\\X", L"C:\\XY\\a"));
  CHECK(!isUnder(L"C:\\X", L"C:\\"));
  CHECK(!isUnder(L"", L"C:\\X"));
  for (const wchar_t* p : {L"C:\\", L"C:\\a", L"C:\\a\\", L"D:\\使用者\\Palm Desk\\resources", L"C:\\a..b\\c"}) CHECK_FOR(isPlainPath(p), utf8(p));
  for (const wchar_t* p : {L"", L"C:", L"C:a", L"a\\b", L"\\\\server\\share\\x", L"\\\\?\\C:\\a", L"\\\\.\\pipe\\x", L"C:\\a\\..\\b", L"C:\\.\\b", L"C:\\a.", L"C:\\a \\b", L"C:\\a:stream", L"C:\\a\\\\b", L"C:/a",
                           L"C:\\a/b", L"C:\\a\"b", L"1:\\a", L"C:\\a\nb"}) {
    CHECK_FOR(!isPlainPath(p), utf8(p));
  }

  const std::vector<std::wstring> hard = {L"C:\\Program Files\\x.exe", L"", L"a b", L"C:\\dir with space\\", L"quote\"inside", L"\\\"", L"\\\\", L"a\\\\\"b", L"tab\there", L"中文 &|<>^%PATH%"};
  int count = 0;
  const std::wstring line = commandLine(hard);
  const LocalPtr argv(CommandLineToArgvW(line.c_str(), &count));
  CHECK(count == static_cast<int>(hard.size()));
  for (int i = 0; i < count && i < static_cast<int>(hard.size()); i++) CHECK_FOR(hard[static_cast<size_t>(i)] == static_cast<LPWSTR*>(argv.get())[i], utf8(hard[static_cast<size_t>(i)]));

  CHECK(displayName(L"小明的\u202Eiphone\n\u200B") == L"小明的iphone");
  CHECK(displayName(std::wstring(500, L'x')).size() == 64);
  std::wstring faces;
  for (int i = 0; i < 60; i++) faces += L"\U0001F600";
  CHECK(!utf8(displayName(L"x" + faces)).empty() && wide(utf8(displayName(L"x" + faces))) == displayName(L"x" + faces));
  CHECK(wide("\xff").empty() && wide(utf8(L"中文😀")) == L"中文😀");
}

void testSecurity() {
  CHECK(isUserSid(currentUser()));
  for (const wchar_t* s : {L"", L"S-1-5-18", L"S-1-5-32-544", L"S-1-1-0", L"S-1-5-21-", L"S-1-5-21-1-2-3-1001)(A;;GA;;;WD", L"s-1-5-21-1-2-3-1001", L"S-1-5-21-1-2-3-1001 "}) CHECK_FOR(!isUserSid(s), utf8(s));
  CHECK(isUserSid(L"S-1-5-21-1-2-3-1001") && isUserSid(L"S-1-12-1-1-2-3-4"));
  const std::string secret = "store \0 with a zero";
  CHECK(unprotect(protect(secret)) == secret);
  auto broken = protect(secret);
  broken.back() ^= 1;
  CHECK(unprotect(broken).empty() && unprotect({}).empty());
  Security ok(servicePipeSddl(L"S-1-5-21-1-2-3-1001"));
  CHECK(ok.get()->bInheritHandle == FALSE);
}

/** Files: links are neither copied nor followed when deleting. */
void testFiles() {
  wchar_t temp[MAX_PATH];
  GetTempPathW(MAX_PATH, temp);
  const std::wstring root = std::wstring(temp) + L"jrydesk-unit-" + std::to_wstring(GetCurrentProcessId());
  const std::wstring from = root + L"\\from", outside = root + L"\\outside";
  for (const auto& d : {root, from, from + L"\\深 層", from + L"\\深 層\\empty", outside}) CHECK_FOR(CreateDirectoryW(d.c_str(), nullptr), utf8(d));
  const std::vector<uint8_t> big(700'000, 42);
  CHECK(replaceFile(from + L"\\深 層\\a.bin", big));
  CHECK(replaceFile(outside + L"\\secret.txt", {1, 2, 3}));
  copyTree(from, root + L"\\copy");
  CHECK(readFile(root + L"\\copy\\深 層\\a.bin", 1'000'000) == big);
  CHECK(readFile(root + L"\\copy\\深 層\\a.bin", 1'000).empty());
  CHECK(exists(root + L"\\copy\\深 層\\empty"));

  const auto fails = [&](const std::wstring& to) {
    try {
      copyTree(from, root + to);
      return false;
    } catch (const Failure&) {
      return true;
    }
  };
  CHECK(fails(L"\\copy"));
  CHECK(makeJunction(from + L"\\link", outside));
  CHECK(fails(L"\\copy2"));
  CHECK(!exists(root + L"\\copy2\\link\\secret.txt"));
  // Below a junction everything is reached through a link as well.
  CHECK(removeTree(from));
  CHECK(!exists(from) && readFile(outside + L"\\secret.txt", 10).size() == 3);
  SetFileAttributesW((root + L"\\copy\\深 層\\a.bin").c_str(), FILE_ATTRIBUTE_READONLY);
  CHECK(removeTree(root) && !exists(root) && removeTree(root));
}

std::string failureOf(const std::function<void()>& action) {
  try {
    action();
    return {};
  } catch (const Failure& f) {
    return utf8(f.what) + ": error " + std::to_string(f.code);
  }
}

/**
 * The folder of the sign-in host has an access list without its owner. Machines that run tests often have the rights to
 * back up and restore switched on, which hides every mistake here; a program that was started through UAC does not.
 */
void testClosedFolder() {
  setPrivilege(SE_BACKUP_NAME, false);
  setPrivilege(SE_RESTORE_NAME, false);
  wchar_t temp[MAX_PATH];
  GetTempPathW(MAX_PATH, temp);
  const std::wstring path = std::wstring(temp) + L"jrydesk-closed-" + std::to_wstring(GetCurrentProcessId());
  const bool elevated = isElevated();
  // Only an administrator can give a folder to the administrators.
  const std::wstring open = (elevated ? L"O:BA" : L"O:" + currentUser()) + L"G:SYD:P(A;OICI;FA;;;SY)", closed = open + L"(A;OICI;0x1301BF;;;LS)";
  const auto denied = [&] { return !openItem(path, READ_CONTROL | WRITE_DAC, FILE_SHARE_READ | FILE_SHARE_WRITE) && GetLastError() == ERROR_ACCESS_DENIED; };
  std::string error = failureOf([&] { ensureFolder(path, closed); });
  CHECK_FOR(error.empty(), error);
  CHECK(exists(path) && denied());
  if (!elevated) {
    // Not a folder that an administrator made, so it is never taken over.
    CHECK(!failureOf([&] { ensureFolder(path, closed); }).empty());
    SetNamedSecurityInfoW(const_cast<wchar_t*>(path.c_str()), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr, nullptr, nullptr);
    CHECK(removeTree(path));
    return;
  }
  // An installation over an older one, or over what a failed one left.
  const auto withRights = [&](const std::function<void()>& action) {
    const BackupRights rights;
    return failureOf(action);
  };
  CHECK(withRights([&] { ensureFolder(path, open + L"(A;OICI;FA;;;BA)"); }).empty());
  CHECK(replaceFile(path + L"\\last.log", {1}));
  for (int i = 0; i < 2; i++) {
    error = withRights([&] { ensureFolder(path, closed); });
    CHECK_FOR(error.empty(), error);
    CHECK(denied());
  }
  CHECK(withRights([&] { CHECK(removeTree(path)); }).empty() && !exists(path));
}

/** installer.ts takes the same numbers apart. */
void testExitCodes() {
  CHECK(exit_code::detailed(exit_code::service, 3, ERROR_ACCESS_DENIED) == 0x02030005);
  CHECK(exit_code::detailed(exit_code::printer, 23, static_cast<DWORD>(HRESULT_FROM_WIN32(ERROR_SERVICE_DISABLED))) == 0x03170422);
  CHECK(exit_code::detailed(exit_code::service, 9, 0x80040154) == 0x02090154);
}

// ------------------------------------------------------------------ pipes

struct PipePair {
  Handle server, client;
  PipePair() {
    static int n = 0;
    const std::wstring name = L"\\\\.\\pipe\\jrydesk-unit-" + std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(n++);
    server = own(CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED, PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS, 1, 4096, 4096, 0, nullptr));
    client = own(CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr));
  }
};

void raw(HANDLE pipe, const Bytes& b) {
  OVERLAPPED o{};
  const Handle done = own(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  o.hEvent = done.get();
  DWORD n;
  WriteFile(pipe, b.data(), static_cast<DWORD>(b.size()), nullptr, &o);
  GetOverlappedResult(pipe, &o, &n, TRUE);
}

void testChannel() {
  {
    PipePair p;
    Channel a(p.server.get(), true), b(p.client.get(), false);
    a.send(message("takeover"));
    const auto m = b.read(2'000);
    CHECK(m && m->type == kJson && m->json() == "{\"t\":\"takeover\"}");
    // Both directions at once, much more than the buffer of the pipe.
    const auto picture = std::make_shared<Bytes>(12'000'000);
    for (size_t i = 0; i < picture->size(); i++) (*picture)[i] = static_cast<uint8_t>(i * 7);
    b.send(kFrame, picture);
    a.send(kJson, std::make_shared<Bytes>(900'000, static_cast<uint8_t>('x')));
    const auto f = a.read(5'000);
    CHECK(f && f->type == kFrame && *f->content == *picture);
    const auto j = b.read(5'000);
    CHECK(j && j->content->size() == 900'000);
    const auto start = GetTickCount64();
    CHECK(!a.read(200) && GetTickCount64() - start < 1'500);
  }
  {
    PipePair p;
    Channel a(p.server.get(), false);
    raw(p.client.get(), {0xFF, 0xFF, 0xFF, 0xFF, 'J'});
    CHECK(!a.read(2'000));
  }
  {
    PipePair p;
    Channel a(p.server.get(), false);
    raw(p.client.get(), {10, 0, 0, 0, 'J', '{'});
    p.client.reset();
    CHECK(!a.read(2'000));
  }
  {
    // Someone who does not read is cut off instead of filling the memory.
    PipePair p;
    Channel a(p.server.get(), false);
    for (int i = 0; i < 400; i++) a.send(kJson, std::make_shared<Bytes>(10'000));
    CHECK(!a.read(2'000));
  }
}

// ------------------------------------------------------------ coordinator

struct Fake : Effects {
  std::vector<std::string> log;
  std::string saved = "-";
  bool sasWorks = true;
  void add(std::string s) { log.push_back(std::move(s)); }
  void toHost(int h, const Json& m) override {
    const std::string t = *m.get("t")->string();
    if (t == "privacy") add(std::to_string(h) + " privacy " + std::to_string(*m.get("id")->integer(0, 99)) + " " + *m.get("what")->string());
    else if (t == "state") add(std::to_string(h) + " state " + *m.get("where")->string() + (*m.get("active")->boolean() ? " active" : ""));
    else if (const Json* reason = m.get("reason")) add(std::to_string(h) + " " + t + " " + *reason->string());
    else if (const Json* blob = m.get("blob")) add(std::to_string(h) + " " + t + " " + *blob->string());
    else add(std::to_string(h) + " " + t);
  }
  void toAgent(const Json& m) override {
    const std::string t = *m.get("t")->string();
    if (t == "privacy") return add("agent privacy " + std::to_string(*m.get("id")->integer(0, 99)) + (*m.get("on")->boolean() ? " on" : " off"));
    if (t != "watch") return add("agent " + t);
    add("agent watch " + std::string(*m.get("on")->boolean() ? "on" : "off") + (*m.get("secureOnly")->boolean() ? " secure" : ""));
  }
  void closeHost(int h) override { add(std::to_string(h) + " closed"); }
  void startAgent(uint32_t s) override { add("start agent " + std::to_string(s)); }
  void stopAgent() override { add("stop agent"); }
  void startPrelogin() override { add("start prelogin"); }
  void stopPrelogin() override { add("stop prelogin"); }
  void saveStore(const std::string& b) override { saved = b; }
  bool sendSas() override { add("sas"); return sasWorks; }
  bool power(PowerAction) override { add("power"); return false; }

  /** Everything since the last call. */
  std::string take() {
    std::string out;
    for (const auto& l : log) out += (out.empty() ? "" : "; ") + l;
    log.clear();
    return out;
  }
};

#define EXPECT_LOG(want) \
  do { \
    const std::string got = fx.take(); \
    check(got == (want), "log", __LINE__, "\n  got  " + got + "\n  want " + (want)); \
  } while (0)

const Console kLogin{1, false, false}, kUser{1, true, false}, kLocked{1, true, true};
AgentMessage desk(bool secure) { return {.kind = AgentMessage::Kind::desk, .secure = secure}; }
HostMessage text(HostMessage::Kind k, const char* blob) { return {.kind = k, .text = blob}; }

void testCoordinator() {
  using Kind = HostMessage::Kind;
  constexpr uint64_t start = 1'000'000;
  {
    // From the start of Windows through the sign-in to the desktop of the user.
    Fake fx;
    Coordinator c(fx, "3.0.0", "settings");
    c.tick(start);
    EXPECT_LOG("");
    c.console(kLogin);
    EXPECT_LOG("start agent 1; start prelogin");
    c.agentOpened();
    c.agentMessage(desk(true), {});
    c.hostOpened(1, Role::prelogin, 0);
    EXPECT_LOG("1 store settings; 1 takeover; agent watch off secure; 1 state login active");
    CHECK(c.frameTarget() == 0);
    c.hostMessage(1, {.kind = Kind::watch, .on = true});
    EXPECT_LOG("agent watch on secure");
    CHECK(c.frameTarget() == 1);
    c.hostMessage(1, text(Kind::store, "settings, one code used"));
    CHECK(fx.saved == "settings, one code used");
    c.hostMessage(1, {.kind = Kind::sas});
    c.hostMessage(1, {.kind = Kind::sas});
    EXPECT_LOG("sas");
    c.console(kUser);
    c.agentMessage(desk(false), {});
    EXPECT_LOG("1 state secure active; 1 state user active");
    c.tick(start + 20'000);
    c.hostOpened(2, Role::app, 1);
    EXPECT_LOG("2 store settings, one code used; 1 standdown app; 2 state user");
    c.hostMessage(2, text(Kind::store, "settings of the app"));
    EXPECT_LOG("");
    c.hostMessage(1, text(Kind::store, "two codes used"));
    EXPECT_LOG("2 store two codes used");
    c.hostMessage(1, text(Kind::handoff, "sessions"));
    EXPECT_LOG("");
    c.hostClosed(1);
    EXPECT_LOG("agent release; stop prelogin; 2 handoff sessions; 2 takeover; agent watch off; 2 state user active");
    c.preloginExited();
    EXPECT_LOG("");
    // Locking keeps the same host in charge.
    c.console(kLocked);
    c.agentMessage(desk(true), {});
    EXPECT_LOG("2 state lock active");
    c.tick(start + 200'000);
    EXPECT_LOG("");
    // A prompt of UAC.
    c.console(kUser);
    c.agentMessage(desk(true), {});
    EXPECT_LOG("2 state secure active");
  }
  {
    // A sign-in host that ignores the request to leave.
    Fake fx;
    Coordinator c(fx, "3.0.0", "s");
    c.tick(start);
    c.console(kLogin);
    c.hostOpened(1, Role::prelogin, 0);
    c.console(kUser);
    c.hostOpened(2, Role::app, 1);
    fx.take();
    c.tick(start + 4'900);
    EXPECT_LOG("");
    c.tick(start + 5'000);
    EXPECT_LOG("stop prelogin; 1 closed; 2 takeover; 2 state user active");
    c.hostClosed(1);
    EXPECT_LOG("");
  }
  {
    // No JRYDesk on the desktop: the sign-in host sees nothing there and leaves after a while.
    Fake fx;
    Coordinator c(fx, "3.0.0", "s");
    c.tick(start);
    c.console(kLogin);
    c.hostOpened(1, Role::prelogin, 0);
    c.console(kUser);
    c.tick(start + 1);
    fx.take();
    c.tick(start + 80'000);
    EXPECT_LOG("");
    c.tick(start + 90'001);
    EXPECT_LOG("1 standdown absent");
    c.hostClosed(1);
    EXPECT_LOG("stop prelogin");
    c.tick(start + 300'000);
    EXPECT_LOG("");
    c.console(kLocked);
    EXPECT_LOG("start prelogin");
  }
  {
    // A recovery code was used at the sign-in screen and Windows restarted: the app still has to hear of it, once.
    Fake fx;
    Coordinator c(fx, "3.0.0", "one code used");
    c.tick(start);
    c.console(kUser);
    fx.take();
    c.hostOpened(1, Role::app, 1);
    EXPECT_LOG("1 store one code used; 1 takeover; 1 state user active");
    c.hostMessage(1, text(Kind::store, "settings of the app"));
    c.hostClosed(1);
    c.hostOpened(2, Role::app, 1);
    EXPECT_LOG("2 takeover; 2 state user active");
  }
  {
    // Nothing was ever stored: no sign-in host.
    Fake fx;
    Coordinator c(fx, "3.0.0", "");
    c.tick(start);
    c.console(kLogin);
    EXPECT_LOG("start agent 1");
  }
  {
    // A JRYDesk that restarts while the computer is locked.
    Fake fx;
    Coordinator c(fx, "3.0.0", "s");
    c.tick(start);
    c.console(kLocked);
    fx.take();
    c.hostOpened(1, Role::app, 1);
    EXPECT_LOG("1 store s; stop prelogin; 1 takeover; 1 state lock active");
    c.hostClosed(1);
    c.tick(start + 9'000);
    EXPECT_LOG("");
    c.hostOpened(2, Role::app, 1);
    EXPECT_LOG("2 takeover; 2 state lock active");
    c.hostClosed(2);
    c.tick(start + 19'000);
    EXPECT_LOG("start prelogin");
  }
  {
    // Two sessions of one user; only the one at the screen is in charge. A reconnect replaces the old connection.
    Fake fx;
    Coordinator c(fx, "3.0.0", "s");
    c.tick(start);
    c.console(kUser);
    c.agentOpened();
    c.hostOpened(1, Role::app, 1);
    c.hostOpened(2, Role::app, 2);
    fx.take();
    c.hostMessage(2, {.kind = Kind::input, .text = "AAAA"});
    c.hostMessage(2, {.kind = Kind::sas});
    c.hostMessage(2, {.kind = Kind::power});
    c.hostMessage(2, text(Kind::handoff, "stolen"));
    EXPECT_LOG("");
    c.hostMessage(1, {.kind = Kind::input, .text = "AAAA"});
    EXPECT_LOG("agent input");
    c.console({2, true, false});
    EXPECT_LOG("stop agent; start agent 2; 1 standdown session; 2 takeover; 1 state user; 2 state user active");
    c.hostMessage(1, text(Kind::handoff, "sessions"));
    EXPECT_LOG("2 handoff sessions");
    c.hostMessage(1, {.kind = Kind::input, .text = "AAAA"});
    EXPECT_LOG("");
    c.hostOpened(3, Role::app, 2);
    EXPECT_LOG("2 standdown replaced; 2 closed; 3 takeover; 3 state user active");
    c.hostClosed(2);
    EXPECT_LOG("");
    c.hostMessage(3, {.kind = Kind::input, .text = "AAAA"});
    c.hostMessage(3, {.kind = Kind::power});
    EXPECT_LOG("3 inputFailed; power; 3 failed");
  }
  {
    // Black screens belong to the JRYDesk in charge and never outlive it.
    Fake fx;
    Coordinator c(fx, "3.0.0", "s");
    const auto on = [](uint32_t id) { return HostMessage{.kind = Kind::privacy, .on = true, .names = {"x"}, .id = id}; };
    const auto news = [&](uint32_t id, const char* what, bool covered) {
      c.agentMessage({.kind = AgentMessage::Kind::privacy, .id = id, .covered = covered}, message("privacy", {{"id", id}, {"what", what}}));
    };
    c.tick(start);
    c.console(kUser);
    c.hostOpened(1, Role::app, 1);
    c.hostOpened(2, Role::app, 2);
    fx.take();
    c.hostMessage(1, on(1));
    EXPECT_LOG("1 privacy 1 refused");
    c.agentOpened();
    fx.take();
    c.hostMessage(2, on(1));
    EXPECT_LOG("");
    c.hostMessage(1, on(2));
    news(2, "on", true);
    news(2, "exit", true);
    EXPECT_LOG("agent privacy 2 on; 1 privacy 2 on; 1 privacy 2 exit");
    c.hostMessage(1, {.kind = Kind::privacy, .on = false, .id = 2});
    news(2, "gone", false);
    c.hostMessage(1, on(3));
    news(2, "on", true);
    EXPECT_LOG("agent privacy 2 off; agent privacy 3 on");
    news(3, "gone", false);
    news(3, "gone", false);
    EXPECT_LOG("1 privacy 3 gone");
    c.hostMessage(1, on(4));
    c.agentClosed();
    EXPECT_LOG("agent privacy 4 on; 1 privacy 4 gone");
    c.tick(start + 1'000);
    c.agentOpened();
    c.hostMessage(1, on(5));
    fx.take();
    c.hostClosed(1);
    EXPECT_LOG("agent release; 2 state user");
    news(5, "on", true);
    EXPECT_LOG("");
    c.hostOpened(3, Role::app, 1);
    c.hostMessage(3, on(6));
    fx.take();
    c.console({2, true, false});
    EXPECT_LOG("stop agent; 3 privacy 6 gone; start agent 2; 3 standdown session; 2 takeover; 2 state user active; 3 state user");
  }
  {
    // Nor may the sign-in host black out the screen.
    Fake fx;
    Coordinator c(fx, "3.0.0", "s");
    c.tick(start);
    c.console(kLogin);
    c.agentOpened();
    c.hostOpened(1, Role::prelogin, 0);
    fx.take();
    c.hostMessage(1, {.kind = Kind::privacy, .on = true, .id = 1});
    EXPECT_LOG("");
  }
  {
    // Agent and sign-in host that keep dying are started less and less often.
    Fake fx;
    Coordinator c(fx, "3.0.0", "s");
    c.tick(start);
    c.console(kLogin);
    int agents = 0, hosts = 0;
    for (uint64_t t = 0; t < 600'000; t += 100) {
      for (const auto& l : std::exchange(fx.log, {})) {
        if (l == "start agent 1") agents++, c.agentClosed();
        if (l == "start prelogin") hosts++, c.preloginExited();
      }
      c.tick(start + t);
    }
    CHECK_FOR(agents > 100 && agents < 140, std::to_string(agents));
    CHECK_FOR(hosts > 10 && hosts < 20, std::to_string(hosts));
  }
}
}  // namespace

int runUnitTests(const std::wstring& vectors) {
  const auto bytes = readFile(vectors, 10'000'000);
  const auto v = Json::parse({reinterpret_cast<const char*>(bytes.data()), bytes.size()});
  CHECK(v.has_value());
  testJson();
  if (v) testVectors(*v);
  testPrivacyReport();
  testBase64();
  testNv12();
  testPointer();
  testPaths();
  testSecurity();
  testFiles();
  testClosedFolder();
  testExitCodes();
  testChannel();
  testCoordinator();
  print("%d checks, %d failed\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
