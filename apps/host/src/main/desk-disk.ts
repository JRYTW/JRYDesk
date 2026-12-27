import fs from 'node:fs';
import path from 'node:path';
import type { ClipFolders } from './clip-folders.ts';
import { normalizeHostPath, safeParts, sanitizeFileName } from './filenames.ts';
import { SafeFolder } from './safe-folder.ts';
import { KEEP_MS, uploadId } from './upload-store.ts';

type Into = 'downloads' | 'clip' | 'print';
export interface BeginOptions { key: string; name: string; folder: boolean; into: Into }

/** Hidden folders of a window that are kept, for an offer that is put on the clipboard or printed again. */
const HIDDEN = 5;
const MAX_JOBS = 1000;

/** What is on the disk of one file: a part, or all of it. */
interface Entry {
  file: string;
  size: number;
  stamp: string;
  /** Set once it is complete: anything else than this was changed by someone. */
  modified: number | null;
}

interface Job {
  owner: string;
  into: Into;
  folder: boolean;
  root: SafeFolder;
  entries: Map<string, Entry>;
  open: { rel: string; entry: Entry; handle: fs.promises.FileHandle | null; written: number } | null;
  /** Lines about the files, by which a later window goes on. */
  journal: string | null;
  finished: boolean;
  /** Its hidden folder belongs to the clipboard now. */
  given: boolean;
  /** Calls of one job come in order, but the next does not wait for the one before. */
  queue: Promise<unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const remove = (file: string) => fs.promises.rm(file, { force: true, maxRetries: 3 }).catch(() => {});

/**
 * Downloads of the controller windows. Names and paths come from the other computer, so everything is written through
 * SafeFolder. A job for the downloads folder has a journal: its first line names the folder, every other line a file.
 */
export class DeskDisk {
  private readonly jobs = new Map<number, Job>();
  private next = 1;

  constructor(private readonly d: { downloads(): string; journals: string; hidden: ClipFolders }, private readonly now: () => number = Date.now) {
    void this.clean();
  }

  /** Whatever nobody came back for in seven days. */
  async clean(): Promise<void> {
    for (const name of await fs.promises.readdir(this.d.journals).catch(() => [])) {
      const journal = path.join(this.d.journals, name);
      const s = await fs.promises.stat(journal).catch(() => null);
      if (!s || s.mtimeMs > this.now() - KEEP_MS || [...this.jobs.values()].some((j) => j.journal === journal)) continue;
      for (const e of (await readJournal(journal))?.entries.values() ?? []) if (e.modified === null) await remove(e.file);
      await remove(journal);
    }
  }

  // ------------------------------------------------------------------ jobs

  async begin(owner: string, { key, name, folder, into }: BeginOptions): Promise<number> {
    if (this.jobs.size >= MAX_JOBS) this.trim();
    const start = { owner, into, folder, open: null, finished: false, given: false, queue: Promise.resolve() };
    if (into !== 'downloads') {
      const root = await SafeFolder.at(await this.d.hidden.make());
      const id = this.add({ ...start, root, entries: new Map(), journal: null });
      await this.tidy(owner);
      return id;
    }
    const journal = path.join(this.d.journals, `${uploadId(owner, key, folder ? 'folder' : 'file')}.jsonl`);
    // A window fetches one thing after the other, so an earlier try for the same is over.
    for (const [id, j] of [...this.jobs]) if (j.journal === journal && !j.finished) await this.drop(id, j);
    const old = await readJournal(journal);
    const again = old && (await SafeFolder.at(old.root).catch(() => null));
    if (again) return this.add({ ...start, root: again, entries: old.entries, journal });

    await fs.promises.mkdir(this.d.downloads(), { recursive: true });
    let root = await SafeFolder.at(this.d.downloads());
    if (folder) root = await SafeFolder.at(path.join(root.path, await root.newFolder(sanitizeFileName(name))));
    await fs.promises.mkdir(this.d.journals, { recursive: true });
    await fs.promises.writeFile(journal, `${JSON.stringify({ root: root.path })}\n`);
    return this.add({ ...start, root, entries: new Map(), journal });
  }

  private add(job: Job): number {
    const id = this.next++;
    this.jobs.set(id, job);
    return id;
  }

  private trim(): void {
    for (const [id, j] of this.jobs) if (j.finished && j.into === 'downloads') this.jobs.delete(id);
    if (this.jobs.size >= MAX_JOBS) throw new Error('too many jobs');
  }

  private async tidy(owner: string): Promise<void> {
    const hidden = [...this.jobs].filter(([, j]) => j.owner === owner && j.into !== 'downloads');
    for (const [id, j] of hidden.slice(0, -HIDDEN)) await this.drop(id, j);
  }

  private async drop(id: number, j: Job): Promise<void> {
    this.jobs.delete(id);
    await j.queue.catch(() => {});
    await j.open?.handle?.close().catch(() => {});
    if (j.into !== 'downloads' && !j.given) await this.d.hidden.remove(j.root.path);
  }

  /** The window is gone; its unfinished files are kept. */
  async leave(owner: string): Promise<void> {
    for (const [id, j] of [...this.jobs]) if (j.owner === owner) await this.drop(id, j);
  }

  private use<T>(owner: string, id: number, fn: (j: Job) => Promise<T>): Promise<T> {
    const j = this.jobs.get(id);
    if (!j || j.owner !== owner) return Promise.reject(new Error('no such job'));
    const job = j.queue.then(() => fn(j));
    j.queue = job.catch(() => {});
    return job;
  }

  /** The folder of this job is on the clipboard, which removes it when something else comes. */
  give(owner: string, id: number): void {
    const j = this.jobs.get(id);
    if (j?.owner === owner) j.given = true;
  }

  /** Where a finished job for the clipboard or the printer is. */
  finished(owner: string, id: number, into: 'clip' | 'print'): { folder: string; files: string[] } | null {
    const j = this.jobs.get(id);
    return j?.owner === owner && j.into === into && j.finished ? { folder: j.root.path, files: [...j.entries.values()].map((e) => e.file) } : null;
  }

  // ----------------------------------------------------------------- files

  part(owner: string, id: number, rel: string): Promise<{ offset: number; stamp: string } | null> {
    return this.use(owner, id, async (j) => {
      if (j.open?.rel === rel) return { offset: j.open.written, stamp: j.open.entry.stamp };
      const e = j.entries.get(rel);
      const s = e && (await fs.promises.lstat(e.file).catch(() => null));
      if (!s?.isFile() || (e!.modified !== null && !same(e!, s))) return null;
      return { offset: s.size, stamp: e!.stamp };
    });
  }

  open(owner: string, id: number, rel: string, o: { size: number; offset: number; stamp: string }): Promise<void> {
    return this.use(owner, id, async (j) => {
      const { parts, name } = this.place(j, rel);
      await this.shut(j);
      const old = j.entries.get(rel);
      if (o.offset > 0) {
        if (!old) throw new Error('nothing to go on with');
        if (old.modified !== null) {
          if (o.offset !== old.size || o.size !== old.size) throw new Error('offset');
          j.open = { rel, entry: old, handle: null, written: old.size };
          return;
        }
        const handle = await j.root.again(old.file);
        if ((await handle.stat()).size < o.offset) {
          await handle.close();
          throw new Error('offset');
        }
        await handle.truncate(o.offset);
        j.open = { rel, entry: old, handle, written: o.offset };
        return;
      }
      const space = await fs.promises.statfs(j.root.path);
      if (o.size > space.bavail * space.bsize) throw new Error('disk full');
      const part = await j.root.part(parts, name);
      const entry: Entry = { file: part.path, size: o.size, stamp: o.stamp, modified: null };
      j.open = { rel, entry, handle: part.handle, written: 0 };
      await this.note(j, rel, entry);
      if (old) await this.outdated(old);
    });
  }

  /** The computer has another version of this file. What someone here has changed meanwhile stays. */
  private async outdated(old: Entry): Promise<void> {
    const s = old.modified === null ? null : await fs.promises.lstat(old.file).catch(() => null);
    if (old.modified === null || (s && same(old, s))) await remove(old.file);
  }

  private place(j: Job, rel: string): { parts: string[]; name: string } {
    const parts = safeParts(rel);
    const name = parts.pop()!;
    if (parts.length > 0 && !j.folder) throw new Error('not a file name');
    return { parts, name };
  }

  private async note(j: Job, rel: string, entry: Entry): Promise<void> {
    j.entries.set(rel, entry);
    if (j.journal) await fs.promises.appendFile(j.journal, `${JSON.stringify({ rel, ...entry })}\n`);
  }

  private async shut(j: Job): Promise<void> {
    const { open } = j;
    j.open = null;
    await open?.handle?.close();
  }

  write(owner: string, id: number, data: Uint8Array): Promise<void> {
    return this.use(owner, id, async (j) => {
      const { open } = j;
      if (!open?.handle || open.written + data.byteLength > open.entry.size) throw new Error('not expected');
      for (let done = 0; done < data.byteLength; ) {
        const { bytesWritten } = await open.handle.write(data, done, data.byteLength - done, open.written);
        done += bytesWritten;
        open.written += bytesWritten;
      }
    });
  }

  close(owner: string, id: number): Promise<void> {
    return this.use(owner, id, async (j) => {
      const { open } = j;
      if (!open || open.written !== open.entry.size) throw new Error('incomplete');
      j.open = null;
      if (!open.handle) return;
      const file = await j.root.settle(open.handle, open.entry.file, this.place(j, open.rel).name);
      await this.note(j, open.rel, { ...open.entry, file, modified: (await fs.promises.stat(file)).mtimeMs });
    });
  }

  mkdir(owner: string, id: number, rel: string): Promise<void> {
    return this.use(owner, id, async (j) => {
      if (!j.folder) throw new Error('not a folder');
      await j.root.folder(safeParts(rel));
    });
  }

  finish(owner: string, id: number): Promise<string> {
    return this.use(owner, id, async (j) => {
      if (j.open) throw new Error('incomplete');
      const only = [...j.entries.values()].at(-1);
      if (!j.folder && !only) throw new Error('incomplete');
      j.finished = true;
      if (j.journal) await remove(j.journal);
      return path.basename(j.folder ? j.root.path : only!.file);
    });
  }

  discard(owner: string, id: number): Promise<void> {
    return this.use(owner, id, async (j) => {
      const { open } = j;
      await this.shut(j);
      if (open?.entry.modified === null) {
        await remove(open.entry.file);
        j.entries.delete(open.rel);
      }
      if (!j.folder && j.journal && !j.finished) {
        await remove(j.journal);
        j.journal = null;
      }
    });
  }
}

const same = (e: Entry, s: fs.Stats) => s.size === e.size && s.mtimeMs === e.modified;

async function readJournal(file: string): Promise<{ root: string; entries: Map<string, Entry> } | null> {
  const lines = (await fs.promises.readFile(file, 'utf8').catch(() => '')).split('\n').flatMap((l): Record<string, unknown>[] => {
    try {
      const v: unknown = JSON.parse(l);
      return isObj(v) ? [v] : [];
    } catch {
      // The last one, when the PC went off.
      return [];
    }
  });
  const root = lines[0]?.root;
  if (typeof root !== 'string' || !normalizeHostPath(root)) return null;
  const entries = new Map<string, Entry>();
  for (const { rel, file: at, size, stamp, modified } of lines.slice(1)) {
    if (typeof rel !== 'string' || typeof at !== 'string' || !normalizeHostPath(at) || typeof size !== 'number' || typeof stamp !== 'string') continue;
    if (modified === null ? at.endsWith('.part') : typeof modified === 'number') entries.set(rel, { file: at, size, stamp, modified: modified as number | null });
  }
  return { root, entries };
}
