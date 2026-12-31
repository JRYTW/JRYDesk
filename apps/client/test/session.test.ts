import { randomToken, sdpMac, type PeerFromClient } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHost, type FakeHostOptions } from '../demo/fake-host.ts';
import { AppStorage, type KeyValue } from '../src/lib/storage.ts';
import type { ConnectionDeps } from '../src/session/connection.ts';
import { SessionController, type Phase } from '../src/session/controller.ts';
import { failureText } from '../src/session/failures.ts';
import { FakePeer } from './peer.ts';

const memory = (): KeyValue & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, v) => void (v === null ? map.delete(k) : map.set(k, v)) };
};

let visibility = 'visible';
beforeEach(() => {
  visibility = 'visible';
  FakePeer.all = [];
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('document', { get visibilityState() { return visibility; } });
});
afterEach(() => vi.unstubAllGlobals());

function rig(o: FakeHostOptions = {}) {
  FakePeer.all = [];
  const host = new FakeHost(o);
  const local = memory();
  const session = memory();
  const storage = new AppStorage(local, session);
  const used: unknown[] = [];
  const c = new SessionController({
    storage, clientName: 'iPhone',
    deps: { openSocket: () => host.openSocket(), createPeer: (ice) => (used.push(ice), new FakePeer() as unknown as RTCPeerConnection) },
  });
  const phase = (p: Phase) => vi.waitFor(() => expect(c.state().phase).toBe(p), { timeout: 4000, interval: 5 });
  const peer = async (n = 1) => {
    await vi.waitFor(() => expect(host.received.filter((m) => m.t === 'sdp')).toHaveLength(n), { timeout: 4000, interval: 5 });
    return FakePeer.all[n - 1]!;
  };
  const sentTypes = () => host.received.map((m) => m.t);
  return { host, c, phase, peer, storage, local, session, sentTypes, used };
}
type Rig = ReturnType<typeof rig>;
const dump = (r: Rig) => JSON.stringify([...r.local.map, ...r.session.map]);

describe('login', () => {
  it('uses the relay that the host names after the login', async () => {
    const r = rig();
    const ice = [{ urls: ['turn:t.example'], username: 'u', credential: 'c' }];
    const relay = r.host.relay.bind(r.host);
    r.host.relay = (m) => relay(m.t === 'auth-ok' ? { ...m, iceServers: ice } : m);
    r.c.connect('123456789');
    await r.phase('auth');
    expect(r.used).toEqual([]);
    r.c.submitPassword('correct', false);
    await r.peer();
    expect(r.used).toEqual([ice]);
    r.c.disconnect();
  });

  it('connects with the right password and signs the answer', async () => {
    const r = rig();
    r.c.connect('123456789');
    await r.phase('auth');
    r.c.submitPassword('correct', false);
    const pc = await r.peer();
    const answer = r.host.received.find((m): m is Extract<PeerFromClient, { t: 'sdp' }> => m.t === 'sdp')!;
    expect(answer.mac).toBe(sdpMac(r.host.session!, 'answer', answer.sdp));
    await vi.waitFor(() => expect(r.sentTypes()).toEqual(['hello', 'auth', 'sdp', 'ice']));
    pc.open();
    expect(r.c.state()).toMatchObject({ phase: 'connected', verified: true });
    expect(r.storage.hosts()[0]).toMatchObject({ id: '123456789', name: '書房電腦' });
    expect(dump(r)).not.toContain('correct');
    r.c.disconnect();
  });

  it('lets the user correct a wrong password on the same challenge', async () => {
    const r = rig();
    r.c.connect('123456789', 'wrong');
    await vi.waitFor(() => expect(r.c.state().error).toBe('auth:wrong-credentials'), { timeout: 4000 });
    expect(r.c.state().phase).toBe('auth');
    expect(FakePeer.all).toHaveLength(0);
    r.c.submitPassword('correct', false);
    await r.peer();
    expect(r.host.connects).toBe(1);
    r.c.disconnect();
  });

  it('aborts when the host cannot prove it knows the password', async () => {
    const r = rig({ forgeProof: true });
    r.c.connect('123456789', 'my-secret');
    await r.phase('ended');
    expect(r.c.state().error).toBe('host-unverified');
    expect(FakePeer.all).toHaveLength(0);
    expect(r.sentTypes()).toEqual(['hello', 'auth']);
    expect(JSON.stringify(r.host.received)).not.toContain('my-secret');
  });

  it('aborts when an impostor accepts a password login with an empty proof', async () => {
    const r = rig();
    const relay = r.host.relay.bind(r.host);
    r.host.relay = (m) => relay(m.t === 'auth-fail' ? { t: 'auth-ok', mac: '', permissions: r.host.o.permissions } : m);
    r.c.connect('123456789', 'wrong');
    await r.phase('ended');
    expect(r.c.state().error).toBe('host-unverified');
  });

  it('takes only so many candidates, which nobody has signed', async () => {
    const r = rig();
    r.c.connect('123456789', 'correct');
    const pc = await r.peer();
    for (let i = 0; i < 2000; i++) r.host.relay({ t: 'ice', candidate: { candidate: `c${i}`, sdpMid: '0', sdpMLineIndex: 0 } });
    await new Promise((res) => setTimeout(res, 100));
    const taken = pc.log.filter((l) => l.startsWith('ice')).length;
    expect(taken).toBeGreaterThan(400);
    expect(taken).toBeLessThanOrEqual(500);
    r.c.disconnect();
  });

  it('aborts on a tampered offer before touching WebRTC', async () => {
    const r = rig({ tamperOffer: true });
    r.c.connect('123456789', 'correct');
    await r.phase('ended');
    expect(r.c.state().error).toBe('offer-tampered');
    expect(FakePeer.all).toHaveLength(0);
    expect(r.sentTypes()).toEqual(['hello', 'auth']);
  });

  it('ignores SDP and ICE before authentication', async () => {
    const r = rig();
    r.c.connect('123456789');
    await r.phase('auth');
    r.host.offer('v=0 early');
    r.host.relay({ t: 'ice', candidate: { candidate: 'early', sdpMid: '0', sdpMLineIndex: 0 } });
    await new Promise((res) => setTimeout(res, 30));
    expect(FakePeer.all).toHaveLength(0);
    expect(r.c.state().phase).toBe('auth');
    r.c.disconnect();
  });

  it('queues ICE until the remote description is set', async () => {
    const r = rig();
    r.c.connect('123456789', 'correct');
    await r.phase('starting');
    r.host.relay({ t: 'ice', candidate: { candidate: 'one', sdpMid: '0', sdpMLineIndex: 0 } });
    const pc = await r.peer();
    await vi.waitFor(() => expect(pc.log).toEqual(['remote v=0\r\noffer', 'ice one']));
    r.c.disconnect();
  });

  it('marks a prompt session as unverified, and keeps the mark on its token', async () => {
    const token = randomToken();
    const r = rig({ tokens: new Set([token]) });
    r.c.connect('123456789');
    await r.phase('auth');
    r.c.requestAccept();
    const pc = await r.peer();
    pc.open();
    pc.control.deliver({ t: 'token', token, expiresAt: null, persistent: false });
    expect(r.c.state().verified).toBe(false);
    r.c.connect('123456789');
    (await r.peer(2)).open();
    expect(r.c.state()).toMatchObject({ phase: 'connected', verified: false });
    r.c.disconnect();
  });

  it('never falls back to a prompt when passwords are not offered', async () => {
    const r = rig({ methods: ['prompt'] });
    r.c.connect('123456789', 'correct');
    await vi.waitFor(() => expect(r.c.state().error).toBe('auth:method-disabled'));
    expect(r.sentTypes()).toEqual(['hello']);
    r.c.disconnect();
  });

  it('reports a lockout with its end time', async () => {
    const r = rig({ failWith: { reason: 'locked', retryAfterMs: 90_000 } });
    r.c.connect('123456789', 'x');
    await vi.waitFor(() => expect(r.c.state().error).toBe('auth:locked'), { timeout: 4000 });
    expect(r.c.state().lockedUntil - Date.now()).toBeGreaterThan(85_000);
    r.c.disconnect();
  });

  it('keeps an unused password for a retry when the PC was offline', async () => {
    const r = rig({ refuse: 'host-offline' });
    r.c.connect('123456789', 'correct');
    await r.phase('ended');
    expect(failureText(r.c.state().error!).title).toBe('找不到這台電腦');
    r.host.o.refuse = null;
    r.c.retry();
    await r.peer();
    r.c.disconnect();
  });
});

describe('tokens and reconnecting', () => {
  async function connected(token = randomToken(), trust = false) {
    const r = rig({ tokens: new Set([token]) });
    r.c.connect('123456789');
    await r.phase('auth');
    r.c.submitPassword('correct', trust);
    const pc = await r.peer();
    pc.open();
    return { ...r, pc, token };
  }

  it('reconnects by itself with the resume token, still verified', async () => {
    const r = await connected();
    r.pc.control.deliver({ t: 'token', token: r.token, expiresAt: Date.now() + 600_000, persistent: false });
    expect(JSON.stringify([...r.local.map])).not.toContain(r.token);
    r.pc.connectionState = 'failed';
    r.pc.onconnectionstatechange!();
    expect(r.c.state().phase).toBe('reconnecting');
    (await r.peer(2)).open();
    expect(r.c.state()).toMatchObject({ phase: 'connected', verified: true });
    r.c.disconnect();
    expect(dump(r)).not.toContain(r.token);
  });

  it('goes back to the password form when the token is refused', async () => {
    const r = await connected();
    r.pc.control.deliver({ t: 'token', token: randomToken(), expiresAt: null, persistent: false });
    r.pc.control.onclose!();
    await r.phase('auth');
    expect(r.c.state().error).toBe('token-rejected');
    expect(r.session.map.get('pd.resume')).toBeUndefined();
    r.c.disconnect();
  });

  it('keeps the token when the host is locked', async () => {
    const r = await connected();
    r.pc.control.deliver({ t: 'token', token: r.token, expiresAt: null, persistent: false });
    r.host.o.failWith = { reason: 'locked', retryAfterMs: 60_000 };
    r.pc.control.onclose!();
    await vi.waitFor(() => expect(r.c.state()).toMatchObject({ phase: 'auth', error: 'auth:locked' }), { timeout: 4000 });
    r.host.o.failWith = null;
    r.c.retry();
    (await r.peer(2)).open();
    expect(r.c.state()).toMatchObject({ phase: 'connected', verified: true });
    r.c.disconnect();
  });

  it('survives losing only the signaling socket', async () => {
    const r = await connected();
    r.host.dropSocket();
    expect(r.c.state().phase).toBe('connected');
    r.host.emit({ t: 'session:end', sessionId: 'x', reason: 'host-left' });
    expect(r.c.state().phase).toBe('connected');
    r.c.disconnect();
  });

  it('does not reconnect after the PC ended the session', async () => {
    const r = await connected();
    r.pc.control.deliver({ t: 'token', token: r.token, expiresAt: null, persistent: false });
    r.pc.control.deliver({ t: 'bye', reason: 'closed-by-host' });
    expect(r.c.state()).toMatchObject({ phase: 'ended', error: 'bye:closed-by-host' });
    expect(dump(r)).not.toContain(r.token);
  });

  it('stores a persistent token only when trust was requested', async () => {
    const no = await connected(randomToken(), false);
    expect(no.pc.control.sent.some((m) => m.t === 'trust')).toBe(false);
    no.pc.control.deliver({ t: 'token', token: no.token, expiresAt: null, persistent: true });
    expect([...no.local.map.keys()]).not.toContain('pd.trusted');
    no.c.disconnect();

    const yes = await connected(randomToken(), true);
    expect(yes.pc.control.sent.some((m) => m.t === 'trust')).toBe(true);
    yes.pc.control.deliver({ t: 'token', token: yes.token, expiresAt: null, persistent: true });
    yes.c.disconnect();
    expect(yes.local.map.get('pd.trusted')).toContain(yes.token);
    yes.c.connect('123456789');
    await yes.peer(2);
    yes.c.disconnect();
    yes.storage.removeHost('123456789');
    expect(dump(yes)).not.toContain(yes.token);
  });

  it('releases held buttons when the page is hidden, and input stops with the permission', async () => {
    const r = await connected();
    r.c.input.button('left', true);
    r.c.onHidden();
    expect(r.pc.input.sent.slice(-2)).toEqual([{ t: 'btn', b: 'left', down: false }, { t: 'release' }]);
    const n = r.pc.input.sent.length;
    r.pc.control.deliver({ t: 'permissions', permissions: { input: false, clipboard: true, files: true, audio: true, system: true } });
    r.c.input.click('left');
    r.c.input.text('x');
    expect(r.pc.input.sent).toHaveLength(n);
    r.c.disconnect();
  });

  it('reconnects on return to the foreground when the link died meanwhile', async () => {
    const r = await connected();
    r.pc.control.deliver({ t: 'token', token: r.token, expiresAt: null, persistent: false });
    visibility = 'hidden';
    r.c.onHidden();
    r.pc.connectionState = 'disconnected';
    visibility = 'visible';
    r.c.onVisible();
    expect(r.c.state().phase).toBe('reconnecting');
    (await r.peer(2)).open();
    expect(r.c.state().phase).toBe('connected');
    r.c.disconnect();
  });

  it('keeps a link that answers, whenever the user comes back between two pings', async () => {
    const r = rig();
    r.c.connect('123456789', 'correct');
    const pc = await r.peer();
    vi.useFakeTimers();
    try {
      pc.open();
      const ping = () => pc.control.sent.filter((m) => m.t === 'ping').at(-1)!;
      for (let moment = 0; moment <= 30; moment++) {
        r.c.onHidden();
        r.c.onVisible();
        let asked = ping();
        let waited = 0;
        for (let ms = 0; ms < 3100; ms += 50) {
          await vi.advanceTimersByTimeAsync(50);
          waited += 50;
          if (waited === 400) pc.control.deliver({ t: 'pong', id: asked.id });
          if (ping() !== asked) {
            asked = ping();
            waited = 0;
          }
        }
        expect(r.c.state().phase).toBe('connected');
      }
      r.c.onVisible();
      await vi.advanceTimersByTimeAsync(2600);
      expect(r.c.state().phase).not.toBe('connected');
    } finally {
      r.c.disconnect();
      vi.useRealTimers();
    }
  });

  it('stays well below the server limit of 20 connects a minute', async () => {
    const r = await connected();
    r.pc.control.deliver({ t: 'token', token: r.token, expiresAt: null, persistent: false });
    vi.useFakeTimers();
    try {
      r.host.o.refuse = 'host-offline';
      const before = r.host.connects;
      r.pc.control.onclose!();
      for (let i = 0; i < 60; i++) {
        r.c.onVisible(); // the most eager case: the user keeps switching back
        await vi.advanceTimersByTimeAsync(1000);
      }
      const n = r.host.connects - before;
      expect(n).toBeGreaterThan(3);
      expect(n).toBeLessThanOrEqual(10);
      expect(r.c.state().phase).toBe('reconnecting');
    } finally {
      r.c.disconnect();
      vi.useRealTimers();
    }
  });
});

describe('on the same network', () => {
  const KEY = randomToken(32);
  function near(o: FakeHostOptions, pass?: ConnectionDeps['pass'], ofServer: FakeHostOptions = {}) {
    const key = KEY;
    const door = new FakeHost(o);
    const server = new FakeHost(ofServer);
    const saved: unknown[] = [];
    const c = new SessionController({
      storage: new AppStorage(memory(), memory()), clientName: 'PC',
      deps: { openSocket: () => server.openSocket(), createPeer: () => new FakePeer() as unknown as RTCPeerConnection, door: () => ({ key, open: door.openSocket }), ...(pass ? { pass } : {}) },
      platform: () => ({ clipArrived: () => {}, printArrived: () => {}, saveLan: (lan) => void saved.push(lan) }),
    });
    const phase = (p: Phase) => vi.waitFor(() => expect(c.state().phase).toBe(p), { timeout: 4000, interval: 5 });
    return { door, server, c, phase, saved };
  }

  it('goes to the computer itself, once it has proved who it is', async () => {
    const r = near({ lanKey: KEY });
    r.c.connect('123456789', 'correct');
    await vi.waitFor(() => expect(FakePeer.all).toHaveLength(1), { timeout: 4000 });
    expect([r.door.connects, r.server.connects]).toEqual([1, 0]);
    FakePeer.all[0]!.open({ features: ['lan'] });
    FakePeer.all[0]!.control.deliver({ t: 'lan', lan: { addresses: ['192.168.1.9'], port: 8470, key: KEY } });
    expect(r.saved).toEqual([{ addresses: ['192.168.1.9'], port: 8470, key: KEY }]);
    r.c.disconnect();
  });

  it('says nothing to another computer with that address, and leaves it alone for a while', async () => {
    const r = near({ lanKey: randomToken(32) });
    r.c.connect('123456789');
    await r.phase('auth');
    expect([r.door.proofs, r.door.connects, r.door.received.length, r.server.connects]).toEqual([1, 0, 0, 1]);
    r.c.connect('123456789');
    await r.phase('auth');
    expect([r.door.proofs, r.server.connects]).toEqual([1, 2]);
    r.c.disconnect();
  });

  it('shows the server who asks, but never the computer itself', async () => {
    const pass = randomToken(32);
    const r = near({ lanKey: KEY, refuse: 'host-offline' }, () => pass);
    r.c.connect('123456789');
    await r.phase('auth');
    const asked = (h: FakeHost) => h.asked[0];
    expect(asked(r.door)).toMatchObject({ hostId: '123456789' });
    expect(asked(r.door)).not.toHaveProperty('pass');
    expect(asked(r.server)).toMatchObject({ hostId: '123456789', pass });
    r.c.disconnect();
    const out = near({ lanKey: KEY, refuse: 'host-offline' }, async () => null, { refuse: 'server-key' });
    out.c.connect('123456789', 'once-only');
    await out.phase('ended');
    expect(asked(out.server)).not.toHaveProperty('pass');
    expect(out.c.shutOut).toEqual({ hostId: '123456789', password: 'once-only' });
  });

  it('takes the server when nothing answers there, or nobody is at home', async () => {
    const silent = near({});
    silent.c.connect('123456789');
    await silent.phase('auth');
    expect([silent.door.proofs, silent.server.connects]).toEqual([1, 1]);
    const empty = near({ lanKey: KEY, refuse: 'host-offline' });
    empty.c.connect('123456789');
    await empty.phase('auth');
    expect([empty.door.connects, empty.server.connects]).toEqual([1, 1]);
    for (const r of [silent, empty]) r.c.disconnect();
  });
});
