// Regression tests for the security review of the host.
import {
  clientProof, deriveKey, fromBase64Url, PERMISSION_KEYS, randomToken,
  type AuthContext, type AuthMethod, type ControlFromHost, type PeerFromHost, type Permissions, type SessionEndReason,
} from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../src/shared/roles.ts';
import { HostAuth, MAX_FAILURES, RESUME_MS } from '../src/main/auth.ts';
import { InputDevice, type InputAction, type InputBackend } from '../src/main/input/controller.ts';
import type { Point, Rect } from '../src/main/input/coords.ts';
import { LiveSession } from '../src/main/live-session.ts';
import { SessionManager, type Peer } from '../src/main/session-manager.ts';
import { quietPc } from './fakes.ts';

const electron = vi.hoisted(() => {
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const screenEvents = new Map<string, Set<() => void>>();
  const state = {
    handlers,
    screenEvents,
    area: { x: 0, y: 0, width: 2048, height: 1104 },
    app: { getAppPath: () => 'C:\\Users\\PALMUS~1\\AppData\\Local\\Temp\\palm%41 [x]#1' },
    ipcMain: {
      handle: (c: string, f: (...a: unknown[]) => unknown) => handlers.set(c, f),
      on: (c: string, f: (...a: unknown[]) => unknown) => handlers.set(c, f),
    },
    screen: {
      getDisplayMatching: () => ({ workArea: state.area }),
      on: (e: string, f: () => void) => screenEvents.set(e, (screenEvents.get(e) ?? new Set()).add(f)),
      off: (e: string, f: () => void) => screenEvents.get(e)?.delete(f),
    },
  };
  return state;
});
vi.mock('electron', () => ({ app: electron.app, ipcMain: electron.ipcMain, screen: electron.screen, BrowserWindow: class {}, session: {} }));

const ALL = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])) as Permissions;
const HOST = '123456789';
const primary: Rect = { x: 0, y: 0, width: 2560, height: 1440 };

class FakeWindows implements InputBackend {
  log: string[] = [];
  refuse = false;
  own: Rect | null = null;
  focused = false;
  pos: Point = { x: 5, y: 5 };
  inject(actions: readonly InputAction[]) {
    if (this.refuse) return false;
    for (const a of actions) {
      if (a.t === 'move') this.pos = { x: a.px, y: a.py };
      this.log.push(a.t === 'key' ? `${a.code}${a.down ? '+' : '-'}` : a.t === 'btn' ? `${a.b}${a.down ? '+' : '-'}` : a.t);
    }
    return true;
  }
  cursor = () => this.pos;
  overOwnWindow = (p: Point) => {
    const o = this.own;
    return o !== null && p.x >= o.x && p.y >= o.y && p.x < o.x + o.width && p.y < o.y + o.height;
  };
  ownWindowFocused = () => this.focused;
  take = () => this.log.splice(0).join(' ');
}

let auth: HostAuth;
let m: SessionManager;
let out: { id: string; msg: PeerFromHost }[];
let ends: [string, SessionEndReason][];
let defaults: Permissions;
const ROLE: Role = { id: 'full', name: '', permissions: ALL };
let answer: (role: Role | null) => void;

beforeEach(async () => {
  auth = new HostAuth(randomToken(16), () => Date.now());
  await auth.rotateOneTime();
  out = [];
  ends = [];
  defaults = { ...ALL };
  vi.useFakeTimers();
  m = new SessionManager({
    auth, hostName: 'PC', hostId: () => HOST, roleFor: () => ({ id: 'full', name: '', permissions: defaults }), role: () => undefined, allowPrompt: () => true, allowMany: () => true,
    relay: (id, msg) => out.push({ id, msg }),
    end: (id, r) => ends.push([id, r]),
    ask: () => new Promise((r) => (answer = r)),
    rtc: { start: () => {}, answer: () => {}, ice: () => {} },
    opened: () => {},
    closed: () => {},
  });
});
afterEach(() => {
  m.shutdown();
  vi.useRealTimers();
});

const last = (id: string) => out.filter((o) => o.id === id).at(-1)?.msg;

function hello(id: string, deviceId = randomToken(16)) {
  const clientNonce = randomToken(32);
  m.sessionNew(id, '10.0.0.2', []);
  m.relay(id, { t: 'hello', clientNonce, clientName: 'iPhone', deviceId });
  const c = last(id);
  if (c?.t !== 'challenge') throw new Error(`no challenge for ${id}`);
  return (method: AuthMethod): AuthContext => ({ hostId: HOST, method, clientNonce, hostNonce: c.hostNonce, deviceId });
}
async function password(id: string, text: string, deviceId?: string) {
  const c = hello(id, deviceId)('password');
  m.relay(id, { t: 'auth', method: 'password', mac: clientProof(await deriveKey(text, auth.salt, auth.iterations), c) });
  return last(id);
}
function token(id: string, value: string, deviceId: string) {
  const c = hello(id, deviceId)('token');
  m.relay(id, { t: 'auth', method: 'token', mac: clientProof(fromBase64Url(value), c) });
  return last(id);
}

/** The real session object on a fake PC, as the host wires them. */
function live(peer: Peer) {
  const windows = new FakeWindows();
  const said: ControlFromHost[] = [];
  const s: LiveSession = new LiveSession(peer, {
    ...quietPc(), auth, features: [],
    displays: { list: () => [{ id: '1', name: 'A', width: 2560, height: 1440, primary: true }], bounds: () => primary },
    input: new InputDevice(windows),
    send: async (channel, data) => void (channel === 'control' && said.push(JSON.parse(data as string) as ControlFromHost)),
  });
  s.channel('control', true);
  m.linkUp(peer.id);
  const lasting = () => said.filter((x) => x.t === 'token' && x.persistent);
  return { s, windows, said, lasting, control: (x: object) => s.frame('control', JSON.stringify(x)), input: (x: object) => s.frame('input', JSON.stringify(x)) };
}

describe('1. attempts per session', () => {
  it.each(['password', 'token'] as const)('ends a session after five failed %s proofs and then stays silent', (method) => {
    hello('a');
    for (let i = 0; i < 5; i++) m.relay('a', { t: 'auth', method, mac: randomToken(32) });
    expect(last('a')).toMatchObject({ t: 'auth-fail' });
    expect(ends).toEqual([['a', 'auth-failed']]);
    const replies = out.length;
    for (let i = 0; i < 100; i++) m.relay('a', { t: 'auth', method, mac: randomToken(32) });
    expect(out.length).toBe(replies);
    expect(ends.length).toBe(1);
  });

  it('is not busy while strangers use up every session the server allows', async () => {
    for (let i = 0; i < 20; i++) m.sessionNew(`s${i}`, `10.0.1.${i >> 1}`, []);
    expect(ends).toEqual([]);
    expect(await password('owner', auth.oneTimePassword)).toMatchObject({ t: 'auth-ok' });
  });
});

describe('2. one-time password', () => {
  it('changes after a session by request, because the guest could read it on the screen', async () => {
    const shown = auth.oneTimePassword;
    hello('a');
    m.relay('a', { t: 'auth', method: 'prompt', mac: '' });
    answer(ROLE);
    await vi.advanceTimersByTimeAsync(0);
    m.linkUp('a');
    m.close(m.peers.at(-1)!.id, 'client-left');
    expect(auth.oneTimePassword).not.toBe(shown);
  });

  it('changes after a session by token', () => {
    const device = randomToken(16);
    const t = auth.issueResume(device, 'one-time', 0);
    const shown = auth.oneTimePassword;
    token('a', t, device);
    m.linkUp('a');
    m.close(m.peers.at(-1)!.id, 'link-lost');
    expect(auth.oneTimePassword).not.toBe(shown);
  });
});

describe("3. JRYDesk's own windows", () => {
  const make = () => {
    const w = new FakeWindows();
    const c = new InputDevice(w).controller(() => primary);
    return { w, c };
  };

  it('drops presses and the wheel over them, but still moves', () => {
    const { w, c } = make();
    w.own = { x: 1000, y: 500, width: 600, height: 400 };
    expect(c.handle({ t: 'btn', b: 'left', down: true, x: 0.5, y: 0.5 })).toBe('own-window');
    expect(w.take()).toBe('move');
    expect(c.handle({ t: 'btn', b: 'left', down: false })).toBe('ok');
    expect(c.handle({ t: 'btn', b: 'left', down: true })).toBe('own-window');
    expect(c.handle({ t: 'wheel', dx: 0, dy: 120 })).toBe('own-window');
    expect(w.take()).toBe('');
    expect(c.handle({ t: 'btn', b: 'left', down: true, x: 0.1, y: 0.1 })).toBe('ok');
    expect(w.take()).toBe('move left+');
  });

  it('drops keys, text and combos while they have the focus', () => {
    const { w, c } = make();
    w.focused = true;
    expect(c.handle({ t: 'key', code: 'Enter', down: true })).toBe('own-window');
    expect(c.handle({ t: 'text', s: 'secret password' })).toBe('own-window');
    expect(c.handle({ t: 'combo', codes: ['ControlLeft', 'KeyV'] })).toBe('own-window');
    expect(w.take()).toBe('');
  });

  it('always lets go of what was pressed elsewhere', () => {
    const { w, c } = make();
    c.handle({ t: 'key', code: 'AltLeft', down: true });
    c.handle({ t: 'btn', b: 'left', down: true, x: 0, y: 0 });
    w.take();
    w.focused = true;
    w.own = primary;
    c.handle({ t: 'key', code: 'AltLeft', down: false });
    c.handle({ t: 'btn', b: 'left', down: false, x: 0.5, y: 0.5 });
    expect(w.take()).toBe('AltLeft- move left-');
  });

  it('tells the phone, but not for every message', async () => {
    await password('a', auth.oneTimePassword);
    const l = live(m.peers.at(-1)!);
    l.windows.focused = true;
    for (let i = 0; i < 50; i++) l.input({ t: 'text', s: 'x' });
    expect(l.said.filter((x) => x.t === 'notice')).toEqual([{ t: 'notice', code: 'permission-denied', detail: expect.stringContaining('JRYDesk') as string }]);
    l.s.end();
  });
});

describe('4. IPC sender', () => {
  it('goes by identity, so an odd install path cannot disconnect the windows', async () => {
    const { PageIpc } = await import('../src/main/windows.ts');
    const mainFrame = { url: 'file:///c:/Users/PALMUS~1/AppData/Local/Temp/palm%2541%20[x]%231/dist/main/index.html' };
    const webContents = { mainFrame };
    new PageIpc('main', () => ({ isDestroyed: () => false, webContents }) as never).handle('getState', () => 'state');
    const call = electron.handlers.get('main:getState')!;
    expect(call({ sender: webContents, senderFrame: mainFrame })).toBe('state');
    expect(() => call({ sender: webContents, senderFrame: { url: mainFrame.url } })).toThrow('forbidden');
    expect(() => call({ sender: { mainFrame }, senderFrame: mainFrame })).toThrow('forbidden');
  });
});

describe('5. trust', () => {
  const device = randomToken(16);

  it('cannot be regained by a session whose device was revoked', async () => {
    await auth.setUnattended('unattended-1');
    await password('a', 'unattended-1', device);
    const l = live(m.peers.at(-1)!);
    l.control({ t: 'trust' });
    expect(l.lasting().length).toBe(1);
    m.revoke(device);
    expect(m.peers).toEqual([]);
    expect(ends).toEqual([['a', 'closed-by-host']]);
    expect(auth.trustedDevices).toEqual([]);
    l.s.end();
  });

  it.each(['changed', 'removed'])('cannot be gained once the unattended password was %s', async (how) => {
    await auth.setUnattended('unattended-1');
    await password('a', 'unattended-1', device);
    const peer = m.peers.at(-1)!;
    const l = live(peer);
    if (how === 'changed') await auth.setUnattended('unattended-2');
    else auth.clearUnattended();
    l.control({ t: 'trust' });
    expect(l.lasting()).toEqual([]);
    // Nor through a resume token that this session receives afterwards.
    const again = live(peer);
    const resume = again.said.find((x) => x.t === 'token') as Extract<ControlFromHost, { t: 'token' }>;
    m.close(m.peers.at(-1)!.id, 'link-lost');
    expect(token('b', resume.token, device)).toMatchObject({ t: 'auth-ok' });
    const resumed = live(m.peers.at(-1)!);
    resumed.control({ t: 'trust' });
    expect(resumed.lasting()).toEqual([]);
    expect(auth.trustedDevices).toEqual([]);
    for (const x of [l, again, resumed]) x.s.end();
  });
});

describe('6. lockout', () => {
  it('does not shut out trusted devices', async () => {
    const device = randomToken(16);
    await auth.setUnattended('unattended-1');
    await password('a', 'unattended-1', device);
    const l = live(m.peers.at(-1)!);
    l.control({ t: 'trust' });
    const lasting = (l.lasting()[0] as Extract<ControlFromHost, { t: 'token' }>).token;
    m.close(m.peers.at(-1)!.id, 'link-lost');
    l.s.end();
    for (let i = 0; i < MAX_FAILURES; i++) auth.check(hello(`x${i}`)('password'), randomToken(32));
    expect(auth.lockout.remaining()).toBeGreaterThan(0);
    expect(token('b', lasting, device)).toMatchObject({ t: 'auth-ok' });
    m.close(m.peers.at(-1)!.id, 'link-lost');
    expect(await password('c', 'unattended-1')).toMatchObject({ t: 'auth-fail', reason: 'locked' });
  });
});

describe('7. refused releases', () => {
  it('are retried until Windows accepts them', () => {
    const w = new FakeWindows();
    const c = new InputDevice(w).controller(() => primary);
    c.handle({ t: 'key', code: 'ControlLeft', down: true });
    c.handle({ t: 'key', code: 'KeyA', down: true });
    c.handle({ t: 'btn', b: 'left', down: true });
    w.take();
    w.refuse = true;
    c.handle({ t: 'key', code: 'KeyA', down: false });
    c.releaseAll();
    vi.advanceTimersByTime(60_000);
    expect(w.take()).toBe('');
    w.refuse = false;
    vi.advanceTimersByTime(1000);
    expect(w.take().split(' ').sort()).toEqual(['ControlLeft-', 'KeyA-', 'left-']);
    vi.advanceTimersByTime(60_000);
    expect(w.take()).toBe('');
  });

  it('do not let go of a key that was pressed again meanwhile', () => {
    const w = new FakeWindows();
    const c = new InputDevice(w).controller(() => primary);
    c.handle({ t: 'key', code: 'ShiftLeft', down: true });
    w.refuse = true;
    c.releaseAll();
    w.refuse = false;
    c.handle({ t: 'key', code: 'ShiftLeft', down: true });
    w.take();
    vi.advanceTimersByTime(5000);
    expect(w.take()).toBe('');
    c.releaseAll();
    expect(w.take()).toBe('ShiftLeft-');
  });
});

describe('8. indicator', () => {
  it('returns to the screen after being dragged off it or when the screen shrinks', async () => {
    const { keepOnScreen } = await import('../src/main/windows.ts');
    let bounds: Rect = { x: 1700, y: 1000, width: 300, height: 56 };
    const on = new Map<string, () => void>();
    keepOnScreen({
      isDestroyed: () => false, getBounds: () => bounds, setBounds: (b: Rect) => (bounds = b),
      on: (e: string, f: () => void) => on.set(e, f), once: (e: string, f: () => void) => on.set(e, f),
    } as never);
    on.get('moved')!();
    expect(bounds).toMatchObject({ x: 1700, y: 1000 });
    bounds = { ...bounds, x: 2040, y: -50 };
    on.get('moved')!();
    expect(bounds).toEqual({ x: 1748, y: 0, width: 300, height: 56 });
    electron.area = { x: 0, y: 0, width: 1280, height: 680 };
    for (const f of electron.screenEvents.get('display-metrics-changed')!) f();
    expect(bounds).toMatchObject({ x: 980, y: 0 });
    on.get('closed')!();
    expect(electron.screenEvents.get('display-metrics-changed')!.size).toBe(0);
  });
});

describe('9. permissions switched off during a session', () => {
  const device = randomToken(16);
  const leave = async () => {
    await password('a', auth.oneTimePassword, device);
    m.linkUp('a');
    m.peers.at(-1)!.permissions.input = false;
  };

  it('stay off when the phone returns with a password', async () => {
    await leave();
    m.close(m.peers.at(-1)!.id, 'link-lost');
    await auth.rotateOneTime();
    expect(await password('b', auth.oneTimePassword, device)).toMatchObject({ t: 'auth-ok', permissions: { input: false, files: true } });
  });

  it('stay off when it returns with a persistent token, even after being disconnected', async () => {
    const lasting = randomToken(32);
    auth.loadTrusted([{ deviceId: device, name: 'iPhone', token: lasting, createdAt: 0, lastUsedAt: 0 }]);
    await leave();
    m.close(m.peers.at(-1)!.id, 'closed-by-host');
    expect(token('b', lasting, device)).toMatchObject({ t: 'auth-ok', permissions: { input: false, files: true } });
  });

  it('go back to the defaults for other phones, and for this one after an hour', async () => {
    await leave();
    m.close(m.peers.at(-1)!.id, 'link-lost');
    await auth.rotateOneTime();
    expect(await password('b', auth.oneTimePassword)).toMatchObject({ permissions: ALL });
    m.close(m.peers.at(-1)!.id, 'link-lost');
    vi.advanceTimersByTime(RESUME_MS);
    expect(await password('c', auth.oneTimePassword, device)).toMatchObject({ permissions: ALL });
  });

  it('follow a default that is switched off meanwhile', async () => {
    await password('a', auth.oneTimePassword, device);
    m.linkUp('a');
    m.close(m.peers.at(-1)!.id, 'link-lost');
    await auth.rotateOneTime();
    defaults.files = false;
    expect(await password('b', auth.oneTimePassword, device)).toMatchObject({ permissions: { files: false, input: true } });
  });
});

describe('server problems', () => {
  it('do not end a session whose link is up', async () => {
    await password('a', auth.oneTimePassword);
    m.linkUp('a');
    m.sessionEnd('a');
    m.signalingLost();
    vi.advanceTimersByTime(60 * 60_000);
    expect(m.peers.map((p) => p.id)).toEqual(['a']);
    expect(ends).toEqual([]);
  });
});
