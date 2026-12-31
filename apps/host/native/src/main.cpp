#include "base.h"

#include <shellapi.h>

#include "roles.h"

#ifdef JRYDESK_TEST
int runTest(const std::wstring& role, const Args& args);
#endif

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  // Together with /DEPENDENTLOADFLAG: libraries come from System32 only, never from the folder of the program or the
  // current one, because the program also runs as administrator from folders that users can write.
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
  HeapSetInformation(nullptr, HeapEnableTerminationOnCorruption, nullptr, 0);
  int count = 0;
  const LocalPtr argv(CommandLineToArgvW(GetCommandLineW(), &count));
  if (!argv || count < 2) return exit_code::usage;
  auto** list = static_cast<LPWSTR*>(argv.get());
  const std::wstring role = list[1];
  const Args args(list + 2, list + count);
  try {
    if (role == L"service") return runService();
    if (role == L"agent") return runAgent(args);
    if (role == L"privacy") return runPrivacy(args);
    if (role == L"install") return runInstall(args);
    if (role == L"uninstall") return runUninstall(args);
#ifdef JRYDESK_TEST
    return runTest(role, args);
#endif
  } catch (const Failure& f) {
    logLine(L"failed: %s, error %lu", f.what.c_str(), f.code);
    return exit_code::service;
  } catch (const std::exception&) {
    return exit_code::service;
  }
  return exit_code::usage;
}
