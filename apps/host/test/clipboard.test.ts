import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { encodeChunk, parseControlFromHost, parseFileFromHost, PERMISSION_KEYS, type ControlFromHost, type Feature, type FileFromHost, type Offer, type Permissions } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTHING } from '../src/shared/roles.ts';
import { HostAuth } from '../src/main/auth.ts';
import { ClipFolders } from '../src/main/clip-folders.ts';
import { ClipboardHub, ClipboardSync } from '../src/main/clipboard-sync.ts';
import { FakeClipboard } from '../src/main/fake-clipboard.ts';
import { InputDevice } from '../src/main/input/controller.ts';
import { LiveSession } from '../src/main/live-session.ts';
import { isPng } from '../src/main/pc-clipboard.ts';
import type { Peer } from '../src/main/session-manager.ts';
import { quietPc } from './fakes.ts';

/** The head and data of a grey picture; nobody here looks at the checksums. */
function png(width = 2, height = 2): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    return Buffer.concat([size, Buffer.from(name, 'latin1'), data, Buffer.alloc(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc(6))), chunk('IEND', Buffer.alloc(0))]);
}

let dir: string;
let root: string;
let lines: string[];
let inbox: string;
let io: FakeClipboard;
let hub: ClipboardHub;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-clip-'));
  root = path.join(dir, 'clip');
  inbox = path.join(dir, 'inbox.json');
  lines = [];
  io = new FakeClipboard((l) => lines.push(l), inbox);
  hub = new ClipboardHub(io, new ClipFolders(root));
});
afterEach(() => {
  open.splice(0).forEach((s) => s.stop());
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const open: ClipboardSync[] = [];
/** Someone at the PC copies something. */
const copy = (c: object) => fs.writeFileSync(inbox, JSON.stringify(c));
const file = (name: string, text = name) => {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
};
const folders = () => (fs.existsSync(root) ? fs.readdirSync(root) : []);

function sync(rich = true) {
  const out: (string | Offer | { gone: string })[] = [];
  const s = new ClipboardSync(hub, { text: (t) => out.push(t), offer: (o) => out.push(o), gone: (gone) => out.push({ gone }), tooMany: () => out.push('too many') }, rich, 1e6);
  open.push(s);
  s.start();
  return { s, out, offer: () => out.filter((x): x is Offer => typeof x === 'object' && 'items' in x).at(-1)! };
}

describe('texts', () => {
  it('are sent when they change, and never what was there before', async () => {
    copy({ text: 'old secret' });
    io.sequence();
    const { s, out } = sync();
    await s.poll();
    for (let i = 0; i < 2; i++) {
      copy({ text: 'a\r\nb' });
      await s.poll();
    }
    expect(out).toEqual(['a\nb']);
  });

  it('do not come back, even when looked for at the same time', async () => {
    const { s, out } = sync();
    await Promise.all([s.receive('from\nphone'), s.poll(), s.poll()]);
    await s.poll();
    expect(await io.read()).toBe('from\r\nphone');
    expect(out).toEqual([]);
    s.stop();
    await s.receive('late');
    expect(await io.read()).toBe('from\r\nphone');
  });

  it('of password managers and of enormous size stay here', async () => {
    const { s, out } = sync();
    for (const c of [{ text: 'hunter2', private: true }, { text: 'x'.repeat(60_001) }, { files: [file('secret.kdbx')], private: true }]) {
      copy(c);
      await s.poll();
    }
    expect(out).toEqual([]);
  });

  it('that are copied while the clipboard is being read are left for the next look', async () => {
    const { s, out } = sync();
    const read = io.read.bind(io);
    vi.spyOn(io, 'read').mockImplementationOnce(async () => {
      copy({ text: 'secret', private: true });
      return 'secret';
    });
    copy({ text: 'public' });
    await s.poll();
    await s.poll();
    expect(await read()).toBe('secret');
    expect(out).toEqual([]);
  });
});

describe('files on the clipboard of the PC', () => {
  it('are offered with what is in their folders, to each session, and can be fetched only from the offer', async () => {
    const [a, b, old] = [sync(), sync(), sync(false)];
    file('相片/sub/x.txt', '123');
    fs.mkdirSync(path.join(dir, '相片', 'empty'));
    fs.symlinkSync(root, path.join(dir, '相片', 'link'), 'junction');
    copy({ files: [path.join(dir, '相片'), file('a.txt', '12'), file('other/A.TXT', '1'), path.join(dir, 'gone')] });
    for (const x of [a, b, old]) await x.s.poll();
    const offer = a.offer();
    expect(parseControlFromHost(JSON.stringify({ t: 'offer', offer }))).not.toBeNull();
    expect(offer).toMatchObject({ kind: 'files', name: '3 個項目', size: 6 });
    expect(offer.items).toEqual([
      { rel: '相片', size: 0, dir: true }, { rel: '相片/empty', size: 0, dir: true }, { rel: '相片/sub', size: 0, dir: true }, { rel: '相片/sub/x.txt', size: 3, dir: false },
      { rel: 'a.txt', size: 2, dir: false }, { rel: 'A (1).TXT', size: 1, dir: false },
    ]);
    expect(b.offer()).toEqual(offer);
    expect(old.out).toEqual([]);
    expect(a.s.offer(offer.id, 3)).toBe(path.join(dir, '相片', 'sub', 'x.txt'));
    expect([a.s.offer(offer.id, 0), a.s.offer(offer.id, 6), a.s.offer(offer.id, -1), a.s.offer('another', 3), old.s.offer(offer.id, 3)]).toEqual([null, null, null, null, null]);

    copy({ text: 'next' });
    await a.s.poll();
    expect(a.out.slice(1)).toEqual([{ gone: offer.id }, 'next']);
    expect(a.s.offer(offer.id, 3)).toBeNull();
    b.s.stop();
    expect(b.out.slice(1)).toEqual([{ gone: offer.id }]);
    expect(b.s.offer(offer.id, 3)).toBeNull();
  });

  it('are not offered when they are too many', async () => {
    const { s, out } = sync();
    for (let i = 0; i < 501; i++) file(`many/${i}`, '');
    copy({ files: [path.join(dir, 'many')] });
    await s.poll();
    expect(out).toEqual(['too many']);
    copy({ files: Array.from({ length: 400 }, (_, i) => file(`${'長'.repeat(200)}${i}`, '')) });
    await s.poll();
    expect(out).toEqual(['too many', 'too many']);
  });
});

describe('pictures on the clipboard of the PC', () => {
  it('are kept as a file until the next one, and are second to a text', async () => {
    const { s, offer, out } = sync();
    const image = file('p.png', '');
    fs.writeFileSync(image, png());
    copy({ image });
    await s.poll();
    const first = offer();
    expect(first).toMatchObject({ kind: 'image', size: png().length, items: [{ size: png().length, dir: false }] });
    expect(fs.readFileSync(s.offer(first.id, 0)!).equals(png())).toBe(true);
    copy({ image, text: 'cell' });
    await s.poll();
    expect(out.slice(1)).toEqual([{ gone: first.id }, 'cell']);
    copy({ image });
    await s.poll();
    await vi.waitFor(() => expect(folders()).toHaveLength(1));
    expect(offer().id).not.toBe(first.id);
  });

  it('must be pictures, and of a size that can be drawn', () => {
    expect(isPng(png(8000, 6000))).toBe(true);
    for (const bad of [png(0, 5), png(60_000, 60_000), png(0xffffffff, 1), Buffer.from('GIF89a'), Buffer.alloc(50), png().subarray(0, 30)]) expect(isPng(bad)).toBe(false);
  });
});

describe('a session', () => {
  const sessions: LiveSession[] = [];
  afterEach(() => sessions.splice(0).forEach((s) => s.end()));
  function session(features: Feature[] = ['clip', 'tree', 'print'], off: (keyof Permissions)[] = []) {
    const said: ControlFromHost[] = [];
    const files: FileFromHost[] = [];
    const chats: string[] = [];
    const peer: Peer = {
      id: `s${sessions.length}`, ip: '', iceServers: [], deviceId: `device${sessions.length}`, name: 'iPad', origin: 'one-time', epoch: 0, method: 'password', role: 'full', chosen: false, base: NOTHING,
      permissions: Object.fromEntries(PERMISSION_KEYS.map((k) => [k, !off.includes(k)])) as Permissions, startedAt: 0, connected: true, recording: false, features,
    };
    const s = new LiveSession(peer, {
      ...quietPc(), clipboard: hub, auth: new HostAuth('salt-salt-salt-salt-salt'), features: ['clip', 'tree', 'resume', 'print'],
      chat: (text) => void chats.push(text),
      input: new InputDevice({ inject: () => true, cursor: () => null, overOwnWindow: () => false, ownWindowFocused: () => false }),
      send: async (channel, data) => {
        if (typeof data !== 'string') return;
        if (channel === 'control') said.push(parseControlFromHost(data)!);
        else files.push(parseFileFromHost(data)!);
      },
    });
    sessions.push(s);
    s.channel('control', true);
    said.length = 0;
    const ask = async (m: object) => {
      const n = files.length;
      s.frame('file', JSON.stringify(m));
      await vi.waitFor(() => expect(files.length).toBeGreaterThan(n));
      return files.at(-1)!;
    };
    const upload = async (id: number, rel: string, data: Buffer, clip: string) => {
      expect(await ask({ t: 'upload', id, name: rel.split('/').at(-1), size: data.length, rel, batch: clip, clip })).toMatchObject({ t: 'upload-ready' });
      s.frame('file', encodeChunk(id, data).slice().buffer);
      expect(await ask({ t: 'upload-end', id })).toMatchObject({ t: 'upload-done' });
    };
    const set = async (id: string, kind: 'image' | 'files') => {
      const n = said.length;
      s.frame('control', JSON.stringify({ t: 'clip-set', id, kind }));
      await vi.waitFor(() => expect(said.slice(n).some((m) => m.t === 'clip-done')).toBe(true));
      return said.filter((m) => m.t === 'clip-done').at(-1);
    };
    return { s, said, files, chats, ask, upload, set };
  }

  it('puts uploaded files on the clipboard, keeps them until the next, and does not send them back', async () => {
    const other = sync();
    const { upload, ask, set, said } = session();
    await upload(1, 'a.txt', Buffer.from('one'), 'clip-id-1');
    await upload(2, 'dir/b.txt', Buffer.from('two'), 'clip-id-1');
    expect(await ask({ t: 'mkdir', req: 3, rel: 'dir/empty', batch: 'clip-id-1', clip: 'clip-id-1' })).toEqual({ t: 'made', req: 3 });
    expect(await set('clip-id-1', 'files')).toEqual({ t: 'clip-done', id: 'clip-id-1', ok: true });
    const paths = (await io.files())!;
    expect(paths.map((p) => path.basename(p))).toEqual(['a.txt', 'dir']);
    expect(fs.readFileSync(path.join(paths[1]!, 'b.txt'), 'utf8')).toBe('two');
    expect(path.dirname(path.dirname(paths[0]!))).toBe(root);
    await other.s.poll();
    expect(other.offer()).toMatchObject({ name: '2 個項目' });
    expect(said.filter((m) => m.t === 'offer')).toEqual([]);

    await upload(4, 'c.txt', Buffer.from('three'), 'clip-id-2');
    expect(fs.existsSync(paths[0]!)).toBe(true);
    await set('clip-id-2', 'files');
    expect(folders()).toHaveLength(1);
    expect(fs.existsSync(paths[0]!)).toBe(false);
  });

  it('is not told about its own files when a program copies them once more', async () => {
    const mine = sync();
    const folder = await hub.folders.make();
    fs.writeFileSync(path.join(folder, 'a'), 'a');
    expect(await mine.s.receiveFiles(folder, 'files')).toBe(true);
    copy({ files: [path.join(folder, 'A')] });
    await mine.s.poll();
    expect(mine.out).toEqual([]);
  });

  it('takes only one real picture', async () => {
    const { upload, set } = session();
    await upload(1, 'p.png', png(), 'clip-id-1');
    expect(await set('clip-id-1', 'image')).toMatchObject({ ok: true });
    expect(lines.at(-1)).toBe(`FAKE_CLIPBOARD_IMAGE ${png().length}`);
    await upload(2, 'p.png', png(60_000, 60_000), 'clip-id-2');
    expect(await set('clip-id-2', 'image')).toMatchObject({ ok: false });
    await upload(3, 'p.png', png(), 'clip-id-3');
    await upload(4, 'q.png', png(), 'clip-id-3');
    expect(await set('clip-id-3', 'image')).toMatchObject({ ok: false });
    expect(await set('clip-id-4', 'files')).toMatchObject({ ok: false });
    expect(lines).toHaveLength(1);
    // The picture that arrived is still in its folder; those that were refused are gone.
    expect(folders()).toHaveLength(1);
  });

  it('cannot leave the folder with a name, nor leave it behind', async () => {
    const { upload, ask, s } = session();
    expect(await ask({ t: 'upload', id: 1, name: '..\\..\\x', size: 0, clip: 'clip-id-1' })).toMatchObject({ t: 'upload-ready' });
    expect(await ask({ t: 'upload-end', id: 1 })).toMatchObject({ t: 'upload-done' });
    expect(fs.readdirSync(path.join(root, folders()[0]!))).toEqual(['x']);
    await upload(2, 'y', Buffer.from('y'), 'clip-id-2');
    await vi.waitFor(() => expect(folders()).toHaveLength(1));
    s.end();
    await vi.waitFor(() => expect(folders()).toEqual([]));
  });

  it('may do nothing of it without the permission or the feature', async () => {
    for (const x of [session(['clip', 'tree', 'print'], ['clipboard', 'files']), session([])]) {
      expect(await x.ask({ t: 'upload', id: 1, name: 'a', size: 0, clip: 'clip-id-1' })).toEqual({ t: 'file-error', id: 1, code: 'denied' });
      expect(await x.ask({ t: 'mkdir', req: 1, rel: 'a', batch: 'clip-id-1', clip: 'clip-id-1' })).toEqual({ t: 'list-error', req: 1, code: 'denied' });
      expect(await x.ask({ t: 'mkdir', req: 1, rel: 'a', batch: 'clip-id-1' })).toEqual({ t: 'list-error', req: 1, code: 'denied' });
      expect(await x.ask({ t: 'tree', req: 1, path: dir })).toEqual({ t: 'list-error', req: 1, code: 'denied' });
      expect(await x.ask({ t: 'download', id: 1, path: '', offer: { id: 'offer-id', index: 0 } })).toEqual({ t: 'file-error', id: 1, code: 'denied' });
    }
    expect(folders()).toEqual([]);
  });

  it('cannot bury the PC in chat messages', () => {
    vi.useFakeTimers();
    try {
      const { s, chats } = session();
      const say = (n: number) => { for (let i = 0; i < n; i++) s.frame('control', JSON.stringify({ t: 'chat', text: `${i}`, at: 0 })); };
      say(5);
      expect(chats).toEqual(['0', '1', '2', '3', '4']);
      say(1000);
      expect(chats.length).toBeLessThanOrEqual(20);
      vi.advanceTimersByTime(10_000);
      say(5);
      expect(chats.slice(-5)).toEqual(['0', '1', '2', '3', '4']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gets printed documents while it may print, whatever else it may', async () => {
    const pdf = file('p.pdf', '%PDF-');
    const offer: Offer = { id: 'print-id', kind: 'print', name: '列印.pdf', size: 5, items: [{ rel: '列印.pdf', size: 5, dir: false }] };
    expect(session(['clip', 'print'], ['print']).s.offerPrint(offer, pdf)).toBe(false);
    expect(session(['clip']).s.offerPrint(offer, pdf)).toBe(false);
    const x = session(['clip', 'print'], ['files', 'clipboard']);
    expect(x.s.offerPrint(offer, pdf)).toBe(true);
    const get = { t: 'download', id: 1, path: '', offer: { id: offer.id, index: 0 } };
    await x.ask(get);
    await vi.waitFor(() => expect(x.files.map((m) => m.t)).toEqual(['file-start', 'file-end']));
    x.s.setPermission('print', false);
    expect(await x.ask({ ...get, id: 2 })).toMatchObject({ t: 'file-error', code: 'denied' });
    x.s.setPermission('print', true);
    x.s.printGone(offer.id);
    expect(x.said.map((m) => m.t).filter((t) => t.startsWith('offer'))).toEqual(['offer', 'offer-gone']);
    expect(await x.ask({ ...get, id: 3 })).toMatchObject({ t: 'file-error' });
  });
});

it('empties the folder of an earlier run', async () => {
  file('clip/old/x');
  const again = new ClipFolders(root);
  const made = await again.make();
  expect(folders()).toEqual([path.basename(made)]);
  await again.remove(dir);
  expect(fs.existsSync(dir)).toBe(true);
});
