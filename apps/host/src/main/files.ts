import fs from 'node:fs';
import path from 'node:path';
import {
  decodeChunk, encodeChunk, FILE_CHUNK_BYTES,
  type FileEntry, type FileErrorCode, type FileFromClient, type FileFromHost, type PermissionKey, type TreeEntry,
} from '@jrydesk/protocol';
import { normalizeHostPath, safeParts, sanitizeFileName } from './filenames.ts';
import { SafeFolder } from './safe-folder.ts';
import { mapLimit, walk } from './tree.ts';
import { uploadId, type UploadStore } from './upload-store.ts';

export const MAX_ENTRIES = 5000;
/** Clients of 3.0 move the small files of a folder eight at a time, in each direction and for the clipboard as well. */
export const MAX_TRANSFERS = 32;
/** A data-channel message may not exceed 256 KiB, so a large folder has to be cut short. */
export const MAX_LISTING_BYTES = 240 * 1024;
const MAX_PENDING_UPLOAD = 64 * 1024 * 1024;
const MAX_TREES = 2;
/** The protocol allows no more in one message. */
const MAX_PAGE_ENTRIES = 5000;

export interface FileDeps {
  /** Resolves once the renderer has taken the data, which is what throttles downloads. */
  send(data: string | Uint8Array): Promise<void>;
  roots(): Promise<FileEntry[]>;
  uploadDir(): string;
  /** Shared by all sessions of this PC. */
  store: UploadStore;
  deviceId: string;
  /** Both sides can go on with half a file. */
  resume: boolean;
  /** The hidden folder for what goes on the clipboard, one for each id. */
  clipFolder(clip: string): Promise<string>;
  /** What was offered to this session, and to no other. */
  offered(id: string, index: number): string | null;
}

interface Download {
  need: PermissionKey;
  cancelled: boolean;
}

interface Upload {
  need: PermissionKey;
  size: number;
  /** What the part held at the beginning is in it. */
  received: number;
  folder: SafeFolder | null;
  handle: fs.promises.FileHandle | null;
  part: string;
  name: string;
  /** For the store; null when it cannot be continued. */
  key: string | null;
  release(): void;
  /** It had arrived already, and only the answer was lost. */
  arrived: string;
  queue: Promise<void>;
  cancelled: boolean;
  /** The link was lost, and the client may come back for the rest. */
  keep: boolean;
  /** upload-end arrived; the id stays taken until the file has its final name. */
  ending: boolean;
}

/** Where something goes: `parts` are folders below `folder`. */
interface Place { folder: SafeFolder; parts: string[]; name: string }

const failure = (code: string) => Object.assign(new Error(code), { code });

function errorCode(e: unknown): FileErrorCode {
  switch ((e as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': case 'ENOTDIR': return 'not-found';
    case 'EACCES': case 'EPERM': case 'EBUSY': return 'denied';
    case 'BUSY': return 'busy';
    case 'EEXIST': return 'exists';
    case 'ENOSPC': case 'EFBIG': return 'too-large';
    default: return 'io';
  }
}

const collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });

export async function listDirectory(dir: string): Promise<{ entries: FileEntry[]; truncated: boolean }> {
  const items = await fs.promises.readdir(dir, { withFileTypes: true });
  // Folders first, so that a cut listing still lets the user navigate.
  items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || collator.compare(a.name, b.name));
  const entries = await mapLimit(items.slice(0, MAX_ENTRIES), 32, async (d): Promise<FileEntry | null> => {
    const full = path.join(dir, d.name);
    try {
      const s = await fs.promises.stat(full);
      const kind = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null;
      if (!kind) return null;
      return { name: d.name, path: full, kind, size: kind === 'file' ? s.size : 0, modified: Math.max(0, Math.round(s.mtimeMs)) };
    } catch {
      // Locked system files (pagefile.sys) refuse stat but exist; broken links do not.
      if (d.isSymbolicLink()) return null;
      return { name: d.name, path: full, kind: d.isDirectory() ? 'dir' : 'file', size: 0, modified: 0 };
    }
  });
  return { entries: entries.filter((e) => e !== null), truncated: items.length > MAX_ENTRIES };
}

export function fitListing(msg: Extract<FileFromHost, { t: 'listing' }>, maxBytes = MAX_LISTING_BYTES): string {
  let budget = maxBytes - Buffer.byteLength(JSON.stringify({ ...msg, truncated: false, entries: [] }));
  const parts: string[] = [];
  for (const e of msg.entries) {
    const s = JSON.stringify(e);
    budget -= Buffer.byteLength(s) + 1;
    if (budget < 0) break;
    parts.push(s);
  }
  const { entries, ...head } = msg;
  const truncated = msg.truncated || parts.length < entries.length;
  return JSON.stringify({ ...head, truncated, entries: [] }).replace(/"entries":\[\]\}$/, () => `"entries":[${parts.join(',')}]}`);
}

/** One session's file channel. The caller checks the permission before every call, and names the one that is needed. */
export class FileService {
  private readonly downloads = new Map<number, Download>();
  /** Bytes of all uploads that are not on the disk yet. */
  private pending = 0;
  private readonly uploads = new Map<number, Upload>();
  /** One that is running ends when the session does. */
  private readonly trees = new Set<{ req: number; stop: boolean }>();
  /** Items of one folder come one after the other, but two could ask for its name at once. */
  private naming: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FileDeps) {}

  get active(): number {
    return this.downloads.size + this.uploads.size;
  }

  async handle(m: FileFromClient, need: PermissionKey = 'files'): Promise<void> {
    switch (m.t) {
      case 'list': return this.list(m.req, m.path);
      case 'tree': return this.tree(m.req, m.path);
      case 'mkdir': return this.mkdir(m);
      case 'download': return this.download(m, need);
      case 'upload': return this.beginUpload(m, need);
      case 'upload-end': return this.endUpload(m.id);
      case 'file-cancel': return this.cancel(m.id);
    }
  }

  private say(m: FileFromHost): Promise<void> {
    return this.deps.send(JSON.stringify(m));
  }

  private async list(req: number, raw: string): Promise<void> {
    try {
      if (raw === '') {
        await this.deps.send(fitListing({ t: 'listing', req, path: '', parent: null, entries: await this.deps.roots(), truncated: false }));
        return;
      }
      const dir = normalizeHostPath(raw);
      if (!dir) return await this.say({ t: 'list-error', req, code: 'denied' });
      const { entries, truncated } = await listDirectory(dir);
      const up = path.win32.dirname(dir);
      await this.deps.send(fitListing({ t: 'listing', req, path: dir, parent: up === dir ? '' : up, entries, truncated }));
    } catch (e) {
      await this.say({ t: 'list-error', req, code: errorCode(e) });
    }
  }

  private async tree(req: number, raw: string): Promise<void> {
    const dir = normalizeHostPath(raw);
    if (!dir) return this.say({ t: 'list-error', req, code: 'denied' });
    if (this.trees.size >= MAX_TREES) return this.say({ t: 'list-error', req, code: 'busy' });
    const run = { req, stop: false };
    this.trees.add(run);
    try {
      const count = { skipped: 0 };
      const room = MAX_LISTING_BYTES - 200;
      let page: TreeEntry[] = [];
      let bytes = 0;
      const send = (last: boolean) => this.say({ t: 'tree', req, entries: page, last, skipped: count.skipped });
      for await (const { modified: _modified, ...e } of walk(dir, count)) {
        if (run.stop) return;
        const size = Buffer.byteLength(JSON.stringify(e)) + 1;
        if (bytes + size > room || page.length >= MAX_PAGE_ENTRIES) {
          await send(false);
          page = [];
          bytes = 0;
        }
        page.push(e);
        bytes += size;
      }
      if (!run.stop) await send(true);
    } catch (e) {
      if (!run.stop) await this.say({ t: 'list-error', req, code: errorCode(e) });
    } finally {
      this.trees.delete(run);
    }
  }

  private async mkdir(m: Extract<FileFromClient, { t: 'mkdir' }>): Promise<void> {
    try {
      const { folder, parts, name } = await this.place(m, true);
      await folder.folder([...parts, name]);
      await this.say({ t: 'made', req: m.req });
    } catch (e) {
      await this.say({ t: 'list-error', req: m.req, code: errorCode(e) });
    }
  }

  /** Every path in here comes from the other side. */
  private async place(m: { name?: string; rel?: string; batch?: string; dir?: string; clip?: string }, isFolder = false): Promise<Place> {
    const parts = m.rel === undefined ? [sanitizeFileName(m.name ?? '')] : safeParts(m.rel);
    const name = parts.pop()!;
    if (m.clip !== undefined) return { folder: await SafeFolder.at(await this.deps.clipFolder(m.clip)), parts, name };
    const folder = await this.target(m.dir);
    if (parts.length === 0 && !isFolder) return { folder, parts, name };
    // A folder that belongs to no batch could not be told from one that was there before.
    if (m.batch === undefined) throw failure('EACCES');
    const top = await this.topFolder(folder, m.batch, parts[0] ?? name);
    return parts.length === 0 ? { folder, parts, name: top } : { folder, parts: [top, ...parts.slice(1)], name };
  }

  private async target(raw: string | undefined): Promise<SafeFolder> {
    if (raw === undefined) {
      const dir = this.deps.uploadDir();
      await fs.promises.mkdir(dir, { recursive: true });
      return SafeFolder.at(dir);
    }
    const dir = normalizeHostPath(raw);
    if (!dir) throw failure('EACCES');
    return SafeFolder.at(dir);
  }

  /** The first item of a batch makes the folder, under a name that is free; the others follow it there. */
  private topFolder(folder: SafeFolder, batch: string, top: string): Promise<string> {
    const { deviceId, store } = this.deps;
    const id = uploadId(deviceId, batch, folder.path.toLowerCase(), top.toLowerCase());
    const job = this.naming.then(async () => {
      const known = store.batch(id);
      if (known !== null) return known;
      const name = await folder.newFolder(top);
      store.nameBatch(id, name);
      return name;
    });
    this.naming = job.catch(() => {});
    return job;
  }

  private taken(id: number): boolean {
    return this.downloads.has(id) || this.uploads.has(id) || this.active >= MAX_TRANSFERS;
  }

  // ------------------------------------------------------------- download

  private async download(m: Extract<FileFromClient, { t: 'download' }>, need: PermissionKey): Promise<void> {
    const { id } = m;
    if (this.taken(id)) return this.say({ t: 'file-error', id, code: 'busy' });
    const state: Download = { need, cancelled: false };
    this.downloads.set(id, state);
    let handle: fs.promises.FileHandle | null = null;
    try {
      const file = m.offer ? this.deps.offered(m.offer.id, m.offer.index) : normalizeHostPath(m.path);
      if (!file) return await this.say({ t: 'file-error', id, code: m.offer ? 'not-found' : 'denied' });
      if (!(await fs.promises.stat(file)).isFile()) return await this.say({ t: 'file-error', id, code: 'not-found' });
      handle = await fs.promises.open(file, 'r');
      const s = await handle.stat({ bigint: true });
      const size = Number(s.size);
      const stamp = `${s.size.toString(36)}-${s.mtimeNs.toString(36)}`;
      let pos = m.stamp === stamp && (m.offset ?? 0) <= size ? m.offset ?? 0 : 0;
      await this.say({ t: 'file-start', id, name: path.win32.basename(file), size, ...(this.deps.resume ? { offset: pos, stamp } : {}) });
      const buf = Buffer.allocUnsafe(FILE_CHUNK_BYTES);
      while (pos < size && !state.cancelled) {
        const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, size - pos), pos);
        if (bytesRead === 0) throw new Error('file shrank');
        pos += bytesRead;
        if (!state.cancelled) await this.deps.send(encodeChunk(id, buf.subarray(0, bytesRead)));
      }
      if (!state.cancelled) await this.say({ t: 'file-end', id });
    } catch (e) {
      if (!state.cancelled) await this.say({ t: 'file-error', id, code: errorCode(e) });
    } finally {
      await handle?.close().catch(() => {});
      this.downloads.delete(id);
    }
  }

  // --------------------------------------------------------------- upload

  private async beginUpload(m: Extract<FileFromClient, { t: 'upload' }>, need: PermissionKey): Promise<void> {
    const { id, size } = m;
    if (this.taken(id)) return this.say({ t: 'file-error', id, code: 'busy' });
    const { store, deviceId, resume } = this.deps;
    const up: Upload = {
      need, size, received: 0, folder: null, handle: null, part: '', name: '', key: null, release: () => {}, arrived: '',
      queue: Promise.resolve(), cancelled: false, keep: false, ending: false,
    };
    this.uploads.set(id, up);
    try {
      const { folder, parts, name } = await this.place(m);
      up.folder = folder;
      up.name = name;
      if (resume && m.key !== undefined && m.clip === undefined) {
        const key = uploadId(deviceId, m.key, path.join(folder.path, ...parts, name).toLowerCase(), size);
        if ([...this.uploads.values()].some((x) => x.key === key)) throw failure('BUSY');
        up.key = key;
        up.release = await store.claim(key);
        up.arrived = await this.arrivedAs(key, size);
        if (up.arrived) up.received = size;
        else await this.goOn(up);
      }
      if (!up.arrived) {
        const space = await fs.promises.statfs(folder.path);
        if (size - up.received > space.bavail * space.bsize) throw failure('ENOSPC');
        if (!up.handle) ({ handle: up.handle, path: up.part } = await folder.part(parts, name));
        if (up.key) store.keep(up.key, up.part);
      }
      if (up.cancelled) return await this.discard(id, up);
      await this.say({ t: 'upload-ready', id, ...(up.key ? { offset: up.received } : {}) });
    } catch (e) {
      await this.discard(id, up);
      if (!up.cancelled) await this.say({ t: 'file-error', id, code: errorCode(e) });
    }
  }

  private async arrivedAs(key: string, size: number): Promise<string> {
    const file = this.deps.store.finishedAs(key);
    const s = file && (await fs.promises.stat(file).catch(() => null));
    return file && s && s.size === size ? file : '';
  }

  /** Opens what is there of the file. Whatever is wrong with it, a new one can take its place. */
  private async goOn(up: Upload): Promise<void> {
    const part = this.deps.store.part(up.key!);
    if (!part) return;
    const handle = await up.folder!.again(part).catch(() => null);
    const size = handle ? (await handle.stat()).size : 0;
    if (handle && size <= up.size) [up.handle, up.part, up.received] = [handle, part, size];
    else await handle?.close();
  }

  /** Must be called in arrival order. Unknown ids are chunks still in flight after a cancel. */
  chunk(frame: ArrayBuffer | Uint8Array): void {
    const c = decodeChunk(frame);
    const up = c && this.uploads.get(c.id);
    if (!c || !up || !up.handle || up.cancelled || up.ending) return;
    const data = c.data;
    up.received += data.byteLength;
    if (up.received > up.size || this.pending + data.byteLength > MAX_PENDING_UPLOAD) {
      void this.failUpload(c.id, up, 'io');
      return;
    }
    this.pending += data.byteLength;
    const at = up.received - data.byteLength;
    up.queue = up.queue.then(async () => {
      try {
        if (up.cancelled && !up.keep) return;
        let done = 0;
        while (done < data.byteLength) {
          done += (await up.handle!.write(data, done, data.byteLength - done, at + done)).bytesWritten;
        }
      } catch (e) {
        void this.failUpload(c.id, up, errorCode(e));
      } finally {
        this.pending -= data.byteLength;
      }
    });
  }

  private async endUpload(id: number): Promise<void> {
    const up = this.uploads.get(id);
    if (!up || up.ending) return;
    up.ending = true;
    await up.queue;
    if (up.cancelled) return;
    if (up.received !== up.size || !(up.handle || up.arrived)) return this.failUpload(id, up, 'io');
    try {
      const { handle } = up;
      if (handle) {
        up.handle = null;
        up.arrived = await up.folder!.settle(handle, up.part, up.name);
        up.part = '';
        if (up.key) this.deps.store.arrived(up.key, up.arrived);
      }
      this.uploads.delete(id);
      up.release();
      await this.say({ t: 'upload-done', id, path: up.arrived });
    } catch (e) {
      await this.failUpload(id, up, errorCode(e));
    }
  }

  private async failUpload(id: number, up: Upload, code: FileErrorCode): Promise<void> {
    if (up.cancelled) return;
    up.cancelled = true;
    await this.discard(id, up);
    await this.say({ t: 'file-error', id, code });
  }

  private async discard(id: number, up: Upload): Promise<void> {
    await up.queue.catch(() => {});
    await up.handle?.close().catch(() => {});
    up.handle = null;
    if (up.part && !(up.keep && up.key && up.received > 0)) {
      if (up.key) this.deps.store.forget(up.key);
      await fs.promises.rm(up.part, { force: true, maxRetries: 3 }).catch(() => {});
    }
    up.release();
    if (this.uploads.get(id) === up) this.uploads.delete(id);
  }

  // --------------------------------------------------------------- cancel

  private async cancel(id: number, keep = false): Promise<void> {
    const d = this.downloads.get(id);
    if (d) d.cancelled = true;
    const up = this.uploads.get(id);
    // One that only waits for its name is as good as finished.
    if (up && !up.cancelled && !(keep && up.ending)) {
      up.cancelled = true;
      up.keep = keep;
      await this.discard(id, up);
    }
  }

  /** Ends everything that needs this permission, or all of it. With a code, the client is told as well. */
  async abortAll(code?: FileErrorCode, need?: PermissionKey): Promise<void> {
    if (!need || need === 'files') {
      for (const t of this.trees) {
        t.stop = true;
        if (code) void this.say({ t: 'list-error', req: t.req, code });
      }
    }
    const ids = [...this.downloads, ...this.uploads].filter(([, t]) => !need || t.need === need).map(([id]) => id);
    await Promise.all(ids.map((id) => this.cancel(id, true)));
    if (code) await Promise.all(ids.map((id) => this.say({ t: 'file-error', id, code })));
  }
}
