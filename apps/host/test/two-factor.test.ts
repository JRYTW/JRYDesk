import { codeProof, fromBase32, totpCode, totpStep, TOTP_STEP_MS } from '@jrydesk/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseTwoFactor, TwoFactor } from '../src/main/two-factor.ts';

const session = new Uint8Array(32).fill(7);
let now: number;
let two: TwoFactor;
let secret: Uint8Array;
let recovery: string[];
const code = (offset = 0) => totpCode(secret, totpStep(now) + offset);
const check = (c: string) => two.check(session, codeProof(session, c));

beforeEach(() => {
  now = 1_800_000_000_000;
  two = new TwoFactor(() => now);
  secret = two.offer();
  recovery = two.confirm(code())!;
  now += 10 * TOTP_STEP_MS;
});

describe('two-step verification', () => {
  it('is on only after a right code for the secret that was shown last', () => {
    const t = new TwoFactor(() => now);
    expect(t.confirm('123456')).toBeNull();
    const first = t.offer();
    const second = t.offer();
    expect(t.confirm(totpCode(first, totpStep(now)))).toBeNull();
    expect([t.recoveryLeft, t.stored]).toEqual([null, null]);
    const digits = totpCode(second, totpStep(now));
    const codes = t.confirm(`${digits.slice(0, 3)} ${digits.slice(3)}`)!;
    expect(codes.length).toBe(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect(t.recoveryLeft).toBe(8);
    // The code that switched it on is used up.
    expect(t.check(session, codeProof(session, digits))).toBe(false);
  });

  it('takes the steps next to the current one, and no others', () => {
    expect([check(code(-2)), check(code(2))]).toEqual([false, false]);
    expect([check(code(-1)), check(code(0)), check(code(1))]).toEqual([true, true, true]);
  });

  it('takes every code once, also when the clock moves on', () => {
    const shown = code(1);
    expect(check(shown)).toBe(true);
    expect(check(shown)).toBe(false);
    now += 2 * TOTP_STEP_MS;
    expect(check(shown)).toBe(false);
  });

  it('takes a recovery code once and reports the change', () => {
    let saved = 0;
    two.onChange = () => saved++;
    expect(check(recovery[3]!.toLowerCase().replace('-', ' '))).toBe(true);
    expect([two.recoveryLeft, saved]).toEqual([7, 1]);
    expect(check(recovery[3]!)).toBe(false);
    expect(check(recovery[4]!)).toBe(true);
  });

  it('refuses a proof made for another handshake', () => {
    expect(two.check(session, codeProof(new Uint8Array(32), code()))).toBe(false);
    expect(two.check(session, '')).toBe(false);
    expect(two.check(session, code())).toBe(false);
  });

  it('survives storage, and rejects damaged storage', () => {
    const text = JSON.stringify(two.stored);
    const again = new TwoFactor(() => now);
    again.load(parseTwoFactor(text));
    expect(again.check(session, codeProof(session, code()))).toBe(true);
    expect(fromBase32(two.stored!.secret)).toEqual(secret);
    for (const bad of ['', 'null', '{}', '[]', '{"secret":"AAAA","recovery":[]}', text.replace('"recovery":[', '"recovery":[1,')]) expect(parseTwoFactor(bad)).toBeNull();
  });
});
