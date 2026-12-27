import {
  FILE_BUFFER_HIGH,
  FILE_BUFFER_LOW,
  FILE_CHUNK_BYTES,
  MAX_TREE_ENTRIES,
  decodeChunk,
  encodeChunk,
  isRelativePath,
  parseFileFromHost,
  randomToken,
  type FileEntry,
  type FileErrorCode,
  type FileFromClient,
  type FileFromHost,
  type Offer,
  type TreeEntry,
} from '@jrydesk/protocol';
import { Pace } from '../lib/pace.ts';
import { BlobSink, FolderSink, MAX_MEMORY_BYTES, ZipSink, type Saved, type Sink } from './sinks.ts';

const READ_BYTES = 8 * FILE_CHUNK_BYTES;

export type TransferError = FileErrorCode | 'disconnected' | 'size-mismatch' | 'unreadable' | 'disk' | 'memory';

export interface Transfer {
  id: number;
  kind: 'download' | 'upload';
  /** Clipboard and print jobs are shown where they belong, not in the list of files. */
  from: 'files' | 'clip' | 'print';
  name: string;
  size: number;
  done: number;
  /** waiting: the link is lost; goes on by itself. */
  state: 'queued' | 'active' | 'waiting' | 'finished' | 'failed';
  /** A folder. `total` is 0 until its contents are known. */
  folder?: { done: number; total: number; skipped: number };
  error?: TransferError;
  /** What failed can be tried again. */
  retry?: boolean;
  /** Finished download that the user still has to save. */
  blob?: Blob;
  /** Finished download on the disk. */
  saved?: string;
}

export interface Listing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  /** The folder holds more than the host was willing to list. */
  truncated: boolean;
}

export interface FilesState {
  listing: Listing | null;
  loading: boolean;
  listError: TransferError | null;
  transfers: Transfer[];
}

/** Something to upload. */
export interface Source {
  /** Path inside the folder that is uploaded, starting with its name; the file name for a single file. */
  rel: string;
  size: number;
  dir: boolean;
  read(offset: number, length: number): Promise<Uint8Array>;
}
export const fileSource = (file: File, rel = file.name): Source => ({
  rel, size: file.size, dir: false, read: async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
});

export interface SinkRequest {
  /** Names what is fetched, for finding an unfinished part again. */
  key: string;
  name: string;
  folder: boolean;
  into: 'downloads' | 'clip' | 'print';
}
export type OpenSink = (o: SinkRequest) => Promise<Sink>;
const memorySink: OpenSink = async (o) => (o.folder ? new ZipSink() : new BlobSink());

export interface Ticket {
  id: number;
  /** Null when it failed for good or was cancelled. */
  done: Promise<Saved | null>;
}

/** What the connection allows beyond 2.0. */
export interface FileFeatures {
  resume: boolean;
}

class Failure extends Error {
  readonly code: TransferError;
  constructor(code: TransferError) {
    super(code);
    this.code = code;
  }
}
/** These concern one file; the rest of a folder may still be fine. */
const ONE_FILE: ReadonlySet<TransferError> = new Set<TransferError>(['denied', 'not-found', 'io', 'unreadable', 'size-mismatch']);

interface Part {
  rel: string;
  size: number;
  dir: boolean;
  /** Through, or given up. */
  done?: boolean;
  /** Bytes that count as progress. */
  got?: number;
  path?: string;
  offer?: { id: string; index: number };
  source?: Source;
  /** Lets the host find what it has of this file. */
  key?: string;
}

interface Job {
  transfer: Transfer;
  /** Null until a folder has been listed. */
  parts: Part[] | null;
  /** Where the folder is, until it has been listed. */
  tree?: string;
  /** Bytes of all parts so far. */
  got: number;
  /** Files that could not be copied. */
  missed: number;
  sink?: Sink;
  openSink: () => Promise<Sink>;
  upload?: { dir?: string; batch?: string; clip?: string };
  /** More than this ends it: nobody was asked. */
  limit?: number;
  /** The files on the wire. */
  wires: Set<Wire>;
  /** Whoever writes to the sink, which holds one file at a time. */
  writing: Promise<unknown>;
  settle(saved: Saved | null): void;
}
interface Wire {
  id: number;
  on(msg: FileFromHost): void;
  chunk?(data: Uint8Array): void;
  fail(e: Failure): void;
  over: boolean;
}

/** The files of a folder up to this size move several at a time: each needs one or two round trips, however small it is. */
const SMALL_BYTES = 256 * 1024;
const AT_ONCE = 8;
const tooLarge = (job: Job) => job.limit !== undefined && job.transfer.size > job.limit;
const small = (job: Job, part: Part) => job.transfer.folder !== undefined && part.size <= SMALL_BYTES;

/** File browsing and transfers over the `file` channel. One transfer at a time in each direction, and the clipboard beside them. */
export class FileManager {
  state: FilesState = { listing: null, loading: false, listError: null, transfers: [] };
  /** Whether the PC still lets this device have files; otherwise a folder ends at the first refusal. */
  permitted = true;
  openSink: OpenSink = memorySink;
  private readonly onChange: () => void;
  private channel: RTCDataChannel | null = null;
  private features: FileFeatures = { resume: false };
  private ready = false;
  /** Everything that is not finished, including what can be tried again. */
  private jobs = new Map<number, Job>();
  private wires = new Map<number, Wire>();
  private requests = new Map<number, { on(msg: FileFromHost): void; fail(e: Failure): void }>();
  private nextId = crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1;
  private listReq = 0;
  private readonly pace = new Pace();
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  // -------------------------------------------------------------- connection

  attach(ch: RTCDataChannel): void {
    if (this.channel) this.detach();
    this.channel = ch;
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = FILE_BUFFER_LOW;
    ch.onmessage = (e) => {
      if (typeof e.data === 'string') this.onMessage(e.data);
      else if (e.data instanceof ArrayBuffer) this.onChunk(e.data);
    };
    ch.onopen = () => this.pump();
    ch.onclose = () => {
      if (this.channel === ch) this.detach();
    };
    this.pump();
  }

  /** The PC has said what it can do: transfers that waited go on. */
  resume(features: FileFeatures): void {
    this.features = features;
    this.ready = true;
    for (const job of this.jobs.values()) if (job.transfer.state === 'waiting') this.update(job, { state: 'queued' });
    this.pump();
  }

  /** The connection is gone. What can be continued waits for the next one. */
  detach(): void {
    const ch = this.channel;
    this.channel = null;
    this.ready = false;
    if (ch) ch.onmessage = ch.onopen = ch.onclose = null;
    const lost = new Failure('disconnected');
    for (const r of [...this.wires.values(), ...this.requests.values()]) r.fail(lost);
    this.wires.clear();
    this.requests.clear();
    this.patch({ loading: false });
  }

  /** Another computer: nothing of this one can go on. */
  reset(): void {
    this.detach();
    for (const job of this.jobs.values()) job.settle(null);
    this.jobs.clear();
    this.patch({ listing: null, listError: null, transfers: [] });
  }

  get busy(): boolean {
    return this.state.transfers.some((t) => t.from === 'files' && t.state !== 'finished' && t.state !== 'failed');
  }

  // ----------------------------------------------------------------- actions

  list(path: string): void {
    const req = (this.listReq = this.newId());
    const sent = this.send({ t: 'list', req, path });
    this.patch({ loading: sent, listError: sent ? null : 'disconnected' });
  }

  /** `into`: a folder that the user picked, in browsers that can write there. */
  download(entry: FileEntry, into?: FileSystemDirectoryHandle): Ticket {
    const folder = entry.kind !== 'file';
    const name = entry.name;
    return this.start('download', 'files', name, entry.size, {
      parts: folder ? null : [{ rel: name, size: entry.size, dir: false, path: entry.path }],
      ...(folder ? { tree: entry.path } : {}),
      openSink: () => (into && folder ? FolderSink.create(into, name) : this.openSink({ key: `file ${entry.path}`, name, folder, into: 'downloads' })),
    });
  }

  /** `limit`: for what comes without asking. The PC may send more than it has announced. */
  fetchOffer(offer: Offer, into: SinkRequest['into'], limit?: number): Ticket {
    const folder = offer.items.length > 1 || offer.items[0]!.dir;
    return this.start('download', into === 'downloads' ? 'files' : into, offer.name, offer.items.reduce((n, i) => n + i.size, 0), {
      ...(limit === undefined ? {} : { limit }),
      parts: offer.items.map((i, index) => ({ ...i, offer: { id: offer.id, index } })),
      openSink: () => this.openSink({ key: `offer ${offer.id}`, name: offer.name, folder, into }),
    }, folder);
  }

  upload(files: Iterable<File>, dir: string): void {
    for (const file of files) this.startUpload(file.name, [fileSource(file)], false, 'files', dir ? { dir } : {});
  }

  /** `sources` start with the folder itself; every `rel` begins with its name. */
  uploadFolder(name: string, sources: Source[], dir: string): Ticket {
    return this.startUpload(name, sources, true, 'files', { batch: randomToken(12), ...(dir ? { dir } : {}) });
  }

  /** Into the hidden folder that `clip-set` puts on the clipboard of the PC. */
  uploadClip(clip: string, name: string, sources: Source[]): Ticket {
    const folder = sources.length > 1 || sources[0]!.dir;
    return this.startUpload(name, sources, folder, 'clip', { clip, ...(folder ? { batch: clip } : {}) });
  }

  private startUpload(name: string, sources: Source[], folder: boolean, from: Transfer['from'], upload: NonNullable<Job['upload']>): Ticket {
    return this.start('upload', from, name, sources.reduce((n, s) => n + s.size, 0), {
      parts: sources.map((s) => ({ rel: s.rel, size: s.size, dir: s.dir, source: s, key: randomToken(12) })),
      openSink: () => Promise.reject(new Failure('io')),
      upload,
    }, folder);
  }

  private start(
    kind: Transfer['kind'], from: Transfer['from'], name: string, size: number,
    job: Pick<Job, 'parts' | 'openSink' | 'tree' | 'upload' | 'limit'>, folder = job.parts === null,
  ): Ticket {
    const files = job.parts?.filter((p) => !p.dir).length ?? 0;
    const transfer: Transfer = { id: this.newId(), kind, from, name, size, done: 0, state: 'queued', ...(folder ? { folder: { done: 0, total: files, skipped: 0 } } : {}) };
    let settle!: Job['settle'];
    const done = new Promise<Saved | null>((resolve) => (settle = resolve));
    this.jobs.set(transfer.id, { transfer, got: 0, missed: 0, wires: new Set(), writing: Promise.resolve(), settle, ...job });
    this.patch({ transfers: [transfer, ...this.state.transfers] });
    this.pump();
    return { id: transfer.id, done };
  }

  cancel(id: number): void {
    const job = this.jobs.get(id);
    if (!job) return;
    // What is on the wire ends first, so that nothing is written after the sink has been cleared.
    if (job.transfer.state === 'active') this.update(job, { state: 'failed', error: 'cancelled' });
    for (const wire of job.wires) this.abort(wire, 'cancelled');
    this.end(job, new Failure('cancelled'));
  }

  /** Goes on where it stopped. */
  retry(id: number): void {
    const job = this.jobs.get(id);
    if (job?.transfer.state !== 'failed') return;
    const { error: _error, retry: _retry, ...rest } = job.transfer;
    job.transfer = { ...rest, state: 'queued' };
    this.update(job, {});
    this.pump();
  }

  /** Removes a finished or failed transfer from the list, freeing its data. */
  dismiss(id: number): void {
    const job = this.jobs.get(id);
    if (job && job.transfer.state !== 'failed') return;
    if (job) this.forget(job);
    this.patch({ transfers: this.state.transfers.filter((t) => t.id !== id) });
  }

  // --------------------------------------------------------------- transfers

  private pump(): void {
    if (!this.ready || this.channel?.readyState !== 'open') return;
    const lane = (t: Transfer) => `${t.kind} ${t.from === 'files' ? 'files' : 'clip'}`;
    const running = new Set([...this.jobs.values()].filter((j) => j.transfer.state === 'active').map((j) => lane(j.transfer)));
    for (const job of [...this.jobs.values()]) {
      if (job.transfer.state !== 'queued' || running.has(lane(job.transfer))) continue;
      running.add(lane(job.transfer));
      this.update(job, { state: 'active' });
      void this.run(job);
    }
  }

  private async run(job: Job): Promise<void> {
    const live = () => job.transfer.state === 'active';
    const download = job.transfer.kind === 'download';
    try {
      job.parts ??= await this.readTree(job);
      if (!live()) return;
      if (tooLarge(job)) throw new Failure('too-large');
      if (download && !job.sink) {
        job.sink = await job.openSink();
        if (!live()) return void job.sink.discard();
        if (job.sink instanceof BlobSink && job.transfer.size > MAX_MEMORY_BYTES) throw new Failure('memory');
      }
      const left = job.parts.filter((p) => !p.done);
      // The first of a folder gives it its name on the PC. Large files come last, one by one, and hold up nothing.
      if (left[0]?.dir) await this.move(job, left[0]);
      await this.moveAll(job, left.filter((p) => p.dir || small(job, p)), AT_ONCE);
      await this.moveAll(job, left, 1);
      if (!live()) return;
      const { folder } = job.transfer;
      if (folder && folder.total > 0 && job.missed === folder.total) throw new Failure('denied');
      const saved = download ? await job.sink!.finish() : {};
      if (!live()) return;
      this.jobs.delete(job.transfer.id);
      this.update(job, { state: 'finished', done: job.transfer.size, ...(saved.blob ? { blob: saved.blob } : {}), ...(saved.name ? { saved: saved.name } : {}) });
      job.settle(saved);
      this.showUploaded(job);
    } catch (e) {
      if (live()) this.end(job, e instanceof Failure ? e : new Failure('disk'));
    }
    this.pump();
  }

  private async moveAll(job: Job, parts: Part[], atOnce: number): Promise<void> {
    let next = 0;
    let failed: unknown = null;
    const work = async () => {
      while (next < parts.length && failed === null && job.transfer.state === 'active') {
        try {
          await this.move(job, parts[next++]!);
        } catch (e) {
          failed ??= e;
          for (const wire of job.wires) this.abort(wire, 'cancelled');
        }
      }
    };
    // Only when all have ended may the job start again.
    await Promise.all(Array.from({ length: atOnce }, work));
    if (failed !== null) throw failed;
  }

  private async move(job: Job, part: Part): Promise<void> {
    if (part.done) return;
    const live = () => job.transfer.state === 'active';
    try {
      const through = await (part.dir ? this.makeFolder(job, part) : job.sink ? this.fetchPart(job, part) : this.sendPart(job, part));
      if (through === false) return;
    } catch (e) {
      if (!live()) return;
      if (!job.transfer.folder || !(e instanceof Failure) || !ONE_FILE.has(e.code) || !this.permitted) throw e;
      job.missed++;
      job.transfer.folder.skipped++;
    }
    if (!live()) return;
    part.done = true;
    if (job.transfer.folder && !part.dir) job.transfer.folder.done++;
    this.advance(job, part, part.size);
  }

  /** So much of this part is through. */
  private advance(job: Job, part: Part, got: number): void {
    job.got += got - (part.got ?? 0);
    part.got = got;
    this.progress(job, job.got);
  }

  /** One after the other; what fails does not stop the next. */
  private write<T>(job: Job, fn: () => Promise<T>): Promise<T> {
    const done = job.writing.then(fn);
    job.writing = done.catch(() => {});
    return done;
  }

  /** The folder on the screen has new files, once the last one for it has arrived. */
  private showUploaded({ upload }: Job): void {
    const { listing, loading } = this.state;
    if (!upload?.dir || upload.dir !== listing?.path || loading) return;
    if (![...this.jobs.values()].some((j) => j.upload?.dir === upload.dir && j.transfer.state === 'queued')) this.list(upload.dir);
  }

  private end(job: Job, { code }: Failure): void {
    if (code === 'disconnected' && (this.features.resume || !job.sink && job.transfer.kind === 'download')) {
      this.update(job, { state: 'waiting' });
      // The next connection may have come while the last bytes were being written.
      if (this.ready) this.resume(this.features);
      return;
    }
    // Whoever waits for a clipboard or a print job has lost interest by the time it could be tried again.
    const retry = job.transfer.from === 'files' && code !== 'cancelled' && code !== 'memory';
    this.update(job, { state: 'failed', error: code, ...(retry ? { retry } : {}) });
    if (!retry) this.forget(job);
    this.pump();
  }

  private forget(job: Job): void {
    this.jobs.delete(job.transfer.id);
    void this.write(job, async () => job.sink?.discard()).catch(() => {});
    job.settle(null);
  }

  private async readTree(job: Job): Promise<Part[]> {
    const entries: TreeEntry[] = [];
    let skipped = 0;
    await this.request((req) => ({ t: 'tree', req, path: job.tree! }), (msg) => {
      if (msg.t !== 'tree') return false;
      entries.push(...msg.entries);
      skipped = msg.skipped;
      if (entries.length > MAX_TREE_ENTRIES) throw new Failure('too-large');
      return msg.last;
    });
    const size = entries.reduce((n, e) => n + e.size, 0);
    this.update(job, { size, folder: { done: 0, total: entries.filter((e) => !e.dir).length, skipped } });
    return entries;
  }

  private async makeFolder(job: Job, part: Part): Promise<void> {
    if (job.sink) return this.write(job, () => job.sink!.mkdir(part.rel));
    const { dir, batch, clip } = job.upload!;
    await this.request((req) => ({ t: 'mkdir', req, rel: part.rel, batch: batch!, ...(dir ? { dir } : {}), ...(clip ? { clip } : {}) }), (msg) => msg.t === 'made');
  }

  /** False when it has grown so much that it must wait for its turn among the large ones. */
  private async fetchPart(job: Job, part: Part): Promise<boolean> {
    const sink = job.sink!;
    // A small file is written once all of it is here, because the sink holds one at a time.
    const whole = small(job, part);
    const have = this.features.resume ? await sink.part(part.rel) : null;
    if (job.transfer.state !== 'active') return false;
    let size = part.size;
    let got = 0;
    let started = false;
    let opened = false;
    let stored = false;
    let grown = false;
    let queue = Promise.resolve();
    const held: (() => Promise<void>)[] = [];
    try {
      await this.exchange(job, (id) => ({
        t: 'download', id, path: part.path ?? '', ...(part.offer ? { offer: part.offer } : {}),
        ...(have?.stamp ? { offset: have.offset, stamp: have.stamp } : {}),
      }), (wire, resolve) => {
        const step = (fn: () => Promise<void>) => {
          if (whole) return void held.push(fn);
          queue = queue.then(async () => {
            if (!wire.over) await fn().catch(() => this.abort(wire, 'disk'));
          });
        };
        wire.on = (msg) => {
          if (msg.t === 'file-start' && !started) {
            started = true;
            const offset = have?.stamp ? (msg.offset ?? 0) : 0;
            if (offset !== 0 && offset !== have!.offset) return this.abort(wire, 'io');
            // The size in the listing may be out of date.
            size = msg.size;
            got = offset;
            if (size !== part.size) this.update(job, { size: job.transfer.size + size - part.size });
            part.size = size;
            if (tooLarge(job)) return this.abort(wire, 'too-large');
            if (sink instanceof BlobSink && job.transfer.size > MAX_MEMORY_BYTES) return this.abort(wire, 'memory');
            if (whole && !small(job, part)) {
              grown = true;
              return this.abort(wire, 'cancelled');
            }
            step(() => {
              opened = true;
              return sink.open(part.rel, { size, offset, stamp: msg.stamp ?? '' });
            });
            this.advance(job, part, got);
          } else if (msg.t === 'file-end') {
            if (!started || got !== size) return this.abort(wire, 'size-mismatch');
            step(async () => {
              await sink.close();
              stored = true;
            });
            if (!whole) return step(async () => resolve());
            queue = this.write(job, async () => {
              if (job.transfer.state !== 'active') return;
              for (const fn of held) await fn();
            }).then(resolve, () => this.abort(wire, 'disk'));
          }
        };
        wire.chunk = (data) => {
          got += data.byteLength;
          if (!started || got > size) return this.abort(wire, 'size-mismatch');
          step(() => sink.write(data));
          this.advance(job, part, got);
        };
      });
      return true;
    } catch (e) {
      if (grown) return false;
      // What has arrived is worth keeping, so a lost link does not cut the queue short.
      await queue;
      if (stored) return true;
      if (opened && e instanceof Failure && ONE_FILE.has(e.code)) await this.write(job, () => sink.discard());
      throw e;
    }
  }

  private async sendPart(job: Job, part: Part): Promise<void> {
    const { size, source } = part;
    const { dir, batch, clip } = job.upload!;
    let ready!: (offset: number) => void;
    const begin = new Promise<number>((resolve) => (ready = resolve));
    await this.exchange(job, (id) => ({
      t: 'upload', id, name: part.rel.split('/').at(-1)!, size, ...(dir ? { dir } : {}), ...(batch ? { rel: part.rel, batch } : {}),
      ...(this.features.resume ? { key: part.key! } : {}), ...(clip ? { clip } : {}),
    }), (wire, resolve) => {
      wire.on = (msg) => {
        if (msg.t === 'upload-ready') ready(this.features.resume && msg.offset !== undefined && msg.offset <= size ? msg.offset : 0);
        else if (msg.t === 'upload-done') resolve();
      };
      void begin.then((offset) => this.sendData(job, part, wire, source!, offset));
    });
  }

  private async sendData(job: Job, file: Part, wire: Wire, source: Source, start: number): Promise<void> {
    for (let offset = start; offset < source.size && !wire.over; offset += READ_BYTES) {
      let block: Uint8Array;
      const length = Math.min(READ_BYTES, source.size - offset);
      try {
        block = await source.read(offset, length);
        if (block.byteLength !== length) throw new Error('short read');
      } catch {
        return this.abort(wire, 'unreadable');
      }
      for (let i = 0; i < block.byteLength; i += FILE_CHUNK_BYTES) {
        const part = block.subarray(i, i + FILE_CHUNK_BYTES);
        await this.drain(wire, part.byteLength);
        const ch = this.channel;
        if (wire.over || ch?.readyState !== 'open') return;
        ch.send(encodeChunk(wire.id, part));
        this.advance(job, file, Math.max(file.got ?? 0, offset + i + part.byteLength - ch.bufferedAmount));
      }
    }
    if (!wire.over) this.send({ t: 'upload-end', id: wire.id });
  }

  private async drain(wire: Wire, bytes: number): Promise<void> {
    // Browsers give a page that nobody sees one timer a second, which is no pace.
    for (let ms; !wire.over && !globalThis.document?.hidden && (ms = this.pace.take(bytes)) > 0; ) await new Promise((r) => setTimeout(r, ms));
    while (!wire.over && this.channel && this.channel.bufferedAmount > FILE_BUFFER_HIGH) {
      const ch = this.channel;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          ch.removeEventListener('bufferedamountlow', done);
          resolve();
        };
        // The timer covers a cancel or a channel that closes without draining.
        const timer = setTimeout(done, 500);
        ch.addEventListener('bufferedamountlow', done);
      });
    }
  }

  // ---------------------------------------------------------------- messages

  /** One file on the wire, from its first message to its last. */
  private async exchange(job: Job, first: (id: number) => FileFromClient, setup: (wire: Wire, resolve: () => void) => void): Promise<void> {
    const id = this.newId();
    const wire: Wire = { id, over: false, on: () => {}, fail: () => {} };
    try {
      await new Promise<void>((resolve, reject) => {
        wire.fail = (e) => {
          wire.over = true;
          reject(e);
        };
        setup(wire, () => {
          wire.over = true;
          resolve();
        });
        job.wires.add(wire);
        this.wires.set(id, wire);
        if (!this.send(first(id))) wire.fail(new Failure('disconnected'));
      });
    } finally {
      this.wires.delete(id);
      job.wires.delete(wire);
    }
  }

  /** A question with one answer, or one in pages. `on` returns true at its end. */
  private request(first: (req: number) => FileFromClient, on: (msg: FileFromHost) => boolean): Promise<void> {
    const req = this.newId();
    return new Promise<void>((resolve, reject) => {
      this.requests.set(req, {
        fail: reject,
        on: (msg) => {
          try {
            if (msg.t === 'list-error') throw new Failure(msg.code);
            if (on(msg)) resolve();
          } catch (e) {
            reject(e);
          }
        },
      });
      if (!this.send(first(req))) reject(new Failure('disconnected'));
    }).finally(() => this.requests.delete(req));
  }

  private onMessage(data: string): void {
    const msg = parseFileFromHost(data);
    if (!msg) return;
    if ('req' in msg) {
      if (msg.req !== this.listReq) this.requests.get(msg.req)?.on(msg);
      else if (msg.t === 'listing') this.patch({ loading: false, listError: null, listing: { path: msg.path, parent: msg.parent, entries: msg.entries, truncated: msg.truncated } });
      else if (msg.t === 'list-error') this.patch({ loading: false, listError: msg.code });
      return;
    }
    const wire = this.wires.get(msg.id);
    if (!wire || wire.over) return;
    if (msg.t === 'file-error') wire.fail(new Failure(msg.code));
    else if (msg.t === 'file-cancel') wire.fail(new Failure('cancelled'));
    else wire.on(msg);
  }

  private onChunk(buf: ArrayBuffer): void {
    const chunk = decodeChunk(buf);
    const wire = chunk && this.wires.get(chunk.id);
    if (chunk && wire && !wire.over) wire.chunk?.(chunk.data);
  }

  private abort(wire: Wire, error: TransferError): void {
    if (wire.over) return;
    this.send({ t: 'file-cancel', id: wire.id });
    wire.fail(new Failure(error));
  }

  private newId(): number {
    return (this.nextId = (this.nextId + 1) >>> 0);
  }

  private update(job: Job, patch: Partial<Transfer>): void {
    job.transfer = { ...job.transfer, ...patch };
    this.patch({ transfers: this.state.transfers.map((t) => (t.id === job.transfer.id ? job.transfer : t)) });
  }

  /** Progress comes with every 32 KiB; the screen needs it a few times a second. */
  private progress(job: Job, done: number): void {
    job.transfer.done = done;
    this.notifyTimer ??= setTimeout(() => {
      this.notifyTimer = undefined;
      this.patch({ transfers: this.state.transfers.map((t) => ({ ...(this.jobs.get(t.id)?.transfer ?? t) })) });
    }, 150);
  }

  private send(msg: FileFromClient): boolean {
    if (this.channel?.readyState !== 'open') return false;
    this.channel.send(JSON.stringify(msg));
    return true;
  }

  private patch(p: Partial<FilesState>): void {
    this.state = { ...this.state, ...p };
    this.onChange();
  }
}

/** Files chosen as folders: one item for each top folder, with every folder before its files. */
export function groupFolders(files: Iterable<File>): { name: string; sources: Source[] }[] {
  const out = new Map<string, Map<string, Source>>();
  for (const file of files) {
    const rel = file.webkitRelativePath;
    if (!isRelativePath(rel)) continue;
    const parts = rel.split('/');
    let sources = out.get(parts[0]!);
    if (!sources) out.set(parts[0]!, (sources = new Map()));
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (!sources.has(dir)) sources.set(dir, folderSource(dir));
    }
    sources.set(rel, fileSource(file, rel));
  }
  return [...out].map(([name, sources]) => ({ name, sources: [...sources.values()] }));
}
export const folderSource = (rel: string): Source => ({ rel, size: 0, dir: true, read: async () => new Uint8Array() });

/** Everything below a folder that was dropped on the page. */
export async function readDropped(dir: FileSystemDirectoryEntry): Promise<Source[]> {
  const out: Source[] = [];
  const walk = async (entry: FileSystemEntry, rel: string): Promise<void> => {
    if (out.length >= MAX_TREE_ENTRIES) throw new Failure('too-large');
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      out.push(fileSource(file, rel));
      return;
    }
    out.push(folderSource(rel));
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // Comes in portions; an empty one is the end.
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!some.length) return;
      for (const e of some) await walk(e, `${rel}/${e.name}`);
    }
  };
  await walk(dir, dir.name);
  return out;
}
