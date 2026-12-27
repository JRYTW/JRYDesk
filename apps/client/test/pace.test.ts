import { afterEach, expect, it, vi } from 'vitest';
import { Pace } from '../src/lib/pace.ts';

afterEach(() => vi.useRealTimers());

it('lets bulk data go at 32 MB a second, however long it was quiet before', () => {
  vi.useFakeTimers();
  const pace = new Pace();
  vi.advanceTimersByTime(60_000);
  let sent = 0;
  let first = 0;
  const end = performance.now() + 1000;
  while (performance.now() < end) {
    const wait = pace.take(32_768);
    if (wait === 0) sent += 32_768;
    else {
      first ||= sent;
      vi.advanceTimersByTime(wait);
    }
  }
  expect(first).toBeLessThanOrEqual(160 * 1024);
  expect(sent / 1e6).toBeGreaterThan(31);
  expect(sent / 1e6).toBeLessThan(33);
});
