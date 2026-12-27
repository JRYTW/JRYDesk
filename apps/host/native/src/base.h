#pragma once
// Handles, text, paths and the log. Every role uses this.
#include <winsock2.h>
#include <windows.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

struct HandleCloser {
  void operator()(HANDLE h) const { CloseHandle(h); }
};
using Handle = std::unique_ptr<void, HandleCloser>;
/** Takes a handle; both ways in which Windows says "none" become null. */
inline Handle own(HANDLE h) { return Handle(h == INVALID_HANDLE_VALUE ? nullptr : h); }

struct LocalCloser {
  void operator()(void* p) const { LocalFree(p); }
};
using LocalPtr = std::unique_ptr<void, LocalCloser>;

/** What went wrong and the Windows error code. Thrown by the installer and by start-up code only. */
struct Failure {
  std::wstring what;
  DWORD code;
};
[[noreturn]] void fail(std::wstring what, DWORD code = GetLastError());

std::string utf8(std::wstring_view s);
/** Empty when the bytes are not valid UTF-8. */
std::wstring wide(std::string_view s);

/** Quotes one argument the way CommandLineToArgvW and the C runtime read it back. */
std::wstring quoteArg(std::wstring_view arg);
std::wstring commandLine(const std::vector<std::wstring>& args);

/** Whether `path` is `root` itself or below it. Compares text only, so both must be final paths. */
bool isUnder(std::wstring_view root, std::wstring_view path);
/** `C:\...` without `.` or `..` parts, streams or trailing dots: a path that means the same to every API. */
bool isPlainPath(std::wstring_view path);

/** A device name as people may see it: no control or direction characters, at most 64 characters. */
std::wstring displayName(std::wstring_view name);

std::wstring modulePath();
std::wstring parentOf(std::wstring_view path);

namespace paths {
/** C:\Program Files\JRYDesk Service */
std::wstring install();
std::wstring app();
std::wstring nativeExe();
std::wstring preloginExe();
/** C:\ProgramData\JRYDesk */
std::wstring data();
std::wstring serviceData();
std::wstring preloginData();
std::wstring print();
std::wstring printFile();
}  // namespace paths

/** Turns the log on. Roles without rights to the folder simply have none. */
void openLog(const wchar_t* role);
void closeLog();
/** The installer also reports to whoever started it, as its log goes away when a first installation fails. */
void echoLog();
/** Never pass anything that came from a user or a session: no names, keys, tokens or blobs. */
void logLine(const wchar_t* format, ...);
