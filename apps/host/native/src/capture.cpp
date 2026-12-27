#include "capture.h"

#include <algorithm>
#include <cstring>

#include "nv12.h"

using Microsoft::WRL::ComPtr;

namespace {
bool visible(const CURSORINFO& c) { return (c.flags & CURSOR_SHOWING) && c.hCursor; }

/** Room around the pointer that covers the largest one Windows offers. */
bool nearMonitor(const CURSORINFO& c, const Screen& s) {
  constexpr LONG margin = 256;
  const LONG x = c.ptScreenPos.x - s.x, y = c.ptScreenPos.y - s.y;
  return x > -margin && y > -margin && x < static_cast<LONG>(s.width) + margin && y < static_cast<LONG>(s.height) + margin;
}

void drawPointer(HDC dc, const CURSORINFO& c, const Screen& s) {
  ICONINFO info{};
  if (!GetIconInfo(c.hCursor, &info)) return;
  if (info.hbmMask) DeleteObject(info.hbmMask);
  if (info.hbmColor) DeleteObject(info.hbmColor);
  DrawIconEx(dc, c.ptScreenPos.x - s.x - static_cast<int>(info.xHotspot), c.ptScreenPos.y - s.y - static_cast<int>(info.yHotspot), c.hCursor, 0, 0, 0,
             nullptr, DI_NORMAL);
}

BOOL CALLBACK addMonitor(HMONITOR h, HDC, LPRECT, LPARAM param) {
  auto& out = *reinterpret_cast<std::vector<Monitor>*>(param);
  MONITORINFOEXW info;
  info.cbSize = sizeof info;
  if (out.size() >= kMaxScreens || !GetMonitorInfoW(h, &info)) return TRUE;
  // \\.\DISPLAY3 -> 3: stays the same while other monitors come and go.
  const std::wstring device = info.szDevice;
  const size_t digits = device.find_last_not_of(L"0123456789") + 1;
  const RECT& r = info.rcMonitor;
  if (r.right - r.left < 2 || r.bottom - r.top < 2) return TRUE;
  out.push_back({{static_cast<uint32_t>(wcstoul(device.c_str() + digits, nullptr, 10)), utf8(device), r.left, r.top, static_cast<uint32_t>(r.right - r.left),
                  static_cast<uint32_t>(r.bottom - r.top), (info.dwFlags & MONITORINFOF_PRIMARY) != 0},
                 device});
  return TRUE;
}
}  // namespace

std::vector<Monitor> listMonitors() {
  std::vector<Monitor> out;
  EnumDisplayMonitors(nullptr, nullptr, addMonitor, reinterpret_cast<LPARAM>(&out));
  return out;
}

void revealPointer(CURSORINFO& cursor, bool secure, bool mousePresent) {
  if (cursor.flags != CURSOR_SUPPRESSED && (cursor.flags != 0 || !secure || mousePresent)) return;
  cursor.flags = CURSOR_SHOWING;
  if (!cursor.hCursor) cursor.hCursor = LoadCursorW(nullptr, IDC_ARROW);
}

bool Grabber::Dib::create(uint32_t width, uint32_t height) {
  if (bits) return true;
  BITMAPINFO info{};
  info.bmiHeader = {sizeof info.bmiHeader, static_cast<LONG>(width), -static_cast<LONG>(height), 1, 32, BI_RGB, 0, 0, 0, 0, 0};
  void* p = nullptr;
  dc = CreateCompatibleDC(nullptr);
  bitmap = dc ? CreateDIBSection(dc, &info, DIB_RGB_COLORS, &p, nullptr, 0) : nullptr;
  if (!bitmap) return false;
  old = SelectObject(dc, bitmap);
  bits = static_cast<uint8_t*>(p);
  return true;
}

Grabber::Dib::~Dib() {
  if (old) SelectObject(dc, old);
  if (bitmap) DeleteObject(bitmap);
  if (dc) DeleteDC(dc);
}

// NV12 needs even sizes; an odd last row or column is left out.
Grabber::Grabber(Monitor m)
    : monitor_(std::move(m)), width_(monitor_.screen.width & ~1u), height_(monitor_.screen.height & ~1u),
      stride_(static_cast<size_t>(width_) * 4), bytes_(stride_ * height_), screen_(GetDC(nullptr)) {}

Grabber::~Grabber() {
  if (screen_) ReleaseDC(nullptr, screen_);
}

bool Grabber::openDuplication() {
  duplication_.Reset();
  staging_.Reset();
  ComPtr<IDXGIFactory1> factory;
  if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return false;
  ComPtr<IDXGIAdapter1> adapter;
  for (UINT a = 0; factory->EnumAdapters1(a, adapter.ReleaseAndGetAddressOf()) == S_OK; a++) {
    ComPtr<IDXGIOutput> output;
    for (UINT o = 0; adapter->EnumOutputs(o, output.ReleaseAndGetAddressOf()) == S_OK; o++) {
      DXGI_OUTPUT_DESC desc;
      if (FAILED(output->GetDesc(&desc)) || monitor_.device != desc.DeviceName) continue;
      // The picture of a turned monitor arrives unturned. GDI has it the right way round.
      if (desc.Rotation != DXGI_MODE_ROTATION_IDENTITY && desc.Rotation != DXGI_MODE_ROTATION_UNSPECIFIED) return false;
      ComPtr<IDXGIOutput1> output1;
      device_.Reset();
      context_.Reset();
      if (FAILED(output.As(&output1)) ||
          FAILED(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &device_, nullptr, &context_)) ||
          FAILED(output1->DuplicateOutput(device_.Get(), &duplication_))) {
        return false;
      }
      DXGI_OUTDUPL_DESC dup;
      duplication_->GetDesc(&dup);
      if (dup.ModeDesc.Width == monitor_.screen.width && dup.ModeDesc.Height == monitor_.screen.height) return true;
      duplication_.Reset();
      return false;
    }
  }
  return false;
}

Grabber::Result Grabber::duplicate() {
  DXGI_OUTDUPL_FRAME_INFO info;
  ComPtr<IDXGIResource> resource;
  const HRESULT hr = duplication_->AcquireNextFrame(0, &info, &resource);
  if (hr == DXGI_ERROR_WAIT_TIMEOUT) return Result::same;
  if (FAILED(hr)) return Result::lost;
  Result result = Result::same;
  ComPtr<ID3D11Texture2D> texture;
  // Without a present time only the pointer moved.
  if (info.LastPresentTime.QuadPart != 0) {
    result = Result::lost;
    if (SUCCEEDED(resource.As(&texture))) {
      D3D11_TEXTURE2D_DESC desc;
      texture->GetDesc(&desc);
      const bool usable = desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM && desc.Width >= width_ && desc.Height >= height_;
      desc.Usage = D3D11_USAGE_STAGING;
      desc.BindFlags = 0;
      desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
      desc.MiscFlags = 0;
      D3D11_MAPPED_SUBRESOURCE map;
      if (usable && (staging_ || SUCCEEDED(device_->CreateTexture2D(&desc, nullptr, &staging_)))) {
        context_->CopyResource(staging_.Get(), texture.Get());
        if (SUCCEEDED(context_->Map(staging_.Get(), 0, D3D11_MAP_READ, 0, &map))) {
          for (uint32_t y = 0; y < height_; y++) memcpy(base_.bits + y * stride_, static_cast<const uint8_t*>(map.pData) + y * map.RowPitch, stride_);
          context_->Unmap(staging_.Get(), 0);
          result = Result::changed;
        }
      }
    }
  }
  duplication_->ReleaseFrame();
  return result;
}

Grabber::Result Grabber::blit() {
  if (!last_.create(width_, height_)) return Result::lost;
  GdiFlush();
  memcpy(last_.bits, base_.bits, bytes_);
  if (!BitBlt(base_.dc, 0, 0, static_cast<int>(width_), static_cast<int>(height_), screen_, monitor_.screen.x, monitor_.screen.y, SRCCOPY | CAPTUREBLT)) {
    return Result::lost;
  }
  GdiFlush();
  return have_ && memcmp(last_.bits, base_.bits, bytes_) == 0 ? Result::same : Result::changed;
}

bool Grabber::look(const CURSORINFO& cursor) {
  if (!screen_ || !base_.create(width_, height_)) return false;
  Result r = Result::lost;
  if (duplication_) {
    r = duplicate();
    if (r == Result::lost) {
      // Another desktop, a new mode, or a driver that went away: GDI carries on until it can be opened again.
      duplication_.Reset();
      retryAt_ = GetTickCount64() + retryMs_;
    } else {
      retryMs_ = 500;
    }
  }
  if (r == Result::lost) {
    // Also first of all: duplication says nothing until something moves.
    r = blit();
    if (GetTickCount64() >= retryAt_ && !openDuplication()) {
      retryAt_ = GetTickCount64() + retryMs_;
      retryMs_ = std::min<DWORD>(retryMs_ * 2, 30'000);
    }
  }
  if (r == Result::changed) have_ = fresh_ = true;

  const bool was = visible(cursor_) && nearMonitor(cursor_, monitor_.screen), is = visible(cursor) && nearMonitor(cursor, monitor_.screen);
  if (was != is || (is && (cursor.hCursor != cursor_.hCursor || cursor.ptScreenPos.x != cursor_.ptScreenPos.x || cursor.ptScreenPos.y != cursor_.ptScreenPos.y))) {
    fresh_ = true;
  }
  cursor_ = cursor;
  return have_ && fresh_;
}

Payload Grabber::frame() {
  const size_t size = frameBytes(width_, height_);
  if (!have_ || size == 0) return nullptr;
  const uint8_t* picture = base_.bits;
  if (visible(cursor_) && nearMonitor(cursor_, monitor_.screen) && composed_.create(width_, height_)) {
    memcpy(composed_.bits, base_.bits, bytes_);
    drawPointer(composed_.dc, cursor_, monitor_.screen);
    GdiFlush();
    picture = composed_.bits;
  }
  const auto out = std::make_shared<Bytes>(size);
  writeFrameHeader(out->data(), {monitor_.screen.id, width_, height_});
  bgraToNv12(picture, stride_, width_, height_, out->data() + kFrameHeaderBytes);
  fresh_ = false;
  return out;
}
