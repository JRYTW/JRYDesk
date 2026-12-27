// The role `service`: LocalSystem in session 0. All decisions are made by Coordinator on one thread; the other threads
// only wait for pipes and processes and post what happened.
#include "base.h"

#include <bcrypt.h>
#include <userenv.h>
#include <wtsapi32.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <future>
#include <map>
#include <mutex>
#include <thread>

#include "channel.h"
#include "coordinator.h"
#include "roles.h"
#include "safefs.h"
#include "security.h"

namespace {
constexpr DWORD kHostPipes = 4;
constexpr DWORD kPipeBuffer = 256 * 1024;
constexpr DWORD kHelloMs = 5'000;
constexpr DWORD kAgentConnectMs = 15'000;
constexpr uint64_t kCloseGraceMs = 1'000;

HANDLE stopEvent = nullptr;
SERVICE_STATUS_HANDLE statusHandle = nullptr;

struct Child {
  Handle process, job;
  DWORD pid = 0;

  /** Closing the job ends the whole tree; the process itself may not have been in it. */
  void end() {
    if (process) TerminateProcess(process.get(), 0);
    *this = {};
  }
};

/** Starts suspended and puts the process in a job, so that nothing of it outlives the service. */
Child launch(HANDLE token, const std::vector<std::wstring>& args, const wchar_t* desktop, void* environment) {
  Child child;
  child.job = own(CreateJobObjectW(nullptr, nullptr));
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!child.job || !SetInformationJobObject(child.job.get(), JobObjectExtendedLimitInformation, &limits, sizeof limits)) return {};
  STARTUPINFOW si{};
  si.cb = sizeof si;
  std::wstring desk = desktop;
  si.lpDesktop = desk.data();
  PROCESS_INFORMATION pi{};
  std::wstring line = commandLine(args);
  if (!CreateProcessAsUserW(token, args[0].c_str(), line.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
                            environment, paths::app().c_str(), &si, &pi)) {
    logLine(L"cannot start a process: error %lu", GetLastError());
    return {};
  }
  child.process = own(pi.hProcess);
  child.pid = pi.dwProcessId;
  const Handle thread = own(pi.hThread);
  const bool inJob = AssignProcessToJobObject(child.job.get(), child.process.get());
  if (!inJob) logLine(L"process %lu is not in a job: error %lu", child.pid, GetLastError());
  // Windows may refuse a job for a process in another session. The agent also ends when its pipe does.
  if ((!inJob && environment) || ResumeThread(thread.get()) == MAXDWORD) child.end();
  return child;
}

Handle ownToken(DWORD access) {
  HANDLE h = nullptr;
  return OpenProcessToken(GetCurrentProcess(), access, &h) ? own(h) : nullptr;
}

/** This token, moved to another session. */
Handle tokenForSession(DWORD session) {
  const Handle mine = ownToken(TOKEN_DUPLICATE | TOKEN_QUERY);
  HANDLE copy = nullptr;
  if (!mine || !DuplicateTokenEx(mine.get(), TOKEN_ALL_ACCESS, nullptr, SecurityAnonymous, TokenPrimary, &copy)) return nullptr;
  Handle token = own(copy);
  return SetTokenInformation(token.get(), TokenSessionId, &session, sizeof session) ? std::move(token) : nullptr;
}

/** LocalService without its privileges: the program that talks to the internet does not need to impersonate anyone. */
Handle localServiceToken() {
  HANDLE full = nullptr, limited = nullptr;
  if (!LogonUserW(L"LocalService", L"NT AUTHORITY", nullptr, LOGON32_LOGON_SERVICE, LOGON32_PROVIDER_DEFAULT, &full)) return nullptr;
  const Handle keep = own(full);
  return CreateRestrictedToken(full, DISABLE_MAX_PRIVILEGE, 0, nullptr, 0, nullptr, 0, nullptr, &limited) ? own(limited) : nullptr;
}

struct Client {
  std::wstring user;
  DWORD session = 0;
  DWORD pid = 0;
};

/** Works only after something was read from the pipe. */
Client identify(HANDLE pipe) {
  Client c;
  if (!ImpersonateNamedPipeClient(pipe)) return c;
  HANDLE raw = nullptr;
  const BOOL ok = OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw);
  if (!RevertToSelf()) TerminateProcess(GetCurrentProcess(), 1);
  if (!ok) return c;
  const Handle token = own(raw);
  DWORD size;
  ULONG pid = 0;
  if (GetTokenInformation(token.get(), TokenSessionId, &c.session, sizeof c.session, &size) && GetNamedPipeClientProcessId(pipe, &pid)) {
    c.pid = pid;
    c.user = tokenUser(token.get());
  }
  return c;
}

/** Waits for a client on an overlapped pipe; false when the service stops or the time is over. */
bool waitForClient(HANDLE pipe, DWORD timeoutMs) {
  const Handle done = own(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  OVERLAPPED o{};
  o.hEvent = done.get();
  if (!done || ConnectNamedPipe(pipe, &o)) return false;
  if (GetLastError() == ERROR_PIPE_CONNECTED) return true;
  if (GetLastError() != ERROR_IO_PENDING) return false;
  const HANDLE both[] = {stopEvent, done.get()};
  const bool connected = WaitForMultipleObjects(2, both, FALSE, timeoutMs) == WAIT_OBJECT_0 + 1;
  if (!connected) CancelIoEx(pipe, &o);
  DWORD n;
  return GetOverlappedResult(pipe, &o, &n, TRUE) && connected;
}

Handle createPipe(const std::wstring& name, const std::wstring& sddl, DWORD instances, bool first) {
  Security security(sddl);
  return own(CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
                              PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, instances, kPipeBuffer, kPipeBuffer, 0, security.get()));
}

std::wstring randomPipeName() {
  uint8_t bytes[16];
  if (BCryptGenRandom(nullptr, bytes, sizeof bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG)) fail(L"random numbers", ERROR_GEN_FAILURE);
  std::wstring name = L"\\\\.\\pipe\\JRYDesk.Agent.";
  for (const uint8_t b : bytes) {
    wchar_t hex[3];
    swprintf_s(hex, L"%02x", b);
    name += hex;
  }
  return name;
}

Console readConsole() {
  Console c{.session = WTSGetActiveConsoleSessionId()};
  if (c.session == kNoSession) return c;
  LPWSTR raw = nullptr;
  DWORD size = 0;
  if (!WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, c.session, WTSSessionInfoEx, &raw, &size)) return c;
  const auto* info = reinterpret_cast<const WTSINFOEXW*>(raw);
  if (size >= sizeof *info && info->Level == 1) {
    c.signedIn = info->Data.WTSInfoExLevel1.UserName[0] != 0;
    c.locked = info->Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK;
  }
  WTSFreeMemory(raw);
  return c;
}

class Service final : public Effects {
 public:
  Service() : user_(enabledUser()), storeFile_(paths::serviceData() + L"\\state.bin") {
    if (user_.empty()) fail(L"no user in the registry", ERROR_INVALID_SID);
    // For processes under other tokens and in other sessions.
    for (const wchar_t* p : {SE_TCB_NAME, SE_ASSIGNPRIMARYTOKEN_NAME, SE_INCREASE_QUOTA_NAME}) enablePrivilege(p);
    coordinator_ = std::make_unique<Coordinator>(*this, JRYDESK_VERSION, unprotect(readFile(storeFile_, 4 * kMaxStoreBytes)));
    // Every instance now, or a program of the user could add its own; see servicePipeSddl.
    for (DWORD i = 0; i < kHostPipes; i++) {
      pipes_.push_back(createPipe(kPipeName, servicePipeSddl(user_), kHostPipes, i == 0));
      if (!pipes_.back()) fail(L"pipe");
    }
  }

  void run() {
    for (const Handle& p : pipes_) std::thread([this, pipe = p.get()] { serveHosts(pipe); }).detach();
    uint64_t consoleAt = 0;
    for (;;) {
      std::deque<std::function<void()>> tasks;
      {
        std::unique_lock lock(mutex_);
        wake_.wait_for(lock, std::chrono::milliseconds(250), [this] { return !tasks_.empty(); });
        tasks.swap(tasks_);
      }
      if (WaitForSingleObject(stopEvent, 0) == WAIT_OBJECT_0) break;
      for (const auto& t : tasks) t();
      const uint64_t now = GetTickCount64();
      coordinator_->tick(now);
      if (now - consoleAt >= 500) {
        consoleAt = now;
        coordinator_->console(readConsole());
      }
      std::erase_if(closing_, [now](const auto& c) { return now >= c.first && (c.second->close(), true); });
    }
    // The agent lets go of every key once its pipe closes. The jobs end whatever is left with this process.
    if (agentChannel_) agentChannel_->close();
    if (agent_.process) WaitForSingleObject(agent_.process.get(), 1'000);
  }

  void sessionsChanged() {
    post([this] { coordinator_->console(readConsole()); });
  }

  void post(std::function<void()> task) {
    {
      const std::lock_guard lock(mutex_);
      tasks_.push_back(std::move(task));
    }
    wake_.notify_one();
  }

  void toHost(int host, const Json& m) override {
    if (const auto it = channels_.find(host); it != channels_.end()) it->second->send(m);
  }
  void toAgent(const Json& m) override {
    if (agentChannel_) agentChannel_->send(m);
  }
  void closeHost(int host) override {
    // A moment for the last message; the host closes its side when it has read it.
    if (const auto it = channels_.find(host); it != channels_.end()) closing_.emplace_back(GetTickCount64() + kCloseGraceMs, it->second);
  }

  void startAgent(uint32_t session) override {
    const int generation = ++agentGeneration_;
    const std::wstring name = randomPipeName();
    std::shared_ptr<void> pipe = createPipe(name, systemOnlySddl(), 1, true);
    const Handle token = tokenForSession(session);
    agent_ = pipe && token ? launch(token.get(), {paths::nativeExe(), L"agent", name}, L"winsta0\\default", nullptr) : Child{};
    if (!agent_.process) {
      logLine(L"no agent in session %u: error %lu", session, GetLastError());
      post([this, generation] { agentEnded(generation); });
      return;
    }
    logLine(L"agent %lu started in session %u", agent_.pid, session);
    std::thread([this, generation, pipe, pid = agent_.pid] { serveAgent(pipe.get(), pid, generation); }).detach();
  }
  void stopAgent() override {
    ++agentGeneration_;
    if (agentChannel_) agentChannel_->close();
    agentChannel_.reset();
    agent_.end();
  }

  void startPrelogin() override {
    const int generation = ++preloginGeneration_;
    const Handle token = localServiceToken();
    void* environment = nullptr;
    if (token && CreateEnvironmentBlock(&environment, token.get(), FALSE)) {
      // An empty desktop name means the window station of the account's own logon session.
      prelogin_ = launch(token.get(), {paths::preloginExe(), L"--prelogin"}, L"", environment);
      DestroyEnvironmentBlock(environment);
    }
    if (!prelogin_.process) {
      logLine(L"no sign-in host: error %lu", GetLastError());
      post([this, generation] { preloginEnded(generation); });
      return;
    }
    preloginPid_ = prelogin_.pid;
    logLine(L"sign-in host %lu started", prelogin_.pid);
    HANDLE watched = nullptr;
    DuplicateHandle(GetCurrentProcess(), prelogin_.process.get(), GetCurrentProcess(), &watched, SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, 0);
    std::thread([this, generation, process = std::shared_ptr<void>(own(watched))] {
      WaitForSingleObject(process.get(), INFINITE);
      DWORD code = 0;
      GetExitCodeProcess(process.get(), &code);
      logLine(L"sign-in host ended with %lu", code);
      post([this, generation] { preloginEnded(generation); });
    }).detach();
  }
  void stopPrelogin() override {
    ++preloginGeneration_;
    preloginPid_ = 0;
    prelogin_.end();
  }

  void saveStore(const std::string& blob) override {
    const std::vector<uint8_t> secret = protect(blob);
    if (secret.empty() || !replaceFile(storeFile_, secret)) logLine(L"cannot save the settings: error %lu", GetLastError());
  }

  bool sendSas() override {
    static const auto send = [] {
      const HMODULE dll = LoadLibraryExW(L"sas.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
      return dll ? reinterpret_cast<void(WINAPI*)(BOOL)>(GetProcAddress(dll, "SendSAS")) : nullptr;
    }();
    logLine(send ? L"sending Ctrl+Alt+Del" : L"sas.dll is missing");
    if (send) send(FALSE);
    return send != nullptr;
  }

  bool power(PowerAction action) override {
    logLine(action == PowerAction::restart ? L"restarting" : L"shutting down");
    enablePrivilege(SE_SHUTDOWN_NAME);
    const DWORD reason = SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_MINOR_OTHER | SHTDN_REASON_FLAG_PLANNED;
    if (InitiateSystemShutdownExW(nullptr, nullptr, 0, FALSE, action == PowerAction::restart, reason)) return true;
    logLine(L"refused: error %lu", GetLastError());
    return false;
  }

 private:
  void agentEnded(int generation) {
    if (generation != agentGeneration_) return;
    stopAgent();
    coordinator_->agentClosed();
  }
  void preloginEnded(int generation) {
    if (generation != preloginGeneration_) return;
    stopPrelogin();
    coordinator_->preloginExited();
  }

  void serveAgent(HANDLE pipe, DWORD pid, int generation) {
    ULONG client = 0;
    if (waitForClient(pipe, kAgentConnectMs) && GetNamedPipeClientProcessId(pipe, &client) && client == pid) {
      const auto channel = std::make_shared<Channel>(pipe, true);
      post([this, channel, generation] {
        if (generation != agentGeneration_) return;
        agentChannel_ = channel;
        coordinator_->agentOpened();
      });
      while (const auto m = channel->read()) {
        if (m->type == kFrame) {
          post([this, generation, content = m->content] {
            const auto it = generation == agentGeneration_ ? channels_.find(coordinator_->frameTarget()) : channels_.end();
            if (it != channels_.end()) it->second->send(kFrame, content);
          });
        } else if (m->type == kJson) {
          const auto parsed = parseAgentMessage(m->json());
          auto raw = Json::parse(m->json());
          if (!parsed || !raw) continue;
          post([this, generation, parsed, raw] {
            if (generation == agentGeneration_) coordinator_->agentMessage(*parsed, *raw);
          });
        }
      }
      // The channel must be gone from the other thread before the pipe closes.
      releaseChannel([this, channel] {
        if (agentChannel_ == channel) agentChannel_.reset();
      });
    }
    logLine(L"agent %lu ended", pid);
    post([this, generation] { agentEnded(generation); });
  }

  void serveHosts(HANDLE pipe) {
    for (int failures = 0; WaitForSingleObject(stopEvent, 0) != WAIT_OBJECT_0;) {
      // Fails also when a client was gone again at once, which is harmless.
      if (waitForClient(pipe, INFINITE)) {
        failures = 0;
        serveHost(pipe);
      } else if (++failures == 100) {
        logLine(L"a pipe is broken");
        TerminateProcess(GetCurrentProcess(), 1);
      } else {
        Sleep(20);
      }
      DisconnectNamedPipe(pipe);
    }
  }

  void serveHost(HANDLE pipe) {
    const auto channel = std::make_shared<Channel>(pipe, false);
    const auto first = channel->read(kHelloMs);
    const auto hello = first && first->type == kJson ? parseHostMessage(first->json()) : std::nullopt;
    if (!hello || hello->kind != HostMessage::Kind::hello) return;
    const Client client = identify(pipe);
    const bool allowed = hello->role == Role::app ? client.user == user_ : client.user == kLocalServiceSid && client.pid != 0 && client.pid == preloginPid_;
    if (!allowed) {
      logLine(L"refused process %lu", client.pid);
      return;
    }
    const int id = ++lastId_;
    logLine(L"host %d: %s, process %lu, session %lu", id, hello->role == Role::app ? L"app" : L"sign-in host", client.pid, client.session);
    post([this, id, channel, role = hello->role, session = client.session] {
      channels_.emplace(id, channel);
      coordinator_->hostOpened(id, role, session);
    });
    while (const auto m = channel->read()) {
      if (m->type != kJson) continue;
      auto parsed = parseHostMessage(m->json());
      if (parsed) post([this, id, p = std::move(*parsed)] { coordinator_->hostMessage(id, p); });
    }
    logLine(L"host %d left", id);
    releaseChannel([this, id, channel] {
      channels_.erase(id);
      std::erase_if(closing_, [&](const auto& c) { return c.second == channel; });
      coordinator_->hostClosed(id);
    });
  }

  /** Runs `task` on the main thread and waits for it, so that nothing is written to a pipe that someone else gets next. */
  void releaseChannel(std::function<void()> task) {
    auto done = std::make_shared<std::promise<void>>();
    std::future<void> finished = done->get_future();
    post([task = std::move(task), done] {
      task();
      done->set_value();
    });
    finished.wait();
  }

  const std::wstring user_, storeFile_;
  std::unique_ptr<Coordinator> coordinator_;
  std::vector<Handle> pipes_;

  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<std::function<void()>> tasks_;

  std::map<int, std::shared_ptr<Channel>> channels_;
  std::vector<std::pair<uint64_t, std::shared_ptr<Channel>>> closing_;
  std::atomic<int> lastId_ = 0;

  Child agent_, prelogin_;
  std::shared_ptr<Channel> agentChannel_;
  int agentGeneration_ = 0, preloginGeneration_ = 0;
  std::atomic<DWORD> preloginPid_ = 0;
};

Service* service = nullptr;

void setStatus(DWORD state, DWORD error = NO_ERROR) {
  SERVICE_STATUS s{SERVICE_WIN32_OWN_PROCESS, state, 0, error, 0, 0, 0};
  if (state == SERVICE_RUNNING) s.dwControlsAccepted = SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_SESSIONCHANGE;
  if (state == SERVICE_START_PENDING || state == SERVICE_STOP_PENDING) s.dwWaitHint = 10'000;
  SetServiceStatus(statusHandle, &s);
}

DWORD WINAPI onControl(DWORD control, DWORD, void*, void*) {
  switch (control) {
    case SERVICE_CONTROL_INTERROGATE:
      return NO_ERROR;
    case SERVICE_CONTROL_STOP:
    case SERVICE_CONTROL_SHUTDOWN:
      setStatus(SERVICE_STOP_PENDING);
      SetEvent(stopEvent);
      service->post([] {});
      return NO_ERROR;
    case SERVICE_CONTROL_SESSIONCHANGE:
      service->sessionsChanged();
      return NO_ERROR;
    default:
      return ERROR_CALL_NOT_IMPLEMENTED;
  }
}

void WINAPI serviceMain(DWORD, LPWSTR*) {
  statusHandle = RegisterServiceCtrlHandlerExW(kServiceName, onControl, nullptr);
  if (!statusHandle) return;
  setStatus(SERVICE_START_PENDING);
  DWORD error = NO_ERROR;
  try {
    openLog(L"service");
    logLine(L"version %S", JRYDESK_VERSION);
    service = new Service();
    setStatus(SERVICE_RUNNING);
    service->run();
  } catch (const Failure& f) {
    error = f.code ? f.code : ERROR_GEN_FAILURE;
    logLine(L"failed: %s, error %lu", f.what.c_str(), f.code);
  } catch (const std::exception&) {
    error = ERROR_OUTOFMEMORY;
  }
  logLine(L"stopped");
  setStatus(SERVICE_STOPPED, error);
}
}  // namespace

int runService() {
  // An installation somewhere else, or a copy that a user started, must never run as SYSTEM.
  if (currentUser() != kSystemSid || CompareStringOrdinal(modulePath().c_str(), -1, paths::nativeExe().c_str(), -1, TRUE) != CSTR_EQUAL) return 1;
  stopEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!stopEvent) return 1;
  wchar_t name[] = L"JRYDeskService";
  const SERVICE_TABLE_ENTRYW table[] = {{name, serviceMain}, {nullptr, nullptr}};
  // Not `return`: other threads still use objects that would be destroyed.
  ExitProcess(StartServiceCtrlDispatcherW(table) ? 0 : 1);
}
