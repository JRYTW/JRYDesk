import { describe, expect, it } from 'vitest';
import { comesOverRelay, Detours, netOf, overTcp, readDetours, seenOutside, withoutDirect, type DetourList } from '../src/main/detour.ts';

const HOUR = 3600_000;

describe('the detour', () => {
  let now = 1_000_000;
  const make = (list?: DetourList) => {
    const saved: DetourList[] = [];
    return { d: new Detours(list, (l) => saved.push(l), () => now), saved };
  };

  it('is for whoever comes back at once after a silent link, in that network, for a day', () => {
    const { d, saved } = make();
    expect(d.wanted('phone', '1.2.3.4')).toBe(false);
    d.lost('phone', '1.2.3.4', false);
    expect(d.wanted('phone', '1.2.200.9')).toBe(true);
    expect(saved).toHaveLength(1);
    expect(d.wanted('phone', '1.2.3.4')).toBe(true);
    expect(d.wanted('phone', '9.9.3.4')).toBe(false);
    expect(d.wanted('other', '1.2.3.4')).toBe(false);
    const again = make(readDetours(JSON.parse(JSON.stringify(saved[0]))));
    expect(again.d.wanted('phone', '1.2.3.4')).toBe(true);
    now += 25 * HOUR;
    expect(d.wanted('phone', '1.2.3.4')).toBe(false);
  });

  it('is not for somebody who comes later', () => {
    const { d } = make();
    d.lost('phone', '1.2.3.4', false);
    now += 60_000;
    expect(d.wanted('phone', '1.2.3.4')).toBe(false);
  });

  it('ends when it is no better', () => {
    const { d } = make();
    d.lost('phone', '1.2.3.4', false);
    d.wanted('phone', '1.2.3.4');
    d.lost('phone', '1.2.3.4', true);
    expect(d.wanted('phone', '1.2.3.4')).toBe(false);
  });

  it('knows networks and forgives broken settings', () => {
    expect([netOf('1.2.3.4'), netOf('::ffff:1.2.3.4'), netOf('2001:b400:e2::1')]).toEqual(['1.2', '1.2', '2001:b400']);
    expect(readDetours(null)).toEqual({});
    expect(readDetours({ a: 5, b: 'x', c: -1 })).toEqual({ a: 5 });
  });

  it('leaves only the relay over TCP', () => {
    const turn = { urls: ['turn:t.example:3478?transport=udp', 'turn:t.example:3478?transport=tcp'], username: 'u', credential: 'c' };
    expect(overTcp([{ urls: ['stun:t.example:3478'] }, turn])).toEqual([{ ...turn, urls: ['turn:t.example:3478?transport=tcp'] }]);
    const of = (type: string) => ({ candidate: `candidate:1 1 udp 2 1.2.3.4 5 typ ${type} generation 0`, sdpMid: '0', sdpMLineIndex: 0 });
    expect(['host', 'srflx', 'prflx', 'relay'].map((x) => comesOverRelay(of(x)))).toEqual([false, false, false, true]);
    expect(['host', 'srflx', 'prflx', 'relay'].map((x) => seenOutside(of(x)))).toEqual([false, true, false, true]);
    expect(comesOverRelay(null) && seenOutside(null)).toBe(true);
    expect(withoutDirect(`v=0\r\na=${of('host').candidate}\r\na=${of('relay').candidate}\r\na=mid:0\r\n`)).toBe(`v=0\r\na=${of('relay').candidate}\r\na=mid:0\r\n`);
  });
});
