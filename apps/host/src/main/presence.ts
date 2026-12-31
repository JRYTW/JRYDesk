import { MAX_STATUS_HOSTS, presenceProof, STATUS_PATH } from '@jrydesk/protocol';

export const LOOK_MS = 30_000;
const MAX_WAIT_MS = 10 * 60_000;
/** An answer from before the window was away says nothing any more. */
const OLD_MS = 3 * LOOK_MS;
/** People who switch between windows are no reason to ask each time. */
const MIN_MS = 3000;
const MAX_BYTES = 64 * 1024;

/** `presence`: the key that the computer gave out; without one nobody will say anything about it. */
export interface Watched { key: string; server: string; hostId: string; presence: string | null }

export interface PresenceDeps {
  desks(): Watched[];
  /** Somebody can see the list. */
  visible(): boolean;
  changed(): void;
  fetch?: typeof fetch;
}

/** Asks the servers which computers of the list are online (V4_SPEC 3), while somebody looks at it. No Electron in here. */
export class PresencePoll {
  private readonly known = new Map<string, { online: boolean; at: number }>();
  private readonly servers = new Map<string, { failures: number; asked: number; next: number }>();
  private readonly timer = setInterval(() => void this.look(), LOOK_MS);

  constructor(private readonly d: PresenceDeps) {}

  close(): void {
    clearInterval(this.timer);
  }

  /** null: nobody knows. */
  of(key: string): boolean | null {
    const k = this.known.get(key);
    return k && Date.now() - k.at < OLD_MS ? k.online : null;
  }

  /** Also right after the window was shown. */
  async look(): Promise<void> {
    if (!this.d.visible()) return;
    const groups = new Map<string, Watched[]>();
    for (const w of this.d.desks()) if (w.presence) groups.set(w.server, [...(groups.get(w.server) ?? []), w]);
    await Promise.all([...groups].map(([server, desks]) => this.ask(server, desks.slice(0, MAX_STATUS_HOSTS))));
  }

  private async ask(server: string, desks: Watched[]): Promise<void> {
    const now = Date.now();
    let s = this.servers.get(server);
    if (!s) this.servers.set(server, (s = { failures: 0, asked: 0, next: 0 }));
    // A computer that is new in the list cannot wait.
    if (now < s.next || (now - s.asked < MIN_MS && desks.every((d) => this.known.has(d.key)))) return;
    s.asked = now;
    const before = desks.map((d) => this.of(d.key)).join();
    try {
      const online = await this.status(server, desks);
      for (const d of desks) this.known.set(d.key, { online: online.has(d.hostId), at: Date.now() });
      Object.assign(s, { failures: 0, next: 0 });
    } catch {
      for (const d of desks) this.known.delete(d.key);
      s.next = Date.now() + Math.min(MAX_WAIT_MS, LOOK_MS * 2 ** s.failures++);
    }
    if (desks.map((d) => this.of(d.key)).join() !== before) this.d.changed();
  }

  private async status(server: string, desks: Watched[]): Promise<Set<string>> {
    const r = await (this.d.fetch ?? fetch)(server + STATUS_PATH, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hosts: desks.map((d) => ({ id: d.hostId, proof: presenceProof(d.presence!) })) }),
    });
    if (!r.ok || Number(r.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error(String(r.status));
    const { online } = (await r.json()) as { online?: unknown };
    if (!Array.isArray(online)) throw new Error('no answer');
    return new Set(online);
  }
}
