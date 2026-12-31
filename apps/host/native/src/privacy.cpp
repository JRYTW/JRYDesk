// The role `privacy`: runs as the user. Covers every monitor with black that captures do not see, and swallows what is
// typed and clicked at the computer itself. Lines of JSON: `show{names}` comes in on stdin; `on{above, touch}`, `exit`
// and `refused{reason}` go out on stdout. When stdin closes or the parent ends, everything is undone at once.
// With UIAccess, which only the service can give (PrivacyChild), the windows lie above everything on the desktop, the
// hooks also work while a program with administrator rights has the focus, and touch and pen are blocked too.
#include "base.h"

#include <magnification.h>
#include <tlhelp32.h>

#include <algorithm>
#include <atomic>
#include <bitset>
#include <mutex>
#include <thread>

#include "../protocol.h"
#include "privacy.h"
#include "roles.h"

namespace {
constexpr wchar_t kClass[] = L"JRYDeskPrivacy";
constexpr DWORD kFirstBuild = 19041;  // Windows 10 2004: before it, excluded windows appear black in captures.
constexpr ULONGLONG kHoldMs = 3'000;
/** JRYDesk ends the sessions and then this process. The way out must also work when JRYDesk hangs. */
constexpr ULONGLONG kExitMs = 2'000;
constexpr DWORD kRehookMs = 2'000;
constexpr size_t kMaxLine = 16 * 1024;
constexpr UINT kNames = WM_APP, kLayout = WM_APP + 1;

/** The windows and hooks vanish with the process, so this is always the quickest and safest way out. */
[[noreturn]] void leave(UINT code) {
  // Windows shows the pointer again when the process that hid it is gone; at an ordinary end it need not come to that.
  if (code == 0 && MagInitialize()) MagShowSystemCursor(TRUE);
  TerminateProcess(GetCurrentProcess(), code);
  __assume(0);
}

void say(const Json& m) {
  static std::mutex mutex;
  const std::lock_guard lock(mutex);
  const std::string line = m.dump() + "\n";
  DWORD n;
  if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), line.data(), static_cast<DWORD>(line.size()), &n, nullptr)) leave(1);
}

[[noreturn]] void refuse(const char* reason) {
  say(message("refused", {{"reason", reason}}));
  leave(2);
}

// ------------------------------------------------------------------ input

#ifdef JRYDESK_TEST
/** The test build takes injected events with this mark for real ones; a build machine has no hands. */
constexpr ULONG_PTR kPretendLocal = 0x504C4F43;
#endif

bool isLocal(bool injected, [[maybe_unused]] ULONG_PTR extra) {
#ifdef JRYDESK_TEST
  if (extra == kPretendLocal) return true;
#endif
  return !injected;
}

/** Only the test build can leave the windows in captures, to prove with a picture what they lie above. */
bool canBePhotographed([[maybe_unused]] const std::wstring& names) {
#ifdef JRYDESK_TEST
  return names.find(L"photograph") != names.npos;
#else
  return false;
#endif
}

std::atomic<ULONGLONG> escSince = 0;
// Only the hook thread touches these. What was already down before the hooks came must be let go normally, or Windows
// would believe that it is held for ever.
std::bitset<512> swallowedKeys;
std::bitset<8> swallowedButtons;

LRESULT CALLBACK onKey(int code, WPARAM w, LPARAM l) {
  const auto& k = *reinterpret_cast<const KBDLLHOOKSTRUCT*>(l);
  if (code != HC_ACTION || !isLocal(k.flags & LLKHF_INJECTED, k.dwExtraInfo)) return CallNextHookEx(nullptr, code, w, l);
  const bool up = k.flags & LLKHF_UP;
  if (k.vkCode == VK_ESCAPE) {
    if (up) escSince = 0;
    else if (escSince == 0) escSince = GetTickCount64();
  }
  const size_t key = (k.scanCode & 0xFF) | (k.flags & LLKHF_EXTENDED ? 0x100 : 0);
  if (up && !swallowedKeys[key]) return CallNextHookEx(nullptr, code, w, l);
  swallowedKeys[key] = !up;
  return 1;
}

LRESULT CALLBACK onMouse(int code, WPARAM w, LPARAM l) {
  const auto& m = *reinterpret_cast<const MSLLHOOKSTRUCT*>(l);
  if (code != HC_ACTION || !isLocal(m.flags & LLMHF_INJECTED, m.dwExtraInfo)) return CallNextHookEx(nullptr, code, w, l);
  int button = -1;
  bool up = false;
  switch (w) {
    case WM_LBUTTONUP: up = true; [[fallthrough]];
    case WM_LBUTTONDOWN: button = 0; break;
    case WM_RBUTTONUP: up = true; [[fallthrough]];
    case WM_RBUTTONDOWN: button = 1; break;
    case WM_MBUTTONUP: up = true; [[fallthrough]];
    case WM_MBUTTONDOWN: button = 2; break;
    case WM_XBUTTONUP: up = true; [[fallthrough]];
    case WM_XBUTTONDOWN: button = 2 + HIWORD(m.mouseData); break;
  }
  if (button < 0 || button > 7) return 1;
  if (up && !swallowedButtons[button]) return CallNextHookEx(nullptr, code, w, l);
  swallowedButtons[button] = !up;
  return 1;
}

/** A thread of its own that never does anything slow, because Windows drops hooks that answer late. */
void hookThread(HANDLE ready) {
  SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
  HHOOK keys = nullptr, mouse = nullptr;
  const auto hook = [&] {
    // Windows does not tell when it has dropped a hook, so they are renewed; the new one is in place before the old one goes.
    const HHOOK k = SetWindowsHookExW(WH_KEYBOARD_LL, onKey, GetModuleHandleW(nullptr), 0);
    const HHOOK m = SetWindowsHookExW(WH_MOUSE_LL, onMouse, GetModuleHandleW(nullptr), 0);
    if (!k || !m) refuse("input");
    if (keys) UnhookWindowsHookEx(keys);
    if (mouse) UnhookWindowsHookEx(mouse);
    keys = k;
    mouse = m;
  };
  hook();
  SetEvent(ready);
  SetTimer(nullptr, 0, kRehookMs, nullptr);
  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    if (msg.message == WM_TIMER) hook();
  }
  leave(1);
}

// ---------------------------------------------------------------- windows

std::vector<HWND> covers;
std::wstring who;
bool uiAccess = false;
/** All touch and pen input goes to the first cover, which ignores it. */
bool touchTaken = false;

bool hasUiAccess() {
  HANDLE raw = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) return false;
  const Handle token = own(raw);
  DWORD on = 0, size;
  return GetTokenInformation(token.get(), TokenUIAccess, &on, sizeof on, &size) && on != 0;
}

void paint(HWND window) {
  PAINTSTRUCT ps;
  const HDC dc = BeginPaint(window, &ps);
  RECT all;
  GetClientRect(window, &all);
  drawCover(dc, all, static_cast<int>(GetDpiForWindow(window)), who);
  EndPaint(window, &ps);
}

BOOL CALLBACK addRect(HMONITOR, HDC, LPRECT r, LPARAM out) {
  reinterpret_cast<std::vector<RECT>*>(out)->push_back(*r);
  return TRUE;
}

/** One cover for each monitor. New ones are excluded from captures before they show for the first time. */
void layout() {
  std::vector<RECT> monitors;
  EnumDisplayMonitors(nullptr, nullptr, addRect, reinterpret_cast<LPARAM>(&monitors));
  while (covers.size() > monitors.size()) {
    DestroyWindow(covers.back());
    covers.pop_back();
  }
  while (covers.size() < monitors.size()) {
    // Transparent for the mouse, so that remote clicks reach the windows below. A layered window is needed for that.
    const HWND w = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TRANSPARENT, kClass, L"JRYDesk", WS_POPUP,
                                   0, 0, 0, 0, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    const DWORD wanted = canBePhotographed(who) ? WDA_NONE : WDA_EXCLUDEFROMCAPTURE;
    DWORD affinity = 0;
    if (!w || !SetLayeredWindowAttributes(w, 0, 255, LWA_ALPHA) || !SetWindowDisplayAffinity(w, wanted) ||
        !GetWindowDisplayAffinity(w, &affinity) || affinity != wanted) {
      refuse("capture");
    }
    covers.push_back(w);
    // Remote input is mouse and keyboard only, so nothing of it is lost. Windows allows this with UIAccess only.
    if (uiAccess && covers.size() == 1) {
      const BOOL touch = RegisterPointerInputTarget(w, PT_TOUCH), pen = RegisterPointerInputTarget(w, PT_PEN);
      touchTaken = touch && pen;
    }
  }
  for (size_t i = 0; i < covers.size(); i++) {
    const RECT& r = monitors[i];
    SetWindowPos(covers[i], HWND_TOPMOST, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE | SWP_SHOWWINDOW);
  }
}

/** Only what the screen itself shows of the pointer: programs still see it, and so does the picture for the remote side. */
void hidePointer() {
  static const bool ready = MagInitialize();
  if (ready) MagShowSystemCursor(FALSE);
}

void repaint() {
  for (const HWND w : covers) InvalidateRect(w, nullptr, FALSE);
}

LRESULT CALLBACK onWindow(HWND window, UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case WM_PAINT: paint(window); return 0;
    case WM_ERASEBKGND: return 1;
    case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
    case WM_CLOSE: return 0;
    // Not to DefWindowProc, which would turn touch into mouse input.
    case WM_POINTERDOWN:
    case WM_POINTERUPDATE:
    case WM_POINTERUP:
    case WM_POINTERENTER:
    case WM_POINTERLEAVE:
    case WM_POINTERCAPTURECHANGED:
    case WM_TOUCH: return 0;
    // Posted, so that the windows are not changed while Windows is still telling them about the change.
    case WM_DISPLAYCHANGE:
    case WM_DPICHANGED: PostThreadMessageW(GetCurrentThreadId(), kLayout, 0, 0); return 0;
    default: return DefWindowProcW(window, m, w, l);
  }
}

// ------------------------------------------------------------- the parent

std::optional<std::wstring> namesFrom(std::string_view line) {
  const auto j = Json::parse(line);
  const Json* t = j ? j->get("t") : nullptr;
  const Json* names = j ? j->get("names") : nullptr;
  if (!t || !t->string() || *t->string() != "show" || !names || !names->array()) return std::nullopt;
  std::wstring out;
  for (size_t i = 0; i < std::min<size_t>(names->array()->size(), 5); i++) {
    const std::string* s = (*names->array())[i].string();
    const std::wstring name = s ? displayName(wide(*s)) : L"";
    if (!name.empty()) out += (out.empty() ? L"「" : L"、「") + name + L"」";
  }
  return out.empty() ? L"另一台裝置" : out;
}

/** One line from stdin; ends the process when there is none. */
std::string readLine() {
  static std::string buffer;
  for (;;) {
    if (const size_t end = buffer.find('\n'); end != buffer.npos) {
      std::string line = buffer.substr(0, end);
      buffer.erase(0, end + 1);
      return line;
    }
    char part[1024];
    DWORD n = 0;
    if (buffer.size() > kMaxLine || !ReadFile(GetStdHandle(STD_INPUT_HANDLE), part, sizeof part, &n, nullptr) || n == 0) leave(0);
    buffer.append(part, n);
  }
}

/** The process that started this one, or null when it is gone and its number may belong to another. */
Handle openParent() {
  const Handle all = own(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  PROCESSENTRY32W e{};
  e.dwSize = sizeof e;
  for (BOOL ok = all && Process32FirstW(all.get(), &e); ok; ok = Process32NextW(all.get(), &e)) {
    if (e.th32ProcessID != GetCurrentProcessId()) continue;
    Handle parent = own(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, e.th32ParentProcessID));
    FILETIME mine, theirs, x;
    if (parent && GetProcessTimes(parent.get(), &theirs, &x, &x, &x) && GetProcessTimes(GetCurrentProcess(), &mine, &x, &x, &x) &&
        CompareFileTime(&theirs, &mine) <= 0) {
      return parent;
    }
    break;
  }
  return nullptr;
}

DWORD build() {
  using RtlGetVersion = LONG(WINAPI*)(OSVERSIONINFOW*);
  OSVERSIONINFOW v{};
  v.dwOSVersionInfoSize = sizeof v;
  const auto get = reinterpret_cast<RtlGetVersion>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion"));
  return get && get(&v) == 0 ? v.dwBuildNumber : 0;
}
}  // namespace

void drawCover(HDC dc, const RECT& all, int dpi, const std::wstring& names) {
  FillRect(dc, &all, static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH)));
  SetBkMode(dc, TRANSPARENT);
  const std::wstring first = L"這台電腦正由" + names + L"遠端使用";
  const struct { const wchar_t* text; int size; COLORREF color; } lines[] = {
      {first.c_str(), dpi * 28 / 96, RGB(235, 235, 235)},
      {L"按住 Esc 3 秒即可結束連線", dpi * 20 / 96, RGB(170, 170, 170)},
  };
  int y = all.bottom / 2 - dpi * 40 / 96;
  for (const auto& l : lines) {
    const HFONT font = CreateFontW(-l.size, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                   CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Microsoft JhengHei UI");
    const HGDIOBJ old = SelectObject(dc, font);
    SetTextColor(dc, l.color);
    RECT r{all.right / 10, y, all.right - all.right / 10, all.bottom};
    y += DrawTextW(dc, l.text, -1, &r, DT_CENTER | DT_WORDBREAK | DT_NOPREFIX) + dpi * 12 / 96;
    SelectObject(dc, old);
    DeleteObject(font);
  }
}

int runPrivacy(const Args& args) {
  // No crash dialog and no crash report may keep a dead process and its black windows on the screen.
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  SetUnhandledExceptionFilter([](EXCEPTION_POINTERS*) -> LONG { leave(3); });

  const auto first = namesFrom(readLine());
  if (!first) refuse("usage");
  who = *first;
  if (build() < kFirstBuild) refuse("unsupported");
  uiAccess = hasUiAccess();
  // The agent is a SYSTEM process, which a user cannot watch; its job object does the same.
  const bool byAgent = args.size() == 1 && args[0] == L"--service";
  static const Handle parent = byAgent ? nullptr : openParent();
  HANDLE wait = nullptr;
  if (!byAgent && (!parent || !RegisterWaitForSingleObject(&wait, parent.get(), [](void*, BOOLEAN) { leave(0); }, nullptr, INFINITE, WT_EXECUTEONLYONCE))) refuse("parent");

  const DWORD mainThread = GetCurrentThreadId();
  MSG msg;
  PeekMessageW(&msg, nullptr, 0, 0, PM_NOREMOVE);
  std::thread([mainThread] {
    for (;;) {
      if (auto names = namesFrom(readLine())) {
        auto* text = new std::wstring(std::move(*names));
        if (!PostThreadMessageW(mainThread, kNames, 0, reinterpret_cast<LPARAM>(text))) delete text;
      }
    }
  }).detach();

  WNDCLASSW c{};
  c.lpfnWndProc = onWindow;
  c.hInstance = GetModuleHandleW(nullptr);
  c.lpszClassName = kClass;
  c.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  RegisterClassW(&c);

  const Handle ready = own(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  std::thread(hookThread, ready.get()).detach();
  if (WaitForSingleObject(ready.get(), 5'000) != WAIT_OBJECT_0) refuse("input");
  layout();
  hidePointer();
  say(message("on", {{"above", uiAccess}, {"touch", touchTaken}}));

  SetTimer(nullptr, 0, 100, nullptr);
  ULONGLONG reported = 0;
  for (int ticks = 0; GetMessageW(&msg, nullptr, 0, 0) > 0;) {
    if (msg.hwnd) {
      DispatchMessageW(&msg);
    } else if (msg.message == kNames) {
      const std::unique_ptr<std::wstring> text(reinterpret_cast<std::wstring*>(msg.lParam));
      who = *text;
      repaint();
    } else if (msg.message == kLayout) {
      layout();
      repaint();
    } else if (msg.message == WM_TIMER) {
      const ULONGLONG since = escSince, now = GetTickCount64();
      if (reported != 0) {
        if (now - reported >= kExitMs) leave(0);
      } else if (since != 0 && now - since >= kHoldMs) {
        say(message("exit"));
        reported = now;
      }
      // Stay above windows that became topmost later.
      if (++ticks % 5 == 0) {
        layout();
        hidePointer();
      }
    }
  }
  leave(1);
}
