import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WakeRecord } from '@jrydesk/protocol';
import { replace } from './replace.ts';

interface HostRecord {
  /** SHA-256 of the host secret, hex. */
  hash: string;
  seen: number;
  /** Kept while the host is offline: that is when somebody wants to wake it. */
  wake?: WakeRecord;
}

const SAVE_DELAY_MS = 200;
const sha256 = (text: string) => createHash('sha256').update(text).digest();
const readWake = (w: WakeRecord | undefined): WakeRecord | undefined =>
  Array.isArray(w?.macs) && w.macs.every((m) => typeof m === 'string') && typeof w.net === 'string' && typeof w.proof === 'string'
    ? { macs: w.macs, net: w.net, proof: w.proof } : undefined;

/** Maps host ids to the hash of the secret that owns them. */
export class HostRegistry {
  private readonly hosts = new Map<string, HostRecord>();
  private timer: NodeJS.Timeout | undefined;
  private saving: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string,
    private readonly log: (message: string) => void,
    private readonly maxHosts: number,
  ) {}

  get size(): number {
    return this.hosts.size;
  }

  static async load(dataDir: string, log: (message: string) => void, maxHosts = 50_000): Promise<HostRegistry> {
    const reg = new HostRegistry(join(dataDir, 'hosts.json'), log, maxHosts);
    let text: string;
    try {
      text = await readFile(reg.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return reg;
      throw e;
    }
    try {
      const { hosts } = JSON.parse(text) as { hosts: Record<string, HostRecord> };
      for (const [id, r] of Object.entries(hosts)) {
        if (/^[1-9]\d{8}$/.test(id) && /^[0-9a-f]{64}$/.test(r?.hash)) reg.hosts.set(id, { hash: r.hash, seen: Number(r.seen) || 0, wake: readWake(r.wake) });
      }
    } catch {
      // Hosts reclaim their ids on the next connection, so starting empty is safe.
      const kept = `${reg.file}.corrupt-${Date.now()}`;
      await rename(reg.file, kept);
      log(`host registry was unreadable; kept a copy at ${kept}`);
    }
    return reg;
  }

  /**
   * Returns the id now owned by `secret`, or null when `id` belongs to another secret.
   * An unknown id is granted as asked, so hosts keep their ids if this file is lost.
   */
  claim(id: string | undefined, secret: string, isOnline: (id: string) => boolean, wake?: WakeRecord): string | null {
    const hash = sha256(secret);
    const known = id === undefined ? undefined : this.hosts.get(id);
    if (known && !timingSafeEqual(Buffer.from(known.hash, 'hex'), hash)) return null;
    if (!known && this.hosts.size >= this.maxHosts) this.evict(isOnline);
    if (id === undefined) {
      do id = String(randomInt(100_000_000, 1_000_000_000));
      while (this.hosts.has(id));
    }
    this.hosts.set(id, { hash: hash.toString('hex'), seen: Date.now(), wake });
    this.scheduleSave();
    return id;
  }

  owns(id: string | undefined, secret: string): boolean {
    const known = id === undefined ? undefined : this.hosts.get(id);
    return known !== undefined && timingSafeEqual(Buffer.from(known.hash, 'hex'), sha256(secret));
  }

  wakeRecord(id: string): WakeRecord | undefined {
    return this.hosts.get(id)?.wake;
  }

  touch(id: string): void {
    const record = this.hosts.get(id);
    if (!record) return;
    record.seen = Date.now();
    this.scheduleSave();
  }

  async flush(): Promise<void> {
    if (this.timer) this.save();
    await this.saving;
  }

  private evict(isOnline: (id: string) => boolean): void {
    let oldest: string | undefined;
    let seen = Infinity;
    for (const [id, r] of this.hosts) {
      if (r.seen < seen && !isOnline(id)) [oldest, seen] = [id, r.seen];
    }
    if (oldest) this.hosts.delete(oldest);
  }

  private scheduleSave(): void {
    this.timer ??= setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  private save(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.saving = this.saving
      .then(() => this.write())
      .catch((e: Error) => this.log(`could not save the host registry: ${e.message}`));
  }

  private async write(): Promise<void> {
    const temp = `${this.file}.tmp`;
    await writeFile(temp, JSON.stringify({ hosts: Object.fromEntries(this.hosts) }), { mode: 0o600 });
    await replace(temp, this.file);
  }
}
