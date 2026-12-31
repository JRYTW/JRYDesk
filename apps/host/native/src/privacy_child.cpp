#include "base.h"

#include <userenv.h>
#include <wtsapi32.h>

#include <thread>

#include "privacy.h"
#include "security.h"

namespace {
constexpr size_t kMaxLine = 4096;

/** The token of the user at the screen with UIAccess, or null when that is not the user who enabled the service. */
Handle uiAccessToken() {
  DWORD session = 0;
  HANDLE raw = nullptr, copy = nullptr;
  enablePrivilege(SE_TCB_NAME);
  if (!ProcessIdToSessionId(GetCurrentProcessId(), &session) || !WTSQueryUserToken(session, &raw)) return nullptr;
  const Handle user = own(raw);
  if (tokenUser(user.get()) != enabledUser()) {
    SetLastError(ERROR_ACCESS_DENIED);
    return nullptr;
  }
  if (!DuplicateTokenEx(user.get(), TOKEN_ALL_ACCESS, nullptr, SecurityAnonymous, TokenPrimary, &copy)) return nullptr;
  Handle token = own(copy);

  // A little above ordinary programs, so that they can neither end nor steer this process, and never more than that:
  // UIAccess is enough to reach programs with administrator rights.
  alignas(TOKEN_MANDATORY_LABEL) BYTE buffer[sizeof(TOKEN_MANDATORY_LABEL) + SECURITY_MAX_SID_SIZE];
  DWORD size = 0;
  if (!GetTokenInformation(token.get(), TokenIntegrityLevel, buffer, sizeof buffer, &size)) return nullptr;
  auto* label = reinterpret_cast<TOKEN_MANDATORY_LABEL*>(buffer);
  DWORD* level = GetSidSubAuthority(label->Label.Sid, 0);
  *level = SECURITY_MANDATORY_MEDIUM_PLUS_RID;
  if (!SetTokenInformation(token.get(), TokenIntegrityLevel, label, size)) return nullptr;

  // Last, because a change of the integrity level takes UIAccess away.
  DWORD on = 1;
  return SetTokenInformation(token.get(), TokenUIAccess, &on, sizeof on) ? std::move(token) : nullptr;
}

/** A pipe of which only `theirs` can be inherited. */
bool makePipe(Handle& ours, Handle& theirs, bool theyRead) {
  SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
  HANDLE read = nullptr, write = nullptr;
  if (!CreatePipe(&read, &write, &inherit, 0)) return false;
  ours = own(theyRead ? write : read);
  theirs = own(theyRead ? read : write);
  return SetHandleInformation(ours.get(), HANDLE_FLAG_INHERIT, 0) != 0;
}
}  // namespace

bool PrivacyChild::start() {
  const Handle token = uiAccessToken();
  Handle output, theirInput, theirOutput;
  if (!token || !makePipe(input_, theirInput, true) || !makePipe(output, theirOutput, false)) return false;
  job_ = own(CreateJobObjectW(nullptr, nullptr));
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!job_ || !SetInformationJobObject(job_.get(), JobObjectExtendedLimitInformation, &limits, sizeof limits)) return false;

  // Of all handles of this SYSTEM process the child gets exactly these two.
  HANDLE inherited[] = {theirInput.get(), theirOutput.get()};
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  std::vector<BYTE> memory(size);
  std::wstring desktop = L"winsta0\\default", line = commandLine({modulePath(), L"privacy", L"--service"});
  STARTUPINFOEXW si{};
  si.StartupInfo.cb = sizeof si;
  si.StartupInfo.lpDesktop = desktop.data();
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.hStdInput = theirInput.get();
  si.StartupInfo.hStdOutput = theirOutput.get();
  si.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(memory.data());
  if (!InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &size)) return false;
  void* environment = nullptr;
  PROCESS_INFORMATION pi{};
  const bool ok = UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited, sizeof inherited, nullptr, nullptr) &&
                  CreateEnvironmentBlock(&environment, token.get(), FALSE) &&
                  CreateProcessAsUserW(token.get(), modulePath().c_str(), line.data(), nullptr, nullptr, TRUE,
                                       CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT, environment,
                                       parentOf(modulePath()).c_str(), &si.StartupInfo, &pi);
  const DWORD error = GetLastError();
  if (environment) DestroyEnvironmentBlock(environment);
  DeleteProcThreadAttributeList(si.lpAttributeList);
  if (!ok) {
    SetLastError(error);
    return false;
  }
  process_ = own(pi.hProcess);
  const Handle thread = own(pi.hThread);
  // Without the job nothing would guarantee that the black windows vanish with this process.
  if (!AssignProcessToJobObject(job_.get(), process_.get()) || ResumeThread(thread.get()) == MAXDWORD) return false;
  std::thread([this, id = id_, out = std::shared_ptr<void>(std::move(output))] { listen(out.get(), id); }).detach();
  return true;
}

void PrivacyChild::end() {
  id_ = 0;
  // Without its input it ends by itself and shows the pointer again.
  input_.reset();
  if (process_ && WaitForSingleObject(process_.get(), 500) != WAIT_OBJECT_0) {
    TerminateProcess(process_.get(), 0);
    WaitForSingleObject(process_.get(), 1'000);
  }
  process_.reset();
  job_.reset();
}

void PrivacyChild::show(uint32_t id, const std::vector<std::string>& names) {
  const std::lock_guard lock(mutex_);
  if (id != id_) {
    end();
    id_ = id;
    if (!start()) {
      logLine(L"no privacy screen: error %lu", GetLastError());
      end();
      report_(message("privacy", {{"id", id}, {"what", "refused"}, {"reason", "start"}}));
      return;
    }
    logLine(L"privacy screen started");
  }
  const std::string line = message("show", {{"names", Json::Array(names.begin(), names.end())}}).dump() + "\n";
  DWORD n;
  WriteFile(input_.get(), line.data(), static_cast<DWORD>(line.size()), &n, nullptr);
}

void PrivacyChild::hide() {
  const std::lock_guard lock(mutex_);
  end();
}

void PrivacyChild::listen(HANDLE output, uint32_t id) {
  std::string buffer;
  bool refused = false;
  char part[512];
  DWORD n = 0;
  while (buffer.size() <= kMaxLine && ReadFile(output, part, sizeof part, &n, nullptr) && n > 0) {
    buffer.append(part, n);
    for (size_t at; (at = buffer.find('\n')) != buffer.npos; buffer.erase(0, at + 1)) {
      const auto m = privacyReport(id, std::string_view(buffer).substr(0, at));
      const std::lock_guard lock(mutex_);
      if (!m || id != id_) continue;
      refused = *m->get("what")->string() == "refused";
      report_(*m);
    }
  }
  const std::lock_guard lock(mutex_);
  if (id != id_) return;
  end();
  if (!refused) report_(message("privacy", {{"id", id}, {"what", "gone"}}));
}
