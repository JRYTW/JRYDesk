import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MouseKeys } from '../src/main/input/winapi.ts';
import { Pointer, pointerStore, type PointerStore } from '../src/main/pointer.ts';

/** As this PC reported them: the upper bits are states. */
const USUAL: MouseKeys = { flags: 0x9000003e, maxSpeed: 80, timeToMaxSpeed: 3000, ctrlSpeed: 0 };
const OURS: MouseKeys = { flags: 3, maxSpeed: 10, timeToMaxSpeed: 1000, ctrlSpeed: 0 };

/** Windows, as far as the pointer is concerned. */
class FakeWindows {
  keys: MouseKeys = { ...USUAL };
  devices = 0;
  hiddenByGame = false;
  touched = false;
  otherDesktop = false;
  refuses = false;
  readonly set = vi.fn();

  private get helped() { return (this.keys.flags & 1) !== 0; }
  mice() { return this.devices; }
  mousePresent() { return this.devices > 0 || this.helped; }
  cursorFlags() {
    if (this.otherDesktop) return null;
    if (this.touched && !this.helped) return 2;
    return this.mousePresent() && !this.hiddenByGame ? 1 : 0;
  }
  mouseKeys() { return { ...this.keys }; }
  setMouseKeys(k: MouseKeys) {
    // Like Windows: states cannot be set.
    if (this.refuses || k.flags > 0xff) return false;
    this.set(k.flags);
    this.keys = { ...k, flags: (k.flags | 0x90000000) >>> 0 };
    return true;
  }
}

const memory = (value: MouseKeys | null = null): PointerStore & { value: MouseKeys | null } => ({
  value,
  read() { return this.value; },
  write(before) { this.value = before; },
});
const on = (w: FakeWindows) => (w.keys.flags & 1) !== 0;
const move = (p: Pointer, times = 1) => {
  for (let i = 0; i < times; i++) {
    p.moved();
    vi.advanceTimersByTime(130);
  }
};

describe('pointer of the computer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('appears for as long as somebody may move it, and everything is as before afterwards', () => {
    const w = new FakeWindows(), store = memory();
    const p = new Pointer(w, store);
    expect(w.set).not.toHaveBeenCalled();
    p.use(true);
    p.use(true);
    expect(w.set.mock.calls).toEqual([[3]]);
    expect(store.value).toEqual(USUAL);
    move(p, 20);
    vi.advanceTimersByTime(60_000);
    p.use(false);
    expect(w.set.mock.calls).toEqual([[3], [0x3e]]);
    expect(w.keys).toEqual({ ...USUAL });
    expect(store.value).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is none of our business with a mouse, also when a game hides it', () => {
    const w = new FakeWindows(), store = memory();
    w.devices = 1;
    const p = new Pointer(w, store);
    p.use(true);
    move(p, 10);
    w.hiddenByGame = true;
    move(p, 10);
    vi.advanceTimersByTime(60_000);
    p.use(false);
    expect(w.set).not.toHaveBeenCalled();
  });

  it('comes back when touch or pen suppressed it, but only once moving did not help', () => {
    const w = new FakeWindows();
    w.devices = 1;
    w.touched = true;
    const p = new Pointer(w, memory());
    p.use(true);
    vi.advanceTimersByTime(60_000);
    move(p);
    expect(on(w)).toBe(false);
    w.touched = false;
    move(p);
    w.touched = true;
    move(p);
    expect(on(w)).toBe(false);
    move(p);
    expect(on(w)).toBe(true);
  });

  it('looks once for a whole stream of moves', () => {
    const w = new FakeWindows();
    w.devices = 1;
    const look = vi.spyOn(w, 'cursorFlags');
    const p = new Pointer(w, memory());
    p.moved();
    p.use(true);
    look.mockClear();
    for (let i = 0; i < 1000; i++) p.moved();
    vi.advanceTimersByTime(130);
    expect(look).toHaveBeenCalledOnce();
  });

  it('gives way to a mouse that is plugged in, and takes over again when it is gone', () => {
    const w = new FakeWindows(), store = memory();
    const p = new Pointer(w, store);
    p.use(true);
    w.devices = 1;
    vi.advanceTimersByTime(1000);
    expect(on(w)).toBe(false);
    expect(store.value).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(on(w)).toBe(false);
    w.devices = 0;
    vi.advanceTimersByTime(1000);
    expect(on(w)).toBe(true);
    p.use(false);
    expect(w.keys).toEqual(USUAL);
  });

  it('leaves Mouse Keys alone that somebody uses', () => {
    const w = new FakeWindows(), store = memory();
    w.keys = { ...USUAL, flags: 0x3f };
    w.touched = true;
    const p = new Pointer(w, store);
    p.use(true);
    move(p, 5);
    p.use(false);
    expect(w.set).not.toHaveBeenCalled();
    expect(store.value).toBeNull();
  });

  it('does not overwrite what somebody chose in the meantime', () => {
    const w = new FakeWindows(), store = memory();
    const p = new Pointer(w, store);
    p.use(true);
    w.keys = { flags: 0x3f, maxSpeed: 200, timeToMaxSpeed: 2000, ctrlSpeed: 4 };
    p.use(false);
    expect(w.keys.maxSpeed).toBe(200);
    expect(store.value).toBeNull();
  });

  it('waits while the lock screen has the screen, and keeps trying when Windows refuses', () => {
    const w = new FakeWindows(), store = memory();
    w.otherDesktop = true;
    const p = new Pointer(w, store);
    p.use(true);
    move(p, 3);
    expect(on(w)).toBe(false);
    w.otherDesktop = false;
    w.refuses = true;
    vi.advanceTimersByTime(3000);
    expect(store.value).toBeNull();
    w.refuses = false;
    vi.advanceTimersByTime(1000);
    expect(on(w)).toBe(true);
    w.refuses = true;
    p.use(false);
    expect(store.value).toEqual(USUAL);
    w.refuses = false;
    vi.advanceTimersByTime(1000);
    expect(w.keys).toEqual(USUAL);
    expect(store.value).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans up after a crash, but not after signing in again', () => {
    const w = new FakeWindows();
    w.keys = { ...OURS };
    const crashed = memory({ ...USUAL });
    new Pointer(w, crashed);
    expect(w.keys).toEqual(USUAL);
    expect(crashed.value).toBeNull();

    const fresh = new FakeWindows(), old = memory({ ...OURS, flags: 0x3f });
    new Pointer(fresh, old);
    expect(fresh.set).not.toHaveBeenCalled();
    expect(old.value).toBeNull();
  });

  it('can go on right after a crash', () => {
    const w = new FakeWindows(), store = memory({ ...USUAL });
    w.keys = { ...OURS };
    w.refuses = true;
    const p = new Pointer(w, store);
    expect(store.value).toEqual(USUAL);
    p.use(true);
    w.refuses = false;
    p.use(false);
    expect(w.keys).toEqual(USUAL);
  });

  it('does nothing at all without Windows', () => {
    const store = memory({ ...USUAL });
    const p = new Pointer(null, store);
    p.use(true);
    p.moved();
    p.use(false);
    expect(store.value).toEqual(USUAL);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('keeps the setting in a file that may be broken', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pointer-'));
  try {
    const store = pointerStore(dir), file = path.join(dir, 'pointer.json');
    expect(store.read()).toBeNull();
    store.write(USUAL);
    expect(pointerStore(dir).read()).toEqual(USUAL);
    for (const broken of ['', '{', 'null', '[]', '{"flags":1}', JSON.stringify({ ...USUAL, maxSpeed: -1 }), JSON.stringify({ ...USUAL, flags: '3' })]) {
      fs.writeFileSync(file, broken);
      expect(store.read()).toBeNull();
    }
    store.write(null);
    store.write(null);
    expect(fs.existsSync(file)).toBe(false);
    // Nothing breaks when the disk does not take it.
    pointerStore(path.join(dir, 'gone')).write(USUAL);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
