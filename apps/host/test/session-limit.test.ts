import { generateKeyPairSync, sign } from 'node:crypto';
import { FREE_SESSION_MS, GUEST_DAY_MS, randomToken, type HostPlan, type Plan } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESUME_MS } from '../src/main/auth.ts';
import { BADGE_WAIT_MS, GRACE_MS, GuestTime, readBadge, readGuestDay, SessionLimits, type GuestDay } from '../src/main/session-limit.ts';
import type { CloseCause, Peer } from '../src/main/session-manager.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const badgeKey = publicKey.export({ format: 'jwk' }).x!;
const DEVICE = 'device-of-anna-1';
const MINUTE = 60_000;

function badge(plan: Plan, device = DEVICE, until = Date.now() + 3600_000, key = privateKey, signedIn = true): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, plan, device, until, signedIn })).toString('base64url');
  return `${payload}.${sign(null, Buffer.from(payload), key).toString('base64url')}`;
}

let plan: HostPlan | null;
let limits: SessionLimits;
let said: string[];
let saved: GuestDay[];
let n = 0;
beforeEach(() => {
  vi.useFakeTimers();
  plan = { plan: 'free', limits: true, badgeKey, signedIn: true };
  vi.setSystemTime(new Date(2026, 5, 1, 12));
  said = [];
  saved = [];
  limits = new SessionLimits({
    plan: () => plan, limit: (p) => (p === 'free' ? FREE_SESSION_MS : null), guest: new GuestTime(undefined, (g) => saved.push(g)), guestMs: GUEST_DAY_MS,
    over: (id, why) => said.push(why === 'time-limit' ? `over ${id}` : `${why} ${id}`), changed: (id) => said.push(`changed ${id}`),
  });
});
afterEach(() => void vi.useRealTimers());

const come = (resumed = false, deviceId = DEVICE): Peer => {
  const peer = { id: `s${++n}`, deviceId, resumed } as Peer;
  limits.came(peer);
  return peer;
};
const left = (p: Peer) => { const ms = limits.leftMs(p.id); return ms === null ? null : ms / MINUTE; };
const pass = (minutes: number) => vi.advanceTimersByTime(minutes * MINUTE);

describe('a badge', () => {
  it('counts only for its own device, before it ends, and with the signature of the server', () => {
    expect(readBadge(badge('paid'), badgeKey, DEVICE)?.plan).toBe('paid');
    expect(readBadge(badge('paid', 'another-device-1'), badgeKey, DEVICE)).toBeNull();
    expect(readBadge(badge('paid', DEVICE, Date.now()), badgeKey, DEVICE)).toBeNull();
    expect(readBadge(badge('paid', DEVICE, undefined, generateKeyPairSync('ed25519').privateKey), badgeKey, DEVICE)).toBeNull();
    const [payload, signature] = badge('free').split('.') as [string, string];
    const forged = Buffer.from(Buffer.from(payload, 'base64url').toString().replace('free', 'paid')).toString('base64url');
    expect(readBadge(`${forged}.${signature}`, badgeKey, DEVICE)).toBeNull();
    for (const junk of ['', 'x', `${payload}.`, randomToken(80)]) expect(readBadge(junk, badgeKey, DEVICE)).toBeNull();
  });
});

describe('the time of a connection', () => {
  it('is over after ten minutes, and the next one begins anew at once', () => {
    const p = come();
    expect(left(p)).toBe(10);
    pass(9.9);
    expect(said).toEqual([]);
    pass(0.1);
    expect(said).toEqual([`over ${p.id}`]);
    limits.left(p, 'time-limit');
    expect(left(come(true))).toBe(10);
  });

  it('goes on when the link broke and was resumed, however often', () => {
    let p = come();
    for (const cause of ['connection-lost', 'timeout', 'error', 'replaced'] as unknown as CloseCause[]) {
      pass(2);
      limits.left(p, cause);
      p = come(true);
    }
    expect(left(p)).toBe(2);
    pass(2);
    expect(said).toEqual([`over ${p.id}`]);
  });

  it('is new after a login by password, after somebody hung up, for another device, and long after', () => {
    const again = (cause: string, resumed: boolean, wait = 0, device = DEVICE) => {
      const p = come();
      pass(4);
      limits.left(p, cause as CloseCause);
      vi.advanceTimersByTime(wait);
      const next = come(resumed, device);
      const ms = left(next);
      limits.left(next, 'client-left');
      return ms;
    };
    expect(again('error', false)).toBe(10);
    expect(again('client-left', true)).toBe(10);
    expect(again('closed-by-host', true)).toBe(10);
    expect(again('error', true, 0, 'another-device-1')).toBe(10);
    expect(again('error', true, RESUME_MS)).toBe(10);
    expect(again('error', true)).toBe(6);
  });

  it('is new when the old one ran out while the link was away: nobody is cut off in the first second', () => {
    const p = come();
    pass(28);
    limits.left(p, 'error');
    pass(5);
    expect(left(come(true))).toBe(10);
  });

  it('goes on in another host of this computer', () => {
    const p = come();
    pass(3);
    limits.left(p, 'handoff');
    const since = limits.since(DEVICE)!;
    const other = new SessionLimits({ plan: () => plan, limit: () => FREE_SESSION_MS, guest: new GuestTime(), guestMs: GUEST_DAY_MS, over: () => {}, changed: () => {} });
    other.goOn(DEVICE, since);
    other.came({ id: 'x', deviceId: DEVICE, resumed: true } as Peer);
    expect(other.leftMs('x')).toBe(7 * MINUTE);
    other.goOn(DEVICE, Date.now() + 1e9);
    expect(other.since(DEVICE)).toBe(Date.now());
  });
});

describe('no limit', () => {
  it('without plans, on a server without limits, and with a better plan on either side', () => {
    plan = null;
    expect(left(come())).toBeNull();
    plan = { plan: 'free', limits: false, badgeKey, signedIn: true };
    expect(left(come())).toBeNull();
    plan = { plan: 'paid', limits: true, badgeKey, signedIn: true };
    expect(left(come())).toBeNull();
    plan = { plan: 'free', limits: true, badgeKey, signedIn: true };
    const p = come();
    limits.badge(p.id, badge('free'));
    limits.badge(p.id, badge('admin', 'another-device-1'));
    expect(left(p)).toBe(10);
    limits.badge(p.id, badge('paid'));
    limits.badge(p.id, badge('paid'));
    expect([left(p), said]).toEqual([null, [`changed ${p.id}`]]);
    pass(100);
    expect(said).toHaveLength(1);
  });

  it('comes and goes with the plan of this computer, and never ends a connection at once', () => {
    const p = come();
    pass(3);
    plan = { ...plan!, plan: 'paid' };
    limits.update();
    limits.update();
    expect([left(p), said]).toEqual([null, [`changed ${p.id}`]]);
    pass(1);
    plan = { ...plan!, plan: 'free' };
    limits.update();
    expect(left(p)).toBe(6);
    plan = { ...plan!, plan: 'paid' };
    limits.update();
    pass(100);
    plan = { ...plan!, plan: 'free' };
    limits.update();
    expect(left(p)).toBe(GRACE_MS / MINUTE);
  });
});

describe('nobody signed in', () => {
  const guest = (peer: Peer) => { limits.badge(peer.id, badge('free', DEVICE, undefined, privateKey, false)); return peer; };
  beforeEach(() => void (plan = { ...plan!, signedIn: false }));

  it('has one time a day for all connections together', () => {
    const a = guest(come());
    expect(left(a)).toBe(30);
    pass(10);
    const b = come(false, 'another-device-1');
    expect(left(b)).toBe(20);
    pass(5);
    limits.left(a, 'client-left');
    pass(5);
    limits.left(b, 'client-left');
    pass(60);
    const c = come();
    expect(left(c)).toBe(10);
    pass(10);
    expect(said).toEqual([`guest-limit ${c.id}`]);
    limits.left(c, 'guest-limit');
    expect(saved.at(-1)).toEqual({ day: '2026-06-01', ms: GUEST_DAY_MS });
  });

  it('waits a moment for the badge when the day is used up', () => {
    const a = come();
    pass(30);
    limits.left(a, 'guest-limit');
    const b = come();
    expect(limits.leftMs(b.id)).toBe(BADGE_WAIT_MS);
    limits.badge(b.id, badge('free'));
    expect([left(b), said]).toEqual([10, [`guest-limit ${a.id}`, `changed ${b.id}`]]);
    limits.left(b, 'client-left');
    const c = guest(come());
    vi.advanceTimersByTime(BADGE_WAIT_MS);
    expect(said.at(-1)).toBe(`guest-limit ${c.id}`);
  });

  it('starts anew at midnight, also in the middle of a connection', () => {
    vi.setSystemTime(new Date(2026, 5, 1, 23, 40));
    const a = come();
    pass(30);
    expect([left(a), said]).toEqual([20, [`changed ${a.id}`]]);
    pass(20);
    expect(said.at(-1)).toBe(`guest-limit ${a.id}`);
  });

  it('goes on after the program was started again, and does not count those who are signed in', () => {
    const time = new GuestTime(readGuestDay({ day: '2026-06-01', ms: 25 * MINUTE }));
    expect(time.usedMs()).toBe(25 * MINUTE);
    vi.setSystemTime(new Date(2026, 5, 2, 0, 1));
    expect(time.usedMs()).toBe(0);
    for (const junk of [null, 1, { day: 'x', ms: 1 }, { day: '2026-06-01', ms: -1 }]) expect(readGuestDay(junk)).toEqual({ day: '', ms: 0 });
    limits.badge(come().id, badge('free'));
    pass(9);
    expect(saved.at(-1)?.ms).toBe(0);
  });
});
