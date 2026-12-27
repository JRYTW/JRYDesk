import { clientProof, fromBase64Url, PERMISSION_KEYS, randomToken, type AuthContext, type Permissions } from '@jrydesk/protocol';
import { describe, expect, it } from 'vitest';
import { HostAuth, RESUME_MS } from '../src/main/auth.ts';
import { mergeRecovery, packGrants, packStore, parseGrants, parseStore, type SignInStore } from '../src/main/handover.ts';

const store = (over: Partial<SignInStore> = {}): SignInStore => ({
  mode: 'internet', server: 'https://desk.example', serverKey: 'key', identity: { hostId: '123456789', hostSecret: randomToken(32) }, wake: null,
  salt: randomToken(16), unattended: randomToken(32), twoFactor: null, trusted: [], allowMany: true, input: true, system: false, ...over,
});
const all = (on: boolean) => Object.fromEntries(PERMISSION_KEYS.map((k) => [k, on])) as Permissions;

describe('settings for the sign-in host', () => {
  it('arrive as they were sent', () => {
    const s = store({ trusted: [{ deviceId: randomToken(16), name: 'Anna', token: randomToken(32), createdAt: 1, lastUsedAt: 2 } as SignInStore['trusted'][number]] });
    expect(parseStore(packStore(s))).toEqual(s);
  });

  it('bring the plan and the proof of presence, if they are any', () => {
    const more = { presence: 'p'.repeat(43), plan: { plan: 'free' as const, limits: true, badgeKey: 'k'.repeat(43), signedIn: true } };
    expect(parseStore(packStore(store(more)))).toMatchObject(more);
    const bad = parseStore(JSON.stringify({ ...store(), presence: 'x', plan: { plan: 'gold' } }))!;
    expect(bad).not.toHaveProperty('presence');
    expect(bad).not.toHaveProperty('plan');
  });

  it('do not exist when nobody could sign in with them', () => {
    expect(packStore(store({ unattended: null }))).toBe('');
    expect(packStore(store({ identity: { hostSecret: randomToken(32) } }))).toBe('');
  });

  it('are refused as a whole when an important part is wrong', () => {
    const good = JSON.parse(packStore(store())) as Record<string, unknown>;
    for (const bad of [{ mode: 'x' }, { server: 'https://user:pw@desk.example' }, { server: 5 }, { identity: null }, { identity: { hostId: '12', hostSecret: randomToken(32) } }, { salt: '' }, { salt: [] }]) {
      expect(parseStore(JSON.stringify({ ...good, ...bad })), JSON.stringify(bad)).toBeNull();
    }
    for (const blob of ['', '[]', 'null', '{', '"x"']) expect(parseStore(blob)).toBeNull();
  });

  it('never lose the second step: unreadable is not the same as switched off', () => {
    const s = parseStore(JSON.stringify({ ...store(), twoFactor: { secret: 1 } }))!;
    expect([s.twoFactor, s.unattended]).toEqual([null, null]);
  });

  it('do not work with a password that is none, and say so quietly', () => {
    for (const unattended of ['!'.repeat(43), 'A', '====', randomToken(31), 7]) {
      expect(parseStore(JSON.stringify({ ...store(), unattended }))?.unattended, String(unattended)).toBeNull();
    }
  });

  it('grant nothing that is not there', () => {
    const { input, system, trusted } = parseStore(JSON.stringify({ ...store(), input: 'yes', system: 1, trusted: [{ deviceId: 'x' }, null, 5] }))!;
    expect([input, system, trusted]).toEqual([false, false, []]);
  });
});

describe('recovery codes', () => {
  const two = (recovery: string[], secret = 'S') => ({ secret, recovery }) as unknown as NonNullable<SignInStore['twoFactor']>;
  it('that were used at the sign-in screen are gone, and none can be added there', () => {
    expect(mergeRecovery(two(['a', 'b', 'c']), two(['a', 'c', 'evil']))).toMatchObject({ recovery: ['a', 'c'] });
    expect(mergeRecovery(two(['a']), two(['a', 'evil']))).toBeNull();
    // Two-step verification was set up anew meanwhile.
    expect(mergeRecovery(two(['a']), two([], 'other'))).toBeNull();
    expect(mergeRecovery(null, two([]))).toBeNull();
  });
});

describe('sessions that go on', () => {
  const proof = (hostId: string, deviceId: string, token: string) => {
    const c: AuthContext = { hostId, method: 'token', clientNonce: randomToken(32), hostNonce: randomToken(32), deviceId };
    return [c, clientProof(fromBase64Url(token), c)] as const;
  };

  it('continue with their token at the next host, with what was allowed, for a limited time', () => {
    let now = 1000;
    const [a, b] = [new HostAuth(randomToken(16), () => now), new HostAuth(randomToken(16), () => now)];
    const deviceId = randomToken(16);
    const token = randomToken(32);
    const permissions = { ...all(true), files: false };
    a.importResume([{ deviceId, token, origin: 'unattended', current: true, permissions }]);
    const grants = parseGrants(packGrants(a.exportResume(true)));
    expect(grants).toEqual([{ deviceId, token, origin: 'unattended', current: true, permissions }]);
    b.importResume(grants);
    expect(b.check(...proof('123456789', deviceId, token))).toMatchObject({ ok: true, origin: 'unattended' });
    expect(b.check(...proof('123456789', deviceId, randomToken(32)))).toMatchObject({ ok: false });
    expect(b.check(...proof('123456789', randomToken(16), token))).toMatchObject({ ok: false });
    now += RESUME_MS + 1;
    expect(b.check(...proof('123456789', deviceId, token))).toMatchObject({ ok: false });
  });

  it('are ignored when broken', () => {
    const good = { deviceId: randomToken(16), token: randomToken(32), origin: 'prompt', current: 'yes', permissions: { input: true, files: 'true' } };
    const [g, ...rest] = parseGrants(JSON.stringify({ resume: [good, { ...good, token: '' }, { ...good, deviceId: '../..' }, { ...good, origin: 'admin' }, null, []] }));
    expect([g, rest]).toEqual([{ ...good, current: false, permissions: { ...all(false), input: true } }, []]);
    for (const blob of ['', '{}', '{"resume":5}', 'x']) expect(parseGrants(blob)).toEqual([]);
    expect(parseGrants(packGrants(Array(80).fill(g)))).toHaveLength(50);
  });
});
