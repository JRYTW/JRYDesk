import { verify } from 'node:crypto';
import { BADGE, parseBadge, type Badge, type HostPlan, type Plan } from '@jrydesk/protocol';
import type { CloseCause, Peer } from './session-manager.ts';
import { readPublicKey } from './update-core.ts';

/** A session that broke off goes on with its time when the device is back within this. */
export const BROKEN_MS = 10 * 60_000;

/** When a limit appears during a connection that had none, there is at least this much time left. */
export const GRACE_MS = 5 * 60_000;

/** Without an account a connection starts even when the day is used up: the badge of the other side comes right after the login. */
export const BADGE_WAIT_MS = 10_000;
const SAVE_MS = 60_000;

/** The day in local time, as YYYY-MM-DD, and what was used of it. */
export interface GuestDay { day: string; ms: number }
export const readGuestDay = (v: unknown): GuestDay => {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  return typeof o.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(o.day) && Number.isSafeInteger(o.ms) && (o.ms as number) >= 0 ? { day: o.day, ms: o.ms as number } : { day: '', ms: 0 };
};

/** How long this computer was used today while nobody was signed in. Connections at the same time count once. */
export class GuestTime {
  private since: number | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private used: GuestDay = { day: '', ms: 0 }, private readonly save: (used: GuestDay) => void = () => {}, private readonly now: () => number = Date.now) {}

  usedMs(): number {
    this.count();
    return this.used.ms;
  }

  /** Somebody is connected that way, or nobody any more. */
  run(on: boolean): void {
    if (on === (this.since !== null)) return;
    this.count();
    this.since = on ? this.now() : null;
    if (this.timer) clearInterval(this.timer);
    this.timer = on ? setInterval(() => this.keep(), SAVE_MS) : null;
    if (!on) this.save(this.used);
  }

  private keep(): void {
    this.count();
    this.save(this.used);
  }

  private count(): void {
    const now = new Date(this.now());
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (this.used.day !== day) {
      this.used = { day, ms: 0 };
      if (this.since !== null) this.since = Math.max(this.since, now.setHours(0, 0, 0, 0));
    }
    if (this.since === null) return;
    const at = this.now();
    this.used = { day, ms: this.used.ms + Math.max(0, at - this.since) };
    this.since = at;
  }
}

/** The plan that the server certifies to this device, or null: forged, expired, or of another device. */
export function readBadge(text: string, badgeKey: string, device: string, now = Date.now()): Badge | null {
  const key = BADGE.test(text) ? readPublicKey(badgeKey) : null;
  if (!key) return null;
  const [payload, signature] = text.split('.') as [string, string];
  if (!verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64url'))) return null;
  const badge = parseBadge(Buffer.from(payload, 'base64url').toString('utf8'));
  return badge && badge.device === device && badge.until > now ? badge : null;
}

/** guest: nobody is signed in on either side. null: no limit. */
type Tier = 'guest' | 'free' | null;

interface Seat {
  peer: Peer;
  since: number;
  /** Of the other side. It counts for the whole connection once it was shown. */
  plan: Plan;
  signedIn: boolean;
  tier: Tier;
  /** null: as long as people like. */
  endsAt: number | null;
  timer: NodeJS.Timeout | null;
}

export interface LimitDeps {
  /** What the server said about this computer; null when no server on the internet is in use, or one without plans. */
  plan(): HostPlan | null;
  /** How long a connection may last with this plan. */
  limit(plan: Plan): number | null;
  guest: GuestTime;
  guestMs: number;
  over(id: string, why: 'time-limit' | 'guest-limit'): void;
  /** The time that is left has changed. */
  changed(id: string): void;
}

/**
 * Ends connections of the free plan after a while (V4_SPEC 2). While nobody is signed in, all connections of a day share one
 * time (GuestTime). With an account every connection has its own, which runs from the login. A connection that broke and was
 * resumed goes on with its old time: otherwise a client could start anew by dropping the link. Every other login is a new
 * connection, and so is a resumed one whose old time is up, or which was ended on purpose by either side.
 */
export class SessionLimits {
  private readonly seats = new Map<string, Seat>();
  /** Logins whose link broke, by device. */
  private readonly broken = new Map<string, { since: number; until: number }>();

  constructor(private readonly d: LimitDeps, private readonly now: () => number = Date.now) {}

  came(peer: Peer): void {
    const before = peer.resumed ? this.since(peer.deviceId) : null;
    this.broken.delete(peer.deviceId);
    const seat: Seat = { peer, since: before ?? this.now(), plan: 'free', signedIn: false, tier: null, endsAt: null, timer: null };
    const max = this.d.limit('free');
    if (max !== null && this.now() - seat.since >= max) seat.since = this.now();
    this.seats.set(peer.id, seat);
    seat.tier = this.tier(seat);
    this.schedule(seat, this.end(seat, BADGE_WAIT_MS));
  }

  left(peer: Peer, cause: CloseCause): void {
    const seat = this.seats.get(peer.id);
    if (!seat) return;
    this.seats.delete(peer.id);
    if (seat.timer) clearTimeout(seat.timer);
    this.count();
    if (cause === 'client-left' || cause === 'closed-by-host' || cause === 'time-limit' || cause === 'guest-limit') this.broken.delete(peer.deviceId);
    else this.goOn(peer.deviceId, seat.since);
  }

  /** The login of a device whose link broke, for the host that goes on with it. */
  since(deviceId: string): number | null {
    const b = this.broken.get(deviceId);
    return b && b.until > this.now() ? b.since : null;
  }

  /** Another host of this computer had this connection until now. */
  goOn(deviceId: string, since: number): void {
    for (const [id, b] of this.broken) if (b.until <= this.now()) this.broken.delete(id);
    this.broken.set(deviceId, { since: Math.min(since, this.now()), until: this.now() + BROKEN_MS });
  }

  /** False for a badge that is not genuine. */
  badge(id: string, text: string): boolean {
    const seat = this.seats.get(id);
    const key = this.d.plan()?.badgeKey;
    const badge = seat && key ? readBadge(text, key, seat.peer.deviceId, this.now()) : null;
    if (!seat || !badge) return false;
    if (this.d.limit(badge.plan) === null) seat.plan = badge.plan;
    seat.signedIn ||= badge.signedIn;
    this.check(seat);
    return true;
  }

  /** The plan of this computer is another one. */
  update(): void {
    for (const seat of this.seats.values()) this.check(seat);
  }

  /** null: no limit. */
  endsAt(id: string): number | null {
    return this.seats.get(id)?.endsAt ?? null;
  }

  leftMs(id: string): number | null {
    const endsAt = this.endsAt(id);
    return endsAt === null ? null : Math.max(0, Math.round(endsAt - this.now()));
  }

  private tier(seat: Seat): Tier {
    const plan = this.d.plan();
    if (!plan?.limits || this.d.limit(seat.plan) === null || this.d.limit(plan.plan) === null) return null;
    return plan.signedIn || seat.signedIn ? 'free' : 'guest';
  }

  /** `least`: whatever was used up, there is that much time. */
  private end(seat: Seat, least: number): number | null {
    if (seat.tier === null) return null;
    if (seat.tier === 'guest') return this.now() + Math.max(this.d.guestMs - this.d.guest.usedMs(), Math.min(least, this.d.guestMs));
    const max = this.d.limit('free')!;
    return Math.max(seat.since + max, this.now() + Math.min(max, least));
  }

  private check(seat: Seat): void {
    const tier = this.tier(seat);
    if (tier === seat.tier) return;
    seat.tier = tier;
    this.schedule(seat, this.end(seat, GRACE_MS));
    this.d.changed(seat.peer.id);
  }

  /** The time without an account runs while there is such a connection. */
  private count(): void {
    this.d.guest.run([...this.seats.values()].some((s) => s.tier === 'guest'));
  }

  private over(seat: Seat): void {
    // Midnight has passed: there is a new day to use.
    if (seat.tier === 'guest' && this.d.guest.usedMs() < this.d.guestMs) {
      this.schedule(seat, this.end(seat, 0));
      this.d.changed(seat.peer.id);
    } else this.d.over(seat.peer.id, seat.tier === 'guest' ? 'guest-limit' : 'time-limit');
  }

  private schedule(seat: Seat, endsAt: number | null): void {
    if (seat.timer) clearTimeout(seat.timer);
    seat.endsAt = endsAt;
    seat.timer = endsAt === null ? null : setTimeout(() => this.over(seat), endsAt - this.now());
    this.count();
  }
}
