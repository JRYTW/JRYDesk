import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { normalizeHostPath } from './filenames.ts';

export const KEEP_MS = 7 * 24 * 60 * 60_000;
const CLEAN_MS = 6 * 60 * 60_000;
const SAVE_MS = 400;
/** Unfinished files of all devices together. The oldest make room. */
export const MAX_KEPT = 500;
const MAX_FINISHED = 64;

interface Kept { part: string; at: number }
interface Batch { name: string; at: number }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An id that says who sends what to where, without saying it on the disk. */
export const uploadId = (...of: (string | number)[]): string =>
  createHash('sha256').update(JSON.stringify(of)).digest('base64url').slice(0, 32);

/**
 * What outlives a connection: parts of files that were on their way, the names that uploaded folders got, and the last
 * files that arrived, in case the answer about them was lost.
 */
export class UploadStore {
  private readonly parts = new Map<string, Kept>();
  private readonly batches = new Map<string, Batch>();
  private readonly finished = new Map<string, string>();
  /** Uploads that are running, with whoever waits for them to let go. */
  private readonly running = new Map<string, Promise<void>>();
  private saving: NodeJS.Timeout | null = null;
  private readonly cleaning: NodeJS.Timeout;

  /** Without a file it lasts until the app is closed. */
  constructor(private readonly file: string | null, private readonly now: () => number = Date.now) {
    this.load();
    this.clean();
    this.cleaning = setInterval(() => this.clean(), CLEAN_MS);
    this.cleaning.unref();
  }

  private load(): void {
    let raw: unknown = null;
    try {
      raw = this.file && JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // None yet, or not readable.
    }
    const entries = (v: unknown) => Object.entries(isObj(v) ? v : {});
    const o = isObj(raw) ? raw : {};
    for (const [id, v] of entries(o.parts)) {
      // These paths get deleted.
      if (isObj(v) && typeof v.part === 'string' && v.part.endsWith('.part') && normalizeHostPath(v.part) && typeof v.at === 'number') this.parts.set(id, { part: v.part, at: v.at });
    }
    for (const [id, v] of entries(o.batches)) if (isObj(v) && typeof v.name === 'string' && typeof v.at === 'number') this.batches.set(id, { name: v.name, at: v.at });
  }

  private clean(): void {
    const old = this.now() - KEEP_MS;
    for (const [id, { at }] of this.parts) if (at < old && !this.running.has(id)) this.drop(id);
    for (const [id, { at }] of this.batches) if (at < old) this.batches.delete(id);
    this.save();
  }

  private save(): void {
    if (this.file) this.saving ??= setTimeout(() => this.flush(), SAVE_MS);
  }

  /** Small, and written beside and renamed: a crash leaves the old or the new list. */
  flush(): void {
    if (!this.saving || !this.file) return;
    clearTimeout(this.saving);
    this.saving = null;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ parts: Object.fromEntries(this.parts), batches: Object.fromEntries(this.batches) }));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (e) {
      console.error(`uploads: cannot save (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  }

  close(): void {
    clearInterval(this.cleaning);
    this.flush();
  }

  /** Waits until no other session writes this file. The one before may not have noticed yet that its client is gone. */
  async claim(id: string): Promise<() => void> {
    for (let other = this.running.get(id); other; other = this.running.get(id)) await other;
    let release!: () => void;
    this.running.set(id, new Promise((r) => (release = r)));
    return () => {
      this.running.delete(id);
      release();
    };
  }

  part(id: string): string | null {
    return this.parts.get(id)?.part ?? null;
  }

  /** `id` is claimed. Noted as soon as there is data, so that a crash loses nothing. */
  keep(id: string, part: string): void {
    this.parts.delete(id);
    this.parts.set(id, { part, at: this.now() });
    for (const old of this.parts.keys()) {
      if (this.parts.size <= MAX_KEPT) break;
      if (!this.running.has(old)) this.drop(old);
    }
    this.save();
  }

  /** Forgets a part without touching it. */
  forget(id: string): void {
    if (this.parts.delete(id)) this.save();
  }

  private drop(id: string): void {
    const kept = this.parts.get(id);
    this.forget(id);
    if (kept) void fs.promises.rm(kept.part, { force: true, maxRetries: 3 }).catch(() => {});
  }

  arrived(id: string, file: string): void {
    this.forget(id);
    this.finished.set(id, file);
    for (const old of this.finished.keys()) if (this.finished.size > MAX_FINISHED) this.finished.delete(old);
  }

  finishedAs(id: string): string | null {
    return this.finished.get(id) ?? null;
  }

  batch(id: string): string | null {
    return this.batches.get(id)?.name ?? null;
  }

  nameBatch(id: string, name: string): void {
    this.batches.set(id, { name, at: this.now() });
    this.save();
  }
}
