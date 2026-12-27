import { clientProof, deriveKey, fromBase64Url, hostProof, randomToken, type AuthContext, type AuthMethod } from '@jrydesk/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import { FIRST_LOCK_MS, generatePassword, HostAuth, MAX_LOCK_MS, PromptGate, RESUME_MS } from '../src/main/auth.ts';

const SALT = randomToken(16);
const DEVICE = randomToken(16);
let now = 1_000_000;
let auth: HostAuth;

const ctx = (method: AuthMethod, deviceId = DEVICE): AuthContext => ({
  hostId: '123456789', method, clientNonce: randomToken(32), hostNonce: randomToken(32), deviceId,
});
async function tryPassword(password: string) {
  const c = ctx('password');
  return auth.check(c, clientProof(await deriveKey(password, SALT, auth.iterations), c));
}
const tryToken = (token: string, deviceId = DEVICE) => {
  const c = ctx('token', deviceId);
  return { c, r: auth.check(c, clientProof(fromBase64Url(token), c)) };
};
const wrong = () => auth.check(ctx('password'), randomToken(32));

beforeEach(async () => {
  now = 1_000_000;
  auth = new HostAuth(SALT, () => now);
  await auth.rotateOneTime();
});

describe('passwords', () => {
  it('generates readable, distinct passwords', () => {
    const all = Array.from({ length: 500 }, () => generatePassword());
    expect(new Set(all).size).toBe(500);
    for (const p of all) expect(p).toMatch(/^[abcdefghjkmnpqrstuvwxyz2-9]{8}$/);
  });

  it('accepts the one-time and the unattended password and proves itself back', async () => {
    await auth.setUnattended('correct horse');
    expect(await tryPassword(auth.oneTimePassword)).toMatchObject({ ok: true, origin: 'one-time' });
    const c = ctx('password');
    const key = await deriveKey('correct horse', SALT, auth.iterations);
    expect(auth.check(c, clientProof(key, c))).toMatchObject({ ok: true, origin: 'unattended', proof: hostProof(key, c) });
    expect(await tryPassword('correct horsf')).toEqual({ ok: false, reason: 'wrong-credentials' });
  });

  it('refuses the old one-time password after rotation and while the new one is being derived', async () => {
    const old = auth.oneTimePassword;
    const job = auth.rotateOneTime();
    expect(auth.check(ctx('password'), '')).toMatchObject({ ok: false });
    await job;
    expect(auth.oneTimePassword).not.toBe(old);
    expect(await tryPassword(old)).toMatchObject({ ok: false });
    expect(await tryPassword(auth.oneTimePassword)).toMatchObject({ ok: true });
  });

  it('does not accept the all-zero placeholder key when no password is set', () => {
    const c = ctx('password');
    expect(auth.check(c, clientProof(new Uint8Array(32), c))).toMatchObject({ ok: false });
    const t = ctx('token');
    expect(auth.check(t, clientProof(new Uint8Array(32), t))).toMatchObject({ ok: false });
  });

  it('requires eight characters for the unattended password', async () => {
    await expect(auth.setUnattended('1234567')).rejects.toThrow();
  });
});

describe('lockout', () => {
  it('locks after five failures in a row, for everyone, and hides whether a proof was right', async () => {
    for (let i = 0; i < 4; i++) expect(wrong()).toEqual({ ok: false, reason: 'wrong-credentials' });
    expect(wrong()).toEqual({ ok: false, reason: 'locked', retryAfterMs: FIRST_LOCK_MS });
    now += 1000;
    const right = await tryPassword(auth.oneTimePassword);
    expect(right).toEqual({ ok: false, reason: 'locked', retryAfterMs: FIRST_LOCK_MS - 1000 });
    expect(wrong()).toEqual(right);
  });

  it('doubles after each further failure up to an hour', () => {
    for (let i = 0; i < 5; i++) wrong();
    const waits: number[] = [];
    for (let i = 0; i < 9; i++) {
      now += auth.lockout.remaining();
      const r = wrong();
      waits.push(!r.ok && r.reason === 'locked' ? r.retryAfterMs : 0);
    }
    expect(waits.slice(0, 4)).toEqual([2, 4, 8, 16].map((n) => n * FIRST_LOCK_MS));
    expect(waits.at(-1)).toBe(MAX_LOCK_MS);
  });

  it('starts over after a success', async () => {
    for (let i = 0; i < 4; i++) wrong();
    expect(await tryPassword(auth.oneTimePassword)).toMatchObject({ ok: true });
    for (let i = 0; i < 4; i++) expect(wrong()).toMatchObject({ reason: 'wrong-credentials' });
  });

  it('is not triggered by stale tokens', () => {
    for (let i = 0; i < 20; i++) tryToken(randomToken(32));
    expect(auth.lockout.remaining()).toBe(0);
  });
});

describe('tokens', () => {
  it('resumes during a session and for ten minutes after it', () => {
    const token = auth.issueResume(DEVICE, 'one-time', 0);
    now += 5 * RESUME_MS;
    expect(tryToken(token).r).toMatchObject({ ok: true, origin: 'one-time' });
    auth.parkResume(DEVICE);
    now += RESUME_MS - 1;
    expect(tryToken(token).r).toMatchObject({ ok: true });
    now += 1;
    expect(tryToken(token).r).toMatchObject({ ok: false });
  });

  it('binds tokens to the device', () => {
    const token = auth.issueResume(DEVICE, 'one-time', 0);
    expect(tryToken(token, randomToken(16)).r).toMatchObject({ ok: false });
  });

  it('trusts a device only through the unattended password', async () => {
    let saved = 0;
    auth.onTrustedChange = (l) => (saved = l.length);
    expect(auth.trust(DEVICE, 'iPhone', 'one-time', 0)).toBeNull();
    expect(auth.trust(DEVICE, 'iPhone', 'prompt', 0)).toBeNull();
    const token = auth.trust(DEVICE, 'iPhone', 'unattended', 0)!;
    expect(saved).toBe(1);
    now += 365 * 86_400_000;
    const { c, r } = tryToken(token);
    expect(r).toMatchObject({ ok: true, origin: 'persistent', proof: hostProof(fromBase64Url(token), c) });

    const reloaded = new HostAuth(SALT, () => now);
    reloaded.loadTrusted(auth.trustedDevices);
    auth = reloaded;
    expect(tryToken(token).r).toMatchObject({ ok: true });
    auth.revoke(DEVICE);
    expect(tryToken(token).r).toMatchObject({ ok: false });
  });

  it('forgets trusted devices and their resume tokens when the unattended password changes', async () => {
    await auth.setUnattended('first password');
    const token = auth.trust(DEVICE, 'iPhone', 'unattended', 1)!;
    const resume = auth.issueResume(DEVICE, 'unattended', 1);
    await auth.setUnattended('second password');
    expect(auth.trustedDevices).toEqual([]);
    expect(tryToken(token).r).toMatchObject({ ok: false });
    expect(tryToken(resume).r).toMatchObject({ ok: false });
  });
});

describe('prompt gate', () => {
  it('shows one dialog at a time and backs off after denials', () => {
    const g = new PromptGate(() => now);
    g.open();
    expect(g.blocked()).toEqual({ reason: 'busy' });
    g.close('denied');
    expect(g.blocked()).toEqual({ reason: 'denied', retryAfterMs: 30_000 });
    now += 30_000;
    expect(g.blocked()).toBeNull();
    g.open();
    g.close('denied');
    expect(g.blocked()).toMatchObject({ retryAfterMs: 60_000 });
    now += 60_000;
    g.open();
    g.close('accepted');
    expect(g.blocked()).toBeNull();
  });
});
