#include "base.h"

#include <knownfolders.h>
#include <shlobj.h>

#include <algorithm>
#include <cstdarg>
#include <cwctype>

void fail(std::wstring what, DWORD code) { throw Failure{std::move(what), code}; }

std::string utf8(std::wstring_view s) {
  if (s.empty()) return {};
  const int size = static_cast<int>(s.size());
  std::string out(WideCharToMultiByte(CP_UTF8, 0, s.data(), size, nullptr, 0, nullptr, nullptr), '\0');
  WideCharToMultiByte(CP_UTF8, 0, s.data(), size, out.data(), static_cast<int>(out.size()), nullptr, nullptr);
  return out;
}

std::wstring wide(std::string_view s) {
  if (s.empty() || s.size() > INT_MAX) return {};
  const int size = static_cast<int>(s.size());
  std::wstring out(MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), size, nullptr, 0), L'\0');
  MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), size, out.data(), static_cast<int>(out.size()));
  return out;
}

std::wstring quoteArg(std::wstring_view arg) {
  std::wstring out = L"\"";
  size_t slashes = 0;
  for (const wchar_t c : arg) {
    if (c == L'\\') {
      slashes++;
      continue;
    }
    // Backslashes count only in front of a quote, where each needs one more.
    out.append(c == L'"' ? slashes * 2 + 1 : slashes, L'\\');
    slashes = 0;
    out += c;
  }
  out.append(slashes * 2, L'\\');
  return out + L'"';
}

std::wstring commandLine(const std::vector<std::wstring>& args) {
  std::wstring out;
  for (const auto& a : args) out += (out.empty() ? L"" : L" ") + quoteArg(a);
  return out;
}

bool isUnder(std::wstring_view root, std::wstring_view path) {
  while (!root.empty() && root.back() == L'\\') root.remove_suffix(1);
  if (root.empty() || path.size() < root.size()) return false;
  if (path.size() > root.size() && path[root.size()] != L'\\') return false;
  return CompareStringOrdinal(root.data(), static_cast<int>(root.size()), path.data(), static_cast<int>(root.size()), TRUE) == CSTR_EQUAL;
}

bool isPlainPath(std::wstring_view path) {
  if (path.size() < 3 || path.size() > 1024 || !iswascii(path[0]) || !iswalpha(path[0]) || path[1] != L':' || path[2] != L'\\') return false;
  std::wstring_view rest = path.substr(3);
  if (!rest.empty() && rest.back() == L'\\') rest.remove_suffix(1);
  while (!rest.empty()) {
    const size_t end = std::min(rest.find(L'\\'), rest.size());
    const std::wstring_view part = rest.substr(0, end);
    if (part.empty() || part.back() == L'.' || part.back() == L' ') return false;
    if (part.find_first_of(L"/:*?\"<>|") != part.npos || std::any_of(part.begin(), part.end(), [](wchar_t c) { return c < 32; })) return false;
    rest.remove_prefix(std::min(end + 1, rest.size()));
  }
  return true;
}

std::wstring displayName(std::wstring_view name) {
  std::wstring out;
  for (const wchar_t c : name) {
    const bool direction = (c >= 0x200B && c <= 0x200F) || (c >= 0x2028 && c <= 0x202E) || (c >= 0x2060 && c <= 0x206F) || c == 0xFEFF;
    if (c >= 32 && !(c >= 0x7F && c < 0xA0) && !direction) out += c;
  }
  if (out.size() > 64) {
    // Not in the middle of a surrogate pair.
    out.resize(IS_HIGH_SURROGATE(out[62]) ? 62 : 63);
    out += L'…';
  }
  return out;
}

std::wstring modulePath() {
  std::wstring out(32768, L'\0');
  out.resize(GetModuleFileNameW(nullptr, out.data(), static_cast<DWORD>(out.size())));
  return out;
}

std::wstring parentOf(std::wstring_view path) {
  const size_t at = path.rfind(L'\\');
  return std::wstring(at == path.npos ? std::wstring_view() : path.substr(0, at));
}

namespace paths {
namespace {
std::wstring known(const KNOWNFOLDERID& id) {
  PWSTR p = nullptr;
  const HRESULT hr = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, nullptr, &p);
  std::wstring out = SUCCEEDED(hr) ? p : L"";
  CoTaskMemFree(p);
  if (out.empty()) fail(L"known folder", static_cast<DWORD>(hr));
  return out;
}
}  // namespace

std::wstring install() { return known(FOLDERID_ProgramFiles) + L"\\JRYDesk Service"; }
std::wstring app() { return install() + L"\\app"; }
std::wstring nativeExe() { return app() + L"\\jrydesk-native.exe"; }
std::wstring preloginExe() { return app() + L"\\JRYDesk.exe"; }
std::wstring data() { return known(FOLDERID_ProgramData) + L"\\JRYDesk"; }
std::wstring serviceData() { return data() + L"\\service"; }
std::wstring preloginData() { return data() + L"\\prelogin"; }
std::wstring print() { return data() + L"\\print"; }
std::wstring printFile() { return print() + L"\\output.pdf"; }
}  // namespace paths

namespace {
constexpr LONGLONG kLogBytes = 1024 * 1024;
std::wstring logFile;
std::wstring logRole;
bool echo = false;
}  // namespace

void openLog(const wchar_t* role) {
  logFile = paths::serviceData() + L"\\service.log";
  logRole = role;
}

void closeLog() { logFile.clear(); }

void echoLog() { echo = true; }

void logLine(const wchar_t* format, ...) {
  if (logFile.empty() && !echo) return;
  wchar_t text[600];
  va_list args;
  va_start(args, format);
  _vsnwprintf_s(text, _TRUNCATE, format, args);
  va_end(args);
  SYSTEMTIME t;
  GetSystemTime(&t);
  wchar_t line[700];
  _snwprintf_s(line, _TRUNCATE, L"%04u-%02u-%02uT%02u:%02u:%02u.%03uZ %s[%lu] %s\r\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
               t.wSecond, t.wMilliseconds, logRole.c_str(), GetCurrentProcessId(), text);
  const std::string bytes = utf8(line);
  DWORD written;
  if (echo) WriteFile(GetStdHandle(STD_ERROR_HANDLE), bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
  if (logFile.empty()) return;
  // Opened for each line: service and agents share the file, and appending is atomic.
  const Handle f = own(CreateFileW(logFile.c_str(), FILE_APPEND_DATA | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                   nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  if (!f) return;
  WriteFile(f.get(), bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
  LARGE_INTEGER size;
  if (GetFileSizeEx(f.get(), &size) && size.QuadPart > kLogBytes) {
    MoveFileExW(logFile.c_str(), (logFile + L".old").c_str(), MOVEFILE_REPLACE_EXISTING);
  }
}
