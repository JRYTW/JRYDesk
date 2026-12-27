import { clientProof, deriveKey, fromBase64Url, PERMISSION_KEYS, randomToken, type AuthContext, type PeerFromHost, type Permissions } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAuth, type Origin } from '../src/main/auth.ts';
import { SessionManager } from '../src/main/session-manager.ts';
import { builtInRoles, FULL, MAX_ROLES, readEntries, readRoles, STANDARD, VIEW, type Role } from '../src/shared/roles.ts';

const all = (on: boolean) => Object.fromEntries(PERMISSION_KEYS.map((k) => [k, on])) as Permissions;

describe('roles on disk', () => {
  it('are the three built-in ones at first, and none of them opens the network', () => {
    const roles = readRoles(undefined, null);
    expect(roles.map((r) => r.id)).toEqual([FULL, STANDARD, VIEW]);
    expect(roles.some((r) => r.permissions.tunnel)).toBe(false);
    expect(roles[2]!.permissions).toMatchObject({ input: false, clipboard: false, files: false, system: false });
    expect(readEntries(undefined, roles, false)).toEqual({ oneTime: FULL, prompt: STANDARD, unattended: FULL });
  });
  it('keep what an older version allowed everyone', () => {
    const before = { ...all(true), files: false };
    const roles = readRoles(undefined, before);
    expect(roles[0]!.permissions).toEqual(before);
    expect(readEntries(undefined, roles, true).prompt).toBe(FULL);
  });
  it('grant nothing that is not plainly there, and cannot be too many', () => {
    const [full, , , mine] = readRoles([{ id: FULL, permissions: { input: 'yes' } }, { id: 'a', name: ' x\u202ey ', permissions: { input: true } }, { id: '../', permissions: {} }, { id: 'b' }, 7], null);
    expect(full!.permissions).toEqual(all(false));
    expect(mine).toEqual({ id: 'a', name: 'x y', permissions: { ...all(false), input: true } });
    expect(readRoles(Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, name: 'r', permissions: {} })), null).length).toBe(MAX_ROLES);
    expect(readEntries({ prompt: 'gone', unattended: VIEW }, builtInRoles(), false)).toEqual({ oneTime: FULL, prompt: STANDARD, unattended: VIEW });
  });
});

describe('roles in sessions', () => {
  const HOST = '482915037';
  const device = randomToken(16);
  let auth: HostAuth;
  let m: SessionManager;
  let roles: Role[];
  let usual: Partial<Record<Origin, string>>;
  let given: Role | null;
  let n = 0;
  const last = new Map<string, PeerFromHost>();
  const role = (id: string) => roles.find((r) => r.id === id)!;

  beforeEach(async () => {
    vi.useFakeTimers();
    auth = new HostAuth(randomToken(16), () => Date.now());
    await auth.rotateOneTime();
    await auth.setUnattended('correct horse');
    roles = builtInRoles();
    usual = { 'one-time': FULL, prompt: STANDARD, unattended: VIEW, persistent: VIEW };
    m = new SessionManager({
      auth, hostName: 'PC', hostId: () => HOST, roleFor: (o) => role(usual[o]!), role, allowPrompt: () => true, allowMany: () => true,
      relay: (id, msg) => last.set(id, msg), end: () => {}, ask: async () => given,
      rtc: { start: () => {}, answer: () => {}, ice: () => {} }, opened: () => {}, closed: () => {},
    });
  });
  afterEach(() => {
    m.shutdown();
    vi.useRealTimers();
  });

  async function enter(how: 'one-time' | 'unattended' | 'prompt' | { token: string }) {
    const id = `s${n++}`;
    if (how === 'one-time') await auth.rotateOneTime();
    const clientNonce = randomToken(32);
    m.sessionNew(id, '10.0.0.2', []);
    m.relay(id, { t: 'hello', clientNonce, clientName: 'iPhone', deviceId: device });
    const c = last.get(id) as Extract<PeerFromHost, { t: 'challenge' }>;
    const method = how === 'prompt' ? 'prompt' : typeof how === 'object' ? 'token' : 'password';
    const ctx: AuthContext = { hostId: HOST, method, clientNonce, hostNonce: c.hostNonce, deviceId: device };
    const key = method === 'token' ? fromBase64Url((how as { token: string }).token)
      : method === 'password' ? await deriveKey(how === 'one-time' ? auth.oneTimePassword : 'correct horse', auth.salt, auth.iterations) : null;
    m.relay(id, { t: 'auth', method, mac: key ? clientProof(key, ctx) : '' });
    await vi.advanceTimersByTimeAsync(0);
    const ok = last.get(id);
    if (ok?.t !== 'auth-ok') throw new Error(`refused: ${JSON.stringify(ok)}`);
    m.linkUp(id);
    const peer = m.peers.at(-1)!;
    expect(ok.permissions).toEqual(peer.permissions);
    return { peer, resume: { token: auth.issueResume(device, peer.origin, peer.epoch) } };
  }
  const leave = () => m.close(m.peers.at(-1)!.id, 'link-lost');

  it('depend on the way in', async () => {
    expect((await enter('one-time')).peer.permissions).toEqual(role(FULL).permissions);
    m.closeAll('link-lost');
    vi.advanceTimersByTime(11 * 60_000);
    expect((await enter('unattended')).peer.permissions).toEqual(role(VIEW).permissions);
  });

  it('are what the user picks in the dialog, and stay so when the link drops', async () => {
    given = role(VIEW);
    const { resume } = await enter('prompt');
    leave();
    const { peer } = await enter(resume);
    expect([peer.role, peer.permissions]).toEqual([VIEW, role(VIEW).permissions]);
    leave();
    // A password that leads to everything is no way around it.
    expect((await enter('one-time')).peer.permissions).toEqual(role(VIEW).permissions);
  });

  it('take effect at once: a device that comes back does not keep what its way in no longer gives', async () => {
    const { resume } = await enter('one-time');
    leave();
    usual['one-time'] = VIEW;
    expect((await enter(resume)).peer.permissions).toEqual(role(VIEW).permissions);
  });

  it('keep what was switched during the session, but only for the same way in', async () => {
    const { peer, resume } = await enter('unattended');
    Object.assign(peer.permissions, { input: true, audio: false });
    leave();
    const back = await enter(resume);
    expect(back.peer.permissions).toMatchObject({ input: true, audio: false, files: false });
    leave();
    expect((await enter('one-time')).peer.permissions).toMatchObject({ audio: false, input: true, files: true });
  });

  it('lose what was added when the user ends the session', async () => {
    const { peer } = await enter('unattended');
    peer.permissions.input = true;
    m.close(peer.id, 'closed-by-host');
    expect((await enter('unattended')).peer.permissions.input).toBe(false);
  });

  it('give nothing to someone who was let in by hand and is no longer known', async () => {
    given = role(FULL);
    const { resume } = await enter('prompt');
    leave();
    (auth as unknown as { parked: Map<string, unknown> }).parked.clear();
    expect((await enter(resume)).peer.permissions).toEqual(all(false));
  });
});
