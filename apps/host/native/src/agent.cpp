// The role `agent`: SYSTEM in the session at the screen. Follows the input desktop, sends pictures and injects input.
#include "base.h"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <map>
#include <mutex>
#include <set>
#include <thread>

#include "capture.h"
#include "channel.h"
#include "privacy.h"
#include "roles.h"
#include "security.h"

namespace {
constexpr DWORD kDesktopPollMs = 50;
constexpr DWORD kTickMs = 15;
constexpr ULONGLONG kFrameMs = 33;

struct DesktopCloser {
  using pointer = HDESK;
  void operator()(HDESK h) const { CloseDesktop(h); }
};
using Desktop = std::unique_ptr<HDESK, DesktopCloser>;

struct InputDesktop {
  Desktop handle;
  std::wstring name;
};

/** The desktop that shows on the screen and gets the input. */
InputDesktop openInputDesktop() {
  InputDesktop d{Desktop(OpenInputDesktop(0, FALSE, MAXIMUM_ALLOWED)), {}};
  wchar_t name[64];
  DWORD size;
  if (d.handle && GetUserObjectInformationW(d.handle.get(), UOI_NAME, name, sizeof name, &size)) d.name = name;
  return d;
}

bool isSecure(const std::wstring& desktop) { return desktop != L"Default"; }

class Agent {
 public:
  explicit Agent(HANDLE pipe)
      : channel_(pipe, false), privacy_([this](const Json& m) { channel_.send(m); }) {}

  int run() {
    std::thread reader([this] { read(); });
    std::thread input([this] { inject(); });
    follow();
    reader.join();
    input.join();
    return 0;
  }

 private:
  void read() {
    while (const auto m = channel_.read()) {
      const auto j = m->type == kJson ? Json::parse(m->json()) : std::nullopt;
      const Json* t = j ? j->get("t") : nullptr;
      if (!t || !t->string()) continue;
      const auto parsed = parseHostMessage(m->json());
      if (*t->string() == "release") privacy_.hide();
      if (!parsed || parsed->kind != HostMessage::Kind::privacy) handle(*t->string(), *j, parsed);
      else if (parsed->on) privacy_.show(parsed->id, parsed->names);
      else privacy_.hide();
    }
    privacy_.hide();
    {
      const std::lock_guard lock(mutex_);
      ended_ = true;
    }
    wake_.notify_all();
  }

  void handle(const std::string& type, const Json& j, const std::optional<HostMessage>& m) {
    const std::lock_guard lock(mutex_);
    if (type == "release") {
      jobs_.push_back({});
      watching_ = false;
    } else if (type == "watch") {
      const Json* secureOnly = j.get("secureOnly");
      if (!m || !secureOnly || !secureOnly->boolean()) return;
      secureOnly_ = *secureOnly->boolean();
      watching_ = m->on;
      wanted_ = m->screens;
      waiting_.clear();
      watchCount_++;
    } else if (m) {
      if (m->kind == HostMessage::Kind::next) waiting_.erase(m->screen);
      if (m->kind == HostMessage::Kind::input) {
        if (auto events = parseInput(m->text)) jobs_.push_back(std::move(*events));
      }
    }
    wake_.notify_all();
  }

  /** Main thread: notices every switch of desktop and every change of the monitors. */
  void follow() {
    std::wstring name;
    std::vector<Screen> screens;
    // Can only be closed once the thread that is on it has ended.
    Desktop shown;
    std::jthread capture;
    for (;;) {
      InputDesktop now = openInputDesktop();
      std::vector<Screen> list;
      const std::vector<Monitor> monitors = listMonitors();
      for (const Monitor& m : monitors) list.push_back(m.screen);
      // Windows can refuse for a moment in the middle of a switch.
      if (now.handle && !now.name.empty() && (now.name != name || list != screens)) {
        if (now.name != name) logLine(L"desktop %s", now.name.c_str());
        name = now.name;
        screens = list;
        const bool secure = isSecure(name);
        // A thread that has drawn or owns a window cannot change desktops, so each desktop gets a new one.
        if (capture.joinable()) {
          {
            const std::lock_guard lock(mutex_);
            capture.request_stop();
          }
          wake_.notify_all();
          capture.join();
        }
        // Only now, so that every picture after this message shows the new desktop.
        channel_.send(message("desk", {{"secure", secure}, {"screens", toJson(screens)}}));
        shown = std::move(now.handle);
        capture = std::jthread([this, desktop = shown.get(), monitors, secure](std::stop_token stop) {
          if (SetThreadDesktop(desktop)) grab(stop, monitors, secure);
          else logLine(L"cannot join the desktop: error %lu", GetLastError());
        });
      }
      std::unique_lock lock(mutex_);
      if (wake_.wait_for(lock, std::chrono::milliseconds(kDesktopPollMs), [this] { return ended_; })) return;
    }
  }

  void grab(std::stop_token stop, const std::vector<Monitor>& monitors, bool secure) {
    struct Source {
      std::unique_ptr<Grabber> grabber;
      ULONGLONG sentAt = 0;
      const wchar_t* method = L"";
    };
    std::vector<Source> sources;
    int watch = -1;
    POINT pointer{LONG_MIN, LONG_MIN};
    while (!stop.stop_requested()) {
      std::optional<std::vector<uint32_t>> wanted;
      std::set<uint32_t> waiting;
      bool restart;
      {
        std::unique_lock lock(mutex_);
        const auto active = [&] { return watching_ && (secure || !secureOnly_); };
        if (!active()) {
          sources.clear();
          watch = -1;
          wake_.wait(lock, [&] { return ended_ || stop.stop_requested() || active(); });
          if (ended_ || stop.stop_requested()) return;
        }
        restart = watch != watchCount_;
        watch = watchCount_;
        wanted = wanted_;
        waiting = waiting_;
      }
      if (restart) {
        // Also makes sure that the first picture is sent even when nothing moves.
        sources.clear();
        for (const Monitor& m : monitors) {
          if (!wanted || std::find(wanted->begin(), wanted->end(), m.screen.id) != wanted->end()) sources.push_back({std::make_unique<Grabber>(m)});
        }
        pointer = {LONG_MIN, LONG_MIN};
      }

      CURSORINFO cursor{};
      cursor.cbSize = sizeof cursor;
      if (GetCursorInfo(&cursor)) {
        revealPointer(cursor, secure, GetSystemMetrics(SM_MOUSEPRESENT) != 0);
        if (cursor.ptScreenPos.x != pointer.x || cursor.ptScreenPos.y != pointer.y) {
          pointer = cursor.ptScreenPos;
          channel_.send(message("cursor", {{"x", static_cast<int>(pointer.x)}, {"y", static_cast<int>(pointer.y)}}));
        }
      }
      for (Source& s : sources) {
        const uint32_t id = s.grabber->monitor().screen.id;
        const ULONGLONG now = GetTickCount64();
        if (waiting.contains(id) || now - s.sentAt < kFrameMs || !s.grabber->look(cursor)) continue;
        if (s.method != s.grabber->method()) logLine(L"screen %u through %s", id, s.method = s.grabber->method());
        const Payload p = s.grabber->frame();
        if (!p) continue;
        s.sentAt = now;
        {
          const std::lock_guard lock(mutex_);
          // A new `watch` starts from zero.
          if (watch != watchCount_ || !watching_) break;
          waiting_.insert(id);
        }
        channel_.send(kFrame, p);
      }
      Sleep(kTickMs);
    }
  }

  /** Has no windows, so it can move from desktop to desktop itself, right before each batch. */
  void inject() {
    Desktop current;
    std::wstring name;
    std::map<uint64_t, INPUT> held;
    for (;;) {
      std::vector<INPUT> events;
      bool secureOnly, last;
      {
        std::unique_lock lock(mutex_);
        wake_.wait(lock, [this] { return ended_ || !jobs_.empty(); });
        last = jobs_.empty();
        if (!last) {
          events = std::move(jobs_.front());
          jobs_.pop_front();
        }
        secureOnly = secureOnly_;
      }
      const bool release = events.empty();
      if (release) {
        for (const auto& [key, up] : held) events.push_back(up);
        held.clear();
      }
      if (!events.empty()) {
        InputDesktop now = openInputDesktop();
        if (now.handle && now.name != name && SetThreadDesktop(now.handle.get())) {
          current = std::move(now.handle);
          name = now.name;
        }
        const bool allowed = now.name == name && (isSecure(name) || !secureOnly || release);
        if (!allowed || SendInput(static_cast<UINT>(events.size()), events.data(), sizeof(INPUT)) != events.size()) {
          channel_.send(message("inputFailed"));
        }
        if (!release && allowed) {
          for (const INPUT& e : events) remember(held, e);
        }
      }
      if (last) return;
    }
  }

  /** Keeps the matching release for everything that is held down. */
  static void remember(std::map<uint64_t, INPUT>& held, const INPUT& e) {
    if (e.type == INPUT_KEYBOARD) {
      INPUT up = e;
      up.ki.dwFlags |= KEYEVENTF_KEYUP;
      const uint64_t key = 1ull << 32 | static_cast<uint64_t>(up.ki.dwFlags & ~KEYEVENTF_KEYUP) << 33 | static_cast<uint32_t>(e.ki.wVk) << 16 | e.ki.wScan;
      if (e.ki.dwFlags & KEYEVENTF_KEYUP) held.erase(key);
      else held[key] = up;
      return;
    }
    static constexpr DWORD buttons[][2] = {{MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP}, {MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP}, {MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP}};
    for (const auto& [down, up] : buttons) {
      if (e.mi.dwFlags & up) held.erase(up);
      if (e.mi.dwFlags & down) {
        INPUT i{.type = INPUT_MOUSE};
        i.mi.dwFlags = up;
        held[up] = i;
      }
    }
  }

  Channel channel_;
  PrivacyChild privacy_;
  std::mutex mutex_;
  std::condition_variable wake_;
  bool ended_ = false;
  bool watching_ = false, secureOnly_ = true;
  std::optional<std::vector<uint32_t>> wanted_;
  /** Screens whose last picture has not been taken yet. */
  std::set<uint32_t> waiting_;
  int watchCount_ = 0;
  /** Batches of input; an empty one lets go of everything. */
  std::deque<std::vector<INPUT>> jobs_;
};
}  // namespace

int runAgent(const Args& args) {
  if (args.size() != 1 || currentUser() != kSystemSid) return 1;
  openLog(L"agent");
  const Handle pipe = own(CreateFileW(args[0].c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
                                      FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
  if (!pipe || ownerOf(pipe.get(), false) != kSystemSid) {
    logLine(L"no service: error %lu", GetLastError());
    return 1;
  }
  // Without going through destructors, because a thread can still be waiting for the last words of the privacy role.
  ExitProcess(static_cast<UINT>(Agent(pipe.get()).run()));
}
