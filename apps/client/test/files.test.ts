import {
  FILE_BUFFER_HIGH, FILE_CHUNK_BYTES, decodeChunk, encodeChunk, parseFileFromClient, type FileEntry, type FileFromClient, type FileFromHost, type Offer,
} from '@jrydesk/protocol';
import { describe, expect, it, vi } from 'vitest';
import { FakeFiles } from '../demo/fake-files.ts';
import type { DeskDisk } from '../src/desktop/bridge.ts';
import { FileManager, fileSource, folderSource, groupFolders } from '../src/session/files.ts';
import { BlobSink, ChunkAssembler, DiskSink, MAX_MEMORY_BYTES, safeMime } from '../src/session/sinks.ts';

class Channel extends EventTarget {
  readyState = 'open';
  binaryType = '';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  peak = 0;
  hold = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Record<string, unknown>[] = [];
  bytes: number[] = [];
  asked: ((m: FileFromClient) => void) | null = null;
  /** The PC behind it, when there is one. */
  far: FakeFiles | null = null;
  send(d: string | Uint8Array<ArrayBuffer>) {
    if (this.far) {
      const copy = typeof d === 'string' ? d : d.slice().buffer;
      if (typeof d === 'string') this.asked?.(JSON.parse(d));
      setTimeout(() => this.readyState === 'open' && this.far!.onMessage(copy));
      if (typeof d === 'string') this.sent.push(JSON.parse(d));
      return;
    }
    if (typeof d === 'string') {
      const m = JSON.parse(d);
      expect(parseFileFromClient(m)).toEqual(m);
      this.sent.push(m);
      return;
    }
    const c = decodeChunk(d)!;
    expect(c.data.byteLength).toBeLessThanOrEqual(FILE_CHUNK_BYTES);
    for (const b of c.data) this.bytes.push(b);
    this.bufferedAmount += d.byteLength;
    this.peak = Math.max(this.peak, this.bufferedAmount);
    if (this.bufferedAmount > FILE_BUFFER_HIGH && !this.hold) {
      setTimeout(() => {
        this.bufferedAmount = 0;
        this.dispatchEvent(new Event('bufferedamountlow'));
      });
    }
  }
  deliver(m: object | Uint8Array) {
    this.onmessage?.({ data: m instanceof Uint8Array ? m.slice().buffer : JSON.stringify(m) });
  }
  cut() {
    this.readyState = 'closed';
    this.onclose?.();
  }
}

const rig = (resume = true) => {
  const f = new FileManager(() => {});
  const attach = () => {
    const ch = new Channel();
    f.attach(ch as unknown as RTCDataChannel);
    f.resume({ resume });
    return ch;
  };
  const ch = attach();
  const last = () => ch.sent.at(-1)!;
  /** The next message of this kind, for it may take a few turns to come. */
  const next = async (t: FileFromClient['t'], n = 1) => {
    await vi.waitFor(() => expect(ch.sent.filter((m) => m.t === t).length).toBeGreaterThanOrEqual(n), { interval: 2 });
    return ch.sent.filter((m) => m.t === t)[n - 1]!;
  };
  return { ch, f, first: () => f.state.transfers[0]!, last, next, attach };
};
const cutAfter = (pc: FakeFiles, ch: Channel, n: number) => {
  pc.onChunk = () => {
    if (--n === 0) setTimeout(() => ch.cut());
  };
};
/** Two ends that talk to each other. `watch` sees what each of them gets. */
const pair = (resume = true) => {
  const f = new FileManager(() => {});
  const pc = new FakeFiles();
  pc.resume = resume;
  const seen = { watch: null as ((m: FileFromClient | FileFromHost) => void) | null };
  const link = () => {
    const ch = new Channel();
    ch.far = pc;
    ch.asked = (m) => seen.watch?.(m);
    pc.attach({ get readyState() { return ch.readyState; }, bufferedAmount: 0, send: (d) => { const c = typeof d === 'string' ? d : d.slice().buffer; setTimeout(() => { if (ch.readyState !== 'open') return; if (typeof c === 'string') seen.watch?.(JSON.parse(c)); ch.onmessage?.({ data: c }); }); } });
    f.attach(ch as unknown as RTCDataChannel);
    f.resume({ resume });
    return ch;
  };
  const state = (s: string, i = 0) => vi.waitFor(() => expect(f.state.transfers[i]!.state).toBe(s), { timeout: 5000, interval: 2 });
  return { f, pc, link, seen, state, first: () => f.state.transfers[0]! };
};
const entry = (name: string, size: number, kind: FileEntry['kind'] = 'file'): FileEntry => ({ name, path: `C:\\${name}`, kind, size, modified: 0 });
const bytes = (n: number, k = 7) => Uint8Array.from({ length: n }, (_, i) => (i * k + (i >> 8)) & 255);
const content = async (b: Blob) => Buffer.from(await b.arrayBuffer());
const settle = () => new Promise((r) => setTimeout(r, 15));

/** The main process of JRYDesk for Windows, in memory. */
function fakeDisk() {
  const jobs = new Map<number, { key: string; name: string; files: Map<string, number[]>; parts: Map<string, { stamp: string; data: number[] }>; at: string }>();
  let id = 0;
  const calls: string[] = [];
  const disk: DeskDisk = {
    begin: async (o) => {
      calls.push(`begin ${o.into} ${o.folder}`);
      const old = [...jobs].find(([, j]) => j.key === o.key);
      if (old) return old[0];
      jobs.set(++id, { key: o.key, name: o.name, files: new Map(), parts: new Map(), at: '' });
      return id;
    },
    part: async (j, rel) => {
      const p = jobs.get(j)!.parts.get(rel);
      return p ? { offset: p.data.length, stamp: p.stamp } : null;
    },
    open: async (j, rel, o) => {
      const job = jobs.get(j)!;
      job.at = rel;
      job.parts.set(rel, { stamp: o.stamp, data: (job.parts.get(rel)?.data ?? []).slice(0, o.offset) });
      calls.push(`open ${rel} ${o.offset}`);
    },
    write: async (j, data) => {
      const job = jobs.get(j)!;
      await new Promise((r) => setTimeout(r));
      for (const b of data) job.parts.get(job.at)!.data.push(b);
    },
    close: async (j) => {
      const job = jobs.get(j)!;
      job.files.set(job.at, job.parts.get(job.at)!.data);
      job.parts.delete(job.at);
    },
    mkdir: async (_j, rel) => void calls.push(`mkdir ${rel}`),
    finish: async (j) => jobs.get(j)!.name,
    discard: async (j) => {
      const job = jobs.get(j)!;
      job.parts.delete(job.at);
      calls.push('discard');
    },
  };
  return { disk, jobs, calls };
}

describe('download', () => {
  it('assembles interleaved chunks by id', async () => {
    const { ch, f, first, next } = rig();
    f.download(entry('a.bin', 1));
    const id = (await next('download')).id as number;
    const data = bytes(FILE_CHUNK_BYTES + 100);
    ch.deliver({ t: 'file-start', id, name: 'a.bin', size: data.length });
    ch.deliver(encodeChunk(id, data.subarray(0, FILE_CHUNK_BYTES)));
    ch.deliver(encodeChunk(id ^ 1, bytes(50, 3)));
    ch.deliver(encodeChunk(id, data.subarray(FILE_CHUNK_BYTES)));
    ch.deliver({ t: 'file-end', id });
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'finished', done: data.length }));
    expect(new Uint8Array(await first().blob!.arrayBuffer())).toEqual(data);
  });
  it('keeps order across consolidation', async () => {
    const a = new ChunkAssembler(9 * 1024 * 1024);
    const data = bytes(a.size, 13);
    for (let i = 0; i < data.length; i += FILE_CHUNK_BYTES) expect(a.push(data.subarray(i, i + FILE_CHUNK_BYTES))).toBe(true);
    expect(Buffer.compare(await content(a.finish('')!), Buffer.from(data))).toBe(0);
  });
  it('accepts an empty file', async () => {
    const { ch, f, first, next } = rig();
    f.download(entry('a.txt', 0));
    const { id } = await next('download');
    ch.deliver({ t: 'file-start', id, name: 'a.txt', size: 0 });
    ch.deliver({ t: 'file-end', id });
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'finished' }));
  });
  it.each([
    ['too few', 5],
    ['too many', 15],
  ])('rejects %s bytes', async (_n, sent) => {
    const { ch, f, first, next } = rig();
    f.download(entry('a', 10));
    const { id } = await next('download');
    ch.deliver({ t: 'file-start', id, name: 'a', size: 10 });
    ch.deliver(encodeChunk(id as number, bytes(sent)));
    ch.deliver({ t: 'file-end', id });
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'failed', error: 'size-mismatch' }));
    expect(first().blob).toBeUndefined();
  });
  it('rejects data before the start, and an offset that was never asked for', async () => {
    const { ch, f, first, next } = rig();
    f.download(entry('a', 10));
    const one = await next('download');
    ch.deliver(encodeChunk(one.id as number, bytes(5)));
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'failed', error: 'size-mismatch' }));
    f.download(entry('b', 10));
    const two = await next('download', 2);
    ch.deliver({ t: 'file-start', id: two.id, name: 'b', size: 10, offset: 5, stamp: 'x' });
    ch.deliver(encodeChunk(two.id as number, bytes(5)));
    ch.deliver({ t: 'file-end', id: two.id });
    await vi.waitFor(() => expect(first()).toMatchObject({ name: 'b', state: 'failed' }));
  });
  it('refuses what does not fit into memory, announced early or late', async () => {
    const { ch, f, first, next, last } = rig();
    f.download(entry('big', MAX_MEMORY_BYTES + 1));
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'failed', error: 'memory' }));
    expect(first().retry).toBeUndefined();
    expect(ch.sent).toEqual([]);
    f.download(entry('grew', 5));
    const { id } = await next('download');
    ch.deliver({ t: 'file-start', id, name: 'grew', size: MAX_MEMORY_BYTES + 1 });
    await vi.waitFor(() => expect(first().error).toBe('memory'));
    expect(last()).toEqual({ t: 'file-cancel', id });
  });
  it('runs one at a time, and cancelling starts the next', async () => {
    const { ch, f, next } = rig();
    const a = f.download(entry('a', 10));
    f.download(entry('b', 10));
    await next('download');
    await settle();
    expect(ch.sent).toHaveLength(1);
    f.cancel(a.id);
    await next('download', 2);
    expect(ch.sent.map((m) => m.t)).toEqual(['download', 'file-cancel', 'download']);
    expect(await a.done).toBeNull();
  });
  it('does not label active content with a type the browser would run', () => {
    expect(safeMime('x.HTML')).toBe('application/octet-stream');
    expect(safeMime('x.svg')).toBe('application/octet-stream');
    expect(safeMime('x.JPG')).toBe('image/jpeg');
  });
});

describe('upload', () => {
  it('looks again at the folder on the screen once all of them are there', async () => {
    const { ch, f, next } = rig();
    f.list('C:\\x');
    const { req } = await next('list');
    ch.deliver({ t: 'listing', req, path: 'C:\\x', parent: 'C:\\', entries: [], truncated: false });
    f.upload([new File([bytes(1)], 'a'), new File([bytes(1)], 'b')], 'C:\\x');
    f.upload([new File([bytes(1)], 'c')], 'C:\\y');
    for (const [i, lists] of [1, 2, 2].entries()) {
      const { id } = await next('upload', i + 1);
      ch.deliver({ t: 'upload-ready', id });
      ch.deliver({ t: 'upload-done', id, path: 'x' });
      await vi.waitFor(() => expect(f.state.transfers.filter((t) => t.state === 'finished')).toHaveLength(i + 1));
      expect(ch.sent.filter((m) => m.t === 'list')).toHaveLength(lists);
    }
  });
  it('waits for ready, respects the high-water mark, and finishes', async () => {
    const { ch, f, first, last, next } = rig(false);
    const data = bytes(3 * 1024 * 1024 + 5);
    f.upload([new File([data], '照片.jpg')], 'C:\\x');
    const { id, ...sent } = await next('upload');
    // Nothing that a PC of 2.0 does not know.
    expect(sent).toEqual({ t: 'upload', name: '照片.jpg', size: data.length, dir: 'C:\\x' });
    await settle();
    expect(ch.bytes).toHaveLength(0);
    ch.deliver({ t: 'upload-ready', id });
    await vi.waitFor(() => expect(last().t).toBe('upload-end'), { timeout: 5000 });
    expect(ch.peak).toBeLessThanOrEqual(FILE_BUFFER_HIGH + FILE_CHUNK_BYTES + 4);
    expect(Buffer.compare(Buffer.from(ch.bytes), Buffer.from(data))).toBe(0);
    ch.deliver({ t: 'upload-done', id, path: 'C:\\x\\照片.jpg' });
    await vi.waitFor(() => expect(first().state).toBe('finished'));
  });
  it('stops when cancelled', async () => {
    const { ch, f, first, last, next } = rig();
    ch.hold = true;
    f.upload([new File([bytes(3 * 1024 * 1024)], 'a')], '');
    const { id, ...msg } = await next('upload');
    expect(msg).not.toHaveProperty('dir');
    ch.deliver({ t: 'upload-ready', id });
    await vi.waitFor(() => expect(ch.bufferedAmount).toBeGreaterThan(FILE_BUFFER_HIGH));
    f.cancel(first().id);
    const n = ch.bytes.length;
    await new Promise((r) => setTimeout(r, 600));
    expect(ch.bytes).toHaveLength(n);
    expect(last()).toEqual({ t: 'file-cancel', id });
    expect(first().error).toBe('cancelled');
  });
  it('fails when the channel closes and the PC cannot resume, and can be tried again', async () => {
    const { ch, f, first, next, attach } = rig(false);
    f.upload([new File([bytes(10)], 'a')], '');
    await next('upload');
    ch.cut();
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'failed', error: 'disconnected', retry: true }));
    const again = attach();
    f.retry(first().id);
    await vi.waitFor(() => expect(again.sent[0]).toMatchObject({ t: 'upload', name: 'a' }));
  });
});

describe('resuming', () => {
  const data = bytes(FILE_CHUNK_BYTES * 6 + 11);
  /** Cuts the link after some chunks. */
  it('goes on with a download where the link was lost', async () => {
    const { f, pc, link, state, first } = pair();
    pc.disk.set('C:\\a.bin', data);
    cutAfter(pc, link(), 3);
    f.download(entry('a.bin', data.length));
    await state('waiting');
    expect(first().done).toBeGreaterThan(0);
    pc.onChunk = null;
    link();
    await state('finished');
    expect(pc.requests.at(-1)).toMatchObject({ t: 'download', stamp: 'stamp-1' });
    expect((pc.requests.at(-1) as { offset: number }).offset).toBeGreaterThan(0);
    expect(Buffer.compare(await content(first().blob!), Buffer.from(data))).toBe(0);
  });
  it('starts over when the file has changed meanwhile', async () => {
    const { f, pc, link, state, first } = pair();
    pc.disk.set('C:\\a.bin', data);
    cutAfter(pc, link(), 3);
    f.download(entry('a.bin', data.length));
    await state('waiting');
    pc.onChunk = null;
    const other = bytes(FILE_CHUNK_BYTES * 2, 3);
    pc.disk.set('C:\\a.bin', other);
    pc.stamps.set('C:\\a.bin', 'stamp-2');
    link();
    await state('finished');
    expect(first().size).toBe(other.length);
    expect(Buffer.compare(await content(first().blob!), Buffer.from(other))).toBe(0);
  });
  it('sends only the rest of an upload', async () => {
    const { f, pc, link, state } = pair();
    const ch = link();
    const big = bytes(FILE_CHUNK_BYTES * 40);
    let read = 0;
    const src = fileSource(new File([big], 'v.mp4'));
    f.uploadFolder('v', [folderSource('v'), { ...src, rel: 'v/v.mp4', read: async (o, n) => {
      read += n;
      if (o >= FILE_CHUNK_BYTES * 16 && ch.readyState === 'open') await settle().then(() => ch.cut());
      return src.read(o, n);
    } }], '');
    await state('waiting');
    const before = read;
    link();
    await state('finished');
    expect(read - before).toBeLessThan(big.length - FILE_CHUNK_BYTES * 8);
    const saved = pc.disk.get('C:\\下載\\JRYDesk\\v\\v.mp4') as Uint8Array;
    expect(Buffer.compare(Buffer.from(saved), Buffer.from(big))).toBe(0);
  });
  it('keeps the partial file with the main process on Windows', async () => {
    const { f, pc, link, state, first } = pair();
    const { disk, jobs, calls } = fakeDisk();
    f.openSink = async (o) => new DiskSink(disk, await disk.begin(o));
    pc.disk.set('C:\\a.bin', data);
    cutAfter(pc, link(), 4);
    f.download(entry('a.bin', data.length));
    await state('waiting');
    pc.onChunk = null;
    link();
    await state('finished');
    expect(first()).toMatchObject({ saved: 'a.bin' });
    expect(calls.filter((c) => c.startsWith('begin'))).toEqual(['begin downloads false']);
    expect(calls.filter((c) => c.startsWith('open'))[1]).not.toBe('open a.bin 0');
    expect(Buffer.from(jobs.get(1)!.files.get('a.bin')!).equals(Buffer.from(data))).toBe(true);
  });
  it('forgets everything about another computer', async () => {
    const { f, pc, link, state } = pair();
    pc.disk.set('C:\\a.bin', data);
    cutAfter(pc, link(), 2);
    const { done } = f.download(entry('a.bin', data.length));
    await state('waiting');
    f.reset();
    expect(await done).toBeNull();
    expect(f.state.transfers).toEqual([]);
  });
});

describe('folders', () => {
  const fill = (pc: FakeFiles) => {
    pc.disk.set('C:\\相片', null);
    pc.disk.set('C:\\相片\\空的', null);
    pc.disk.set('C:\\相片\\a.jpg', bytes(1000));
    pc.disk.set('C:\\相片\\2026', null);
    pc.disk.set('C:\\相片\\2026\\b.jpg', bytes(70_000));
    pc.disk.set('C:\\相片\\2026\\c.jpg', bytes(0));
  };
  it('writes a real folder, empty ones included, as one item', async () => {
    const { f, pc, link, state, first } = pair();
    const { disk, jobs, calls } = fakeDisk();
    f.openSink = async (o) => new DiskSink(disk, await disk.begin(o));
    fill(pc);
    link();
    f.download(entry('相片', 0, 'dir'));
    await state('finished');
    expect(f.state.transfers).toHaveLength(1);
    expect(first()).toMatchObject({ size: 71_000, done: 71_000, folder: { done: 3, total: 3, skipped: 0 }, saved: '相片' });
    expect([...jobs.get(1)!.files.keys()].sort()).toEqual(['2026/b.jpg', '2026/c.jpg', 'a.jpg']);
    expect(calls).toContain('mkdir 空的');
  });
  it('makes one zip where the browser cannot write folders', async () => {
    const { f, pc, link, state, first } = pair();
    fill(pc);
    link();
    f.download(entry('相片', 0, 'dir'));
    await state('finished');
    const zip = await content(first().blob!);
    expect(first().blob!.type).toBe('application/zip');
    expect(zip.subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
    for (const name of ['空的/', 'a.jpg', '2026/b.jpg', '2026/c.jpg']) expect(zip.includes(Buffer.from(name))).toBe(true);
  });
  it('leaves out files that cannot be read, but fails when nothing can', async () => {
    const { f, pc, link, state, first } = pair();
    fill(pc);
    pc.failing.set('C:\\相片\\a.jpg', 'denied');
    link();
    f.download(entry('相片', 0, 'dir'));
    await state('finished');
    expect(first().folder).toEqual({ done: 3, total: 3, skipped: 1 });
    expect((await content(first().blob!)).includes(Buffer.from('a.jpg'))).toBe(false);
    for (const p of ['2026\\b.jpg', '2026\\c.jpg']) pc.failing.set(`C:\\相片\\${p}`, 'denied');
    f.download(entry('相片', 0, 'dir'));
    await state('failed');
    expect(first().error).toBe('denied');
  });
  it('ends at the first refusal when the permission has been taken away', async () => {
    const { f, pc, link, state, first } = pair();
    fill(pc);
    pc.failing.set('C:\\相片\\a.jpg', 'denied');
    f.permitted = false;
    link();
    f.download(entry('相片', 0, 'dir'));
    await state('failed');
    expect(first()).toMatchObject({ error: 'denied', folder: { skipped: 0 } });
  });
  it('cancels the whole folder at once and keeps what is complete', async () => {
    const { f, pc, link, first } = pair();
    const { disk, jobs, calls } = fakeDisk();
    f.openSink = async (o) => new DiskSink(disk, await disk.begin(o));
    fill(pc);
    pc.disk.set('C:\\相片\\0.mp4', 1_000_000);
    link();
    const { write } = disk;
    disk.write = async (j, d) => {
      if (jobs.get(j)!.at === '0.mp4') f.cancel(first().id);
      return write(j, d);
    };
    f.download(entry('相片', 0, 'dir'));
    await vi.waitFor(() => expect(first().error).toBe('cancelled'));
    const asked = pc.requests.filter((m) => m.t === 'download').length;
    await settle();
    expect(pc.requests.filter((m) => m.t === 'download')).toHaveLength(asked);
    expect(pc.requests.at(-1)!.t).toBe('file-cancel');
    expect([...jobs.get(1)!.files.keys()].sort()).toEqual(['2026/b.jpg', '2026/c.jpg', 'a.jpg']);
    expect(calls).toContain('discard');
  });

  /** Small files and a large one before them, on a PC that says how many it was asked for at once. */
  const many = ({ pc, seen }: Pick<ReturnType<typeof pair>, 'pc' | 'seen'>, n = 40) => {
    pc.disk.set('C:\\很多', null);
    pc.disk.set('C:\\很多\\0 大.mp4', bytes(900_000));
    for (let i = 0; i < n; i++) pc.disk.set(`C:\\很多\\${i}.txt`, bytes(i * 100, i + 1));
    const load = { now: 0, most: 0 };
    seen.watch = (m) => {
      if (m.t === 'download' || m.t === 'upload') load.most = Math.max(load.most, ++load.now);
      else if (m.t === 'file-end' || m.t === 'upload-done' || m.t === 'file-error') load.now--;
    };
    return load;
  };
  const whole = (pc: FakeFiles, files: Map<string, number[]>) => {
    const there = [...pc.disk].filter(([p, d]) => p.startsWith('C:\\很多\\') && d);
    expect(files.size).toBe(there.length);
    for (const [p, d] of there) expect(Buffer.compare(Buffer.from(files.get(p.slice(6))!), Buffer.from(d as Uint8Array)), p).toBe(0);
  };
  const onDisk = () => {
    const p = pair();
    const d = fakeDisk();
    p.f.openSink = async (o) => new DiskSink(d.disk, await d.disk.begin(o));
    return { ...p, ...d };
  };
  it('fetches eight small files at a time, and the large one when it holds up nothing', async () => {
    const p = onDisk();
    const { f, pc, link, state, first, jobs, calls } = p;
    const load = many(p);
    link();
    f.download(entry('很多', 0, 'dir'));
    await state('finished');
    expect(load.most).toBe(8);
    expect(calls.filter((c) => c.startsWith('open')).at(-1)).toBe('open 0 大.mp4 0');
    expect(first()).toMatchObject({ done: first().size, folder: { done: 41, total: 41, skipped: 0 } });
    whole(pc, jobs.get(1)!.files);
  });
  it('goes on with what is missing when the link was cut among them', async () => {
    const p = onDisk();
    const { f, pc, link, state, first, jobs } = p;
    many(p);
    cutAfter(pc, link(), 20);
    f.download(entry('很多', 0, 'dir'));
    await state('waiting');
    const here = jobs.get(1)!.files.size;
    expect(here).toBeGreaterThan(0);
    pc.onChunk = null;
    const asked = pc.requests.length;
    link();
    await state('finished');
    expect(pc.requests.length - asked).toBe(41 - here);
    expect(first()).toMatchObject({ done: first().size, folder: { done: 41, skipped: 0 } });
    whole(pc, jobs.get(1)!.files);
  });
  it('takes a file that has grown meanwhile as a large one', async () => {
    const p = onDisk();
    const { f, pc, link, state, first, jobs } = p;
    many(p);
    const { watch } = p.seen;
    p.seen.watch = (m) => {
      if (m.t === 'tree' && 'last' in m && m.last) pc.disk.set('C:\\很多\\7.txt', bytes(700_000));
      watch!(m);
    };
    link();
    f.download(entry('很多', 0, 'dir'));
    await state('finished');
    expect(first()).toMatchObject({ done: first().size, folder: { done: 41, skipped: 0 } });
    whole(pc, jobs.get(1)!.files);
  });
  it('stops all of them when the disk is full, and can be tried again', async () => {
    const p = onDisk();
    const { f, pc, link, state, first, disk, jobs } = p;
    many(p);
    const { close } = disk;
    disk.close = async (j) => (jobs.get(j)!.files.size === 5 ? Promise.reject(new Error('full')) : close(j));
    link();
    f.download(entry('很多', 0, 'dir'));
    await state('failed');
    expect(first()).toMatchObject({ error: 'disk', retry: true });
    const asked = pc.requests.length;
    await settle();
    expect(pc.requests).toHaveLength(asked);
    disk.close = close;
    f.retry(first().id);
    await state('finished');
    whole(pc, jobs.get(1)!.files);
  });
  it('sends eight at a time, after the folder has its name', async () => {
    const p = pair();
    const { f, pc, link, state, first } = p;
    const load = many(p, 0);
    const files = Array.from({ length: 30 }, (_, i) => fileSource(new File([bytes(i * 50, i + 1)], `${i}`), `v/${i}`));
    link();
    f.uploadFolder('v', [folderSource('v'), fileSource(new File([bytes(600_000)], 'big'), 'v/big'), ...files], '');
    await state('finished');
    expect(load.most).toBe(8);
    expect(pc.requests[0]!.t).toBe('mkdir');
    expect(pc.requests.filter((m) => m.t === 'upload').at(-1)).toMatchObject({ rel: 'v/big' });
    expect(first()).toMatchObject({ done: first().size, folder: { done: 31, total: 31 } });
    for (let i = 0; i < 30; i++) expect(pc.disk.get(`C:\\下載\\JRYDesk\\v\\${i}`)).toEqual(bytes(i * 50, i + 1));
  });
  it('reports a folder that is gone', async () => {
    const { f, link, state, first } = pair();
    link();
    f.download(entry('nix', 0, 'dir'));
    await state('failed');
    expect(first().error).toBe('not-found');
  });
  it('uploads under one name, with a free one when it is taken', async () => {
    const { f, pc, link, state } = pair();
    pc.disk.set('C:\\下載\\JRYDesk\\相片', null);
    link();
    f.uploadFolder('相片', [folderSource('相片'), folderSource('相片/空的'), fileSource(new File([bytes(9)], 'a.jpg'), '相片/a.jpg')], '');
    await state('finished');
    expect([...pc.disk.keys()].slice(1)).toEqual(['相片 (2)', '相片 (2)\\空的', '相片 (2)\\a.jpg'].map((p) => `C:\\下載\\JRYDesk\\${p}`));
    expect(new Set(pc.requests.flatMap((m) => ('batch' in m ? m.batch : []))).size).toBe(1);
  });
  it('groups what a folder picker returns, and drops paths that would leave the folder', () => {
    const file = (rel: string) => Object.defineProperty(new File([], rel.split('/').at(-1)!), 'webkitRelativePath', { value: rel });
    const got = groupFolders([file('a/x.txt'), file('a/b/y.txt'), file('c/z.txt'), file('../etc/x'), file('')]);
    expect(got.map((g) => [g.name, g.sources.map((s) => s.rel)])).toEqual([
      ['a', ['a', 'a/x.txt', 'a/b', 'a/b/y.txt']],
      ['c', ['c', 'c/z.txt']],
    ]);
  });
});

describe('offers and the clipboard', () => {
  const offer = (o: Partial<Offer> = {}): Offer => ({ id: 'offer_12345', kind: 'image', name: 'x.png', size: 9, items: [{ rel: 'x.png', size: 9, dir: false }], ...o });
  it('does not wait for a running download', async () => {
    const { ch, f } = rig();
    f.download(entry('big', 4000));
    f.fetchOffer(offer(), 'clip');
    await vi.waitFor(() => expect(ch.sent).toMatchObject([{ path: 'C:\\big' }, { offer: { id: 'offer_12345', index: 0 } }]));
    f.reset();
    expect(f.busy).toBe(false);
  });
  it('fetches a picture', async () => {
    const { f, pc, link } = pair();
    link();
    pc.offers.set('offer_12345', { offer: offer(), data: [bytes(9)] });
    const saved = await f.fetchOffer(offer(), 'clip').done;
    expect(await content(saved!.blob!)).toEqual(Buffer.from(bytes(9)));
  });
  it('stops what comes without asking once it is larger than allowed, whatever was announced', async () => {
    const { ch, f, first, next, last } = rig();
    f.fetchOffer(offer({ size: 1, items: [{ rel: 'x.png', size: 5000, dir: false }] }), 'clip', 1000);
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'failed', error: 'too-large' }));
    expect(ch.sent).toEqual([]);
    const { done } = f.fetchOffer(offer(), 'clip', 1000);
    const { id } = await next('download');
    ch.deliver({ t: 'file-start', id, name: 'x.png', size: 1001 });
    expect(await done).toBeNull();
    expect(last()).toEqual({ t: 'file-cancel', id });
  });
  it('counts the items of an offer, not its word, against the memory of the browser', async () => {
    const { ch, f, first } = rig();
    f.fetchOffer(offer({ size: 1, items: [{ rel: 'x.png', size: MAX_MEMORY_BYTES + 1, dir: false }] }), 'clip');
    await vi.waitFor(() => expect(first()).toMatchObject({ state: 'failed', error: 'memory' }));
    expect(ch.sent).toEqual([]);
  });
  it('gives up at once when the offer is gone', async () => {
    const { f, link, first } = pair();
    link();
    expect(await f.fetchOffer(offer(), 'clip').done).toBeNull();
    expect(first()).toMatchObject({ state: 'failed', error: 'not-found' });
    expect(first().retry).toBeUndefined();
  });
  it('uploads for the clipboard into its hidden folder', async () => {
    const { f, pc, link } = pair();
    link();
    const saved = await f.uploadClip('clip_12345', '2 個檔案', [fileSource(new File([bytes(3)], 'a')), fileSource(new File([bytes(4)], 'b'))]).done;
    expect(saved).not.toBeNull();
    expect([...pc.clips.get('clip_12345')!.keys()]).toEqual(['a', 'b']);
    expect(pc.disk.size).toBe(0);
  });
  it('fails quietly when the disk refuses', async () => {
    const { f, pc, link, state, first } = pair();
    f.openSink = async () => {
      const s = new BlobSink();
      s.write = async () => Promise.reject(new Error('disk full'));
      return s;
    };
    pc.disk.set('C:\\a', bytes(5));
    link();
    f.download(entry('a', 5));
    await state('failed');
    expect(first()).toMatchObject({ error: 'disk', retry: true });
  });
});

it('passes a truncated listing on, and drops replies to older requests', () => {
  const { ch, f } = rig();
  f.list('C:\\');
  f.list('D:\\');
  const [old, now] = ch.sent.map((m) => m.req);
  ch.deliver({ t: 'listing', req: now, path: 'D:\\', parent: '', entries: [entry('a', 1)], truncated: true });
  ch.deliver({ t: 'listing', req: old, path: 'C:\\', parent: '', entries: [], truncated: false });
  expect(f.state.listing).toMatchObject({ path: 'D:\\', truncated: true });
  expect(f.state.loading).toBe(false);
});
