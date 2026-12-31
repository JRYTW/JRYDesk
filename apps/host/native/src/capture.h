#pragma once
// Pictures of the desktop that the calling thread is attached to.
#include <d3d11.h>
#include <dxgi1_2.h>
#include <wrl/client.h>

#include "../protocol.h"
#include "base.h"

struct Monitor {
  Screen screen;
  std::wstring device;
};
std::vector<Monitor> listMonitors();

/**
 * Windows shows no pointer after touch or pen, nor while no mouse is attached, but whoever operates the screen from afar
 * needs one. On the user's desktop a program may have hidden it on purpose, so without a mouse only the secure ones get it.
 */
void revealPointer(CURSORINFO& cursor, bool secure, bool mousePresent);

/** One monitor. Belongs to the thread that made it, and that thread stays on one desktop. */
class Grabber {
 public:
  explicit Grabber(Monitor m);
  ~Grabber();
  Grabber(const Grabber&) = delete;
  Grabber& operator=(const Grabber&) = delete;

  const Monitor& monitor() const { return monitor_; }
  /** Looks at the screen; true when the picture or the pointer on it is not the one of the last frame(). */
  bool look(const CURSORINFO& cursor);
  /** The current picture with the pointer, as the content of an 'F' message. Null when there is none. */
  Payload frame();
  const wchar_t* method() const { return duplication_ ? L"duplication" : L"GDI"; }

 private:
  struct Dib {
    HDC dc = nullptr;
    HBITMAP bitmap = nullptr;
    HGDIOBJ old = nullptr;
    uint8_t* bits = nullptr;
    bool create(uint32_t width, uint32_t height);
    ~Dib();
  };
  enum class Result { same, changed, lost };

  bool openDuplication();
  Result duplicate();
  Result blit();

  const Monitor monitor_;
  const uint32_t width_, height_;
  const size_t stride_, bytes_;
  HDC screen_ = nullptr;
  Dib base_, last_, composed_;
  bool have_ = false, fresh_ = false;

  Microsoft::WRL::ComPtr<ID3D11Device> device_;
  Microsoft::WRL::ComPtr<ID3D11DeviceContext> context_;
  Microsoft::WRL::ComPtr<IDXGIOutputDuplication> duplication_;
  Microsoft::WRL::ComPtr<ID3D11Texture2D> staging_;
  ULONGLONG retryAt_ = 0;
  DWORD retryMs_ = 500;

  CURSORINFO cursor_{};
};
