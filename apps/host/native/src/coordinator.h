#pragma once
// Decides which host is in charge, what each side is told and when the sign-in host and the agent run.
// Knows nothing about Windows, so it is tested with a pretend clock.
#include <map>
#include <string>

#include "../protocol.h"

inline constexpr uint32_t kNoSession = 0xFFFFFFFF;

/** The session at the screen and keyboard of this computer. */
struct Console {
  uint32_t session = kNoSession;
  bool signedIn = false;
  bool locked = false;
  bool operator==(const Console&) const = default;
};

class Effects {
 public:
  virtual ~Effects() = default;
  virtual void toHost(int host, const Json& m) = 0;
  virtual void toAgent(const Json& m) = 0;
  virtual void closeHost(int host) = 0;
  virtual void startAgent(uint32_t session) = 0;
  virtual void stopAgent() = 0;
  virtual void startPrelogin() = 0;
  virtual void stopPrelogin() = 0;
  /** Keeps the settings for the sign-in host, encrypted. */
  virtual void saveStore(const std::string& blob) = 0;
  virtual bool sendSas() = 0;
  virtual bool power(PowerAction action) = 0;
};

class Coordinator {
 public:
  Coordinator(Effects& effects, std::string version, std::string store) : fx_(effects), version_(std::move(version)), store_(std::move(store)), storeFromPrelogin_(!store_.empty()) {}

  void console(const Console& c);
  /** After a valid hello. `session` is where the host runs. */
  void hostOpened(int host, Role role, uint32_t session);
  void hostClosed(int host);
  void hostMessage(int host, const HostMessage& m);
  void agentOpened();
  void agentClosed();
  void agentMessage(const AgentMessage& m, const Json& raw);
  /** The process ended, whether or not it ever said hello. */
  void preloginExited();
  void tick(uint64_t nowMs);

  /** The host that pictures go to, or 0. */
  int frameTarget() const;
  const char* where() const;

  static constexpr uint64_t kStandDownMs = 5'000, kNoAppMs = 90'000, kAppRestartMs = 10'000, kHandoffMs = 60'000, kSasMs = 1'000;

 private:
  struct Host {
    Role role;
    uint32_t session;
    std::optional<HostMessage> watch;
    std::string lastState;
    bool toldToLeave = false;
  };
  enum class Prelogin { off, starting, running, leaving };

  bool atSignIn() const;
  int candidate() const;
  void update();
  void takeOver(int host);
  /** Nobody is in charge; whatever the last host held down is let go and black screens are lifted. */
  void deactivate();
  void standDown(int host, const char* reason);
  void privacyGone();
  void sendState();
  void sendWatch();
  void setPrelogin(Prelogin p);

  Effects& fx_;
  const std::string version_;
  uint64_t now_ = 0;
  Console console_;
  std::map<int, Host> hosts_;
  int active_ = 0;

  uint32_t agentSession_ = kNoSession;
  bool agentReady_ = false;
  uint64_t agentRetryAt_ = 0, agentDelay_ = 0;
  /** The black screens that the host in charge turned on, by the number it gave them; 0 while there are none. */
  uint32_t privacy_ = 0;
  std::optional<bool> secure_;
  std::vector<Screen> screens_;

  Prelogin prelogin_ = Prelogin::off;
  uint64_t preloginSince_ = 0, preloginRetryAt_ = 0, preloginDelay_ = 0;
  uint64_t appGoneAt_ = 0;
  /** Since when someone has been at their own desktop while the sign-in host still runs. */
  std::optional<uint64_t> userSince_;

  std::string store_;
  /** The app has not heard of it yet. After a start nobody knows who wrote it last, so the app hears of it as well. */
  bool storeFromPrelogin_;
  std::string handoff_;
  uint64_t handoffUntil_ = 0;
  uint64_t sasAt_ = 0;
};
