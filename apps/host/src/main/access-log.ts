import fs from 'node:fs';
import path from 'node:path';
import type { AccessEntry, AccessWay } from '../shared/ipc.ts';

const MAX_ENTRIES = 200;
/** Attempts of one address within this time are one line, or a stranger could push everything else out. */
const TOGETHER_MS = 10 * 60_000;
const SAVE_MS = 1000;

const isEntry = (v: unknown): v is AccessEntry => {
  const e = v as AccessEntry | null;
  return typeof e === 'object' && e !== null && typeof e.at === 'number' && typeof e.name === 'string' && typeof e.ip === 'string' && typeof e.way === 'string' &&
    typeof e.count === 'number' && (e.until === null || typeof e.until === 'number');
};

/** Who was here and who tried, newest first. No secrets in it, so it is a plain file. */
export class AccessLog {
  private entries: AccessEntry[];
  private readonly file: string;
  private readonly open = new Map<string, AccessEntry>();
  private timer: NodeJS.Timeout | null = null;

  constructor(dir: string, private readonly changed: () => void = () => {}, private readonly now: () => number = Date.now) {
    this.file = path.join(dir, 'access-log.json');
    let stored: unknown;
    try {
      stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      stored = null;
    }
    this.entries = Array.isArray(stored) ? stored.filter(isEntry).slice(0, MAX_ENTRIES).map((e) => ({ ...e, until: e.until ?? e.at })) : [];
  }

  get list(): readonly AccessEntry[] {
    return this.entries;
  }

  private add(e: AccessEntry): AccessEntry {
    this.entries = [e, ...this.entries].slice(0, MAX_ENTRIES);
    this.save();
    return e;
  }

  came(id: string, name: string, ip: string, way: AccessWay): void {
    this.open.set(id, this.add({ at: this.now(), until: null, name, ip, way, count: 1 }));
  }

  renamed(id: string, name: string): void {
    const e = this.open.get(id);
    if (!e || e.name === name) return;
    e.name = name;
    this.save();
  }

  left(id: string): void {
    const e = this.open.get(id);
    if (!e) return;
    this.open.delete(id);
    e.until = this.now();
    this.save();
  }

  refused(name: string, ip: string): void {
    const now = this.now();
    const last = this.entries.find((e) => e.way === 'refused' && e.ip === ip && now - (e.until ?? e.at) < TOGETHER_MS);
    if (!last) return void this.add({ at: now, until: now, name, ip, way: 'refused', count: 1 });
    last.count++;
    last.until = now;
    this.save();
  }

  clear(): void {
    this.entries = [...this.open.values()].reverse();
    this.save();
  }

  private save(): void {
    this.timer ??= setTimeout(() => this.flush(), SAVE_MS);
    this.changed();
  }

  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.entries), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (e) {
      console.error(`access log: ${(e as Error).message}`);
    }
  }
}
