#pragma once
// One connected pipe: messages in on the caller's thread, messages out through a queue with its own thread.
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>

#include "../protocol.h"
#include "base.h"

struct Message {
  uint8_t type = 0;
  Payload content;
  std::string_view json() const { return {reinterpret_cast<const char*>(content->data()), content->size()}; }
};

class Channel {
 public:
  /** `pipe` was opened for overlapped use and stays with the caller. `frames`: pictures may arrive here. */
  Channel(HANDLE pipe, bool frames);
  /** Waits for its thread; call close() first to end early. */
  ~Channel();
  Channel(const Channel&) = delete;
  Channel& operator=(const Channel&) = delete;

  /** The next message, or nothing when the connection ended, broke the rules or stayed silent for `timeoutMs`. */
  std::optional<Message> read(DWORD timeoutMs = INFINITE);
  /** Never waits. A receiver that does not keep up is cut off. */
  void send(uint8_t type, Payload content);
  void send(const Json& json);
  void close() { SetEvent(closed_.get()); }

 private:
  bool transfer(bool write, void* data, size_t size, DWORD timeoutMs, HANDLE event);
  void writer();

  const HANDLE pipe_;
  const bool frames_;
  const Handle closed_, readEvent_, writeEvent_;
  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<Message> queue_;
  size_t queued_ = 0;
  bool stopped_ = false;
  std::thread thread_;
};
