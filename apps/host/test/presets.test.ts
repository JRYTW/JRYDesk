import { expect, it } from 'vitest';
import { PRESETS, scaleFor } from '../src/renderer/rtc/presets.ts';

it('scales by the real size of the display and never enlarges', () => {
  const scale = (quality: keyof typeof PRESETS, display: number) => scaleFor(PRESETS[quality].longSide, display);
  expect([scale('smooth', 2560), scale('balanced', 2560), scale('sharp', 2560)]).toEqual([2, 2560 / 1920, 1]);
  expect([scale('smooth', 1024), scale('balanced', 1366), scale('sharp', 3840)]).toEqual([1, 1, 1]);
});
