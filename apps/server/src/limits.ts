/** Fixed-window counter per key. Holds at most `maxKeys`, dropping the oldest windows first. */
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; start: number }>();

  constructor(private readonly limit: number, private readonly windowMs = 60_000, private readonly maxKeys = 10_000) {}

  get size(): number {
    return this.windows.size;
  }

  allow(key: string, now = Date.now()): boolean {
    const w = this.windows.get(key);
    if (w && now - w.start < this.windowMs) return ++w.count <= this.limit;
    // Re-inserting keeps the Map ordered by window start, so the first key is always the oldest.
    this.windows.delete(key);
    if (this.windows.size >= this.maxKeys) this.windows.delete(this.windows.keys().next().value!);
    this.windows.set(key, { count: 1, start: now });
    return true;
  }

  /** Whether nothing is left for `key`; asking does not count. */
  spent(key: string, now = Date.now()): boolean {
    const w = this.windows.get(key);
    return w !== undefined && now - w.start < this.windowMs && w.count >= this.limit;
  }

  sweep(now = Date.now()): void {
    for (const [key, w] of this.windows) {
      if (now - w.start < this.windowMs) break;
      this.windows.delete(key);
    }
  }
}

export class TokenBucket {
  private tokens: number;
  private last = performance.now();

  constructor(private readonly capacity: number, private readonly perSecond: number) {
    this.tokens = capacity;
  }

  take(cost = 1): boolean {
    const now = performance.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}
