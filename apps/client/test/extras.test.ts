import {
  AUTO_CLIP_BYTES, FEATURES, PERMISSION_KEYS, TOMBSTONE_MS, bookId, formatSyncKey, openBook, parseSyncKey, randomToken, sealBook, syncLink,
  type ControlFromClient, type Offer, type Permissions, type WakeInfo,
} from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBook } from '../demo/book.ts';
import { FakeHost, type FakeHostOptions } from '../demo/fake-host.ts';
import { Pen, type DrawMessage } from '../src/input/pen.ts';
import { AppStorage, type KeyValue } from '../src/lib/storage.ts';
import { BookSync } from '../src/session/book.ts';
import { SlowWatch, StatsReader } from '../src/session/stats.ts';
import { ClipLink, MAX_PRINT_BYTES, type ClipState } from '../src/session/clip.ts';
import { SessionController, type Phase, type Platform } from '../src/session/controller.ts';
import type { FileManager } from '../src/session/files.ts';
import { FakePeer } from './peer.ts';

const memory = (): KeyValue & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, v) => void (v === null ? map.delete(k) : map.set(k, v)) };
};
const all = (patch: Partial<Permissions> = {}) => ({ ...Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])), ...patch }) as Permissions;
const WAKE: WakeInfo = { macs: ['02:00:00:00:00:01'], broadcasts: ['192.168.1.255'], key: randomToken(32) };
const nap = (ms = 10) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  FakePeer.all = [];
  vi.stubGlobal('MediaStream', class {
    addTrack() {}
  });
  vi.stubGlobal('document', { visibilityState: 'visible' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function rig(o: FakeHostOptions = {}, platform: Partial<Platform> = {}) {
  const host = new FakeHost(o);
  const storage = new AppStorage(memory(), memory());
  const c = new SessionController({
    storage, clientName: 'iPhone', platform: () => ({ clipArrived: () => {}, printArrived: () => {}, ...platform }),
    deps: { openSocket: () => host.openSocket(), createPeer: () => new FakePeer() as unknown as RTCPeerConnection },
  });
  const phase = (p: Phase) => vi.waitFor(() => expect(c.state().phase).toBe(p), { timeout: 4000, interval: 5 });
  const peer = (n = 1) =>
    vi.waitFor(() => (expect(host.received.filter((m) => m.t === 'sdp')).toHaveLength(n), FakePeer.all[n - 1]!), { timeout: 4000, interval: 5 });
  const connected = async (welcome: object = { features: [...FEATURES], permissions: all() }) => {
    c.connect('123456789', 'correct');
    const pc = await peer();
    pc.open(welcome);
    return pc;
  };
  return { host, storage, c, phase, peer, connected };
}

describe('the code of the authenticator app', () => {
  it('asks again after a wrong one, on the same connection', async () => {
    const r = rig({ code: '123456' });
    r.c.connect('123456789', 'correct');
    await r.phase('code');
    expect(r.c.state().error).toBeNull();
    r.c.submitCode('111111');
    await vi.waitFor(() => expect(r.c.state()).toMatchObject({ phase: 'code', error: 'wrong-code' }));
    r.c.submitCode('123456');
    (await r.peer()).open();
    expect(r.c.state()).toMatchObject({ phase: 'connected', verified: true });
    expect(r.host.connects).toBe(1);
    // The code itself never leaves this device.
    expect(JSON.stringify(r.host.received)).not.toContain('123456"');
    r.c.disconnect();
  });
  it('is never asked for by a PC that cannot prove it knows the password', async () => {
    const r = rig({ code: '123456' });
    const relay = r.host.relay.bind(r.host);
    r.host.relay = (m) => relay(m.t === 'auth-code' ? { ...m, mac: 'A'.repeat(43) } : m);
    r.c.connect('123456789', 'correct');
    await r.phase('ended');
    expect(r.c.state().error).toBe('host-unverified');
  });
  it('goes back to the password when the PC has stopped waiting', async () => {
    const r = rig({ code: '123456' });
    r.c.connect('123456789', 'correct');
    await r.phase('code');
    r.host.dropSocket();
    await r.phase('auth');
    expect(r.c.state().error).toBe('auth:timeout');
    r.c.submitCode('123456');
    expect(r.c.state().phase).toBe('auth');
    r.c.disconnect();
  });
});

describe('features', () => {
  it('sends a PC of 2.0 nothing that it does not know', async () => {
    const r = rig({}, { tunnel: tunnelBridge().bridge });
    const pc = await r.connected({});
    expect(r.c.state()).toMatchObject({ phase: 'connected', people: [], quality: 'balanced' });
    expect(r.c.state().features.size).toBe(0);
    for (const f of FEATURES) expect(r.c.can(f)).toBe(false);
    r.c.startRecording();
    expect(pc.control.sent.map((m) => m.t)).toEqual(['ping']);
    r.c.disconnect();
  });
  it('says only what works here, and uses only what both sides have', async () => {
    const r = rig();
    await r.connected({ features: ['record', 'tunnel', 'draw', 'something-new'], permissions: all({ draw: false }) });
    const hello = r.host.received.find((m) => m.t === 'hello') as { features: string[] };
    for (const f of ['record', 'tunnel']) expect(hello.features).not.toContain(f);
    expect([...r.c.state().features]).toEqual(['draw']);
    expect([r.c.can('draw'), r.c.can('draw', 'draw'), r.c.can('clip')]).toEqual([true, false, false]);
    r.c.disconnect();
  });
  it('chooses the automatic quality, but not over a choice of the user', async () => {
    const r = rig();
    const pc = await r.connected();
    expect(pc.control.sent).toContainEqual({ t: 'set-quality', quality: 'auto' });
    r.c.setQuality('sharp');
    pc.control.deliver({ t: 'token', token: [...r.host.o.tokens][0] ?? r.host.addToken(), expiresAt: null, persistent: false });
    pc.control.onclose!();
    const again = await r.peer(2);
    again.open({ features: [...FEATURES], permissions: all() });
    expect(again.control.sent).toContainEqual({ t: 'set-quality', quality: 'sharp' });
    r.c.disconnect();
  });
  it('says that it is behind when pictures pile up, and only then', () => {
    const watch = new SlowWatch();
    const s = (waitMs: number | null, fps: number | null = 15) => watch.add({ rttMs: 1, fps, kbps: 1, width: 1, height: 1, codec: 'H264', relayed: false, lan: false, waitMs, hardware: null });
    expect([s(900), s(80), s(900), s(1800), s(2700), s(3600), s(60), s(null), s(900, null), watch.add(null)]).toEqual(
      [null, null, null, 15, null, 15, null, null, null, null]);
  });
  it('measures how long pictures wait, for two askers alike', async () => {
    let row = {};
    const pc = { getStats: async () => new Map([['v', { id: 'v', type: 'inbound-rtp', kind: 'video', ...row }]]) } as unknown as RTCPeerConnection;
    const reader = new StatsReader();
    const at = (timestamp: number, jitterBufferDelay: number, jitterBufferEmittedCount: number) => {
      row = { timestamp, jitterBufferDelay, jitterBufferEmittedCount, bytesReceived: timestamp, framesPerSecond: 20 };
      return reader.read(pc).then((x) => x.waitMs);
    };
    expect([await at(1000, 1, 100), await at(2000, 11, 120), await at(2100, 99, 121), await at(3000, 12, 140), await at(4000, 12, 140)]).toEqual([null, 500, 500, 50, null]);
  });
  it('tells about people who come, not about those who were there', async () => {
    const r = rig();
    const pc = await r.connected();
    const [me, a, b] = ['me', 'aa', 'bb'].map((id) => ({ id, name: `裝置 ${id}`, input: true, recording: false }));
    pc.control.deliver({ t: 'people', you: 'me', people: [me, a] });
    expect(r.c.state().toasts).toEqual([]);
    pc.control.deliver({ t: 'people', you: 'me', people: [me, { ...a, recording: true }, b] });
    expect(r.c.state().toasts.at(-1)!.text).toBe('裝置 aa 開始錄影');
    expect(r.c.state()).toMatchObject({ you: 'me', people: { length: 3 } });
    r.c.disconnect();
  });
  it('comes back at once when Windows has been signed in to', async () => {
    const r = rig();
    const pc = await r.connected();
    pc.control.deliver({ t: 'desk', where: 'login', service: true });
    expect(r.c.state().desk).toEqual({ where: 'login', service: true });
    pc.control.deliver({ t: 'token', token: r.host.addToken(), expiresAt: null, persistent: false });
    pc.control.deliver({ t: 'bye', reason: 'handoff' });
    expect(r.c.state()).toMatchObject({ phase: 'reconnecting', handoff: true });
    const t = Date.now();
    (await r.peer(2)).open({ features: [...FEATURES], permissions: all() });
    expect(Date.now() - t).toBeLessThan(300);
    expect(r.c.state()).toMatchObject({ phase: 'connected', handoff: false, desk: { where: 'user' } });
    r.c.disconnect();
  });
  it('says that the black screen ended with the connection', async () => {
    const r = rig();
    const pc = await r.connected();
    pc.control.deliver({ t: 'privacy', on: true });
    pc.control.deliver({ t: 'token', token: r.host.addToken(), expiresAt: null, persistent: false });
    pc.control.onclose!();
    (await r.peer(2)).open({ features: [...FEATURES], permissions: all() });
    expect(r.c.state().privacy).toBe(false);
    expect(r.c.state().toasts.at(-1)!.text).toContain('黑屏已解除');
    r.c.disconnect();
  });
  it('announces a recording before it starts, and saves it when the link drops', async () => {
    const stop = vi.fn(async () => {});
    const order: string[] = [];
    const r = rig({}, { record: async () => (order.push('start'), { stop }) });
    const pc = await r.connected();
    pc.ontrack!({ track: { kind: 'video' }, receiver: {} });
    const send = pc.control.send.bind(pc.control);
    pc.control.send = (d) => (order.push(JSON.parse(d).t), send(d));
    r.c.startRecording();
    await vi.waitFor(() => expect(r.c.state().recording).not.toBeNull());
    expect(order).toEqual(['recording', 'start']);
    pc.control.onclose!();
    expect(r.c.state().recording).toBeNull();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    r.c.disconnect();
  });
  it('stops a recording that is no longer allowed', async () => {
    const stop = vi.fn(async () => {});
    const r = rig({}, { record: async () => ({ stop }) });
    const pc = await r.connected();
    pc.ontrack!({ track: { kind: 'video' }, receiver: {} });
    r.c.startRecording();
    await vi.waitFor(() => expect(r.c.state().recording).not.toBeNull());
    pc.control.deliver({ t: 'permissions', permissions: all({ record: false }) });
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(pc.control.sent.at(-1)).toEqual({ t: 'recording', on: false });
    r.c.disconnect();
  });
  it('also stops one that has not begun yet', async () => {
    const stop = vi.fn(async () => {});
    let begin!: (r: { stop: typeof stop }) => void;
    const r = rig({}, { record: () => new Promise((resolve) => (begin = resolve)) });
    const pc = await r.connected();
    pc.ontrack!({ track: { kind: 'video' }, receiver: {} });
    r.c.startRecording();
    pc.control.deliver({ t: 'permissions', permissions: all({ record: false }) });
    begin({ stop });
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(r.c.state().recording).toBeNull();
    expect(pc.control.sent.at(-1)).toEqual({ t: 'recording', on: false });
    r.c.disconnect();
  });
  it('never lets a message push out something that waits to be saved', async () => {
    const r = rig();
    r.c.toast('錄影完成', { stay: true, key: 'record 1' });
    for (let i = 0; i < 5; i++) r.c.toast(`文件 ${i}`, { stay: true, key: `print ${i}` });
    for (let i = 0; i < 5; i++) r.c.toast(`訊息 ${i}`);
    expect(r.c.state().toasts.map((t) => t.text)).toContain('錄影完成');
    expect(r.c.state().toasts.filter((t) => !t.stay)).toHaveLength(2);
  });
});

describe('waking a computer up', () => {
  const asleep = (o: FakeHostOptions, platform: Partial<Platform> = {}) => {
    const r = rig({ refuse: 'host-offline', ...o }, platform);
    r.storage.touchHost('123456789', '書房');
    r.storage.updateHost('123456789', { wake: WAKE });
    return r;
  };
  it('remembers what the PC says about waking it', async () => {
    const r = rig();
    const pc = await r.connected();
    expect(r.c.canWake).toBe(false);
    pc.control.deliver({ t: 'wake', wake: WAKE });
    expect(r.c.canWake).toBe(true);
    r.c.disconnect();
  });
  it('asks the neighbours and tries until it answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const r = asleep({ helpers: 2, acceptDelayMs: 1000 });
    r.c.wake('123456789');
    expect(r.c.state().phase).toBe('waking');
    await vi.advanceTimersByTimeAsync(3100);
    expect(r.host.wakes).toBe(1);
    expect(r.c.state().phase).toBe('waking');
    await vi.advanceTimersByTimeAsync(4000);
    // There is no stored login, so it ends at the form.
    expect(r.c.state()).toMatchObject({ phase: 'auth', error: null });
    r.c.disconnect();
  });
  it('gives up when nobody is near, unless this device is', async () => {
    const r = asleep({});
    r.c.wake('123456789');
    await r.phase('ended');
    expect(r.c.state().error).toBe('signal:no-helper');
    const wakeNearby = vi.fn(async () => {});
    const near = asleep({}, { wakeNearby });
    near.c.wake('123456789');
    await nap(30);
    expect(wakeNearby).toHaveBeenCalledOnce();
    expect(near.c.state().phase).toBe('waking');
    near.c.disconnect();
  });
  it('gives up after a minute and a half, within the limit of the server', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const r = asleep({ helpers: 1, acceptDelayMs: 1e6 });
    r.c.wake('123456789');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.host.connects).toBeLessThanOrEqual(19);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(r.c.state()).toMatchObject({ phase: 'ended', error: 'wake-failed' });
  });
});

describe('clipboard with pictures and files', () => {
  const clipRig = (auto = true) => {
    const s = { sent: [] as ControlFromClient[], states: [] as ClipState[], arrived: [] as string[], printed: [] as string[], cancelled: [] as number[], auto };
    let n = 0;
    const jobs: { id: number; limit?: number; resolve(v: { blob: Blob } | null): void }[] = [];
    const job = (_what?: unknown, _into?: unknown, limit?: unknown) => {
      const id = ++n;
      let resolve!: (v: { blob: Blob } | null) => void;
      const done = new Promise<{ blob: Blob } | null>((r) => (resolve = r));
      jobs.push({ id, resolve, ...(typeof limit === 'number' ? { limit } : {}) });
      return { id, done };
    };
    const files = { fetchOffer: job, uploadClip: job, cancel: (id: number) => (s.cancelled.push(id), jobs.find((j) => j.id === id)?.resolve(null)) } as unknown as FileManager;
    const link = new ClipLink({
      files, send: (m) => (s.sent.push(m), true), changed: (x) => s.states.push(x), auto: () => (s.auto ? AUTO_CLIP_BYTES : 0),
      arrived: (o) => s.arrived.push(`${o.offer.id} ${o.step}`), printed: (o) => s.printed.push(o.id), printGone: () => {},
    });
    const finish = async (i: number, ok = true) => (jobs[i]!.resolve(ok ? { blob: new Blob() } : null), await nap());
    return { s, link, jobs, finish };
  };
  const offer = (id: string, o: Partial<Offer> = {}): Offer => ({ id, kind: 'image', name: 'x.png', size: 9, items: [{ rel: 'x.png', size: 9, dir: false }], ...o });

  it('fetches what is small by itself, and nothing else', async () => {
    const { s, link, jobs, finish } = clipRig();
    link.onOffer(offer('one'));
    await finish(0);
    expect(s.arrived).toEqual(['one ready']);
    link.onOffer(offer('two', { kind: 'files' }));
    await finish(1);
    link.onOffer(offer('big', { size: 50_000_000 }));
    s.auto = false;
    link.onOffer(offer('off'));
    expect(jobs).toHaveLength(2);
    expect(s.arrived.slice(1)).toEqual(['two ready', 'big there', 'off there']);
  });
  it('sets a limit for what comes without asking, and none for what the user wants', async () => {
    const { s, link, jobs } = clipRig();
    link.onOffer(offer('one'));
    link.onOffer(offer('doc', { kind: 'print' }));
    s.auto = false;
    link.onOffer(offer('two'));
    void link.fetch();
    expect(jobs.map((j) => j.limit)).toEqual([AUTO_CLIP_BYTES, MAX_PRINT_BYTES, undefined]);
  });
  it('drops what is on its way when something else has been copied', async () => {
    const { s, link, finish } = clipRig();
    link.onOffer(offer('one'));
    link.onOffer(offer('two'));
    expect(s.cancelled).toEqual([1]);
    await finish(1);
    expect(s.arrived).toEqual(['two ready']);
    link.onGone('two');
    expect(link.state.offer?.step).toBe('ready');
  });
  it('fetches a printed document once, however often it is offered', async () => {
    const { s, link, jobs, finish } = clipRig();
    link.onOffer(offer('doc', { kind: 'print' }));
    link.onOffer(offer('doc', { kind: 'print' }));
    await finish(0);
    link.onOffer(offer('doc', { kind: 'print' }));
    expect(jobs).toHaveLength(1);
    expect(s.printed).toEqual(['doc']);
  });
  it('puts files there: upload, commit, answer', async () => {
    const { s, link, finish } = clipRig();
    const done = link.put('files', 'a', []);
    await finish(0);
    const { id } = s.sent[0] as { id: string };
    expect(s.sent).toEqual([{ t: 'clip-set', id, kind: 'files' }]);
    link.onDone('someone-else', true);
    expect(link.state.sending).not.toBeNull();
    link.onDone(id, true);
    expect(await done).toBe(true);
    const refused = link.put('files', 'a', []);
    await finish(1);
    link.onDone((s.sent[1] as { id: string }).id, false);
    expect(await refused).toBe(false);
  });
  it('knows a cancelled one from a failed one', async () => {
    const { s, link, finish } = clipRig();
    const first = link.put('files', 'a', []);
    const second = link.put('files', 'b', []);
    expect(await first).toBeNull();
    await finish(1, false);
    expect(await second).toBe(false);
    expect(s.sent).toEqual([]);
  });
});

describe('strokes on the shared screen', () => {
  const penRig = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = { now: 0, sent: [] as DrawMessage[] };
    const pen = new Pen({ color: '#e5352b', width: 0.005 }, (m) => s.sent.push(m), () => s.now);
    return { s, pen };
  };
  it('sends points in batches that belong together, and ends the stroke', () => {
    const { s, pen } = penRig();
    pen.down(0.1, 0.1);
    pen.move(0.2, 0.2);
    pen.move(0.2, 0.2);
    vi.advanceTimersByTime(50);
    pen.move(1.5, -3);
    pen.up();
    expect(s.sent).toMatchObject([{ points: [0.1, 0.1, 0.2, 0.2], end: false }, { points: [1, 0], end: true }]);
    expect((s.sent[0] as { id: number }).id).toBe((s.sent[1] as { id: number }).id);
    pen.down(0, 0);
    pen.up();
    expect((s.sent[2] as { id: number }).id).not.toBe((s.sent[0] as { id: number }).id);
  });
  it('never sends more numbers than the PC accepts', () => {
    const { s, pen } = penRig();
    pen.down(0, 0);
    for (let i = 1; i <= 1000; i++) pen.move(i / 1000, 0.5);
    pen.up();
    const sizes = s.sent.map((m) => (m as { points: number[] }).points.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(400);
    expect(sizes.reduce((a, b) => a + b)).toBe(2002);
  });
  it('takes a stroke back that turns out to be two fingers', () => {
    const { s, pen } = penRig();
    pen.down(0.1, 0.1);
    pen.cancel();
    vi.advanceTimersByTime(100);
    expect(s.sent).toEqual([]);
    pen.down(0.1, 0.1);
    vi.advanceTimersByTime(50);
    pen.cancel();
    expect(s.sent.map((m) => m.t)).toEqual(['draw', 'draw', 'draw-undo']);
    expect(pen.echo(1000)).toEqual([]);
  });
  it('echoes only what the video cannot show yet, without a gap', () => {
    const { s, pen } = penRig();
    pen.down(0, 0);
    for (let i = 1; i <= 10; i++) ((s.now = i * 100), pen.move(i / 10, 0));
    expect(pen.echo(250)[0]!.points.map((p) => p.x)).toEqual([0.7, 0.8, 0.9, 1]);
    pen.up();
    s.now = 5000;
    expect(pen.echo(250)).toEqual([]);
  });
});

describe('address book', () => {
  const ORIGIN = 'https://desk.example.com';
  const setup = () => {
    const server = fakeBook();
    const s = { down: false };
    const device = (names: Record<string, string> = {}) => {
      const kv = memory();
      const storage = new AppStorage(kv, memory());
      for (const [id, name] of Object.entries(names)) storage.touchHost(id, name);
      const fetch = (async (url: string, init?: RequestInit) => {
        if (s.down) throw new TypeError('offline');
        return server.answer(url, init);
      }) as typeof globalThis.fetch;
      const book = new BookSync({ kv, storage, origin: ORIGIN, fetch });
      return { kv, storage, book, ids: () => storage.hosts().map((h) => h.id).sort() };
    };
    return { ...server, s, device };
  };
  it('brings two devices together, edits and deletions included, and shows the server nothing', async () => {
    const { device, books } = setup();
    const a = device({ 100000001: '書房' });
    const b = device({ 100000002: '辦公室' });
    await a.book.create();
    await b.book.join(a.book.state().link!);
    await a.book.sync();
    expect(a.ids()).toEqual(['100000001', '100000002']);
    expect(b.ids()).toEqual(a.ids());
    await nap(2);
    b.storage.updateHost('100000001', { alias: '老家', favorite: true });
    b.storage.removeHost('100000002');
    await b.book.sync();
    await a.book.sync();
    expect(a.storage.hosts()).toMatchObject([{ id: '100000001', alias: '老家', favorite: true }]);
    const [stored] = books.values();
    expect(Buffer.from(stored!.data).toString('latin1')).not.toMatch(/100000001|hostId/);
  });
  it('takes the names of the others when it joins, although it connected later', async () => {
    const { device } = setup();
    const a = device({ 100000001: '書房' });
    a.storage.updateHost('100000001', { alias: '老家', favorite: true });
    await a.book.create();
    await nap(2);
    const b = device({ 100000001: '書房', 100000002: '辦公室' });
    await b.book.join(a.book.state().key!);
    await a.book.sync();
    for (const d of [a, b]) {
      expect(d.ids()).toEqual(['100000001', '100000002']);
      expect(d.storage.hosts().find((h) => h.id === '100000001')).toMatchObject({ alias: '老家', favorite: true });
    }
  });
  it('still knows how to wake a computer when the others do not', async () => {
    const { device } = setup();
    const wake = { macs: ['aa:bb:cc:dd:ee:ff'], broadcasts: [], key: 'k'.repeat(43) };
    const a = device({ 100000001: '書房' });
    const b = device({ 100000001: '書房' });
    b.storage.updateHost('100000001', { wake });
    await nap(2);
    a.storage.updateHost('100000001', { alias: '老家' });
    await a.book.create();
    await b.book.join(a.book.state().key!);
    await b.book.sync();
    await a.book.sync();
    for (const d of [a, b]) expect(d.storage.hosts()).toMatchObject([{ alias: '老家', wake }]);
  });
  it('lets the last edit win although the clock of the other device is ahead', async () => {
    const { device } = setup();
    const a = device({ 100000001: '書房', 100000002: '辦公室' });
    const real = Date.now;
    const ahead = vi.spyOn(Date, 'now').mockImplementation(() => real() + 3_600_000);
    a.storage.updateHost('100000001', { alias: '錯字' });
    a.storage.updateHost('100000002', { alias: '舊的' });
    ahead.mockRestore();
    await a.book.create();
    const b = device();
    await b.book.join(a.book.state().key!);
    b.storage.updateHost('100000001', { alias: '老家' });
    b.storage.removeHost('100000002');
    await b.book.sync();
    await a.book.sync();
    for (const d of [a, b]) expect(d.storage.hosts()).toMatchObject([{ id: '100000001', alias: '老家' }]);
  });
  it('keeps a long list when it stops', async () => {
    const { device } = setup();
    const a = device();
    await a.book.create();
    for (let i = 0; i < 30; i++) a.storage.touchHost(String(100000001 + i), 'x');
    a.book.stop();
    a.storage.updateHost('100000001', { alias: 'erster' });
    expect(a.ids()).toHaveLength(30);
    a.storage.updateHost('100000002', { favorite: true });
    for (let i = 0; i < 5; i++) a.storage.touchHost(String(200000001 + i), 'x');
    expect(a.ids()).toHaveLength(30);
  });
  it('merges again when another device was faster', async () => {
    const { device, books } = setup();
    const a = device({ 100000001: 'a' });
    await a.book.create();
    const key = parseSyncKey(a.book.state().key!)!;
    const entry = books.get(bookId(key))!;
    const real = entry.rev;
    a.storage.touchHost('100000003', 'c');
    // The revision moves between reading and writing, once.
    let reads = 0;
    Object.defineProperty(entry, 'rev', { get: () => (reads++ === 0 ? real : real + 1), configurable: true });
    await a.book.sync();
    expect(a.book.state().error).toBeNull();
    expect(openBook(key, books.get(bookId(key))!.data)!.map((i) => i.hostId)).toEqual(['100000001', '100000003']);
  });
  it('refuses codes that are wrong, unknown or from another server, and keeps the list', async () => {
    const { device } = setup();
    const a = device({ 100000001: 'a' });
    const key = crypto.getRandomValues(new Uint8Array(20));
    for (const [text, error] of [['ABCD', 'bad-key'], [syncLink('https://other.example', key), 'other-server'], [formatSyncKey(key), 'not-found']] as const) {
      await a.book.join(text);
      expect(a.book.state()).toMatchObject({ key: null, error });
    }
    expect(a.ids()).toEqual(['100000001']);
  });
  it('leaves the list alone when the data is damaged, and does not write over it', async () => {
    const { device, books } = setup();
    const a = device({ 100000001: 'a' });
    await a.book.create();
    const [stored] = books.values();
    stored!.data[20]! ^= 1;
    a.storage.touchHost('100000002', 'b');
    await a.book.sync();
    expect(a.book.state().error).toBe('damaged');
    expect(stored!.rev).toBe(1);
    expect(a.ids()).toHaveLength(2);
  });
  it('stops everywhere when the book was erased, without bringing it back', async () => {
    const { device, books } = setup();
    const a = device({ 100000001: 'a' });
    const b = device();
    await a.book.create();
    await b.book.join(a.book.state().key!);
    await a.book.erase();
    expect(a.book.state()).toMatchObject({ key: null, error: null });
    await b.book.sync();
    expect(b.book.state()).toMatchObject({ key: null, error: 'gone' });
    expect(books.size).toBe(0);
    expect(b.ids()).toEqual(['100000001']);
  });
  it('sends edits made without a connection later', async () => {
    const { device, s } = setup();
    const a = device({ 100000001: 'a' });
    const b = device();
    await a.book.create();
    await b.book.join(a.book.state().key!);
    s.down = true;
    a.storage.removeHost('100000001');
    a.storage.touchHost('100000009', 'neu');
    await a.book.sync();
    expect(a.book.state()).toMatchObject({ error: 'offline', key: expect.any(String) });
    s.down = false;
    await a.book.sync();
    await b.book.sync();
    expect(b.ids()).toEqual(['100000009']);
  });
  it('keeps computers of other servers in the book, but not on the screen', async () => {
    const { device, answer } = setup();
    const key = crypto.getRandomValues(new Uint8Array(20));
    const other = { hostId: '200000001', server: 'https://other.example', name: 'x', alias: '', favorite: false, editedAt: Date.now() };
    const old = { ...other, hostId: '200000002', deleted: true as const, editedAt: Date.now() - TOMBSTONE_MS - 1 };
    const { bookAuth, BOOK_PATH } = await import('@jrydesk/protocol');
    const url = `${ORIGIN}${BOOK_PATH}${bookId(key)}`;
    const headers = { Authorization: `Bearer ${bookAuth(key)}` };
    await answer(url, { method: 'PUT', headers: { ...headers, 'If-Match': '"0"' }, body: sealBook(key, [other, old]) as Uint8Array<ArrayBuffer> });
    const a = device({ 100000001: 'a' });
    await a.book.join(formatSyncKey(key));
    expect(a.ids()).toEqual(['100000001']);
    const data = openBook(key, new Uint8Array(await (await answer(url, { headers })).arrayBuffer()))!;
    expect(data.map((i) => i.hostId)).toEqual(['100000001', '200000001']);
  });
});

function tunnelBridge() {
  return { bridge: { rules: async () => [], saveRules: async () => {}, listen: async () => 'ok' as const, unlisten: async () => {}, onEvent: () => {}, credit: async () => {}, write: async () => {}, end: async () => {}, close: async () => {} } };
}
