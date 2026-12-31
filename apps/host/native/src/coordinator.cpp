#include "coordinator.h"

#include <algorithm>
#include <utility>

const char* Coordinator::where() const {
  // Without an agent the session tells almost as much.
  const bool secure = secure_.value_or(!console_.signedIn || console_.locked);
  if (!secure) return "user";
  return !console_.signedIn ? "login" : console_.locked ? "lock" : "secure";
}

bool Coordinator::atSignIn() const {
  return console_.session != kNoSession && secure_.value_or(true) && (!console_.signedIn || console_.locked);
}

/** The newest JRYDesk in the session at the screen. */
int Coordinator::candidate() const {
  for (auto it = hosts_.rbegin(); it != hosts_.rend(); ++it) {
    if (it->second.role == Role::app && it->second.session == console_.session) return it->first;
  }
  return 0;
}

int Coordinator::frameTarget() const {
  const auto it = hosts_.find(active_);
  return it != hosts_.end() && it->second.watch && it->second.watch->on ? active_ : 0;
}

void Coordinator::console(const Console& c) {
  if (c == console_) return;
  const bool moved = c.session != console_.session;
  console_ = c;
  if (moved) {
    if (agentSession_ != kNoSession) fx_.stopAgent();
    privacyGone();
    agentSession_ = kNoSession;
    agentReady_ = false;
    agentRetryAt_ = now_;
    agentDelay_ = 0;
    secure_.reset();
    screens_.clear();
  }
  update();
}

void Coordinator::hostOpened(int host, Role role, uint32_t session) {
  // A reconnect can arrive before the old connection is known to be dead.
  std::vector<int> replaced;
  for (const auto& [id, h] : hosts_) {
    if (h.role == role && h.session == session) replaced.push_back(id);
  }
  hosts_.emplace(host, Host{.role = role, .session = session});
  for (const int id : replaced) {
    standDown(id, "replaced");
    if (active_ == id) deactivate();
    hosts_.erase(id);
    fx_.closeHost(id);
  }
  if (role == Role::prelogin && prelogin_ == Prelogin::starting) setPrelogin(Prelogin::running);
  update();
}

void Coordinator::hostClosed(int host) {
  const auto it = hosts_.find(host);
  if (it == hosts_.end()) return;
  const Role role = it->second.role;
  hosts_.erase(it);
  if (active_ == host) deactivate();
  if (role == Role::app) appGoneAt_ = now_;
  // It cannot do anything without the service, and must not stay online as a second copy of this computer.
  if (role == Role::prelogin && prelogin_ != Prelogin::off) {
    fx_.stopPrelogin();
    preloginExited();
    return;
  }
  update();
}

void Coordinator::hostMessage(int host, const HostMessage& m) {
  using Kind = HostMessage::Kind;
  const auto it = hosts_.find(host);
  if (it == hosts_.end()) return;
  Host& h = it->second;
  const bool active = active_ == host;
  switch (m.kind) {
    case Kind::hello:
      return;
    case Kind::watch:
      h.watch = m;
      if (active) sendWatch();
      return;
    case Kind::next:
      if (active && agentReady_) fx_.toAgent(message("next", {{"screen", m.screen}}));
      return;
    case Kind::input:
      if (!active) return;
      if (agentReady_) fx_.toAgent(message("input", {{"events", m.text}}));
      else fx_.toHost(host, message("inputFailed"));
      return;
    case Kind::sas:
      if (!active || (sasAt_ != 0 && now_ - sasAt_ < kSasMs)) return;
      sasAt_ = now_;
      if (!fx_.sendSas()) fx_.toHost(host, message("failed", {{"what", "sas"}}));
      return;
    case Kind::power:
      if (active && !fx_.power(m.power)) fx_.toHost(host, message("failed", {{"what", "power"}}));
      return;
    case Kind::privacy:
      // Only for a desktop on which JRYDesk can also show who is connected.
      if (!active || h.role != Role::app) return;
      if (m.on && !agentReady_) {
        fx_.toHost(host, message("privacy", {{"id", m.id}, {"what", "refused"}, {"reason", "start"}}));
        return;
      }
      privacy_ = m.on ? m.id : 0;
      if (agentReady_) fx_.toAgent(message("privacy", {{"id", m.id}, {"on", m.on}, {"names", Json::Array(m.names.begin(), m.names.end())}}));
      return;
    case Kind::store:
      if (m.text != store_) {
        store_ = m.text;
        fx_.saveStore(store_);
      }
      storeFromPrelogin_ = h.role == Role::prelogin;
      update();
      return;
    case Kind::handoff:
      // Only from a host that is or was just in charge: whoever comes next continues its sessions.
      if (!active && !h.toldToLeave) return;
      if (active_ != 0 && !active) {
        fx_.toHost(active_, message("handoff", {{"blob", m.text}}));
      } else {
        handoff_ = m.text;
        handoffUntil_ = now_ + kHandoffMs;
      }
      return;
  }
}

void Coordinator::agentOpened() {
  agentReady_ = true;
  agentDelay_ = 0;
  if (active_ != 0) sendWatch();
}

void Coordinator::agentClosed() {
  if (agentSession_ == kNoSession) return;
  agentSession_ = kNoSession;
  agentReady_ = false;
  privacyGone();
  secure_.reset();
  agentDelay_ = std::clamp<uint64_t>(agentDelay_ * 2, 250, 5'000);
  agentRetryAt_ = now_ + agentDelay_;
  update();
}

void Coordinator::agentMessage(const AgentMessage& m, const Json& raw) {
  using Kind = AgentMessage::Kind;
  switch (m.kind) {
    case Kind::desk:
      secure_ = m.secure;
      screens_ = m.screens;
      update();
      return;
    case Kind::privacy:
      // Late news of black screens that were lifted already.
      if (m.id == 0 || m.id != privacy_) return;
      if (!m.covered) privacy_ = 0;
      [[fallthrough]];
    case Kind::cursor:
    case Kind::inputFailed:
      if (active_ != 0) fx_.toHost(active_, raw);
      return;
  }
}

void Coordinator::preloginExited() {
  if (prelogin_ == Prelogin::off) return;
  const bool wanted = prelogin_ != Prelogin::leaving;
  // One that keeps crashing is started less and less often.
  preloginDelay_ = !wanted ? 0 : now_ - preloginSince_ > 60'000 ? 1'000 : std::clamp<uint64_t>(preloginDelay_ * 2, 1'000, 60'000);
  preloginRetryAt_ = now_ + preloginDelay_;
  setPrelogin(Prelogin::off);
  std::vector<int> gone;
  for (const auto& [id, h] : hosts_) {
    if (h.role == Role::prelogin) gone.push_back(id);
  }
  for (const int id : gone) {
    if (active_ == id) deactivate();
    hosts_.erase(id);
    fx_.closeHost(id);
  }
  update();
}

void Coordinator::tick(uint64_t nowMs) {
  now_ = nowMs;
  if (!handoff_.empty() && now_ >= handoffUntil_) handoff_.clear();
  if ((prelogin_ == Prelogin::leaving || prelogin_ == Prelogin::starting) &&
      now_ - preloginSince_ >= (prelogin_ == Prelogin::leaving ? kStandDownMs : kNoAppMs)) {
    fx_.stopPrelogin();
    preloginExited();
    return;
  }
  update();
}

void Coordinator::setPrelogin(Prelogin p) {
  prelogin_ = p;
  preloginSince_ = now_;
}

void Coordinator::standDown(int host, const char* reason) {
  Host& h = hosts_.at(host);
  if (h.toldToLeave) return;
  h.toldToLeave = true;
  fx_.toHost(host, message("standdown", {{"reason", reason}}));
}

void Coordinator::takeOver(int host) {
  active_ = host;
  Host& h = hosts_.at(host);
  h.toldToLeave = false;
  if (h.role == Role::prelogin && !store_.empty()) fx_.toHost(host, message("store", {{"blob", store_}}));
  if (!handoff_.empty()) fx_.toHost(host, message("handoff", {{"blob", std::exchange(handoff_, {})}}));
  fx_.toHost(host, message("takeover"));
  sendWatch();
}

void Coordinator::privacyGone() {
  const uint32_t id = std::exchange(privacy_, 0);
  if (id != 0 && active_ != 0) fx_.toHost(active_, message("privacy", {{"id", id}, {"what", "gone"}}));
}

void Coordinator::deactivate() {
  active_ = 0;
  privacy_ = 0;
  if (agentReady_) fx_.toAgent(message("release"));
}

void Coordinator::sendWatch() {
  if (!agentReady_) return;
  const Host& h = hosts_.at(active_);
  // The sign-in host shows nothing on the desktop of a user, so it must not see or touch one either.
  Json::Object m{{"on", h.watch && h.watch->on}, {"secureOnly", h.role == Role::prelogin}};
  if (h.watch && h.watch->screens) {
    Json::Array list;
    for (const uint32_t id : *h.watch->screens) list.push_back(id);
    m.emplace("screens", std::move(list));
  }
  fx_.toAgent(message("watch", std::move(m)));
}

void Coordinator::sendState() {
  for (auto& [id, h] : hosts_) {
    const Json state = message("state", {{"v", kProtocolVersion}, {"version", version_}, {"where", where()}, {"session", console_.session},
                                         {"active", id == active_}, {"agent", agentReady_}, {"screens", toJson(screens_)}});
    std::string s = state.dump();
    if (s == h.lastState) continue;
    h.lastState = std::move(s);
    fx_.toHost(id, state);
  }
}

void Coordinator::update() {
  if (console_.session != kNoSession && agentSession_ == kNoSession && now_ >= agentRetryAt_) {
    agentSession_ = console_.session;
    fx_.startAgent(agentSession_);
  }

  const int app = candidate();
  const auto preloginHost = std::find_if(hosts_.begin(), hosts_.end(), [](const auto& h) { return h.second.role == Role::prelogin; });
  const auto endPrelogin = [&](const char* reason) {
    if (prelogin_ == Prelogin::running && preloginHost != hosts_.end()) {
      standDown(preloginHost->first, reason);
      setPrelogin(Prelogin::leaving);
    } else if (prelogin_ == Prelogin::starting) {
      fx_.stopPrelogin();
      setPrelogin(Prelogin::off);
    }
  };

  if (app != 0) {
    // At once, because the app is about to send what it thinks the settings are.
    if (std::exchange(storeFromPrelogin_, false)) fx_.toHost(app, message("store", {{"blob", store_}}));
    if (active_ != 0 && active_ != app && hosts_.at(active_).role == Role::app) {
      standDown(active_, "session");
      deactivate();
    }
    endPrelogin("app");
    // Both use the ID of this computer, so the sign-in host must be gone first.
    if (active_ != app && prelogin_ == Prelogin::off) takeOver(app);
  } else {
    if (active_ != 0 && hosts_.at(active_).role == Role::app) {
      standDown(active_, "session");
      deactivate();
    }
    if (atSignIn()) {
      userSince_.reset();
      // A JRYDesk that is only restarting comes back by itself.
      const bool settled = !console_.signedIn || now_ - appGoneAt_ >= kAppRestartMs;
      if (prelogin_ == Prelogin::off && settled && now_ >= preloginRetryAt_ && !store_.empty()) {
        setPrelogin(Prelogin::starting);
        fx_.startPrelogin();
      }
    } else if (prelogin_ != Prelogin::off) {
      if (!userSince_) userSince_ = now_;
      if (now_ - *userSince_ >= kNoAppMs) endPrelogin("absent");
    }
    if (active_ == 0 && prelogin_ == Prelogin::running && preloginHost != hosts_.end()) takeOver(preloginHost->first);
  }
  sendState();
}
