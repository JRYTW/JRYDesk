#pragma once
#include <cstddef>
#include <cstdint>

/**
 * BGRX to NV12, BT.709, limited range. `width` and `height` are even; `out` holds width * height * 3 / 2 bytes.
 * Chroma is the mean of each 2 x 2 block.
 */
void bgraToNv12(const uint8_t* bgra, size_t stride, uint32_t width, uint32_t height, uint8_t* out);
