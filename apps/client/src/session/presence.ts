import { MAX_STATUS_HOSTS, STATUS_PATH, presenceProof } from '@jrydesk/protocol';
import type { AppStorage, KnownHost } from '../lib/storage.ts';

const EVERY_MS = 30_000;
const MAX_WAIT_MS = 5 * 60_000;

/** Computers of older versions told the same key for waking them. */
const keyOf = (h: KnownHost): string | undefined => h.presence ?? h.wake?.key;

/** By host id. A computer that is not in it is unknown: never connected to from here, or the server did not answer. */
export type Reach = ReadonlyMap<string, boolean>;
const UNKNOWN: Reach = new Map();

/** Which computers of the list are online. Asks only while somebody looks at the list. */
export class Presence {
  private readonly storage: AppStorage;
  private readonly origin: string;
  private readonly fetch: typeof globalThis.fetch;
  private current = UNKNOWN;
  private listeners = new Set<() => void>();
  private watchers = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private asking = false;
  private asked = '';

  constructor(o: { storage: AppStorage; origin: string; fetch?: typeof globalThis.fetch }) {
    this.storage = o.storage;
    this.origin = o.origin;
    this.fetch = o.fetch ?? ((...a) => globalThis.fetch(...a));
    this.storage.subscribe(() => this.watchers > 0 && this.ids() !== this.asked && this.soon());
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  state = (): Reach => this.current;

  /** While the list is on the screen. Returns what ends it. */
  watch = (): (() => void) => {
    const seen = () => {
      if (document.visibilityState === 'visible') this.soon();
      else clearTimeout(this.timer);
    };
    this.watchers++;
    document.addEventListener('visibilitychange', seen);
    seen();
    return () => {
      document.removeEventListener('visibilitychange', seen);
      if (--this.watchers === 0) clearTimeout(this.timer);
    };
  };

  private ids(): string {
    return this.hosts().map((h) => h.id).join();
  }
  private hosts(): KnownHost[] {
    return this.storage.hosts().filter(keyOf).slice(0, MAX_STATUS_HOSTS);
  }

  private soon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.ask());
  }

  private async ask(): Promise<void> {
    if (this.asking) return;
    const hosts = this.hosts();
    this.asked = this.ids();
    if (!hosts.length) return this.set(UNKNOWN);
    this.asking = true;
    try {
      const r = await this.fetch(`${this.origin}${STATUS_PATH}`, {
        method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hosts: hosts.map((h) => ({ id: h.id, proof: presenceProof(keyOf(h)!) })) }),
      });
      if (!r.ok) throw new Error(String(r.status));
      const { online } = (await r.json()) as { online?: unknown };
      if (!Array.isArray(online)) throw new Error('no list');
      this.failures = 0;
      this.set(new Map(hosts.map((h) => [h.id, online.includes(h.id)])));
    } catch {
      this.failures++;
      // One answer may get lost; after that, what was known is too old to be shown.
      if (this.failures > 1) this.set(UNKNOWN);
    }
    this.asking = false;
    if (!this.watchers || document.visibilityState === 'hidden') return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.ask(), Math.min(MAX_WAIT_MS, EVERY_MS * 2 ** this.failures));
  }

  private set(next: Reach): void {
    if (next.size === this.current.size && [...next].every(([id, on]) => this.current.get(id) === on)) return;
    this.current = next;
    for (const fn of this.listeners) fn();
  }
}
