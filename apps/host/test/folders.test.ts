import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeChunk, encodeChunk, FILE_CHUNK_BYTES, MAX_TREE_ENTRIES, parseFileFromHost, type FileFromClient, type FileFromHost } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileService } from '../src/main/files.ts';
import { walk } from '../src/main/tree.ts';
import { KEEP_MS, MAX_KEPT, UploadStore } from '../src/main/upload-store.ts';

const BATCH = 'batch-one';
const KEY = 'key-of-the-file';
const body = Buffer.from(Array.from({ length: FILE_CHUNK_BYTES * 3 + 77 }, (_, i) => (i * 13) & 255));

let dir: string;
let target: string;
let file: string;
let store: UploadStore;
let now: number;
const running: FileService[] = [];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-folders-'));
  target = path.join(dir, 'target');
  file = path.join(dir, 'uploads.json');
  fs.mkdirSync(target);
  now = Date.now();
  store = new UploadStore(file, () => now);
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((x) => x.abortAll()));
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** One session of a device. */
function session(o: { deviceId?: string; resume?: boolean; offered?: (id: string, i: number) => string | null } = {}) {
  const sent: FileFromHost[] = [];
  const got = new Map<number, Buffer[]>();
  const link = { cut: false };
  const svc = new FileService({
    send: async (d) => {
      if (link.cut) return;
      if (typeof d === 'string') {
        const m = parseFileFromHost(d);
        if (!m) throw new Error(`invalid message ${d.slice(0, 80)}`);
        sent.push(m);
      } else {
        const c = decodeChunk(d)!;
        got.set(c.id, [...(got.get(c.id) ?? []), Buffer.from(c.data)]);
      }
    },
    roots: async () => [], uploadDir: () => target, store, deviceId: o.deviceId ?? 'phone', resume: o.resume ?? true,
    clipFolder: async () => path.join(dir, 'clip'), offered: o.offered ?? (() => null),
  });
  running.push(svc);
  const ask = async (m: FileFromClient) => {
    await svc.handle(m);
    return sent.at(-1)!;
  };
  const feed = (id: number, data: Buffer) => {
    for (let i = 0; i < data.length; i += FILE_CHUNK_BYTES) svc.chunk(encodeChunk(id, data.subarray(i, i + FILE_CHUNK_BYTES)));
  };
  const put = async (id: number, rel: string, data: Buffer, more: { batch?: string; key?: string; dir?: string } = {}) => {
    const ready = await ask({ t: 'upload', id, name: rel.split('/').at(-1)!, size: data.length, rel, batch: BATCH, ...more });
    if (ready.t !== 'upload-ready') return ready;
    feed(id, data.subarray(ready.offset ?? 0));
    return ask({ t: 'upload-end', id });
  };
  return { svc, sent, got, link, ask, feed, put, data: (id: number) => Buffer.concat(got.get(id) ?? []) };
}
const below = (d: string): string[] => fs.readdirSync(d, { recursive: true }).map(String).sort();
const parts = () => below(target).filter((n) => n.endsWith('.part'));

describe('the list of a folder', () => {
  it('has every folder before what is in it, follows no link, and says what is missing', async () => {
    fs.mkdirSync(path.join(target, 'b', 'c'), { recursive: true });
    fs.mkdirSync(path.join(target, 'empty'));
    fs.writeFileSync(path.join(target, 'b', 'c', '照片.png'), 'abc');
    fs.writeFileSync(path.join(target, 'a.txt'), '1');
    fs.symlinkSync(dir, path.join(target, 'b', 'loop'), 'junction');
    fs.symlinkSync(path.join(dir, 'nowhere'), path.join(target, 'broken'), 'junction');
    const answer = await session().ask({ t: 'tree', req: 4, path: target });
    if (answer.t !== 'tree') throw new Error(answer.t);
    expect(answer).toMatchObject({ req: 4, last: true, skipped: 2 });
    expect(answer.entries.map((e) => [e.rel, e.size, e.dir])).toEqual([
      ['a.txt', 1, false], ['b', 0, true], ['empty', 0, true], ['b/c', 0, true], ['b/c/照片.png', 3, false],
    ]);
    expect(answer.entries.at(-1)!.path).toBe(path.join(target, 'b', 'c', '照片.png'));
  });

  it('comes in pages that fit in a message', async () => {
    const long = 'x'.repeat(150);
    for (let i = 0; i < 700; i++) fs.writeFileSync(path.join(target, `${long}${i}`), '');
    const s = session();
    await s.ask({ t: 'tree', req: 1, path: target });
    const pages = s.sent.map((m) => (m.t === 'tree' ? m : null)!);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.map((p) => p.last)).toEqual([...pages.slice(1).map(() => false), true]);
    expect(Math.max(...pages.map((p) => Buffer.byteLength(JSON.stringify(p))))).toBeLessThanOrEqual(240 * 1024);
    expect(new Set(pages.flatMap((p) => p.entries.map((e) => e.rel))).size).toBe(700);
  });

  it('stops at the limit and counts the rest', async () => {
    for (let i = 0; i < 9; i++) fs.mkdirSync(path.join(target, `d${i}`, 'deep'), { recursive: true });
    const count = { skipped: 0 };
    const all: string[] = [];
    for await (const e of walk(target, count, 12)) all.push(e.rel);
    expect(all.slice(9)).toEqual(['d0/deep', 'd1/deep', 'd2/deep']);
    expect(count.skipped).toBe(6);
    expect(MAX_TREE_ENTRIES).toBe(20_000);
  });

  it('refuses what is no plain folder, and more than two at once', async () => {
    const s = session();
    for (const [p, code] of [['\\\\server\\share', 'denied'], ['C:\\x:y', 'denied'], [path.join(dir, 'none'), 'not-found']]) {
      expect(await s.ask({ t: 'tree', req: 1, path: p! })).toEqual({ t: 'list-error', req: 1, code });
    }
    await Promise.all([1, 2, 3].map((req) => s.svc.handle({ t: 'tree', req, path: target })));
    expect(s.sent.filter((m) => m.t === 'list-error').at(-1)).toEqual({ t: 'list-error', req: 3, code: 'busy' });
  });
});

describe('uploading a folder', () => {
  it('keeps its shape, and gives the whole batch another name when that is taken', async () => {
    fs.mkdirSync(path.join(target, '相片'));
    fs.writeFileSync(path.join(target, '相片', 'a.txt'), 'old');
    const s = session();
    // Several at once ask for the folder before it has a name.
    const done = await Promise.all([
      s.svc.handle({ t: 'mkdir', req: 1, rel: '相片/空的', batch: BATCH }),
      s.svc.handle({ t: 'upload', id: 1, name: 'a.txt', size: 0, rel: '相片/a.txt', batch: BATCH }),
      s.svc.handle({ t: 'upload', id: 2, name: 'b.txt', size: 0, rel: '相片/x/b.txt', batch: BATCH }),
    ]);
    expect(done).toHaveLength(3);
    for (const id of [1, 2]) expect(await s.ask({ t: 'upload-end', id })).toMatchObject({ t: 'upload-done' });
    expect(await s.put(3, '相片/a.txt', Buffer.from('second'), { batch: 'another-batch' })).toMatchObject({ path: path.join(target, '相片 (3)', 'a.txt') });
    expect(below(target)).toEqual(['相片', '相片 (2)', '相片 (2)\\a.txt', '相片 (2)\\x', '相片 (2)\\x\\b.txt', '相片 (2)\\空的', '相片 (3)', '相片 (3)\\a.txt', '相片\\a.txt']);
    expect(fs.readFileSync(path.join(target, '相片', 'a.txt'), 'utf8')).toBe('old');
  });

  it('goes on in the same folder after a new start, but not for another device', async () => {
    expect(await session().put(1, 'f/1', Buffer.from('1'))).toMatchObject({ path: path.join(target, 'f', '1') });
    store.close();
    store = new UploadStore(file, () => now);
    expect(await session().put(1, 'f/2', Buffer.from('2'))).toMatchObject({ path: path.join(target, 'f', '2') });
    expect(await session({ deviceId: 'other' }).put(1, 'f/3', Buffer.from('3'))).toMatchObject({ path: path.join(target, 'f (2)', '3') });
  });

  it('needs a batch, and a folder that is there', async () => {
    const s = session();
    expect(await s.ask({ t: 'upload', id: 1, name: 'x', size: 0, rel: 'f/x' })).toMatchObject({ t: 'file-error', code: 'denied' });
    expect(await s.put(1, 'f/x', body, { dir: path.join(dir, 'none') })).toMatchObject({ t: 'file-error', code: 'not-found' });
    expect(await s.put(1, 'f/x', body, { dir: '\\\\server\\share' })).toMatchObject({ t: 'file-error', code: 'denied' });
    expect(await s.ask({ t: 'mkdir', req: 9, rel: 'f', batch: BATCH, dir: 'relative' })).toEqual({ t: 'list-error', req: 9, code: 'denied' });
    expect(below(target)).toEqual([]);
  });

  it('does not leave through a link that appears in the folder meanwhile', async () => {
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(outside);
    const s = session();
    await s.put(1, 'f/a', Buffer.from('a'));
    fs.symlinkSync(outside, path.join(target, 'f', 'sub'), 'junction');
    expect(await s.put(2, 'f/sub/b', Buffer.from('b'))).toMatchObject({ t: 'file-error', code: 'denied' });
    expect(await s.ask({ t: 'mkdir', req: 1, rel: 'f/sub/c', batch: BATCH })).toMatchObject({ t: 'list-error', code: 'denied' });
    fs.renameSync(path.join(target, 'f'), path.join(dir, 'moved'));
    fs.symlinkSync(outside, path.join(target, 'f'), 'junction');
    expect(await s.put(3, 'f/d', Buffer.from('d'))).toMatchObject({ t: 'file-error', code: 'denied' });
    expect(below(outside)).toEqual([]);
  });
});

describe('going on with an upload', () => {
  const start = { t: 'upload', id: 1, name: 'a.bin', size: body.length, key: KEY } as const;
  const half = FILE_CHUNK_BYTES * 2;
  /** Sends half of it, then the link is gone. */
  const broken = async (s = session(), m: FileFromClient = start) => {
    expect(await s.ask(m)).toEqual({ t: 'upload-ready', id: 1, offset: 0 });
    s.feed(1, body.subarray(0, half));
    s.link.cut = true;
    await s.svc.abortAll();
  };

  it('starts where the lost link ended, even after the app was started again', async () => {
    await broken();
    expect(parts()).toHaveLength(1);
    store.close();
    store = new UploadStore(file, () => now);
    const s = session();
    expect(await s.ask(start)).toEqual({ t: 'upload-ready', id: 1, offset: half });
    s.feed(1, body.subarray(half));
    expect(await s.ask({ t: 'upload-end', id: 1 })).toMatchObject({ t: 'upload-done', path: path.join(target, 'a.bin') });
    expect(fs.readFileSync(path.join(target, 'a.bin')).equals(body)).toBe(true);
    expect(below(target)).toEqual(['a.bin']);
  });

  it('only with the same device, key, place, name and size', async () => {
    await broken();
    fs.mkdirSync(path.join(target, 'sub'));
    const s = session();
    const others: [ReturnType<typeof session>, Partial<typeof start> & { dir?: string }][] = [
      [session({ deviceId: 'other' }), {}], [s, { key: 'another-key' as never }], [s, { name: 'b.bin' as never }], [s, { size: body.length + 1 }], [s, { dir: path.join(target, 'sub') }],
    ];
    for (const [who, patch] of others) {
      expect(await who.ask({ ...start, ...patch }), JSON.stringify(patch)).toEqual({ t: 'upload-ready', id: 1, offset: 0 });
      await who.svc.handle({ t: 'file-cancel', id: 1 });
    }
    expect((await s.ask(start) as { offset: number }).offset).toBe(half);
  });

  it('waits for the old session, which may not have noticed yet', async () => {
    const old = session();
    await old.ask(start);
    old.feed(1, body.subarray(0, half));
    const s = session();
    const answer = s.ask(start);
    await new Promise((r) => setTimeout(r, 30));
    expect(s.sent).toEqual([]);
    await old.svc.abortAll();
    expect(await answer).toEqual({ t: 'upload-ready', id: 1, offset: half });
    expect(await s.ask({ ...start, id: 2 })).toEqual({ t: 'file-error', id: 2, code: 'busy' });
  });

  it('answers again when the file had arrived and only the answer was lost', async () => {
    const s = session();
    await s.ask(start);
    s.feed(1, body);
    s.link.cut = true;
    await s.svc.handle({ t: 'upload-end', id: 1 });
    const next = session();
    expect(await next.ask(start)).toEqual({ t: 'upload-ready', id: 1, offset: body.length });
    expect(await next.ask({ t: 'upload-end', id: 1 })).toEqual({ t: 'upload-done', id: 1, path: path.join(target, 'a.bin') });
    expect(below(target)).toEqual(['a.bin']);
  });

  it('is over when the client cancels, and without a key or the feature', async () => {
    const s = session();
    await s.ask(start);
    s.feed(1, body.subarray(0, half));
    await s.svc.handle({ t: 'file-cancel', id: 1 });
    expect(below(target)).toEqual([]);
    for (const [who, m] of [[session(), { ...start, key: undefined }], [session({ resume: false }), start]] as const) {
      const { key, ...rest } = m;
      expect(await who.ask(key ? { ...rest, key } : rest)).toEqual({ t: 'upload-ready', id: 1 });
      who.feed(1, body.subarray(0, half));
      await who.svc.abortAll();
      expect(below(target)).toEqual([]);
    }
  });

  it('takes no part that was swapped for a link or for another file', async () => {
    const theirs = path.join(dir, 'theirs');
    fs.writeFileSync(theirs, 'theirs');
    await broken();
    const part = path.join(target, parts()[0]!);
    fs.rmSync(part);
    fs.linkSync(theirs, part);
    const s = session();
    expect(await s.ask(start)).toEqual({ t: 'upload-ready', id: 1, offset: 0 });
    s.feed(1, body);
    expect(await s.ask({ t: 'upload-end', id: 1 })).toMatchObject({ t: 'upload-done' });
    expect(fs.readFileSync(theirs, 'utf8')).toBe('theirs');
  });

  it('is given up after seven days', async () => {
    await broken();
    store.close();
    now += KEEP_MS - 1000;
    store = new UploadStore(file, () => now);
    expect(parts()).toHaveLength(1);
    store.close();
    now += 2000;
    store = new UploadStore(file, () => now);
    await vi.waitFor(() => expect(parts()).toEqual([]));
    expect(await session().ask(start)).toMatchObject({ offset: 0 });
  });

  it('keeps no endless number of parts, and deletes nothing that only a changed list names', async () => {
    for (let i = 0; i <= MAX_KEPT; i++) {
      const part = path.join(target, `${i}.part`);
      fs.writeFileSync(part, 'x');
      store.keep(`id${i}`, part);
    }
    await vi.waitFor(() => expect(fs.existsSync(path.join(target, '0.part'))).toBe(false));
    expect(parts()).toHaveLength(MAX_KEPT);
    store.close();
    const precious = path.join(dir, 'precious.docx');
    fs.writeFileSync(precious, '');
    fs.writeFileSync(file, JSON.stringify({ parts: { a: { part: precious, at: 0 }, b: { part: '\\\\server\\x.part', at: 0 }, c: 7 }, batches: [] }));
    store = new UploadStore(file, () => now);
    await new Promise((r) => setTimeout(r, 30));
    expect(fs.existsSync(precious)).toBe(true);
  });
});

describe('going on with a download', () => {
  it('sends the rest while the file is the same, and all of it when it has changed', async () => {
    const source = path.join(target, 'a.bin');
    fs.writeFileSync(source, body);
    const s = session();
    await s.svc.handle({ t: 'download', id: 1, path: source });
    const first = s.sent[0] as Extract<FileFromHost, { t: 'file-start' }>;
    expect(first).toMatchObject({ t: 'file-start', name: 'a.bin', size: body.length, offset: 0 });
    expect(s.data(1).equals(body)).toBe(true);
    const from = async (id: number, offset: number, stamp = first.stamp!) => {
      await s.svc.handle({ t: 'download', id, path: source, offset, stamp });
      return s.sent.find((m) => m.t === 'file-start' && m.id === id) as typeof first;
    };
    expect(await from(2, 1000)).toEqual({ ...first, id: 2, offset: 1000 });
    expect(s.data(2).equals(body.subarray(1000))).toBe(true);
    expect((await from(3, body.length)).offset).toBe(body.length);
    expect(s.sent.at(-1)).toEqual({ t: 'file-end', id: 3 });
    expect((await from(4, body.length + 1)).offset).toBe(0);
    expect((await from(5, 1000, 'other')).offset).toBe(0);
    fs.utimesSync(source, new Date(), new Date(now + 5000));
    const changed = await from(6, 1000);
    expect(changed.offset).toBe(0);
    expect(changed.stamp).not.toBe(first.stamp);
    expect(s.data(6).equals(body)).toBe(true);
  });

  it('is not offered to a client that does not know it', async () => {
    const source = path.join(target, 'a.bin');
    fs.writeFileSync(source, 'x');
    const s = session({ resume: false });
    await s.svc.handle({ t: 'download', id: 1, path: source });
    expect(s.sent[0]).toEqual({ t: 'file-start', id: 1, name: 'a.bin', size: 1 });
  });
});

it('cuts only what needs the permission that is gone', async () => {
  const s = session({ offered: (id, i) => (id === 'offer-id' && i === 0 ? path.join(target, 'x') : null) });
  fs.mkdirSync(path.join(dir, 'clip'));
  await s.svc.handle({ t: 'upload', id: 1, name: 'a', size: 9 }, 'files');
  await s.svc.handle({ t: 'upload', id: 2, name: 'b', size: 9, clip: 'clip-id-1' }, 'clipboard');
  await s.svc.abortAll('denied', 'clipboard');
  expect(s.sent.at(-1)).toEqual({ t: 'file-error', id: 2, code: 'denied' });
  expect(s.svc.active).toBe(1);
  expect(below(path.join(dir, 'clip'))).toEqual([]);
  fs.writeFileSync(path.join(target, 'x'), 'offered');
  await s.svc.handle({ t: 'download', id: 3, path: '', offer: { id: 'offer-id', index: 0 } }, 'clipboard');
  expect(s.data(3).toString()).toBe('offered');
  expect(await s.ask({ t: 'download', id: 4, path: path.join(target, 'x'), offer: { id: 'offer-id', index: 1 } })).toMatchObject({ code: 'not-found' });
});
