#pragma once
#include <functional>
#include <mutex>

#include "../protocol.h"
#include "base.h"

/** The black cover with its text. `names` are already quoted. */
void drawCover(HDC dc, const RECT& area, int dpi, const std::wstring& names);

/**
 * The privacy role as a child of the agent: with the token of the user at the screen plus UIAccess. That puts its windows
 * above Start, flyouts and programs with administrator rights, lets its hooks see input for those programs, and lets it
 * take all touch and pen input. The agent is the parent because standard handles only pass within one session.
 */
class PrivacyChild {
 public:
  /** Gets `privacy` messages for the host, also from another thread. */
  explicit PrivacyChild(std::function<void(const Json&)> report) : report_(std::move(report)) {}

  /** Starts it, or changes the names when the one with this number runs. */
  void show(uint32_t id, const std::vector<std::string>& names);
  /** The windows are gone when this returns. */
  void hide();

 private:
  bool start();
  void end();
  void listen(HANDLE output, uint32_t id);

  const std::function<void(const Json&)> report_;
  std::mutex mutex_;
  Handle process_, job_, input_;
  /** Number of the one that runs, or 0. */
  uint32_t id_ = 0;
};
