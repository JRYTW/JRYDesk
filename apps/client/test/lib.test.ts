import { describe, expect, it } from 'vitest';
import { formatBytes, parseLink } from '../src/lib/env.ts';
import { AppStorage, webStorage } from '../src/lib/storage.ts';
import { digitCaret, formatPartialId } from '../src/lib/id.ts';

describe('QR link', () => {
  it('reads id and password', () => {
    expect(parseLink('#id=123456789&pw=Ab%2B3xYz9')).toEqual({ hostId: '123456789', password: 'Ab+3xYz9' });
    expect(parseLink('#id=123%20456%20789')).toEqual({ hostId: '123456789' });
  });
  it.each(['', '#', '#pw=x', '#id=12', '#id=<script>', `#id=123456789&pw=${'x'.repeat(2000)}`])('rejects %s', (h) => {
    expect(parseLink(h)).toBeNull();
  });
});

describe('id field', () => {
  it('groups digits while typing', () => {
    expect(formatPartialId('1234')).toBe('123 4');
    expect(formatPartialId('123')).toBe('123');
    expect(formatPartialId('12a3-456 7890123')).toBe('123 456 789');
  });
  it('keeps the caret after the same digit', () => {
    expect(digitCaret('123 4', 4)).toBe(5);
    expect(digitCaret('123 4', 3)).toBe(3);
    expect(digitCaret('123 456 789', 9)).toBe(11);
  });
});

describe('storage', () => {
  it('works when storage throws, and keeps a stable device id', () => {
    const broken = webStorage(() => {
      throw new Error('denied');
    });
    const a = new AppStorage(broken, broken);
    expect(a.deviceId).toMatch(/^[\w-]{32}$/);
    expect(new AppStorage(broken, broken).deviceId).toBe(a.deviceId);
  });
  it('keeps favourites beyond the recent limit and ignores damaged data', () => {
    const map = new Map<string, string>([['pd.hosts', '[{"id":"1"},5,null]'], ['pd.prefs', '[]']]);
    const kv = { get: (k: string) => map.get(k) ?? null, set: (k: string, v: string | null) => void (v === null ? map.delete(k) : map.set(k, v)) };
    const s = new AppStorage(kv, kv);
    expect(s.hosts()).toEqual([]);
    s.touchHost('100000000', 'fav');
    s.updateHost('100000000', { favorite: true, alias: '老家' });
    for (let i = 1; i <= 25; i++) s.touchHost(String(100000000 + i), `pc${i}`);
    expect(s.hosts()).toHaveLength(21);
    expect(s.hosts().find((h) => h.favorite)).toMatchObject({ alias: '老家' });
  });
});

it('formats sizes', () => {
  expect([0, 1023, 1536, 150 * 1024 ** 2, 1.2 * 1024 ** 3].map(formatBytes)).toEqual(['0 B', '1023 B', '1.5 KB', '150 MB', '1.2 GB']);
});
