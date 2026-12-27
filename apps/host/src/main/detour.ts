import type { IceCandidate, IceServer } from '@jrydesk/protocol';

/**
 * Some mobile networks let the direct way work for a few seconds and then drop everything on it, while TCP goes on.
 * A direct way that is in use has no spare one beside it, so the phone comes back again and again and ends up on the
 * same one. Whoever comes back that way goes through the relay of the server over TCP, and so does this device in this
 * network for a day.
 */
const KEEP_MS = 24 * 3600_000;
/** So soon after the loss it is the same person who comes back. */
const BACK_MS = 20_000;
/** On a link that works, something arrives every second or two. */
export const SILENT_MS = 3000;
const MAX = 50;

export type DetourList = Record<string, number>;

export function readDetours(v: unknown): DetourList {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v).filter(([k, at]) => k.length <= 128 && Number.isSafeInteger(at) && (at as number) > 0).slice(-MAX));
}

/** Phones change their address within a mobile network, but seldom the beginning of it. */
export function netOf(ip: string): string {
  const v4 = /(?:^|:)(\d+\.\d+)\.\d+\.\d+$/.exec(ip);
  return v4 ? v4[1]! : ip.split(':').slice(0, 2).join(':');
}

export class Detours {
  private readonly gone = new Map<string, number>();

  constructor(private list: DetourList = {}, private readonly save: (list: DetourList) => void = () => {}, private readonly now: () => number = Date.now) {}

  private key = (device: string, ip: string): string => `${device} ${netOf(ip)}`;

  /** The link of this device went silent. `detour`: it had taken the detour already, which is then no better. */
  lost(device: string, ip: string, detour: boolean): void {
    const key = this.key(device, ip);
    if (!detour) return void this.gone.set(key, this.now());
    if (!(key in this.list)) return;
    const { [key]: _, ...rest } = this.list;
    this.keep(rest);
  }

  /** Whether this device, which is just coming in, should take the detour. */
  wanted(device: string, ip: string): boolean {
    const key = this.key(device, ip), now = this.now();
    const back = now - (this.gone.get(key) ?? -Infinity) < BACK_MS;
    this.gone.delete(key);
    if (back) this.keep({ ...this.list, [key]: now });
    return now - (this.list[key] ?? -Infinity) < KEEP_MS;
  }

  private keep(list: DetourList): void {
    const now = this.now();
    this.list = Object.fromEntries(Object.entries(list).filter(([, at]) => now - at < KEEP_MS).sort((a, b) => a[1] - b[1]).slice(-MAX));
    this.save(this.list);
  }
}

/** Only the relay, and only over TCP. Empty when the server has none. */
export const overTcp = (servers: readonly IceServer[]): IceServer[] => servers
  .map((s) => ({ ...s, urls: s.urls.filter((u) => /^turns:|^turn:.*[?&]transport=tcp/i.test(u)) }))
  .filter((s) => s.urls.length > 0);

const typeOf = (candidate: string) => / typ (\w+)/.exec(candidate)?.[1];
/** With these the phone can only come in through the relay. */
export const comesOverRelay = (c: IceCandidate | null): boolean => c === null || typeOf(c.candidate) === 'relay';
/** The relay sends to the address that this computer has outside. The others would lead to the direct way. */
export const seenOutside = (c: IceCandidate | null): boolean => c === null || /^(srflx|relay)$/.test(typeOf(c.candidate) ?? '');
export const withoutDirect = (sdp: string): string =>
  sdp.replace(/a=candidate:[^\r\n]*\r?\n/g, (line) => (typeOf(line) === 'relay' ? line : ''));
