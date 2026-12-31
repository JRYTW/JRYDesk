import {
  FILE_CHUNK_BYTES, decodeChunk, encodeChunk, parseFileFromClient,
  type FileEntry, type FileErrorCode, type FileFromClient, type FileFromHost, type Offer,
} from '@jrydesk/protocol';

interface Wire {
  readyState: string;
  bufferedAmount: number;
  send(data: string | Uint8Array<ArrayBuffer>): void;
}
type Upload = Extract<FileFromClient, { t: 'upload' }>;

/** The disk and the file service of a pretend PC, for tests and the demo page. Paths use '\', folders have no content. */
export class FakeFiles {
  /** Content by path; null is a folder. A number is a file of that many bytes, made up when it is read. */
  readonly disk = new Map<string, Uint8Array | number | null>();
  /** Bumped when a file changes. */
  readonly stamps = new Map<string, string>();
  readonly failing = new Map<string, FileErrorCode>();
  /** Files that came with `clip`, by its id. */
  readonly clips = new Map<string, Map<string, Uint8Array | null>>();
  offers = new Map<string, { offer: Offer; data: Uint8Array[] }>();
  /** Chunks to send before the link is cut; for tests. */
  onChunk: (() => void) | null = null;
  /** Without it this is a PC of 2.0. */
  resume = true;
  readonly requests: FileFromClient[] = [];
  private readonly parts = new Map<string, Uint8Array[]>();
  private readonly batches = new Map<string, string>();
  private wire: Wire | null = null;
  private uploads = new Map<number, { msg: Upload; data: Uint8Array[]; got: number }>();
  private stopped = new Set<number>();
  /** Where uploads go that name no folder. */
  readonly inbox: string;

  constructor(inbox = 'C:\\下載\\JRYDesk') {
    this.inbox = inbox;
  }

  attach(wire: Wire): void {
    for (const u of this.uploads.values()) if (u.msg.key) this.parts.set(u.msg.key, u.data);
    this.uploads.clear();
    this.wire = wire;
  }

  private say(m: FileFromHost): void {
    if (this.wire?.readyState === 'open') this.wire.send(JSON.stringify(m));
  }

  onMessage(data: unknown): void {
    if (typeof data !== 'string') {
      const c = decodeChunk(data as ArrayBuffer)!;
      const u = this.uploads.get(c.id);
      if (!u) return;
      u.data.push(c.data.slice());
      u.got += c.data.length;
      return;
    }
    const m = parseFileFromClient(data);
    if (!m) throw new Error(`invalid file message: ${data}`);
    this.requests.push(m);
    switch (m.t) {
      case 'list':
        return this.list(m.req, m.path);
      case 'tree':
        return this.tree(m.req, m.path);
      case 'mkdir':
        this.put(m, null);
        return this.say({ t: 'made', req: m.req });
      case 'download':
        return void this.download(m);
      case 'upload': {
        const data = (this.resume && m.key && this.parts.get(m.key)) || [];
        const got = data.reduce((n, d) => n + d.length, 0);
        this.uploads.set(m.id, { msg: m, data, got });
        return this.say({ t: 'upload-ready', id: m.id, ...(got ? { offset: got } : {}) });
      }
      case 'upload-end': {
        const u = this.uploads.get(m.id);
        if (!u) return;
        this.uploads.delete(m.id);
        if (u.got !== u.msg.size) return this.say({ t: 'file-error', id: m.id, code: 'io' });
        return this.say({ t: 'upload-done', id: m.id, path: this.put(u.msg, join(u.data)) });
      }
      case 'file-cancel':
        this.uploads.delete(m.id);
        this.stopped.add(m.id);
    }
  }

  private put(m: { name?: string; rel?: string; dir?: string; batch?: string; clip?: string }, data: Uint8Array | null): string {
    const rel = m.rel ?? m.name!;
    if (m.clip) {
      const clip = this.clips.get(m.clip) ?? new Map<string, Uint8Array | null>();
      this.clips.set(m.clip, clip.set(rel, data));
      return rel;
    }
    const dir = m.dir ?? this.inbox;
    const [top, ...rest] = rel.split('/');
    let name = m.batch && this.batches.get(m.batch);
    for (let n = 1; !name; n++) if (!this.disk.has(`${dir}\\${free(top!, n)}`)) name = free(top!, n);
    if (m.batch) this.batches.set(m.batch, name);
    const path = [dir, name, ...rest].join('\\');
    this.disk.set(path, data);
    return path;
  }

  private list(req: number, path: string): void {
    const up = path.lastIndexOf('\\');
    const entries = [...this.disk].flatMap(([p, data]): FileEntry[] => {
      const at = p.lastIndexOf('\\');
      if ((at < 0 ? '' : p.slice(0, at)) !== path) return [];
      return [{ name: p.slice(at + 1), path: p, kind: data !== null ? 'file' : at < 0 && p.endsWith(':') ? 'drive' : 'dir', size: length(data), modified: 1_760_000_000_000 }];
    });
    this.say({ t: 'listing', req, path, parent: !path ? null : up < 0 ? '' : path.slice(0, up), entries, truncated: false });
  }

  private tree(req: number, path: string): void {
    if (this.disk.get(path) !== null) return this.say({ t: 'list-error', req, code: 'not-found' });
    const entries = [...this.disk].flatMap(([p, data]) =>
      p.startsWith(`${path}\\`) ? [{ rel: p.slice(path.length + 1).replaceAll('\\', '/'), path: p, size: length(data), dir: data === null }] : []);
    // In pages, as with a large folder.
    for (let i = 0; i === 0 || i < entries.length; i += 3) this.say({ t: 'tree', req, entries: entries.slice(i, i + 3), last: i + 3 >= entries.length, skipped: 0 });
  }

  private async download(m: Extract<FileFromClient, { t: 'download' }>): Promise<void> {
    const from = m.offer ? this.offers.get(m.offer.id)?.data[m.offer.index] : this.disk.get(m.path);
    const error = this.failing.get(m.path);
    if (error || from === undefined || from === null) return this.say({ t: 'file-error', id: m.id, code: error ?? 'not-found' });
    const size = length(from);
    const stamp = this.stamps.get(m.path) ?? 'stamp-1';
    const start = this.resume && m.stamp === stamp && m.offset !== undefined && m.offset <= size ? m.offset : 0;
    this.say({ t: 'file-start', id: m.id, name: m.path.split('\\').at(-1)! || 'offer', size, ...(this.resume ? { offset: start, stamp } : {}) });
    const { wire } = this;
    for (let i = start; i < size; i += FILE_CHUNK_BYTES) {
      while (wire?.readyState === 'open' && wire.bufferedAmount > 500_000) await new Promise((r) => setTimeout(r, 5));
      if (wire !== this.wire || wire?.readyState !== 'open' || this.stopped.has(m.id)) return;
      const end = Math.min(size, i + FILE_CHUNK_BYTES);
      wire.send(encodeChunk(m.id, typeof from === 'number' ? new Uint8Array(end - i).fill(65) : from.subarray(i, end)));
      this.onChunk?.();
    }
    if (!this.stopped.has(m.id)) this.say({ t: 'file-end', id: m.id });
  }
}

const free = (name: string, n: number): string => {
  const dot = name.lastIndexOf('.');
  return n === 1 ? name : dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
};
const length = (data: Uint8Array | number | null): number => (typeof data === 'number' ? data : (data?.length ?? 0));
function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
