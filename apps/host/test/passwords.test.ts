import { clientProof, deriveKey, fromBase64Url, randomToken, type AuthContext, type AuthMethod } from '@jrydesk/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import { HostAuth, MAIN } from '../src/main/auth.ts';
import { parseGrants, packGrants } from '../src/main/handover.ts';

const SALT = randomToken(16);
const phone = randomToken(16);
const pad = randomToken(16);
let auth: HostAuth;
let used: string[];

const ctx = (method: AuthMethod, deviceId: string): AuthContext => ({ hostId: '123456789', method, clientNonce: randomToken(32), hostNonce: randomToken(32), deviceId });
async function password(text: string, deviceId = phone) {
  const c = ctx('password', deviceId);
  return auth.check(c, clientProof(await deriveKey(text, SALT, auth.iterations), c));
}
const token = (t: string, deviceId: string) => {
  const c = ctx('token', deviceId);
  return auth.check(c, clientProof(fromBase64Url(t), c));
};
/** Signs in with a password and lets the device be trusted. */
async function trusted(text: string, deviceId: string): Promise<string> {
  const r = await password(text, deviceId);
  if (!r.ok) throw new Error('refused');
  return auth.trust(deviceId, 'iPhone', r.origin, r.epoch)!;
}

beforeEach(async () => {
  used = [];
  auth = new HostAuth(SALT);
  auth.onSecretUsed = (id) => used.push(id);
  await auth.setUnattended('password of the owner');
  await auth.setUnattended('password of a friend', 'friend');
});

describe('several unattended passwords', () => {
  it('lets each of them in and says which one it was', async () => {
    for (const [text, id] of [['password of the owner', MAIN], ['password of a friend', 'friend']] as const) {
      const r = await password(text);
      expect(r).toMatchObject({ ok: true, origin: 'unattended' });
      expect(r.ok && auth.secretAt(r.epoch)).toBe(id);
    }
    expect(used).toEqual([MAIN, 'friend']);
    expect(await password('somebody elses')).toMatchObject({ ok: false });
  });

  it('refuses the same password twice', async () => {
    expect(await auth.setUnattended('password of the owner', 'friend')).toBeNull();
    expect(await password('password of a friend')).toMatchObject({ ok: true });
  });

  it('changes or removes one without touching what came in with the others', async () => {
    const mine = await trusted('password of the owner', phone);
    const theirs = await trusted('password of a friend', pad);
    await auth.setUnattended('another for the friend', 'friend');
    expect(token(theirs, pad)).toMatchObject({ ok: false });
    expect(token(mine, phone)).toMatchObject({ ok: true, origin: 'persistent' });

    const again = await password('another for the friend', pad);
    auth.clearUnattended('friend');
    expect(await password('another for the friend', pad)).toMatchObject({ ok: false });
    expect(again.ok && auth.trust(pad, 'iPad', again.origin, again.epoch)).toBeNull();
    expect(token(mine, phone)).toMatchObject({ ok: true });
    expect(auth.hasUnattended).toBe(true);
  });

  it('ends the resume tokens of a removed password only', async () => {
    const [a, b] = [await password('password of the owner', phone), await password('password of a friend', pad)];
    if (!a.ok || !b.ok) throw new Error('refused');
    const mine = auth.issueResume(phone, a.origin, a.epoch), theirs = auth.issueResume(pad, b.origin, b.epoch);
    auth.clearUnattended('friend');
    expect(token(mine, phone)).toMatchObject({ ok: true });
    expect(token(theirs, pad)).toMatchObject({ ok: false });
  });

  it('knows after a handover to the sign-in screen whose session it was', async () => {
    const r = await password('password of a friend', pad);
    if (!r.ok) throw new Error('refused');
    const resume = auth.issueResume(pad, r.origin, r.epoch);
    const next = new HostAuth(SALT);
    next.loadUnattended(fromBase64Url(auth.unattended()!));
    next.loadUnattended(fromBase64Url(auth.unattended('friend')!), 'friend');
    next.importResume(parseGrants(packGrants(auth.exportResume(false))));
    const c = ctx('token', pad);
    const on = next.check(c, clientProof(fromBase64Url(resume), c));
    expect(on.ok && next.secretAt(on.epoch)).toBe('friend');
  });
});
