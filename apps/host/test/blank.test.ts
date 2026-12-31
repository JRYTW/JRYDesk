import { beforeAll, expect, it, vi } from 'vitest';
import type { PictureWatch as Watch } from '../src/renderer/rtc/blank.ts';

let PictureWatch: typeof Watch;
beforeAll(async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  ({ PictureWatch } = await import('../src/renderer/rtc/blank.ts'));
});
const run = (...seen: [number, number | null][]) => {
  const w = new PictureWatch();
  return seen.map(([frames, light]) => w.add(frames, light));
};

it('says once whether there is a picture', () => {
  expect(run([30, 200], [30, 0], [30, 0])).toEqual(['ok', null, null]);
  expect(run([30, 0], [30, 2], [30, 6], [30, 0])).toEqual([null, null, 'black', null]);
  expect(run([30, 0], [30, 0], [30, 90])).toEqual([null, null, 'ok']);
  expect(run([0, null], [0, null], [0, null], [0, null], [0, null], [0, null])).toEqual([null, null, null, null, 'none', null]);
});

it('does not call it missing while pictures come that nobody could look at', () => {
  expect(run(...Array.from({ length: 9 }, () => [20, null] as [number, null]))).toEqual(Array(9).fill(null));
});

it('looks again after a new capture', () => {
  const w = new PictureWatch();
  expect([w.add(1, 99), w.open]).toEqual(['ok', false]);
  w.restart();
  expect([w.open, w.add(1, 99)]).toEqual([true, 'ok']);
});
