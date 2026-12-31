#include "channel.h"

#include <algorithm>

namespace {
constexpr DWORD kWriteMs = 10'000;
constexpr size_t kMaxQueued = 256;
/** Two of the largest pictures. */
constexpr size_t kMaxQueuedBytes = 2 * static_cast<size_t>(kMaxFrameBytes);

Handle event() {
  HANDLE h = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!h) fail(L"event");
  return own(h);
}
}  // namespace

Channel::Channel(HANDLE pipe, bool frames)
    : pipe_(pipe), frames_(frames), closed_(event()), readEvent_(event()), writeEvent_(event()), thread_([this] { writer(); }) {}

Channel::~Channel() {
  close();
  {
    const std::lock_guard lock(mutex_);
    stopped_ = true;
  }
  wake_.notify_all();
  thread_.join();
}

bool Channel::transfer(bool write, void* data, size_t size, DWORD timeoutMs, HANDLE done) {
  auto* p = static_cast<uint8_t*>(data);
  while (size > 0) {
    OVERLAPPED o{};
    o.hEvent = done;
    const DWORD part = static_cast<DWORD>(std::min<size_t>(size, 1024 * 1024));
    const BOOL ok = write ? WriteFile(pipe_, p, part, nullptr, &o) : ReadFile(pipe_, p, part, nullptr, &o);
    if (!ok && GetLastError() != ERROR_IO_PENDING) return false;
    const HANDLE both[] = {closed_.get(), done};
    const bool finished = WaitForMultipleObjects(2, both, FALSE, timeoutMs) == WAIT_OBJECT_0 + 1;
    if (!finished) CancelIoEx(pipe_, &o);
    DWORD n = 0;
    // Also after cancelling: the system writes to `o` and `data` until this returns.
    if (!GetOverlappedResult(pipe_, &o, &n, TRUE) || !finished || n == 0) return false;
    p += n;
    size -= n;
  }
  return true;
}

std::optional<Message> Channel::read(DWORD timeoutMs) {
  uint8_t raw[kHeaderBytes];
  if (!transfer(false, raw, sizeof raw, timeoutMs, readEvent_.get())) return std::nullopt;
  const auto h = parseHeader(raw, frames_);
  if (!h) return std::nullopt;
  const auto content = std::make_shared<Bytes>(h->size);
  if (!transfer(false, content->data(), content->size(), std::min<DWORD>(timeoutMs, 30'000), readEvent_.get())) return std::nullopt;
  return Message{h->type, content};
}

void Channel::send(uint8_t type, Payload content) {
  {
    const std::lock_guard lock(mutex_);
    if (stopped_) return;
    if (queue_.size() >= kMaxQueued || queued_ + content->size() > kMaxQueuedBytes) {
      close();
      return;
    }
    queued_ += content->size();
    queue_.push_back({type, std::move(content)});
  }
  wake_.notify_all();
}

void Channel::send(const Json& json) {
  const std::string s = json.dump();
  send(kJson, std::make_shared<Bytes>(s.begin(), s.end()));
}

void Channel::writer() {
  std::unique_lock lock(mutex_);
  for (;;) {
    wake_.wait(lock, [this] { return stopped_ || !queue_.empty(); });
    if (stopped_) return;
    const Message m = std::move(queue_.front());
    queue_.pop_front();
    queued_ -= m.content->size();
    lock.unlock();
    uint8_t raw[kHeaderBytes];
    writeHeader(raw, {static_cast<uint32_t>(m.content->size()), m.type});
    const bool ok = transfer(true, raw, sizeof raw, kWriteMs, writeEvent_.get()) &&
                    transfer(true, const_cast<uint8_t*>(m.content->data()), m.content->size(), kWriteMs, writeEvent_.get());
    lock.lock();
    if (ok) continue;
    close();
    stopped_ = true;
  }
}
