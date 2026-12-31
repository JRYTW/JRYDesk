import fs from 'node:fs';
import type { TunnelEvent } from '../../../client/src/desktop/bridge.ts';
import { offerOf, type ClipboardHub } from './clipboard-sync.ts';
import type { DeskDisk } from './desk-disk.ts';
import type { DeskRecordings } from './desk-record.ts';
import { DeskTunnel, readRules } from './desk-tunnel.ts';
import type { Copied } from './pc-clipboard.ts';
import type { Settings } from './settings.ts';

const MAX_BLOCK = 4 * 1024 * 1024;
/** A picture or files stay readable for a while after something else was copied: they may be on their way. */
const MAX_CLIPS = 3;

type Clip = Extract<Copied, { items: unknown }>;
export type Handle<O> = (channel: string, fn: (o: O, ...args: unknown[]) => unknown) => void;

export interface ToolsDeps {
  clipboard: ClipboardHub;
  disk: DeskDisk;
  recordings: DeskRecordings;
  settings: Settings;
  /** The print dialog for this PDF. False when that failed. */
  print(file: string): Promise<boolean>;
  showFolder(dir: string): Promise<void>;
}

const text = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || v === '' || v.length > max) throw new Error('bad argument');
  return v;
};
const count = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('bad argument');
  return v;
};
const bytes = (v: unknown): Uint8Array => {
  if (!(v instanceof Uint8Array)) throw new Error('bad argument');
  return v;
};
const record = (v: unknown) => (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;

/** The other computer chose name and contents, and Chromium goes by the name: an HTML page would run with the rights of a local file. */
async function isPdf(file: string): Promise<boolean> {
  if (!/\.pdf$/i.test(file)) return false;
  const h = await fs.promises.open(file, 'r');
  try {
    return (await h.read(Buffer.alloc(5), 0, 5, 0)).buffer.toString('latin1') === '%PDF-';
  } finally {
    await h.close();
  }
}

/** What one controller window does on this PC with things from the other one, and the other way round. */
export class WindowTools {
  readonly tunnel: DeskTunnel;
  private readonly clips = new Map<string, Clip>();
  private told = false;

  /** An empty window gets its key when a computer is chosen there. */
  constructor(public key: string, private readonly send: (channel: string, v: unknown) => void) {
    this.tunnel = new DeskTunnel((e: TunnelEvent) => send('tunnel', e));
  }

  /** null: something else was copied, or something that is none of its business. */
  offer(clip: Clip | null): void {
    if (clip) {
      this.clips.set(clip.id, clip);
      for (const old of this.clips.keys()) if (this.clips.size > MAX_CLIPS) this.clips.delete(old);
    } else if (!this.told) return;
    this.told = clip !== null;
    this.send('clip', clip && offerOf(clip));
  }

  async read(id: unknown, index: unknown, offset: unknown, length: unknown): Promise<Uint8Array> {
    const item = this.clips.get(text(id, 64))?.items[count(index)];
    if (!item || item.dir) throw new Error('gone');
    const h = await fs.promises.open(item.path, 'r');
    try {
      const s = await h.stat();
      if (s.size !== item.size || s.mtimeMs !== item.modified) throw new Error('changed');
      const out = Buffer.alloc(Math.min(count(length), MAX_BLOCK, Math.max(0, s.size - count(offset))));
      let done = 0;
      while (done < out.byteLength) {
        const { bytesRead } = await h.read(out, done, out.byteLength - done, count(offset) + done);
        if (bytesRead === 0) throw new Error('changed');
        done += bytesRead;
      }
      return out;
    } finally {
      await h.close();
    }
  }
}

export class DeskTools {
  /** What a window placed on the clipboard here must not go to another computer from there. */
  private placed = { sequence: -1, folder: '' };

  constructor(private readonly d: ToolsDeps) {}

  /** `mayWrite`: the window is in front, so its user expects the clipboard to change. */
  register<O extends { tools: WindowTools; seen: number }>(handle: Handle<O>, mayWrite: (o: O) => boolean): void {
    const { disk, recordings, settings, clipboard } = this.d;
    handle('disk.begin', ({ tools }, v) => {
      const { key, name, folder, into } = record(v);
      if (into !== 'downloads' && into !== 'clip' && into !== 'print') throw new Error('bad argument');
      return disk.begin(tools.key, { key: text(key, 8192), name: text(name, 8192), folder: folder === true, into });
    });
    handle('disk.part', ({ tools }, job, rel) => disk.part(tools.key, count(job), text(rel, 4096)));
    handle('disk.open', ({ tools }, job, rel, v) => {
      const { size, offset, stamp } = record(v);
      return disk.open(tools.key, count(job), text(rel, 4096), { size: count(size), offset: count(offset), stamp: typeof stamp === 'string' ? stamp.slice(0, 64) : '' });
    });
    handle('disk.write', ({ tools }, job, data) => disk.write(tools.key, count(job), bytes(data)));
    handle('disk.close', ({ tools }, job) => disk.close(tools.key, count(job)));
    handle('disk.mkdir', ({ tools }, job, rel) => disk.mkdir(tools.key, count(job), text(rel, 4096)));
    handle('disk.finish', ({ tools }, job) => disk.finish(tools.key, count(job)));
    handle('disk.discard', ({ tools }, job) => disk.discard(tools.key, count(job)));

    handle('clip.read', ({ tools }, id, index, offset, length) => tools.read(id, index, offset, length));
    handle('clip.put', async (o, job, kind) => {
      const from = disk.finished(o.tools.key, count(job), 'clip');
      if (!from || !mayWrite(o)) return false;
      try {
        await clipboard.put(from.folder, kind === 'image' ? 'image' : 'files');
      } catch {
        return false;
      }
      disk.give(o.tools.key, count(job));
      this.placed = { sequence: clipboard.io.sequence(), folder: from.folder.toLowerCase() };
      o.seen = this.placed.sequence;
      o.tools.offer(null);
      return true;
    });
    handle('print', async ({ tools }, job) => {
      const file = disk.finished(tools.key, count(job), 'print')?.files[0];
      return file !== undefined && (await isPdf(file)) && this.d.print(file);
    });

    handle('record.begin', ({ tools }, extension) => recordings.begin(tools.key, extension));
    handle('record.write', ({ tools }, id, data) => recordings.write(tools.key, id, data));
    handle('record.finish', ({ tools }, id) => recordings.finish(tools.key, id));
    handle('record.show', () => this.d.showFolder(recordings.dir()));

    handle('tunnel.rules', ({ tools }) => settings.get('tunnels')[tools.key] ?? []);
    handle('tunnel.saveRules', ({ tools }, rules) => settings.set({ tunnels: { ...settings.get('tunnels'), [tools.key]: readRules(rules) } }));
    handle('tunnel.listen', ({ tools }, port) => tools.tunnel.listen(port));
    handle('tunnel.unlisten', ({ tools }, port) => tools.tunnel.unlisten(port));
    handle('tunnel.credit', ({ tools }, conn, n) => tools.tunnel.credit(conn, n));
    handle('tunnel.write', ({ tools }, conn, data) => tools.tunnel.write(conn, data));
    handle('tunnel.end', ({ tools }, conn) => tools.tunnel.end(conn));
    handle('tunnel.close', ({ tools }, conn) => tools.tunnel.close(conn));
  }

  /** Whether a window placed this here. */
  ours(sequence: number, clip: Clip): boolean {
    const { folder } = this.placed;
    return sequence === this.placed.sequence || (folder !== '' && clip.items.some((i) => i.path.toLowerCase().startsWith(`${folder}\\`)));
  }

  /** The window is gone. What it had begun is kept, or ended so that it can be used. */
  async leave(tools: WindowTools): Promise<void> {
    tools.tunnel.stop();
    await Promise.all([this.d.disk.leave(tools.key), this.d.recordings.leave(tools.key)]);
  }

  /** The computer was removed from the address book. */
  forget(key: string): Promise<void> {
    const { [key]: _gone, ...rest } = this.d.settings.get('tunnels');
    return this.d.settings.set({ tunnels: rest });
  }
}
