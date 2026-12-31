#include "nv12.h"

namespace {
// 16-bit fixed point: 219/255 of the luma weights, 224/255 of the chroma weights. Each chroma row sums to 0.
constexpr int kYr = 11966, kYg = 40254, kYb = 4064;
constexpr int kUr = -6596, kUg = -22189, kUb = 28785;
constexpr int kVr = 28785, kVg = -26145, kVb = -2640;
constexpr int kHalf = 1 << 15;
}  // namespace

void bgraToNv12(const uint8_t* bgra, size_t stride, uint32_t width, uint32_t height, uint8_t* out) {
  uint8_t* luma = out;
  for (uint32_t y = 0; y < height; y++, luma += width) {
    const uint8_t* p = bgra + y * stride;
    for (uint32_t x = 0; x < width; x++) {
      luma[x] = static_cast<uint8_t>(16 + ((kYb * p[4 * x] + kYg * p[4 * x + 1] + kYr * p[4 * x + 2] + kHalf) >> 16));
    }
  }
  uint8_t* chroma = luma;
  for (uint32_t y = 0; y < height; y += 2, chroma += width) {
    const uint8_t* a = bgra + y * stride;
    const uint8_t* b = a + stride;
    for (uint32_t x = 0; x < width; x += 2) {
      const uint8_t *p = a + 4 * x, *q = b + 4 * x;
      const int blue = p[0] + p[4] + q[0] + q[4], green = p[1] + p[5] + q[1] + q[5], red = p[2] + p[6] + q[2] + q[6];
      chroma[x] = static_cast<uint8_t>(128 + ((kUr * red + kUg * green + kUb * blue + 4 * kHalf) >> 18));
      chroma[x + 1] = static_cast<uint8_t>(128 + ((kVr * red + kVg * green + kVb * blue + 4 * kHalf) >> 18));
    }
  }
}
