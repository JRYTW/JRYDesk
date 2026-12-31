// What the tests on GitHub's machines need beside the real program. Copied to JRYDesk.exe it plays the sign-in host.
#include "../src/base.h"

#include <dwmapi.h>
#include <winioctl.h>

#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <thread>

#include "../protocol.h"
#include "../src/capture.h"
#include "../src/channel.h"
#include "../src/privacy.h"
#include "../src/roles.h"
#include "../src/safefs.h"
#include "../src/security.h"
#include "test.h"

#pragma comment(lib, "dwmapi.lib")

void print(const char* format, ...) {
  char text[8192];
  va_list args;
  va_start(args, format);
  const int n = _vsnprintf_s(text, _TRUNCATE, format, args);
  va_end(args);
  DWORD written;
  WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), text, static_cast<DWORD>(n < 0 ? strlen(text) : static_cast<size_t>(n)), &written, nullptr);
}

bool makeJunction(const std::wstring& link, const std::wstring& target) {
  struct {
    DWORD tag;
    WORD size, reserved, nameOffset, nameLength, printOffset, printLength;
    wchar_t path[600];
  } data{};
  const std::wstring real = L"\\??\\" + target;
  if (real.size() > 500 || (!CreateDirectoryW(link.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS)) return false;
  const Handle h = own(CreateFileW(link.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
  data.tag = IO_REPARSE_TAG_MOUNT_POINT;
  data.nameLength = static_cast<WORD>(real.size() * 2);
  data.printOffset = static_cast<WORD>(data.nameLength + 2);
  data.size = static_cast<WORD>(8 + data.nameLength + 4);
  real.copy(data.path, real.size());
  DWORD n;
  return h && DeviceIoControl(h.get(), FSCTL_SET_REPARSE_POINT, &data, 8u + data.size, nullptr, 0, &n, nullptr);
}

namespace {
/** Whether this process may open the pipe; prints the error code. */
int probe(const std::wstring& pipe) {
  const Handle h = own(CreateFileW(pipe.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
  const DWORD error = h ? 0 : GetLastError();
  print("open as %s: %lu\n", utf8(currentUser()).c_str(), error);
  return static_cast<int>(error);
}

/**
 * Starts a program with the rights it has after UAC: those of an administrator, but the ones to back up, restore, load
 * drivers and so on are switched off. The machines of the tests have them on, and programs inherit that.
 */
int afterUac(const Args& args) {
  HANDLE raw = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &raw)) return 1;
  const Handle token = own(raw);
  if (!AdjustTokenPrivileges(token.get(), TRUE, nullptr, 0, nullptr, nullptr)) return 1;
  for (const wchar_t* name : {SE_CHANGE_NOTIFY_NAME, SE_IMPERSONATE_NAME, SE_CREATE_GLOBAL_NAME}) enablePrivilege(name);
  STARTUPINFOW si{};
  si.cb = sizeof si;
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION pi{};
  std::wstring line = commandLine(args);
  if (!CreateProcessW(args[0].c_str(), line.data(), nullptr, nullptr, TRUE, 0, nullptr, nullptr, &si, &pi)) return 1;
  const Handle process = own(pi.hProcess), thread = own(pi.hThread);
  DWORD code = 1;
  WaitForSingleObject(process.get(), INFINITE);
  GetExitCodeProcess(process.get(), &code);
  return static_cast<int>(code);
}

/** What a user can do to the folder of printed files, as bits; 0 is right. */
int trap(const std::wstring& folder, const std::wstring& target) {
  int bad = 0;
  const std::wstring file = folder + L"\\output.pdf";
  const bool made = own(CreateFileW(file.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr)) != nullptr;
  if (!made || !DeleteFileW(file.c_str())) bad |= 1;
  if (DeleteFileW((folder + L"\\.keep").c_str())) bad |= 2;
  if (makeJunction(folder, target)) bad |= 4;
  if (RemoveDirectoryW(folder.c_str())) bad |= 8;
  print("the folder as %s: %d\n", utf8(currentUser()).c_str(), bad);
  return bad;
}

/** Whether another instance of the pipe can be added, which would let a program pretend to be the service. */
int squat(const std::wstring& pipe) {
  const Handle h = own(CreateNamedPipeW(pipe.c_str(), PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE, 4, 4096, 4096, 0, nullptr));
  const DWORD error = h ? 0 : GetLastError();
  print("add an instance: %lu\n", error);
  return static_cast<int>(error);
}

/** Runs `probe` with low integrity. */
int probeLow(const std::wstring& pipe) {
  HANDLE mine = nullptr, copy = nullptr;
  OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mine);
  DuplicateTokenEx(mine, TOKEN_ALL_ACCESS, nullptr, SecurityImpersonation, TokenPrimary, &copy);
  BYTE sid[SECURITY_MAX_SID_SIZE];
  DWORD size = sizeof sid;
  CreateWellKnownSid(WinLowLabelSid, nullptr, sid, &size);
  TOKEN_MANDATORY_LABEL label{{sid, SE_GROUP_INTEGRITY}};
  if (!SetTokenInformation(copy, TokenIntegrityLevel, &label, sizeof label + size)) return -1;
  STARTUPINFOW si{};
  si.cb = sizeof si;
  PROCESS_INFORMATION pi;
  std::wstring line = commandLine({modulePath(), L"probe", pipe});
  if (!CreateProcessAsUserW(copy, modulePath().c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi)) return -static_cast<int>(GetLastError());
  WaitForSingleObject(pi.hProcess, 10'000);
  DWORD code = STILL_ACTIVE;
  GetExitCodeProcess(pi.hProcess, &code);
  print("open with low integrity: %lu\n", code);
  return static_cast<int>(code);
}

BOOL CALLBACK describeCover(HWND w, LPARAM count) {
  wchar_t name[64];
  GetClassNameW(w, name, 64);
  if (std::wstring_view(name) != L"JRYDeskPrivacy") return TRUE;
  RECT r;
  GetWindowRect(w, &r);
  DWORD affinity = 0;
  GetWindowDisplayAffinity(w, &affinity);
  const LONG_PTR style = GetWindowLongPtrW(w, GWL_EXSTYLE);
  print("{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld,\"visible\":%s,\"topmost\":%s,\"clickThrough\":%s,\"excluded\":%s}\n", r.left, r.top, r.right - r.left, r.bottom - r.top,
        IsWindowVisible(w) ? "true" : "false", style & WS_EX_TOPMOST ? "true" : "false", style & WS_EX_TRANSPARENT ? "true" : "false", affinity == WDA_EXCLUDEFROMCAPTURE ? "true" : "false");
  ++*reinterpret_cast<int*>(count);
  return TRUE;
}

/** The covers of the privacy role as they are on the screen now; the exit code is their number. */
int covers() {
  int n = 0;
  EnumWindows(describeCover, reinterpret_cast<LPARAM>(&n));
  for (const Monitor& m : listMonitors()) print("{\"monitor\":%u,\"x\":%d,\"y\":%d,\"width\":%u,\"height\":%u}\n", m.screen.id, m.screen.x, m.screen.y, m.screen.width, m.screen.height);
  return n;
}

/** The pointer as programs see it, and whether the screen itself shows it: what a duplication of the screen says after it moved. */
int pointer() {
  CURSORINFO c{};
  c.cbSize = sizeof c;
  GetCursorInfo(&c);
  Microsoft::WRL::ComPtr<IDXGIFactory1> factory;
  Microsoft::WRL::ComPtr<IDXGIAdapter1> adapter;
  Microsoft::WRL::ComPtr<IDXGIOutput> output;
  Microsoft::WRL::ComPtr<IDXGIOutput1> output1;
  Microsoft::WRL::ComPtr<ID3D11Device> device;
  Microsoft::WRL::ComPtr<IDXGIOutputDuplication> duplication;
  int shown = -1;
  if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) {
    for (UINT a = 0; !duplication && factory->EnumAdapters1(a, adapter.ReleaseAndGetAddressOf()) == S_OK; a++) {
      if (adapter->EnumOutputs(0, output.ReleaseAndGetAddressOf()) != S_OK || FAILED(output.As(&output1)) ||
          FAILED(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, device.ReleaseAndGetAddressOf(), nullptr, nullptr))) continue;
      output1->DuplicateOutput(device.Get(), &duplication);
    }
  }
  for (int i = 0; duplication && i < 20; i++) {
    INPUT move{};
    move.type = INPUT_MOUSE;
    move.mi.dx = i % 2 ? 3 : -3;
    move.mi.dwFlags = MOUSEEVENTF_MOVE;
    SendInput(1, &move, sizeof move);
    DXGI_OUTDUPL_FRAME_INFO info{};
    Microsoft::WRL::ComPtr<IDXGIResource> frame;
    if (duplication->AcquireNextFrame(50, &info, &frame) != S_OK) continue;
    if (info.LastMouseUpdateTime.QuadPart != 0) shown = info.PointerPosition.Visible ? 1 : 0;
    duplication->ReleaseFrame();
  }
  print("{\"flags\":%lu,\"shape\":%s,\"onScreen\":%d}\n", c.flags, c.hCursor ? "true" : "false", shown);
  return 0;
}

/** Integrity level of the process of a window, 0 when unknown. */
uint32_t integrity(DWORD pid) {
  const Handle process = own(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
  HANDLE raw = nullptr;
  if (!process || !OpenProcessToken(process.get(), TOKEN_QUERY, &raw)) return 0;
  const Handle token = own(raw);
  alignas(TOKEN_MANDATORY_LABEL) BYTE buffer[sizeof(TOKEN_MANDATORY_LABEL) + SECURITY_MAX_SID_SIZE];
  DWORD size;
  if (!GetTokenInformation(token.get(), TokenIntegrityLevel, buffer, sizeof buffer, &size)) return 0;
  return *GetSidSubAuthority(reinterpret_cast<TOKEN_MANDATORY_LABEL*>(buffer)->Label.Sid, 0);
}

/** `band` is the layer that Windows keeps the window in: 1 ordinary, 2 UIAccess, others for parts of Windows. */
void describeWindow(HWND w) {
  using GetWindowBand = BOOL(WINAPI*)(HWND, DWORD*);
  const auto bandOf = reinterpret_cast<GetWindowBand>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetWindowBand"));
  RECT r{};
  DWORD band = 0, pid = 0;
  GetWindowRect(w, &r);
  if (bandOf) bandOf(w, &band);
  GetWindowThreadProcessId(w, &pid);
  wchar_t cls[128] = L"", title[128] = L"", exe[MAX_PATH] = L"";
  GetClassNameW(w, cls, 128);
  InternalGetWindowText(w, title, 128);
  DWORD length = MAX_PATH;
  const Handle process = own(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
  if (process) QueryFullProcessImageNameW(process.get(), 0, exe, &length);
  const std::wstring path = exe;
  const Json line = Json::Object{{"class", utf8(cls)}, {"title", utf8(title)}, {"exe", utf8(path.substr(path.find_last_of(L'\\') + 1))}, {"pid", uint32_t{pid}}, {"band", uint32_t{band}},
                                 {"level", integrity(pid)}, {"x", static_cast<int>(r.left)}, {"y", static_cast<int>(r.top)},
                                 {"width", static_cast<int>(r.right - r.left)}, {"height", static_cast<int>(r.bottom - r.top)}, {"foreground", w == GetForegroundWindow()}};
  print("%s\n", line.dump().c_str());
}

/** Every window that shows on the screen, the uppermost first. Windows leaves Start and the like out; see `under`. */
int stack() {
  int left = 3000;
  for (HWND w = GetTopWindow(nullptr); w && left > 0; w = GetWindow(w, GW_HWNDNEXT), left--) {
    RECT r{};
    DWORD cloaked = 0;
    GetWindowRect(w, &r);
    DwmGetWindowAttribute(w, DWMWA_CLOAKED, &cloaked, sizeof cloaked);
    if (IsWindowVisible(w) && !cloaked && r.right > r.left && r.bottom > r.top) describeWindow(w);
  }
  return left > 0 ? 0 : 1;
}

/** The window that a click at this place reaches, also Start; the covers let clicks through. */
int under(POINT p) {
  const HWND w = GetAncestor(WindowFromPoint(p), GA_ROOT);
  if (w) describeWindow(w);
  return w ? 0 : 1;
}

LRESULT CALLBACK onTarget(HWND w, UINT m, WPARAM wp, LPARAM lp) {
  if (m == WM_POINTERDOWN) print("touch\n");
  if (m == WM_LBUTTONDOWN) print("click\n");
  if (m == WM_KEYDOWN) print("key %u\n", static_cast<unsigned>(wp));
  return DefWindowProcW(w, m, wp, lp);
}

/** A topmost window that says what input it gets, until the process is ended. */
int target() {
  WNDCLASSW c{};
  c.lpfnWndProc = onTarget;
  c.hInstance = GetModuleHandleW(nullptr);
  c.lpszClassName = L"JRYDeskTarget";
  c.hbrBackground = static_cast<HBRUSH>(GetStockObject(WHITE_BRUSH));
  RegisterClassW(&c);
  const HWND w = CreateWindowExW(WS_EX_TOPMOST, c.lpszClassName, L"target", WS_POPUP | WS_VISIBLE, 200, 200, 400, 300, nullptr, nullptr, c.hInstance, nullptr);
  SetForegroundWindow(w);
  print("ready\n");
  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) DispatchMessageW(&msg);
  return 0;
}

/** Taps with a finger that Windows only imagines. */
int tap(LONG x, LONG y) {
  if (!InitializeTouchInjection(1, TOUCH_FEEDBACK_NONE)) return print("no touch injection: %lu\n", GetLastError()), 2;
  POINTER_TOUCH_INFO t{};
  t.pointerInfo.pointerType = PT_TOUCH;
  t.pointerInfo.ptPixelLocation = {x, y};
  t.touchMask = TOUCH_MASK_CONTACTAREA;
  t.rcContact = {x - 2, y - 2, x + 2, y + 2};
  t.pointerInfo.pointerFlags = POINTER_FLAG_DOWN | POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT;
  if (!InjectTouchInput(1, &t)) return print("touch refused: %lu\n", GetLastError()), 2;
  Sleep(50);
  t.pointerInfo.pointerFlags = POINTER_FLAG_UP;
  InjectTouchInput(1, &t);
  Sleep(300);
  return 0;
}

/** Sends input that the test build takes for that of a person at the computer (`local`) or for remote input (`remote`). */
int type(const Args& args) {
  const ULONG_PTR mark = args[0] == L"local" ? 0x504C4F43 : 0;
  INPUT i{};
  if (args[1] == L"move") {
    SetCursorPos(100, 100);
    i.type = INPUT_MOUSE;
    i.mi = {.dx = 30, .dy = 0, .mouseData = 0, .dwFlags = MOUSEEVENTF_MOVE, .time = 0, .dwExtraInfo = mark};
    SendInput(1, &i, sizeof i);
    Sleep(200);
    POINT p;
    GetCursorPos(&p);
    print("%ld\n", p.x);
    return p.x == 100 ? 0 : 1;
  }
  const WORD vk = static_cast<WORD>(_wtoi(args[1].c_str()));
  const DWORD hold = static_cast<DWORD>(_wtoi(args[2].c_str()));
  i.type = INPUT_KEYBOARD;
  i.ki = {.wVk = vk, .wScan = static_cast<WORD>(MapVirtualKeyW(vk, MAPVK_VK_TO_VSC)), .dwFlags = 0, .time = 0, .dwExtraInfo = mark};
  SendInput(1, &i, sizeof i);
  Sleep(50);
  const bool reached = GetAsyncKeyState(vk) & 0x8000;
  Sleep(hold);
  i.ki.dwFlags = KEYEVENTF_KEYUP;
  SendInput(1, &i, sizeof i);
  print("key %u %s\n", vk, reached ? "arrived" : "was swallowed");
  return reached ? 1 : 0;
}

/** Captures the desktop of the user in memory: method, sizes and speed. Nothing is saved. */
int grab() {
  CURSORINFO cursor{};
  cursor.cbSize = sizeof cursor;
  for (const Monitor& m : listMonitors()) {
    Grabber g(m);
    int frames = 0;
    double ms = 0;
    uint64_t sum = 0;
    size_t bytes = 0;
    const ULONGLONG end = GetTickCount64() + 2'000;
    while (GetTickCount64() < end) {
      GetCursorInfo(&cursor);
      const auto start = std::chrono::steady_clock::now();
      if (g.look(cursor)) {
        const Payload p = g.frame();
        if (!p) return 1;
        frames++;
        bytes = p->size();
        sum = 0;
        for (size_t i = kFrameHeaderBytes; i < kFrameHeaderBytes + static_cast<size_t>(m.screen.width & ~1u) * (m.screen.height & ~1u); i++) sum += (*p)[i];
        ms += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
      }
      Sleep(15);
    }
    print("screen %u, %u x %u, through %s: %d frames in 2 s, %.1f ms each, %zu bytes, mean luma %.1f\n", m.screen.id, m.screen.width, m.screen.height, utf8(g.method()).c_str(), frames,
          frames ? ms / frames : 0.0, bytes, static_cast<double>(sum) / (static_cast<double>(m.screen.width & ~1u) * (m.screen.height & ~1u)));
    if (frames == 0) return 1;
  }
  return 0;
}

/** Draws the cover into a picture instead of over the screen. */
int coverPicture(const std::wstring& file) {
  constexpr LONG w = 1920, h = 1080;
  BITMAPINFO info{};
  info.bmiHeader = {sizeof info.bmiHeader, w, h, 1, 32, BI_RGB, 0, 0, 0, 0, 0};
  void* bits = nullptr;
  const HDC dc = CreateCompatibleDC(nullptr);
  const HBITMAP bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
  SelectObject(dc, bitmap);
  drawCover(dc, {0, 0, w, h}, 144, L"「小明的 iPhone」、「辦公室電腦」");
  GdiFlush();
  constexpr DWORD size = w * h * 4;
  const BITMAPFILEHEADER head{0x4D42, sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER) + size, 0, 0, sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER)};
  std::vector<uint8_t> out(head.bfSize);
  memcpy(out.data(), &head, sizeof head);
  memcpy(out.data() + sizeof head, &info.bmiHeader, sizeof info.bmiHeader);
  memcpy(out.data() + head.bfOffBits, bits, size);
  return replaceFile(file, out) ? 0 : 1;
}

void note(const std::string& line) {
  const Handle f = own(CreateFileW((paths::preloginData() + L"\\stub.log").c_str(), FILE_APPEND_DATA, FILE_SHARE_READ, nullptr, OPEN_ALWAYS, 0, nullptr));
  const std::string s = std::to_string(GetTickCount64()) + " " + line + "\n";
  DWORD n;
  WriteFile(f.get(), s.data(), static_cast<DWORD>(s.size()), &n, nullptr);
}

/** The sign-in host as the service sees it: takes over, watches, keeps the last picture, hands over when told to leave. */
int prelogin() {
  note("started as " + utf8(currentUser()));
  const Handle state = own(CreateFileW((paths::serviceData() + L"\\state.bin").c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
  note(state ? "PROBLEM: can read the secret of the service" : "cannot read state.bin: " + std::to_string(GetLastError()));
  const Handle program = own(CreateFileW(modulePath().c_str(), FILE_APPEND_DATA, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
  note(program ? "PROBLEM: can change its own program" : "cannot change its program: " + std::to_string(GetLastError()));
  PRIVILEGE_SET impersonate{1, 0, {{{}, 0}}};
  BOOL has = FALSE;
  HANDLE token = nullptr;
  LookupPrivilegeValueW(nullptr, SE_IMPERSONATE_NAME, &impersonate.Privilege[0].Luid);
  OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token);
  PrivilegeCheck(token, &impersonate, &has);
  note(has ? "PROBLEM: may impersonate" : "may not impersonate");

  const Handle pipe = own(CreateFileW(kPipeName, GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
  if (!pipe) return note("no pipe: " + std::to_string(GetLastError())), 1;
  note("owner of the pipe " + utf8(ownerOf(pipe.get(), false)));
  Channel channel(pipe.get(), true);
  channel.send(message("hello", {{"version", JRYDESK_VERSION}, {"role", "prelogin"}}));
  while (const auto m = channel.read()) {
    if (m->type == kFrame) {
      const auto h = parseFrameHeader(m->content->data(), m->content->size());
      if (!h) return note("PROBLEM: broken picture"), 1;
      note("picture " + std::to_string(h->width) + " x " + std::to_string(h->height));
      replaceFile(paths::preloginData() + L"\\screen-" + std::to_wstring(h->screen) + L".frame", *m->content);
      Sleep(200);
      channel.send(message("next", {{"screen", h->screen}}));
      continue;
    }
    const auto j = Json::parse(m->json());
    if (!j) return note("PROBLEM: broken message"), 1;
    const std::string t = *j->get("t")->string();
    if (t != "cursor") note(std::string(m->json()));
    if (t == "takeover") channel.send(message("watch", {{"on", true}}));
    if (t == "standdown") {
      channel.send(message("store", {{"blob", "store changed at sign-in"}}));
      channel.send(message("handoff", {{"blob", "sessions of the stub"}}));
      Sleep(500);
      note("leaving");
      return 0;
    }
  }
  note("service gone");
  return 0;
}
}  // namespace

int runTest(const std::wstring& role, const Args& args);
int runTest(const std::wstring& role, const Args& args) {
  if (role == L"unit" && args.size() == 1) return runUnitTests(args[0]);
  if (role == L"probe" && args.size() == 1) return probe(args[0]);
  if (role == L"probe-low" && args.size() == 1) return probeLow(args[0]);
  if (role == L"squat" && args.size() == 1) return squat(args[0]);
  if (role == L"after-uac" && !args.empty()) return afterUac(args);
  if (role == L"trap" && args.size() == 2) return trap(args[0], args[1]);
  if (role == L"covers") return covers();
  if (role == L"pointer") return pointer();
  if (role == L"stack") return stack();
  if (role == L"under" && args.size() == 2) return under({_wtol(args[0].c_str()), _wtol(args[1].c_str())});
  if (role == L"target") return target();
  if (role == L"tap" && args.size() == 2) return tap(_wtol(args[0].c_str()), _wtol(args[1].c_str()));
  if (role == L"type" && args.size() >= 2) return type(args);
  if (role == L"grab") return grab();
  if (role == L"cover-picture" && args.size() == 1) return coverPicture(args[0]);
  if (role == L"junction" && args.size() == 2) return makeJunction(args[0], args[1]) ? 0 : 1;
  if (role == L"--prelogin") return prelogin();
  return exit_code::usage;
}
