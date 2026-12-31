import { createHash } from 'node:crypto';
import os from 'node:os';
import mdns, { type MulticastDNS } from 'multicast-dns';
import { normalizeServer } from '@jrydesk/protocol';

/** Devices with JRYDesk on this network, found with multicast DNS: iPhones need no special permission for that. */
export const SERVICE = '_jrydesk._tcp.local';
const TTL_S = 120;
/** Questions while somebody looks: soon after each other at first, because a packet may get lost. */
const ASK_MS = [0, 700, 2500, 6000];
const ASK_AGAIN_MS = 20_000;
/** Whoever has not answered for so long is gone. */
const GONE_MS = 65_000;
const NETWORKS_MS = 15_000;
const MAX_FOUND = 60;
const HOST_ID = /^[1-9]\d{8}$/;

/** What this device says about itself. `cast`: port at which it takes the screen of a phone. */
export interface Presence { hostId: string; name: string; server: string; cast: number | null }
/** Another service of this PC that the network hears about. `type` with `.local`. */
export interface Announced { type: string; name: string; port: number; text: string[] }
export type System = 'windows' | 'android';
export interface Found { hostId: string; name: string; system: System; server: string; at: number }

export interface FinderDeps {
  /** null: it stays invisible. */
  me(): Presence | null;
  /** Also when the PC itself stays invisible. */
  more?(): Announced[];
  /** Origin of the server this app uses; null on the local network alone. */
  origin(): string | null;
  changed(): void;
  /** UDP port; another one than 5353 in tests. */
  port?: number;
  interfaces?: () => string[];
  now?: () => number;
}

type Answer = { name: string; type: string; ttl?: number; data?: unknown };

const own = (): string[] => Object.values(os.networkInterfaces()).flat().filter((i) => i?.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')).map((i) => i!.address);
const label = (s: string) => Buffer.from(s.replace(/\./g, '\u2024')).subarray(0, 60).toString('utf8').replace(/\uFFFD+$/, '');
/** A dot would cut the name in two. */
const dots = (s: string) => s.replace(/\./g, '\u2024');
const ALL_TYPES = '_services._dns-sd._udp.local';
/** A name of its own: Windows answers for the name of the computer itself. */
const OTHER_HOST = `jrydesk-${createHash('sha256').update(os.hostname()).digest('hex').slice(0, 10)}.local`;
const texts = (data: unknown): Record<string, string> =>
  Object.fromEntries((Array.isArray(data) ? data : [data]).map((b) => String(b)).flatMap((s) => (s.includes('=') ? [[s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]] : [])));

/** Computers of this app's own server, and servers of the very device that says so. Any other address could be a trap. */
export function believable(server: string, origin: string | null, from: string): boolean {
  if (server === origin) return true;
  const url = normalizeServer(server);
  return url !== null && new URL(url).hostname === from;
}

export class Finder {
  /** One socket for each network: with a single one, Windows would ask only in one of them. */
  private readonly nets = new Map<string, MulticastDNS>();
  private readonly found = new Map<string, Found>();
  private looking = false;
  private told: string | null = null;
  private toldMore: Announced[] = [];
  private timers: NodeJS.Timeout[] = [];
  private upkeep: NodeJS.Timeout | null = null;

  constructor(private readonly d: FinderDeps) {}

  private now = () => this.d.now?.() ?? Date.now();

  start(): void {
    if (this.upkeep) return;
    this.upkeep = setInterval(() => this.networks(), NETWORKS_MS);
    this.networks();
  }

  /** What this device says about itself may be different now. */
  update(): void {
    if (!this.upkeep) return;
    this.updateMore();
    const me = this.d.me();
    const now = JSON.stringify(me);
    if (now === this.told) return;
    if (this.told !== null && this.told !== 'null') this.farewell(JSON.parse(this.told) as Presence);
    this.told = now;
    if (me) for (const [address, net] of this.nets) net.respond(this.about(me, address));
  }

  private updateMore(): void {
    const now = this.d.more?.() ?? [];
    if (JSON.stringify(now) === JSON.stringify(this.toldMore)) return;
    const gone = this.toldMore.filter((o) => !now.some((n) => n.type === o.type && n.name === o.name));
    this.toldMore = now;
    for (const [address, net] of this.nets) {
      for (const s of gone) net.respond(this.service(s, address, 0));
      for (const s of now) net.respond(this.service(s, address));
    }
  }

  /** Somebody sees the list. */
  look(on: boolean): void {
    if (on === this.looking) return;
    this.looking = on;
    for (const t of this.timers.splice(0)) clearTimeout(t);
    if (!on) return;
    this.timers = ASK_MS.map((ms) => setTimeout(() => this.ask(), ms));
    this.timers.push(setInterval(() => {
      this.ask();
      this.clean();
    }, ASK_AGAIN_MS));
  }

  get view(): Found[] {
    return [...this.found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId));
  }

  of(hostId: string): Found | null {
    return this.found.get(hostId) ?? null;
  }

  async close(): Promise<void> {
    if (this.upkeep) clearInterval(this.upkeep);
    this.upkeep = null;
    this.look(false);
    if (this.told !== null && this.told !== 'null') this.farewell(JSON.parse(this.told) as Presence);
    this.told = null;
    for (const [address, net] of this.nets) for (const s of this.toldMore) net.respond(this.service(s, address, 0));
    this.toldMore = [];
    const all = [...this.nets.values()];
    this.nets.clear();
    // The farewell has to leave first.
    await new Promise((r) => setTimeout(r, 50));
    await Promise.all(all.map((n) => new Promise<void>((r) => n.destroy(() => r()))));
  }

  // --------------------------------------------------------------- packets

  private networks(): void {
    const now = new Set((this.d.interfaces ?? own)());
    for (const [address, net] of this.nets) {
      if (now.has(address)) continue;
      this.nets.delete(address);
      net.destroy();
    }
    for (const address of now) {
      if (this.nets.has(address)) continue;
      const net = mdns({ interface: address, ...(this.d.port ? { port: this.d.port } : {}) });
      this.nets.set(address, net);
      net.on('error', () => {
        if (this.nets.get(address) === net) this.nets.delete(address);
        net.destroy();
      });
      net.on('warning', () => {});
      net.on('query', (q) => this.answer(address, net, q.questions));
      net.on('response', (r, from) => this.heard([...r.answers, ...r.additionals] as Answer[], from.address));
      net.once('ready', () => {
        const me = this.d.me();
        if (me) net.respond(this.about(me, address));
        for (const s of this.toldMore) net.respond(this.service(s, address));
        if (this.looking) this.query(net);
      });
    }
    this.update();
  }

  private query = (net: MulticastDNS) => net.query([{ name: SERVICE, type: 'PTR' }]);
  private ask(): void {
    for (const net of this.nets.values()) this.query(net);
  }

  private answer(address: string, net: MulticastDNS, questions: readonly { name: string; type: string }[]): void {
    for (const s of this.toldMore) {
      const names = [s.type, `${dots(s.name)}.${s.type}`.toLowerCase(), OTHER_HOST];
      if (questions.some((q) => names.includes(q.name.toLowerCase()))) net.respond(this.service(s, address));
    }
    if (this.toldMore.length && questions.some((q) => q.name.toLowerCase() === ALL_TYPES)) {
      net.respond({ answers: this.toldMore.map((s) => ({ name: ALL_TYPES, type: 'PTR', ttl: TTL_S, data: s.type })) as never[] });
    }
    const me = this.d.me();
    if (!me) return;
    const { instance, host } = this.names(me);
    const names = [SERVICE, instance.toLowerCase(), host.toLowerCase()];
    if (questions.some((q) => names.includes(q.name.toLowerCase()))) net.respond(this.about(me, address));
  }

  private names(me: Presence) {
    return { instance: `${label(`${me.name} ${me.hostId}`)}.${SERVICE}`, host: `jrydesk-${me.hostId}.local` };
  }

  private about(me: Presence, address: string, ttl = TTL_S): { answers: never[]; additionals: never[] } {
    const { instance, host } = this.names(me);
    const txt = [`v=1`, `id=${me.hostId}`, `n=${me.name}`, `o=windows`, `s=${me.server}`, `a=${address}`, ...(me.cast === null ? [] : [`c=${me.cast}`])];
    return {
      answers: [{ name: SERVICE, type: 'PTR', ttl, data: instance }] as never[],
      additionals: [
        { name: instance, type: 'SRV', ttl, data: { port: me.cast ?? 9, target: host, priority: 0, weight: 0 } },
        { name: instance, type: 'TXT', ttl, data: txt.map((s) => Buffer.from(s).subarray(0, 250)) },
        { name: host, type: 'A', ttl, data: address },
      ] as never[],
    };
  }

  private service(s: Announced, address: string, ttl = TTL_S): { answers: never[]; additionals: never[] } {
    const instance = `${dots(s.name)}.${s.type}`;
    return {
      answers: [{ name: s.type, type: 'PTR', ttl, data: instance }] as never[],
      additionals: [
        { name: instance, type: 'SRV', ttl, flush: true, data: { port: s.port, target: OTHER_HOST, priority: 0, weight: 0 } },
        { name: instance, type: 'TXT', ttl, flush: true, data: s.text.map((x) => Buffer.from(x)) },
        { name: OTHER_HOST, type: 'A', ttl, flush: true, data: address },
      ] as never[],
    };
  }

  private farewell(me: Presence): void {
    for (const [address, net] of this.nets) net.respond(this.about(me, address, 0));
  }

  private heard(records: Answer[], from: string): void {
    let changed = false;
    for (const r of records) {
      if (r.type !== 'TXT' || !r.name.toLowerCase().endsWith(`.${SERVICE}`)) continue;
      const o = texts(r.data);
      const { id = '', n = '', o: system, s: server = '' } = o;
      if (o.v !== '1' || !HOST_ID.test(id) || (system !== 'windows' && system !== 'android') || id === this.d.me()?.hostId) continue;
      const old = this.found.get(id);
      if (r.ttl === 0) {
        changed = this.found.delete(id) || changed;
        continue;
      }
      if (!believable(server, this.d.origin(), from) || (!old && this.found.size >= MAX_FOUND)) continue;
      const name = n.replace(/\p{C}/gu, '').trim().slice(0, 64) || id;
      this.found.set(id, { hostId: id, name, system, server, at: this.now() });
      changed ||= !old || old.name !== name || old.server !== server;
    }
    if (changed) this.d.changed();
  }

  private clean(): void {
    const before = this.found.size;
    for (const [id, f] of this.found) if (this.now() - f.at > GONE_MS) this.found.delete(id);
    if (this.found.size !== before) this.d.changed();
  }
}
