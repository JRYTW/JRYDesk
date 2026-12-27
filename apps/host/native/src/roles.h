#pragma once
// What the program can be started as. Each returns the exit code of the process.
#include <string>
#include <vector>

using Args = std::vector<std::wstring>;

int runService();
int runAgent(const Args& args);
int runPrivacy(const Args& args);
int runInstall(const Args& args);
int runUninstall(const Args& args);

/** Exit codes of install and uninstall; the same numbers are in src/main/service/installer.ts. */
namespace exit_code {
inline constexpr int ok = 0, usage = 1, service = 2, printer = 3, busy = 4, source = 5, cancelled = 1223;
/** `service` or `printer` with the step that failed and the lower half of the Windows error. The log has all of it. */
constexpr int detailed(int code, int step, unsigned long error) { return code << 24 | (step & 0xFF) << 16 | static_cast<int>(error & 0xFFFF); }
}  // namespace exit_code

/** Where an installation was when it failed. The numbers are in docs/ERROR_CODES.md and never get another meaning. */
enum class Step {
  rights = 1, data, prelogin, program, copy, stop, swap, registry, firewall, create, start,
  printFolder = 21, port, printer,
  removeService = 31, removeFirewall, removeRegistry, removeFiles, removePrinter,
};

inline constexpr wchar_t kServiceName[] = L"JRYDeskService";
inline constexpr wchar_t kRegistryKey[] = L"SOFTWARE\\JRYDesk\\Service";
