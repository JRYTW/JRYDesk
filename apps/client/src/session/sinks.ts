import { ZipWriter } from '@jrydesk/protocol';
import type { DeskDisk } from '../desktop/bridge.ts';

/** Files are held in memory where the browser cannot write them; above this Safari is likely to kill the page. */
export const MAX_MEMORY_BYTES = 1024 ** 3;
const CONSOLIDATE_BYTES = 4 * 1024 * 1024;
const DISK_BLOCK_BYTES = 256 * 1024;

export interface Saved {
  /** Still has to be handed to the user. */
  blob?: Blob;
  /** Name on the disk. */
  name?: string;
  /** Job of the main process. */
  job?: number;
}

/** Where a download goes: a file, or a folder whose files come one after the other. */
export interface Sink {
  /** What is there of a file from an attempt before. */
  part(rel: string): Promise<{ offset: number; stamp: string } | null>;
  open(rel: string, o: { size: number; offset: number; stamp: string }): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  /** Rejects when data is missing. */
  close(): Promise<void>;
  mkdir(rel: string): Promise<void>;
  finish(): Promise<Saved>;
  /** Removes the unfinished file. */
  discard(): Promise<void>;
}

/**
 * Types that are safe to open from a blob: URL. Such a URL has this page's origin, so an HTML or SVG file
 * from the PC could otherwise run script here and read the stored tokens.
 */
const SAFE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  pdf: 'application/pdf', txt: 'text/plain', zip: 'application/zip',
};
export const safeMime = (name: string): string =>
  SAFE_TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

/** Collects chunks, moving them into Blobs as it goes so that the browser can keep them off the JS heap. */
export class ChunkAssembler {
  received = 0;
  private parts: Blob[] = [];
  private recent: Uint8Array<ArrayBuffer>[] = [];
  private recentBytes = 0;
  readonly size: number;

  constructor(size: number) {
    this.size = size;
  }

  /** False when more data arrives than was announced. */
  push(data: Uint8Array): boolean {
    if (this.received + data.byteLength > this.size) return false;
    this.received += data.byteLength;
    this.recent.push(data as Uint8Array<ArrayBuffer>);
    this.recentBytes += data.byteLength;
    if (this.recentBytes >= CONSOLIDATE_BYTES) this.consolidate();
    return true;
  }

  /** Null when data is missing. */
  finish(type: string): Blob | null {
    if (this.received !== this.size) return null;
    this.consolidate();
    return new Blob(this.parts, { type });
  }

  private consolidate(): void {
    if (this.recent.length) this.parts.push(new Blob(this.recent));
    this.recent = [];
    this.recentBytes = 0;
  }
}

/** One file as a Blob. */
export class BlobSink implements Sink {
  private file: { rel: string; stamp: string; data: ChunkAssembler } | null = null;
  protected done: Blob | null = null;

  async part(rel: string) {
    return this.file?.rel === rel ? { offset: this.file.data.received, stamp: this.file.stamp } : null;
  }
  async open(rel: string, o: { size: number; offset: number; stamp: string }): Promise<void> {
    if (o.offset === 0) this.file = { rel, stamp: o.stamp, data: new ChunkAssembler(o.size) };
    else if (this.file?.rel !== rel || this.file.data.received !== o.offset || this.file.data.size !== o.size) throw new Error('offset');
  }
  async write(data: Uint8Array): Promise<void> {
    if (!this.file?.data.push(data)) throw new Error('too much data');
  }
  async close(): Promise<void> {
    const { file } = this;
    this.file = null;
    this.done = file?.data.finish(safeMime(file.rel)) ?? null;
    if (!this.done) throw new Error('incomplete');
  }
  async mkdir(_rel: string): Promise<void> {}
  async finish(): Promise<Saved> {
    return { blob: this.done! };
  }
  async discard(): Promise<void> {
    this.file = this.done = null;
  }
}

/** A folder as one zip. A file goes into it when it is complete, because it may have to start over until then. */
export class ZipSink extends BlobSink {
  private readonly parts: Blob[] = [];
  private pending: Uint8Array<ArrayBuffer>[] = [];
  private readonly zip = new ZipWriter((p) => void this.pending.push(p));
  private rel = '';

  override async open(rel: string, o: { size: number; offset: number; stamp: string }): Promise<void> {
    this.rel = rel;
    await super.open(rel, o);
  }
  override async close(): Promise<void> {
    await super.close();
    const blob = this.done!;
    this.zip.begin(this.rel);
    for (let at = 0; at < blob.size; at += CONSOLIDATE_BYTES) {
      this.zip.data(new Uint8Array(await blob.slice(at, at + CONSOLIDATE_BYTES).arrayBuffer()));
      this.settle();
    }
    this.zip.end();
    this.settle();
    this.done = null;
  }
  override async mkdir(rel: string): Promise<void> {
    this.zip.begin(rel, true);
    this.zip.end();
  }
  override async finish(): Promise<Saved> {
    this.zip.finish();
    this.settle();
    return { blob: new Blob(this.parts, { type: 'application/zip' }) };
  }
  private settle(): void {
    if (this.pending.length) this.parts.push(new Blob(this.pending));
    this.pending = [];
  }
}

/** A real folder, in browsers that let the user pick one. */
export class FolderSink implements Sink {
  private file: { rel: string; stamp: string; size: number; written: number; out: FileSystemWritableFileStream } | null = null;
  private readonly root: FileSystemDirectoryHandle;

  constructor(root: FileSystemDirectoryHandle) {
    this.root = root;
  }

  /** A folder of that name below the picked one; numbered when it exists. */
  static async create(parent: FileSystemDirectoryHandle, name: string): Promise<FolderSink> {
    for (let n = 1; ; n++) {
      const free = n === 1 ? name : `${name} (${n})`;
      const taken = await parent.getDirectoryHandle(free).then(() => true, (e: DOMException) => e.name !== 'NotFoundError');
      if (!taken) return new FolderSink(await parent.getDirectoryHandle(free, { create: true }));
      if (n > 999) throw new Error('no free name');
    }
  }

  private async folder(parts: string[]): Promise<FileSystemDirectoryHandle> {
    let dir = this.root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
    return dir;
  }
  async part(rel: string) {
    return this.file?.rel === rel ? { offset: this.file.written, stamp: this.file.stamp } : null;
  }
  async open(rel: string, o: { size: number; offset: number; stamp: string }): Promise<void> {
    if (o.offset > 0) {
      if (this.file?.rel !== rel || this.file.written !== o.offset || this.file.size !== o.size) throw new Error('offset');
      return;
    }
    await this.discard();
    const parts = rel.split('/');
    const dir = await this.folder(parts.slice(0, -1));
    const out = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
    this.file = { rel, stamp: o.stamp, size: o.size, written: 0, out };
  }
  async write(data: Uint8Array): Promise<void> {
    const f = this.file!;
    await f.out.write(data as Uint8Array<ArrayBuffer>);
    f.written += data.byteLength;
  }
  async close(): Promise<void> {
    const f = this.file!;
    if (f.written !== f.size) throw new Error('incomplete');
    this.file = null;
    await f.out.close();
  }
  async mkdir(rel: string): Promise<void> {
    await this.folder(rel.split('/'));
  }
  async finish(): Promise<Saved> {
    return { name: this.root.name };
  }
  async discard(): Promise<void> {
    const f = this.file;
    this.file = null;
    await f?.out.abort().catch(() => {});
  }
}

/** Written by the main process of JRYDesk for Windows. */
export class DiskSink implements Sink {
  private block: Uint8Array[] = [];
  private blockBytes = 0;
  private readonly disk: DeskDisk;
  private readonly job: number;

  constructor(disk: DeskDisk, job: number) {
    this.disk = disk;
    this.job = job;
  }

  async part(rel: string) {
    await this.flush();
    return this.disk.part(this.job, rel);
  }
  open(rel: string, o: { size: number; offset: number; stamp: string }): Promise<void> {
    this.block = [];
    this.blockBytes = 0;
    return this.disk.open(this.job, rel, o);
  }
  /** Many small messages between processes cost more than a few large ones. */
  async write(data: Uint8Array): Promise<void> {
    this.block.push(data);
    this.blockBytes += data.byteLength;
    if (this.blockBytes >= DISK_BLOCK_BYTES) await this.flush();
  }
  private async flush(): Promise<void> {
    if (!this.blockBytes) return;
    const all = new Uint8Array(this.blockBytes);
    let at = 0;
    for (const b of this.block) {
      all.set(b, at);
      at += b.byteLength;
    }
    this.block = [];
    this.blockBytes = 0;
    await this.disk.write(this.job, all);
  }
  async close(): Promise<void> {
    await this.flush();
    await this.disk.close(this.job);
  }
  mkdir(rel: string): Promise<void> {
    return this.disk.mkdir(this.job, rel);
  }
  async finish(): Promise<Saved> {
    return { name: await this.disk.finish(this.job), job: this.job };
  }
  discard(): Promise<void> {
    this.block = [];
    this.blockBytes = 0;
    return this.disk.discard(this.job);
  }
}
