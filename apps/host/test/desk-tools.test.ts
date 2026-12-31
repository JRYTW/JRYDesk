import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { TUNNEL_WINDOW } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalClip, TunnelEvent } from '../../client/src/desktop/bridge.ts';
import { ClipFolders } from '../src/main/clip-folders.ts';
import { ClipboardHub } from '../src/main/clipboard-sync.ts';
import { DeskDisk, type BeginOptions } from '../src/main/desk-disk.ts';
import { DeskRecordings } from '../src/main/desk-record.ts';
import { DeskTools, WindowTools } from '../src/main/desk-tools.ts';
import { DeskTunnel, readRules } from '../src/main/desk-tunnel.ts';
import { FakeClipboard } from '../src/main/fake-clipboard.ts';
import type { Settings } from '../src/main/settings.ts';
import { KEEP_MS } from '../src/main/upload-store.ts';

let dir: string;
let downloads: string;
let hidden: ClipFolders;
let disk: DeskDisk;
const make = (now = Date.now) => new DeskDisk({ downloads: () => downloads, journals: path.join(dir, 'transfers'), hidden }, now);
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-desk-'));
  downloads = path.join(dir, 'Downloads');
  hidden = new ClipFolders(path.join(dir, 'hidden'));
  disk = make();
});
afterEach(async () => {
  for (const o of ['a', 'b']) await disk.leave(o);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const below = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).map(String).sort() : []);
const bytes = (s: string) => new TextEncoder().encode(s);
const FILE: BeginOptions = { key: 'file C:\\x', name: 'x.txt', folder: false, into: 'downloads' };
const FOLDER: BeginOptions = { key: 'file C:\\f', name: '相片', folder: true, into: 'downloads' };

/** What the page does for one file. */
async function fetchFile(job: number, rel: string, text: string, stamp = 's1', owner = 'a') {
  await disk.open(owner, job, rel, { size: text.length, offset: 0, stamp });
  await disk.write(owner, job, bytes(text));
  await disk.close(owner, job);
}

describe('downloads', () => {
  it('get a free name, and are only there under it when they are complete', async () => {
    for (const name of ['x.txt', 'x (1).txt']) {
      const job = await disk.begin('a', FILE);
      await disk.open('a', job, 'x.txt', { size: 4, offset: 0, stamp: 's' });
      await disk.write('a', job, bytes('ab'));
      await expect(disk.close('a', job)).rejects.toThrow('incomplete');
      await expect(disk.write('a', job, bytes('abc'))).rejects.toThrow();
      expect(below(downloads)).not.toContain(name);
      await disk.write('a', job, bytes('cd'));
      await disk.close('a', job);
      expect(await disk.finish('a', job)).toBe(name);
      expect(fs.readFileSync(path.join(downloads, name), 'utf8')).toBe('abcd');
    }
    expect(below(downloads)).toHaveLength(2);
    expect(below(path.join(dir, 'transfers'))).toEqual([]);
  });

  it('of a folder stay inside it, whatever the names are', async () => {
    fs.mkdirSync(path.join(downloads, '相片'), { recursive: true });
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(outside);
    const job = await disk.begin('a', { ...FOLDER, name: '..\\相片' });
    await disk.mkdir('a', job, 'leer');
    await fetchFile(job, 'sub/a.txt', 'a');
    for (const rel of ['../../evil', '..\\evil', 'C:\\evil', 'CON', 'x:stream', 'sub/A.TXT']) await fetchFile(job, rel, 'evil');
    fs.symlinkSync(outside, path.join(downloads, '相片 (2)', 'link'), 'junction');
    await expect(fetchFile(job, 'link/evil', 'evil')).rejects.toThrow();
    await expect(disk.mkdir('a', job, 'link/evil')).rejects.toThrow();
    expect(await disk.finish('a', job)).toBe('相片 (2)');
    expect(below(outside)).toEqual([]);
    expect(fs.readdirSync(dir).sort()).toEqual(['Downloads', 'hidden', 'outside', 'transfers'].filter((n) => fs.existsSync(path.join(dir, n))));
    expect(fs.readdirSync(downloads).sort()).toEqual(['相片', '相片 (2)']);
    expect(fs.readFileSync(path.join(downloads, '相片 (2)', 'sub', 'a.txt'), 'utf8')).toBe('a');
    const single = await disk.begin('a', FILE);
    await expect(fetchFile(single, 'sub/x', 'x')).rejects.toThrow('not a file name');
  });

  it('go on in a later window, with files that are here and the part of the one that is not', async () => {
    const job = await disk.begin('a', FOLDER);
    await fetchFile(job, 'done.txt', 'done');
    await fetchFile(job, 'edited.txt', 'theirs');
    await disk.open('a', job, 'half.txt', { size: 6, offset: 0, stamp: 's2' });
    await disk.write('a', job, bytes('abc'));
    await disk.leave('a');
    const root = path.join(downloads, '相片');
    fs.writeFileSync(path.join(root, 'edited.txt'), 'edited here');

    disk = make();
    const other = await disk.begin('b', FOLDER);
    expect(await disk.part('b', other, 'done.txt')).toBeNull();
    const again = await disk.begin('a', FOLDER);
    expect(await disk.part('a', again, 'done.txt')).toEqual({ offset: 4, stamp: 's1' });
    expect(await disk.part('a', again, 'edited.txt')).toBeNull();
    expect(await disk.part('a', again, 'half.txt')).toEqual({ offset: 3, stamp: 's2' });
    await disk.open('a', again, 'done.txt', { size: 4, offset: 4, stamp: 's1' });
    await disk.close('a', again);
    await fetchFile(again, 'edited.txt', 'theirs');
    await disk.open('a', again, 'half.txt', { size: 6, offset: 2, stamp: 's2' });
    await disk.write('a', again, bytes('cdef'));
    await disk.close('a', again);
    expect(await disk.finish('a', again)).toBe('相片');
    expect(below(root)).toEqual(['done.txt', 'edited (1).txt', 'edited.txt', 'half.txt']);
    expect(fs.readFileSync(path.join(root, 'half.txt'), 'utf8')).toBe('abcdef');
    expect(fs.readFileSync(path.join(root, 'edited.txt'), 'utf8')).toBe('edited here');
  });

  it('replace a file that has changed on the other computer, and start a part over', async () => {
    const job = await disk.begin('a', FOLDER);
    await fetchFile(job, 'a.txt', 'old');
    await fetchFile(job, 'a.txt', 'newer', 's2');
    await disk.open('a', job, 'b.txt', { size: 5, offset: 0, stamp: 's1' });
    await disk.write('a', job, bytes('old'));
    await fetchFile(job, 'b.txt', 'new', 's2');
    await disk.finish('a', job);
    expect(below(path.join(downloads, '相片'))).toEqual(['a.txt', 'b.txt']);
    expect(fs.readFileSync(path.join(downloads, '相片', 'a.txt'), 'utf8')).toBe('newer');
    await expect(disk.open('a', job, 'none', { size: 5, offset: 3, stamp: 's1' })).rejects.toThrow();
  });

  it('that were cancelled leave the complete files', async () => {
    const job = await disk.begin('a', FOLDER);
    await fetchFile(job, 'a.txt', 'a');
    await disk.open('a', job, 'b.txt', { size: 5, offset: 0, stamp: 's1' });
    await disk.discard('a', job);
    expect(below(downloads)).toEqual(['相片', '相片\\a.txt']);
    const single = await disk.begin('a', FILE);
    await disk.open('a', single, 'x.txt', { size: 5, offset: 0, stamp: 's1' });
    await disk.discard('a', single);
    expect(below(downloads)).toHaveLength(2);
    expect(below(path.join(dir, 'transfers'))).toHaveLength(1);
  });

  it('are given up after seven days', async () => {
    const job = await disk.begin('a', FILE);
    await disk.open('a', job, 'x.txt', { size: 5, offset: 0, stamp: 's1' });
    await disk.leave('a');
    await make().clean();
    expect(below(downloads)).toHaveLength(1);
    await make(() => Date.now() + KEEP_MS + 1000).clean();
    expect([...below(downloads), ...below(path.join(dir, 'transfers'))]).toEqual([]);
  });

  it('belong to one window', async () => {
    const job = await disk.begin('a', FILE);
    await expect(disk.open('b', job, 'x', { size: 1, offset: 0, stamp: '' })).rejects.toThrow('no such job');
    await expect(disk.finish('b', job)).rejects.toThrow('no such job');
  });

  it('for the clipboard are hidden, and only the newest are kept', async () => {
    const jobs: number[] = [];
    for (let i = 0; i < 7; i++) {
      const job = await disk.begin('a', { key: `offer ${i}`, name: 'p.png', folder: false, into: 'clip' });
      await fetchFile(job, 'p.png', String(i));
      await disk.finish('a', job);
      if (i === 0) disk.give('a', job);
      jobs.push(job);
    }
    expect(disk.finished('a', jobs[1]!, 'clip')).toBeNull();
    expect(disk.finished('a', jobs[6]!, 'print')).toBeNull();
    expect(fs.readFileSync(disk.finished('a', jobs[6]!, 'clip')!.files[0]!, 'utf8')).toBe('6');
    // The first is on the clipboard and not ours to delete.
    expect(fs.readdirSync(path.join(dir, 'hidden'))).toHaveLength(6);
    await disk.leave('a');
    expect(fs.readdirSync(path.join(dir, 'hidden'))).toHaveLength(1);
    expect(below(downloads)).toEqual([]);
  });
});

describe('what a page may call', () => {
  function rig() {
    const io = new FakeClipboard(() => {}, path.join(dir, 'inbox.json'));
    const clipboard = new ClipboardHub(io, hidden);
    const printed: string[] = [];
    const stored: Record<string, unknown> = { tunnels: {} };
    const settings = { get: (k: string) => stored[k], set: async (o: object) => void Object.assign(stored, o) } as unknown as Settings;
    const tools = new DeskTools({ clipboard, disk, recordings: new DeskRecordings(() => path.join(dir, 'Videos')), settings, print: async (f) => (printed.push(f), true), showFolder: async () => {} });
    const handlers = new Map<string, (o: never, ...a: unknown[]) => unknown>();
    const front = { yes: true };
    tools.register((name, fn) => handlers.set(name, fn), () => front.yes);
    const sent: [string, unknown][] = [];
    const window = { tools: new WindowTools('a', (c, v) => sent.push([c, v])), seen: 0 };
    const call = async (name: string, ...args: unknown[]) => handlers.get(name)!(window as never, ...args);
    return { io, clipboard, printed, stored, tools, front, sent, window, call, handlers };
  }

  it('survives nonsense in every argument', async () => {
    const r = rig();
    const nonsense = [undefined, null, -1, 1.5, NaN, '', 'x', {}, [], { key: 1 }, { into: 'C:\\' }, { key: 'k', name: 'n', into: 'elsewhere' }, { size: -1 }, '../x'];
    for (const [name] of r.handlers) {
      if (name === 'record.show' || name === 'record.begin') continue;
      for (const a of nonsense) for (const b of nonsense) await r.call(name, a, b, b, a).catch((e: unknown) => expect(e).toBeInstanceOf(Error));
    }
    expect(fs.existsSync(downloads)).toBe(false);
    expect(r.stored.tunnels).toEqual({ a: [] });
  });

  it('reads what was copied here, as long as it is the same', async () => {
    const r = rig();
    const file = path.join(dir, 'a.txt');
    fs.writeFileSync(file, 'hello world');
    fs.writeFileSync(path.join(dir, 'inbox.json'), JSON.stringify({ files: [file, path.dirname(file)] }));
    const copied = await r.clipboard.look(r.io.sequence());
    r.window.tools.offer(copied && 'items' in copied ? copied : null);
    const clip = r.sent[0]![1] as LocalClip;
    expect(JSON.stringify(clip)).not.toContain(JSON.stringify(dir).slice(1, -1));
    expect(Buffer.from(await r.call('clip.read', clip.id, 0, 6, 100) as Uint8Array).toString()).toBe('world');
    expect(await r.call('clip.read', clip.id, 0, 99, 5)).toHaveLength(0);
    await expect(r.call('clip.read', clip.id, 1, 0, 5)).rejects.toThrow('gone');
    await expect(r.call('clip.read', 'other', 0, 0, 5)).rejects.toThrow('gone');
    // Something else is copied while this is on its way.
    r.window.tools.offer(null);
    r.window.tools.offer(null);
    expect(r.sent.slice(1)).toEqual([['clip', null]]);
    expect(await r.call('clip.read', clip.id, 0, 0, 5)).toHaveLength(5);
    fs.writeFileSync(file, 'HELLO WORLD!');
    await expect(r.call('clip.read', clip.id, 0, 0, 5)).rejects.toThrow('changed');
  });

  it('puts files on the clipboard only in front, and knows them again', async () => {
    const r = rig();
    const job = await r.call('disk.begin', { key: 'offer 1', name: '2', folder: true, into: 'clip' }) as number;
    for (const n of ['a.txt', 'b.txt']) await fetchFile(job, n, n);
    expect(await r.call('clip.put', job, 'files')).toBe(false);
    await r.call('disk.finish', job);
    r.front.yes = false;
    expect(await r.call('clip.put', job, 'files')).toBe(false);
    r.front.yes = true;
    expect(await r.call('clip.put', job, 'files')).toBe(true);
    expect(await r.call('clip.put', job, 'files')).toBe(true);
    const paths = (await r.io.files())!;
    expect(paths.map((p) => fs.readFileSync(p, 'utf8'))).toEqual(['a.txt', 'b.txt']);
    const copied = await r.clipboard.look(r.io.sequence());
    expect(copied && 'items' in copied && r.tools.ours(r.io.sequence(), copied)).toBe(true);
    await r.io.writeFiles([paths[0]!]);
    const again = await r.clipboard.look(r.io.sequence());
    expect(again && 'items' in again && r.tools.ours(r.io.sequence(), again)).toBe(true);
    await r.tools.leave(r.window.tools);
    expect(fs.existsSync(paths[0]!)).toBe(true);
  });

  it('prints only a finished document', async () => {
    const r = rig();
    const job = await r.call('disk.begin', { key: 'offer 1', name: '列印.pdf', folder: false, into: 'print' }) as number;
    await fetchFile(job, '列印.pdf', '%PDF-');
    expect(await r.call('print', job)).toBe(false);
    await r.call('disk.finish', job);
    expect(await r.call('print', job)).toBe(true);
    expect(fs.readFileSync(r.printed[0]!, 'utf8')).toBe('%PDF-');
  });

  it('never shows anything else than a PDF in the print window, whatever the other computer calls it', async () => {
    const r = rig();
    for (const [name, text] of [['a.html', '<script></script>'], ['b.html', '%PDF-'], ['c.pdf', '<html>'], ['d.pdf', ''], ['e.pdf.svg', '%PDF-']] as const) {
      const job = await r.call('disk.begin', { key: name, name, folder: false, into: 'print' }) as number;
      await fetchFile(job, name, text);
      await r.call('disk.finish', job);
      expect(await r.call('print', job)).toBe(false);
    }
    expect(r.printed).toEqual([]);
  });

  it('records into the videos, and keeps the file when the window closes', async () => {
    const r = rig();
    const [one, two, empty] = [await r.call('record.begin', 'mp4'), await r.call('record.begin', '../../x'), await r.call('record.begin', 'webm')];
    await r.call('record.write', one, bytes('ab'));
    await r.call('record.write', one, bytes('cd'));
    const name = await r.call('record.finish', one) as string;
    expect(name).toMatch(/^JRYDesk [\d. -]+\.mp4$/);
    expect(fs.readFileSync(path.join(dir, 'Videos', name), 'utf8')).toBe('abcd');
    await r.call('record.write', two, bytes('x'));
    expect(empty).toBe(3);
    await r.tools.leave(r.window.tools);
    expect(below(path.join(dir, 'Videos')).map((n) => path.extname(n))).toEqual(['.mp4', '.webm']);
    await expect(r.call('record.write', two, bytes('x'))).rejects.toThrow('no such recording');
  });

  it('keeps the rules of each computer, until it is removed', async () => {
    const r = rig();
    const rule = { id: 'r', localPort: 8080, host: 'nas.local', port: 80, on: true };
    await r.call('tunnel.saveRules', [rule, { ...rule, localPort: 0 }, { ...rule, host: 'a b' }, null, { ...rule, on: 'yes', extra: 1 }]);
    expect(await r.call('tunnel.rules')).toEqual([rule, { ...rule, on: false }]);
    await r.tools.forget('a');
    expect(await r.call('tunnel.rules')).toEqual([]);
    expect(readRules(Array(100).fill(rule))).toHaveLength(32);
  });
});

describe('the local end of a tunnel', () => {
  const tunnels: DeskTunnel[] = [];
  const open: net.Socket[] = [];
  afterEach(() => {
    tunnels.splice(0).forEach((t) => t.stop());
    open.splice(0).forEach((s) => s.destroy());
  });
  function rig() {
    const events: TunnelEvent[] = [];
    const t = new DeskTunnel((e) => events.push(e));
    tunnels.push(t);
    const data = (conn: number) => Buffer.concat(events.flatMap((e) => (e.t === 'data' && e.conn === conn ? [e.data] : [])));
    const dial = async (port: number, host = '127.0.0.1') => {
      const s = net.connect({ port, host, allowHalfOpen: true });
      open.push(s.on('error', () => {}));
      await new Promise<void>((resolve, reject) => s.once('connect', () => resolve()).once('error', reject));
      return s;
    };
    const has = (e: Partial<TunnelEvent>) => vi.waitFor(() => expect(events).toContainEqual(e), { timeout: 3000, interval: 5 });
    return { t, events, data, dial, has };
  }
  const freePort = async () => {
    const s = net.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => s.once('listening', r));
    const { port } = s.address() as net.AddressInfo;
    await new Promise((r) => s.close(r));
    return port;
  };

  it('is on this PC alone, and reads nothing without credit', async () => {
    const { t, events, data, dial, has } = rig();
    const port = await freePort();
    expect([await t.listen(port), await t.listen(port)]).toEqual(['ok', 'ok']);
    const lan = Object.values(os.networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4');
    if (lan) await expect(Promise.race([dial(port, lan.address), new Promise((_, no) => setTimeout(no, 1000, new Error('no answer')))])).rejects.toThrow();
    const s = await dial(port);
    await has({ t: 'open', conn: 1, localPort: port });
    s.end(Buffer.alloc(TUNNEL_WINDOW + 10, 7));
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toHaveLength(1);
    t.credit(1, TUNNEL_WINDOW);
    await vi.waitFor(() => expect(data(1).length).toBe(TUNNEL_WINDOW));
    expect(events.some((e) => e.t === 'end')).toBe(false);
    t.credit(1, 100);
    await has({ t: 'end', conn: 1 });
    expect(data(1).length).toBe(TUNNEL_WINDOW + 10);

    let answer = '';
    s.on('data', (d) => (answer += d));
    await t.write(1, bytes('late'));
    t.end(1);
    await has({ t: 'close', conn: 1 });
    expect(answer).toBe('late');
    await expect(t.write(1, bytes('x'))).rejects.toThrow('closed');
  });

  it('sees a port that is taken, also by someone who listens everywhere', async () => {
    const { t } = rig();
    for (const host of ['127.0.0.1', '0.0.0.0']) {
      const other = net.createServer().listen(0, host);
      await new Promise((r) => other.once('listening', r));
      expect(await t.listen((other.address() as net.AddressInfo).port), host).toBe('in-use');
      other.close();
    }
    expect(await t.listen(0)).toBe('failed');
    expect(await t.listen('80')).toBe('failed');
  });

  it('closes its connections with the port, which is free again at once', async () => {
    const { t, dial, has, events } = rig();
    const port = await freePort();
    await t.listen(port);
    const s = await dial(port);
    await has({ t: 'open', conn: 1, localPort: port });
    const closed = new Promise((r) => s.once('close', r));
    await t.unlisten(port);
    s.resume();
    s.end();
    await closed;
    expect(events).toHaveLength(1);
    await expect(dial(port)).rejects.toThrow();
    expect(await t.listen(port)).toBe('ok');
  });
});
