import { FEATURES, PERMISSION_KEYS, STATUS_PATH, formatLicence, formatSyncKey, newSyncKey, presenceProof, randomToken, type Permissions } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LICENCE, fakeAccounts } from '../demo/account.ts';
import { fakeBook } from '../demo/book.ts';
import { FakeHost } from '../demo/fake-host.ts';
import { AppStorage, KEYS, type KeyValue } from '../src/lib/storage.ts';
import { Account, isOut } from '../src/session/account.ts';
import { BookSync } from '../src/session/book.ts';
import { SessionController, type Platform } from '../src/session/controller.ts';
import { endedText, failureText } from '../src/session/failures.ts';
import { Presence } from '../src/session/presence.ts';
import { StatsReader } from '../src/session/stats.ts';
import { FakePeer } from './peer.ts';

const ORIGIN = 'https://desk.example.com';
const memory = (): KeyValue & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, v) => void (v === null ? map.delete(k) : map.set(k, v)) };
};
const permissions = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])) as Permissions;

let page: { visibilityState: string; seen?: () => void; addEventListener(name: string, fn: () => void): void; removeEventListener(): void };
beforeEach(() => {
  FakePeer.all = [];
  vi.stubGlobal('MediaStream', class {
    addTrack() {}
  });
  page = { visibilityState: 'visible', addEventListener: (_n, fn) => void (page.seen = fn), removeEventListener: () => void delete page.seen };
  vi.stubGlobal('document', page);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('account', () => {
  const rig = (o: Parameters<typeof fakeAccounts>[0] = {}) => {
    const { server, answer } = fakeAccounts(o);
    const [local, session, left] = [memory(), memory(), [] as string[]];
    const net = { down: false };
    const fetch = (async (url: string, init?: RequestInit) => {
      if (net.down) throw new TypeError('offline');
      return answer(url, init);
    }) as typeof globalThis.fetch;
    // As after a reload: only the two storages stay.
    const load = () => new Account({ local, session, origin: ORIGIN, device: () => ({ id: 'device-0123456789', name: 'iPhone', kind: 'web' }), open: (url) => void left.push(url), fetch });
    const google = (url: string) => {
      const q = new URL(url).searchParams;
      const code = randomToken(32);
      server.codes.set(code, q.get('challenge')!);
      return `#code=${code}&state=${q.get('state')}`;
    };
    return { server, local, session, left, net, load, google };
  };

  it('signs in by leaving the page, and stays signed in', async () => {
    const r = rig();
    const before = r.load();
    await before.refresh(true);
    before.signIn();
    expect(r.left[0]).toMatch(/^https:\/\/desk\.example\.com\/.*redirect=web/);
    // What proves that it was this browser does not travel with the address.
    const { verifier } = JSON.parse(r.session.get(KEYS.signIn)!) as { verifier: string };
    expect(r.left[0]).not.toContain(verifier);
    const a = r.load();
    await a.start(r.google(r.left[0]!));
    expect(a.state()).toMatchObject({ signedIn: true, shown: true, error: null, me: { plan: 'free', account: { name: '林小雨' } } });
    expect(r.session.map.size).toBe(0);
    const later = r.load();
    expect(later.state()).toMatchObject({ signedIn: true, me: null });
    expect(await later.badge()).toBe(a.state().me!.badge);
  });
  it('is still signed in after Safari has emptied its storage', async () => {
    const r = rig({ info: { signIn: true, limits: true, guests: false } });
    const pass = randomToken(32);
    r.server.passes.set(pass, { account: true, licence: false });
    r.server.cookie = pass;
    const a = r.load();
    // Whoever connects at once has to wait for that, and nobody hears of being signed out.
    const outs: boolean[] = [];
    a.subscribe(() => outs.push(isOut(a.state())));
    void a.start(null);
    expect(await a.passForServer()).toBe(pass);
    expect(a.state()).toMatchObject({ signedIn: true, me: { account: { name: '林小雨' } } });
    expect(outs.at(-1)).toBe(false);
    await a.signOut();
    // Once is enough: signed out means signed out.
    r.server.passes.set(pass, { account: true, licence: false });
    await a.refresh(true);
    expect(a.state().signedIn).toBe(false);
    expect(await a.passForServer()).toBeNull();
  });
  it('takes no answer that it has not asked for', async () => {
    const r = rig();
    const code = randomToken(32);
    r.server.codes.set(code, '');
    const a = r.load();
    await a.start(`#code=${code}&state=${randomToken(32)}`);
    expect(a.state()).toMatchObject({ signedIn: false, shown: false });
    a.signIn();
    const b = r.load();
    await b.start(`#code=${code}&state=${randomToken(32)}`);
    expect(b.state()).toMatchObject({ signedIn: false, error: 'expired' });
    expect(r.server.calls).not.toContain('POST /token');
  });
  it('says when the sign-in was cancelled', async () => {
    const r = rig();
    r.load().signIn();
    const a = r.load();
    await a.start(`#error=cancelled&state=${new URL(r.left[0]!).searchParams.get('state')}`);
    expect(a.state()).toMatchObject({ shown: true, error: 'cancelled', signedIn: false });
  });
  it('takes a licence without an account, and gives it back', async () => {
    const r = rig({ info: { signIn: false, limits: true, guests: true } });
    const a = r.load();
    expect(await a.activate('nonsense')).toBe(false);
    expect(a.state().error).toBe('licence-unknown');
    expect(await a.activate(formatLicence(LICENCE).toLowerCase())).toBe(true);
    expect(a.state()).toMatchObject({ signedIn: true, me: { plan: 'paid', account: null, licence: { hint: 'TUVW' } } });
    await a.dropLicence();
    expect(a.state()).toMatchObject({ signedIn: false, me: null });
    expect(r.local.map.size).toBe(0);
  });
  it('deletes the account only after the same person came back from Google once more', async () => {
    const r = rig();
    const before = r.load();
    before.signIn();
    const a = r.load();
    await a.start(r.google(r.left[0]!));
    await a.erase('rain@example.com');
    expect(a.state()).toMatchObject({ signedIn: true, sure: false, error: 'expired' });
    a.confirm();
    const b = r.load();
    await b.start(r.google(r.left[1]!));
    expect(b.state()).toMatchObject({ signedIn: true, shown: true, sure: true, error: null });
    await b.erase('rain@example.com');
    expect(b.state()).toMatchObject({ signedIn: false, sure: false, error: null });
  });
  it('knows a server without accounts, and forgets a pass that was withdrawn', async () => {
    const old = rig({ info: null });
    const a = old.load();
    await a.refresh(true);
    expect(a.state().info).toBeNull();
    const r = rig();
    const b = r.load();
    await b.activate(LICENCE);
    r.server.passes.clear();
    await b.refresh(true);
    expect(b.state()).toMatchObject({ signedIn: false, me: null, error: null });
    expect(r.local.map.size).toBe(0);
  });
  it('stays signed in while the server cannot be reached', async () => {
    const r = rig();
    const a = r.load();
    await a.activate(LICENCE);
    r.net.down = true;
    await a.refresh(true);
    expect(a.state()).toMatchObject({ signedIn: true, error: null });
    await a.signOut();
    expect(a.state()).toMatchObject({ signedIn: true, error: 'unreachable', busy: false });
  });
  it('lists the devices and signs one out', async () => {
    const r = rig();
    const a = r.load();
    await a.activate(LICENCE);
    await a.loadDevices();
    const other = a.state().devices!.find((d) => !d.current)!;
    await a.dropDevice(other.id);
    expect(a.state().devices!.some((d) => d.id === other.id)).toBe(false);
    expect(r.server.devices).toHaveLength(2);
  });
});

describe('address book of an account', () => {
  const setup = () => {
    const { answer, books } = fakeBook();
    const device = (id: string, name: string) => {
      const kv = memory();
      const storage = new AppStorage(kv, memory());
      storage.touchHost(id, name);
      return { storage, book: new BookSync({ kv, storage, origin: ORIGIN, fetch: answer as typeof globalThis.fetch }), ids: () => storage.hosts().map((h) => h.id).sort() };
    };
    return { books, device, key: formatSyncKey(newSyncKey()) };
  };
  it('is the same on all devices, and takes along what was synchronised before', async () => {
    const { books, device, key } = setup();
    const [a, b] = [device('100000001', '書房'), device('100000002', '辦公室')];
    await a.book.create();
    await a.book.follow(key);
    await b.book.follow(key);
    await a.book.sync();
    expect(a.ids()).toEqual(['100000001', '100000002']);
    expect(b.ids()).toEqual(a.ids());
    expect(a.book.state()).toMatchObject({ account: true, key });
    expect(books.size).toBe(2);
    // Signed out: the list stays on the device, the other one does not hear of it any more.
    await a.book.follow(null);
    expect(a.book.state().key).toBeNull();
    expect(a.ids()).toHaveLength(2);
  });
  it('leaves a book alone that has nothing to do with an account', async () => {
    const { device } = setup();
    const a = device('100000001', '書房');
    await a.book.create();
    const { key } = a.book.state();
    await a.book.follow(null);
    expect(a.book.state()).toMatchObject({ key, account: false });
  });
});

describe('who is online', () => {
  const rig = () => {
    const { server, answer } = fakeAccounts();
    const storage = new AppStorage(memory(), memory());
    const net = { down: false, asked: 0 };
    const presence = new Presence({
      storage, origin: ORIGIN,
      fetch: (async (url: string, init?: RequestInit) => {
        net.asked++;
        if (net.down) throw new TypeError('offline');
        return answer(url, init);
      }) as typeof globalThis.fetch,
    });
    const known = (id: string, patch: object) => (storage.touchHost(id, id), storage.updateHost(id, patch));
    return { server, storage, presence, net, known };
  };
  const [key, wake] = ['k'.repeat(43), 'w'.repeat(43)];

  it('asks with proofs, never with keys, and leaves out whom it cannot ask about', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.known('100000001', { presence: key });
    r.known('100000002', { wake: { macs: [], broadcasts: [], key: wake } });
    r.known('100000003', {});
    r.server.online.set('100000001', key).set('100000003', key);
    r.presence.watch();
    await vi.advanceTimersByTimeAsync(10);
    expect(Object.fromEntries(r.presence.state())).toEqual({ 100000001: true, 100000002: false });
    expect(r.server.asked[0]!.map((h) => h.proof).sort()).toEqual([presenceProof(key), presenceProof(wake)].sort());
    expect(r.server.calls).toEqual([`POST ${STATUS_PATH}`]);
  });
  it('asks every half minute while somebody looks, less often when it fails', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.known('100000001', { presence: key });
    r.server.online.set('100000001', key);
    const stop = r.presence.watch();
    await vi.advanceTimersByTimeAsync(60_010);
    expect(r.net.asked).toBe(3);
    r.net.down = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(r.presence.state().get('100000001')).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.presence.state().size).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.net.asked).toBe(5);
    page.visibilityState = 'hidden';
    page.seen!();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(r.net.asked).toBe(5);
    page.visibilityState = 'visible';
    r.net.down = false;
    page.seen!();
    await vi.advanceTimersByTimeAsync(10);
    expect(r.presence.state().get('100000001')).toBe(true);
    stop();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(r.net.asked).toBe(6);
  });
});

describe('the limit of the free plan', () => {
  const rig = (platform: Partial<Platform> = {}) => {
    FakePeer.all = [];
    const host = new FakeHost();
    const storage = new AppStorage(memory(), memory());
    const c = new SessionController({
      storage, clientName: 'iPhone', platform: () => ({ clipArrived: () => {}, printArrived: () => {}, ...platform }),
      deps: { openSocket: () => host.openSocket(), createPeer: () => new FakePeer() as unknown as RTCPeerConnection },
    });
    const connected = async (features: string[] = [...FEATURES]) => {
      c.connect('123456789', 'correct');
      const pc = await vi.waitFor(() => (expect(host.received.some((m) => m.t === 'sdp')).toBe(true), FakePeer.all[0]!), { timeout: 4000, interval: 5 });
      pc.open({ features, permissions });
      await new Promise((r) => setTimeout(r));
      return pc;
    };
    const badges = (pc: FakePeer) => pc.control.sent.filter((m) => m.t === 'badge');
    return { c, storage, connected, badges };
  };
  it('shows the badge to computers that know what it is, and again when it is a new one', async () => {
    let badge = `${'a'.repeat(20)}.${'s'.repeat(86)}`;
    const r = rig({ badge: async () => badge });
    const pc = await r.connected();
    expect(r.badges(pc)).toEqual([{ t: 'badge', badge }]);
    await r.c.showBadge();
    expect(r.badges(pc)).toHaveLength(1);
    badge = `${'b'.repeat(20)}.${'s'.repeat(86)}`;
    await r.c.showBadge();
    expect(r.badges(pc)[1]).toEqual({ t: 'badge', badge });
    r.c.disconnect();
    const old = rig({ badge: async () => badge });
    expect(old.badges(await old.connected(['people']))).toEqual([]);
    old.c.disconnect();
  });
  it('gives notice twice, and none when the limit is lifted', async () => {
    const openPlan = vi.fn();
    const r = rig({ openPlan });
    const pc = await r.connected();
    vi.useFakeTimers();
    pc.control.deliver({ t: 'limit', leftMs: 30 * 60_000 });
    expect(r.c.state().endsAt).toBe(Date.now() + 30 * 60_000);
    const texts = () => r.c.state().toasts.map((x) => x.text);
    await vi.advanceTimersByTimeAsync(24 * 60_000);
    expect(texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(texts()).toEqual(['連線在 5 分鐘後結束']);
    r.c.state().toasts[0]!.actions![0]!.run();
    expect(openPlan).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(texts()).toEqual(['連線在 1 分鐘後結束']);
    pc.control.deliver({ t: 'limit', leftMs: null });
    expect(r.c.state()).toMatchObject({ endsAt: null, toasts: [] });
    r.c.disconnect();
  });
  it('ends with a reason and does not come back by itself', async () => {
    const r = rig();
    const pc = await r.connected();
    pc.control.deliver({ t: 'bye', reason: 'time-limit' });
    pc.control.onclose?.();
    await vi.waitFor(() => expect(r.c.state()).toMatchObject({ phase: 'ended', error: 'bye:time-limit' }));
    expect(failureText('bye:time-limit')).toEqual({ title: '免費版一次連線 10 分鐘', hint: 'PD-311' });
  });
  it('keeps the key that tells who is online', async () => {
    const r = rig();
    const pc = await r.connected();
    pc.control.deliver({ t: 'presence', key: 'k'.repeat(43) });
    expect(r.storage.hosts()[0]).toMatchObject({ presence: 'k'.repeat(43) });
    r.c.disconnect();
  });
});

it('tells who decodes the picture, when the browser does', async () => {
  const read = (row: object) =>
    new StatsReader().read({ getStats: async () => new Map([['v', { id: 'v', type: 'inbound-rtp', kind: 'video', timestamp: 1, ...row }]]) } as unknown as RTCPeerConnection).then((s) => s.hardware);
  expect(await Promise.all([
    { powerEfficientDecoder: true, decoderImplementation: 'ExternalDecoder' }, { powerEfficientDecoder: false }, { decoderImplementation: 'FFmpeg' },
    { decoderImplementation: 'D3D11VideoDecoder' }, { decoderImplementation: 'unknown' }, {},
  ].map(read))).toEqual([true, false, false, true, null, null]);
});

it('says that nobody is signed in instead of a mere number', () => {
  expect(endedText('signal:host-offline', true)).toMatchObject({ title: '尚未登入', hint: 'PD-911', signIn: true });
  expect(endedText('signal:host-offline', false)).toMatchObject({ title: '找不到這台電腦', signIn: false, note: '請確認對方已開機、開啟 JRYDesk 並登入。' });
  expect(endedText('bye:closed-by-host', true).signIn).toBe(false);
});
