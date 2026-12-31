import {
  clientProof, codeProof, deriveKey, fromBase64Url, hostProof, PERMISSION_KEYS, randomToken, sdpMac, sessionKey, totpCode, totpStep,
  type AuthContext, type AuthMethod, type Feature, type PeerFromHost, type Permissions, type SessionEndReason,
} from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../src/shared/roles.ts';
import { Blocks, type Blocked } from '../src/main/blocks.ts';
import { HostAuth } from '../src/main/auth.ts';
import { cleanName, CODE_MS, CONNECT_MS, HANDSHAKE_MS, PROMPT_MS, SessionManager, type CloseCause, type Peer } from '../src/main/session-manager.ts';

const ALL = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])) as Permissions;
const HOST = '123456789';

let auth: HostAuth;
let m: SessionManager;
let out: { id: string; msg: PeerFromHost }[];
let ends: [string, SessionEndReason][];
let rtc: string[];
let closed: [string, CloseCause][];
const ROLE: Role = { id: 'full', name: '', permissions: ALL };
let answer: (role: Role | { blockMs: number } | null) => void;
let blocks: Blocks;
let asked: number;
let many: boolean;

beforeEach(async () => {
  auth = new HostAuth(randomToken(16), () => Date.now());
  await auth.rotateOneTime();
  out = [];
  ends = [];
  rtc = [];
  closed = [];
  asked = 0;
  many = true;
  vi.useFakeTimers();
  let kept: Blocked[] = [];
  blocks = new Blocks(() => kept, (all) => (kept = all));
  m = new SessionManager({
    auth, hostName: 'PC', hostId: () => HOST, roleFor: () => ({ id: 'full', name: '', permissions: ALL }), role: () => undefined, allowPrompt: () => true, allowMany: () => many,
    relay: (id, msg) => out.push({ id, msg }),
    end: (id, r) => ends.push([id, r]),
    ask: (_who, signal) => {
      asked++;
      return new Promise((resolve) => {
        answer = resolve;
        signal.addEventListener('abort', () => resolve(null));
      });
    },
    blocks,
    rtc: { start: (p) => rtc.push(`start ${p.id}`), answer: (id, sdp) => rtc.push(`answer ${id} ${sdp}`), ice: (id, c) => rtc.push(`ice ${id} ${c?.candidate}`) },
    opened: () => {},
    closed: (p: Peer, c) => closed.push([p.id, c]),
  });
});
afterEach(() => {
  m.shutdown();
  vi.useRealTimers();
});

const last = (id: string) => out.filter((o) => o.id === id).at(-1)?.msg;
const flush = () => vi.advanceTimersByTimeAsync(0);

it('tells nobody the name of the computer before the login, and gives the relay only after it', async () => {
  const ice = [{ urls: ['turn:t.example'], username: 'u', credential: 'c' }];
  const clientNonce = randomToken(32);
  const deviceId = randomToken(16);
  m.sessionNew('x', '10.0.0.2', ice);
  m.relay('x', { t: 'hello', clientNonce, clientName: 'iPhone', deviceId });
  m.relay('x', { t: 'auth', method: 'prompt', mac: '' });
  await flush();
  expect(JSON.stringify(out)).not.toMatch(/turn:|"PC"/);
  answer({ id: 'full', name: '', permissions: ALL });
  await flush();
  expect(last('x')).toMatchObject({ t: 'auth-ok', iceServers: ice });
});

function hello(id: string, deviceId = randomToken(16), name = 'iPhone', features?: Feature[]) {
  const clientNonce = randomToken(32);
  m.sessionNew(id, '10.0.0.2', []);
  m.relay(id, { t: 'hello', clientNonce, clientName: name, deviceId, ...(features ? { features } : {}) });
  const c = last(id);
  if (c?.t !== 'challenge') throw new Error('no challenge');
  return { ctx: (method: AuthMethod): AuthContext => ({ hostId: HOST, method, clientNonce, hostNonce: c.hostNonce, deviceId }), deviceId };
}
async function login(id: string, deviceId?: string, password = auth.oneTimePassword, features?: Feature[]) {
  const h = hello(id, deviceId, undefined, features);
  const ctx = h.ctx('password');
  const k = await deriveKey(password, auth.salt, auth.iterations);
  m.relay(id, { t: 'auth', method: 'password', mac: clientProof(k, ctx) });
  return { ...h, k, c: ctx, s: sessionKey(k, ctx) };
}

describe('handshake', () => {
  it('proves both ends, signs the offer, and holds ICE until the answer is verified', async () => {
    const { k, c, s } = await login('a');
    expect(last('a')).toEqual({ t: 'auth-ok', mac: hostProof(k, c), permissions: ALL });
    expect(rtc).toEqual(['start a']);
    m.localOffer('a', 'OFFER');
    expect(last('a')).toEqual({ t: 'sdp', type: 'offer', sdp: 'OFFER', mac: sdpMac(s, 'offer', 'OFFER') });
    m.relay('a', { t: 'ice', candidate: { candidate: 'x', sdpMid: '0', sdpMLineIndex: 0 } });
    expect(rtc.length).toBe(1);
    m.relay('a', { t: 'sdp', type: 'answer', sdp: 'ANSWER', mac: sdpMac(s, 'answer', 'ANSWER') });
    expect(rtc.slice(1)).toEqual(['answer a ANSWER', 'ice a x']);
  });

  it('ends the session when the answer was tampered with', async () => {
    const { s } = await login('a');
    m.relay('a', { t: 'sdp', type: 'answer', sdp: 'EVIL', mac: sdpMac(s, 'answer', 'ANSWER') });
    expect(rtc).toEqual(['start a']);
    expect(closed).toEqual([['a', 'error']]);
    m.relay('a', { t: 'sdp', type: 'answer', sdp: 'ANSWER', mac: sdpMac(s, 'answer', 'ANSWER') });
    expect(rtc).toEqual(['start a']);
  });

  it('does nothing for media messages before authentication and ignores garbage', () => {
    hello('a');
    for (const x of [{ t: 'sdp', type: 'answer', sdp: 'X', mac: '' }, { t: 'ice', candidate: null }, null, 'x', { t: 'auth' }, []]) m.relay('a', x);
    expect(rtc).toEqual([]);
    expect(out.length).toBe(1);
  });

  it('keeps the lockout across sessions', async () => {
    for (let i = 0; i < 5; i++) {
      hello(`s${i}`);
      m.relay(`s${i}`, { t: 'auth', method: 'password', mac: randomToken(32) });
      m.sessionEnd(`s${i}`);
    }
    await login('b');
    expect(last('b')).toMatchObject({ t: 'auth-fail', reason: 'locked' });
    expect(rtc).toEqual([]);
  });

  it('refuses a blocked device without a question, also with the password, until the time is over', async () => {
    const { deviceId } = hello('a');
    m.relay('a', { t: 'auth', method: 'prompt', mac: '' });
    await flush();
    answer({ blockMs: 7_200_000 });
    await flush();
    expect(last('a')).toMatchObject({ t: 'auth-fail', reason: 'denied' });
    expect(blocks.view()).toMatchObject([{ id: deviceId, name: 'iPhone', ip: '10.0.0.2' }]);
    // Another id, but the same name and address.
    for (const [id, device] of [['b', deviceId], ['c', randomToken(16)]] as const) {
      await login(id, device);
      expect(last(id)).toEqual({ t: 'auth-fail', reason: 'denied', retryAfterMs: 3_600_000 });
    }
    hello('d', randomToken(16), 'Pixel');
    vi.advanceTimersByTime(7_200_001);
    await login('e', deviceId);
    expect(last('e')).toMatchObject({ t: 'auth-ok' });
    expect(blocks.view()).toEqual([]);
  });

  it('gives up after 60 seconds and tells the server', () => {
    hello('a');
    vi.advanceTimersByTime(HANDSHAKE_MS);
    expect(last('a')).toEqual({ t: 'auth-fail', reason: 'timeout' });
    expect(ends).toEqual([['a', 'timeout']]);
  });

  it('gives up when media never connects, and keeps the unused password', async () => {
    const password = auth.oneTimePassword;
    await login('a');
    vi.advanceTimersByTime(CONNECT_MS);
    expect(ends).toEqual([['a', 'timeout']]);
    expect(auth.oneTimePassword).toBe(password);
  });

  it('rotates the one-time password after a session that used it', async () => {
    const password = auth.oneTimePassword;
    await login('a');
    m.linkUp('a');
    m.close('a', 'link-lost');
    expect(auth.oneTimePassword).not.toBe(password);
  });
});

describe('one session at a time', () => {
  beforeEach(() => void (many = false));

  it('turns other devices away only after they authenticated, and lets the same device take over', async () => {
    const { deviceId } = await login('a');
    m.linkUp('a');
    m.peers[0]!.permissions.input = false;
    await login('b');
    expect(last('b')).toEqual({ t: 'auth-fail', reason: 'busy' });
    expect(ends).toEqual([['b', 'busy']]);
    await login('c', deviceId);
    expect(closed).toEqual([['a', 'replaced']]);
    expect(m.peers).toMatchObject([{ id: 'c', permissions: { input: false, files: true } }]);
  });

  it('resumes by token unless the user disconnected it', async () => {
    const { deviceId } = await login('a');
    m.linkUp('a');
    const token = auth.issueResume(deviceId, 'one-time', 0);
    m.close('a', 'link-lost');
    const resume = (id: string) => {
      const c = hello(id, deviceId).ctx('token');
      m.relay(id, { t: 'auth', method: 'token', mac: clientProof(fromBase64Url(token), c) });
      return last(id);
    };
    expect(resume('b')).toMatchObject({ t: 'auth-ok' });
    m.close('b', 'closed-by-host');
    expect(resume('c')).toMatchObject({ t: 'auth-fail', reason: 'wrong-credentials' });
  });

  it('survives losing the server while connected, but not before', async () => {
    await login('a');
    m.linkUp('a');
    m.sessionEnd('a');
    m.signalingLost();
    expect(m.peers.map((p) => p.id)).toEqual(['a']);
    m.close('a', 'client-left');
    await login('b');
    m.signalingLost();
    expect(m.peers).toEqual([]);
  });
});

describe('several people', () => {
  it('lets five in, turns the sixth away, and gives a free place to the next', async () => {
    const devices: string[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e']) devices.push((await login(id)).deviceId);
    expect(m.peers.map((p) => p.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    await login('f');
    expect(last('f')).toEqual({ t: 'auth-fail', reason: 'busy' });
    // A full house does not keep out someone who is already inside.
    await login('g', devices[1]);
    expect(closed).toEqual([['b', 'replaced']]);
    m.close('a', 'client-left');
    await login('h');
    expect(m.peers.map((p) => p.id)).toEqual(['c', 'd', 'e', 'g', 'h']);
  });

  it('keeps each session to itself: keys, answers, links and ends', async () => {
    const a = await login('a');
    const b = await login('b');
    m.localOffer('b', 'OFFER');
    expect(last('b')).toMatchObject({ mac: sdpMac(b.s, 'offer', 'OFFER') });
    expect(last('a')).toMatchObject({ t: 'auth-ok' });
    // An answer signed for one session is worth nothing in another.
    m.relay('b', { t: 'sdp', type: 'answer', sdp: 'X', mac: sdpMac(a.s, 'answer', 'X') });
    expect(closed).toEqual([['b', 'error']]);
    m.relay('a', { t: 'sdp', type: 'answer', sdp: 'X', mac: sdpMac(a.s, 'answer', 'X') });
    expect(rtc).toContain('answer a X');
    m.linkUp('a');
    vi.advanceTimersByTime(CONNECT_MS);
    expect(m.peers.map((p) => p.id)).toEqual(['a']);
  });

  it('changes the one-time password when any of them leaves, and lets the others stay', async () => {
    await login('a');
    await login('b');
    m.linkUp('a');
    m.linkUp('b');
    const shown = auth.oneTimePassword;
    m.close('a', 'link-lost');
    expect(auth.oneTimePassword).not.toBe(shown);
    expect(m.peers.map((p) => p.id)).toEqual(['b']);
  });

  it('applies the switch to newcomers only', async () => {
    await login('a');
    await login('b');
    many = false;
    await login('c');
    expect(last('c')).toEqual({ t: 'auth-fail', reason: 'busy' });
    expect(m.peers.length).toBe(2);
  });

  it('revokes every session of a device and nobody else', async () => {
    const { deviceId } = await login('a');
    await login('b');
    m.revoke(deviceId);
    expect(closed).toEqual([['a', 'closed-by-host']]);
  });
});

describe('two-step verification', () => {
  const PASSWORD = 'correct horse';
  let secret: Uint8Array;
  let recovery: string[];
  const digits = (offset = 0) => totpCode(secret, totpStep(Date.now()) + offset);
  const enter = (id: string, features: Feature[] = ['code']) => login(id, undefined, PASSWORD, features);
  const send = (id: string, s: Uint8Array, code: string) => m.relay(id, { t: 'code', mac: codeProof(s, code) });

  beforeEach(async () => {
    await auth.setUnattended(PASSWORD);
    secret = auth.twoFactor.offer();
    recovery = auth.confirmTwoFactor(digits())!;
    vi.setSystemTime(Date.now() + 5 * 60_000);
  });

  it('asks after the right password, proves itself first, and opens only for the code', async () => {
    const { k, c, s } = await enter('a');
    expect(last('a')).toEqual({ t: 'auth-code', mac: hostProof(k, c), retry: false });
    expect([rtc, m.peers]).toEqual([[], []]);
    send('a', s, '000000');
    expect(last('a')).toEqual({ t: 'auth-code', mac: hostProof(k, c), retry: true });
    send('a', s, digits());
    expect(last('a')).toEqual({ t: 'auth-ok', mac: hostProof(k, c), permissions: ALL });
    expect(m.peers).toMatchObject([{ id: 'a', origin: 'unattended' }]);
  });

  it('takes a recovery code, once', async () => {
    const a = await enter('a');
    send('a', a.s, recovery[0]!);
    expect(last('a')?.t).toBe('auth-ok');
    const b = await enter('b');
    send('b', b.s, recovery[0]!);
    expect(last('b')).toMatchObject({ t: 'auth-code', retry: true });
  });

  it('does not ask for a one-time password, a trusted device or a resumed session', async () => {
    await login('a');
    expect(last('a')?.t).toBe('auth-ok');
    const b = await enter('b');
    send('b', b.s, digits());
    const peer = m.peers.find((p) => p.id === 'b')!;
    const token = auth.trust(peer.deviceId, peer.name, peer.origin, peer.epoch)!;
    const c = hello('c', peer.deviceId);
    m.relay('c', { t: 'auth', method: 'token', mac: clientProof(fromBase64Url(token), c.ctx('token')) });
    expect(last('c')?.t).toBe('auth-ok');
  });

  it('counts wrong codes like wrong passwords, and the right password in between clears nothing', async () => {
    for (let i = 0; i < 5; i++) {
      const x = await enter(`s${i}`);
      expect(last(`s${i}`)?.t).toBe('auth-code');
      send(`s${i}`, x.s, '000000');
      m.sessionEnd(`s${i}`);
    }
    expect(last('s4')).toMatchObject({ t: 'auth-fail', reason: 'locked' });
    await login('b');
    expect(last('b')).toMatchObject({ t: 'auth-fail', reason: 'locked' });
  });

  it('refuses codes while locked, even right ones', async () => {
    const a = await enter('a');
    for (let i = 0; i < 5; i++) auth.lockout.fail();
    send('a', a.s, digits());
    expect(last('a')).toMatchObject({ t: 'auth-fail', reason: 'locked' });
    expect(m.peers).toEqual([]);
  });

  it('tells a client that cannot ask for a code', async () => {
    await enter('a', []);
    expect(last('a')).toEqual({ t: 'auth-fail', reason: 'method-disabled' });
    m.relay('a', { t: 'code', mac: '' });
    expect(out.length).toBe(2);
  });

  it('ignores a code without a password, and forgets the password when it changes meanwhile', async () => {
    const h = hello('x');
    m.relay('x', { t: 'code', mac: codeProof(new Uint8Array(32), digits()) });
    expect(last('x')?.t).toBe('challenge');
    expect(h.deviceId).toBeTruthy();
    const a = await enter('a');
    await auth.setUnattended('another password');
    send('a', a.s, digits());
    expect(m.peers).toEqual([]);
  });

  it('gives time to find the phone, but not for ever', async () => {
    await enter('a');
    vi.advanceTimersByTime(CODE_MS - 1);
    expect(last('a')?.t).toBe('auth-code');
    vi.advanceTimersByTime(1);
    expect(last('a')).toMatchObject({ t: 'auth-fail', reason: 'timeout' });
  });

  it('switching it on ends the trust of every device', async () => {
    auth.twoFactor.disable();
    const { deviceId } = await enter('a');
    const { origin, epoch } = m.peers[0]!;
    expect(auth.trust(deviceId, 'x', origin, epoch)).toBeTruthy();
    const s = auth.twoFactor.offer();
    expect(auth.confirmTwoFactor(totpCode(s, totpStep(Date.now())))).toHaveLength(8);
    expect(auth.trustedDevices).toEqual([]);
    expect(auth.trust(deviceId, 'x', origin, epoch)).toBeNull();
  });
});

describe('prompt', () => {
  const ask = (id: string) => {
    const h = hello(id);
    m.relay(id, { t: 'auth', method: 'prompt', mac: '' });
    return h;
  };

  it('waits for the user, processes one auth at a time, and uses empty MACs', async () => {
    ask('a');
    expect(last('a')).toEqual({ t: 'auth-pending' });
    m.relay('a', { t: 'auth', method: 'prompt', mac: '' });
    expect(asked).toBe(1);
    ask('b');
    expect(last('b')).toEqual({ t: 'auth-fail', reason: 'busy' });
    answer(ROLE);
    await flush();
    expect(last('a')).toMatchObject({ t: 'auth-ok', mac: '' });
    m.localOffer('a', 'O');
    expect(last('a')).toMatchObject({ t: 'sdp', mac: '' });
  });

  it('treats silence as no, then pauses further dialogs', async () => {
    ask('a');
    await vi.advanceTimersByTimeAsync(PROMPT_MS);
    expect(last('a')).toEqual({ t: 'auth-fail', reason: 'timeout' });
    ask('b');
    expect(last('b')).toMatchObject({ t: 'auth-fail', reason: 'denied' });
    expect(asked).toBe(1);
  });

  it('closes the dialog when the phone leaves', async () => {
    ask('a');
    m.sessionEnd('a');
    await flush();
    expect(m.peers).toEqual([]);
    expect(m.gate.blocked()).toMatchObject({ reason: 'denied' });
  });
});

it('cleans names shown in the dialog', () => {
  expect(cleanName('  My\u202e\n  iPhone\0 ')).toBe('My iPhone');
  expect(cleanName('\u200b')).toBe('未命名裝置');
});
