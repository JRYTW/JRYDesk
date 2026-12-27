import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as p from '../src/index.ts';

const v = JSON.parse(readFileSync(new URL('../vectors/v3.json', import.meta.url), 'utf8'));

describe('accounts', () => {
  it('reads licence codes as people type them', () => {
    for (const [typed, code] of v.account.licences) expect(p.normalizeLicence(typed)).toBe(code);
    expect(p.formatLicence('ABCDEFGHJKMNPQRSTUVW')).toBe('ABCDE-FGHJK-MNPQR-STUVW');
    expect(p.formatLicence('SHOP2027')).toBe('SHOP2027');
    expect([...p.LICENCE_LETTERS].every((c) => p.LICENCE_CODE.test(c.repeat(20)))).toBe(true);
  });
  it('takes only the answer to its own sign-in', () => {
    const { back, code, state } = v.account;
    expect(p.signInCode(back, state)).toBe(code);
    expect(p.signInCode(`https://desk.example.com/#code=${code}&state=${state}`, state)).toBe(code);
    expect(p.signInCode(back, 'other')).toBeNull();
    expect(p.signInCode(`jrydesk://signin?state=${state}&code=<x>`, state)).toBeNull();
    expect(p.signInCode('jrydesk://signin', state)).toBeNull();
  });
  it('compares plans', () => {
    expect(p.betterPlan('free', 'paid')).toBe('paid');
    expect(p.betterPlan('admin', 'paid')).toBe('admin');
    expect([p.planLimit('free'), p.planLimit('paid'), p.planLimit('admin')]).toEqual([600_000, null, null]);
  });
  it('trusts nothing in the answer of a server', () => {
    const badge = `${'x'.repeat(24)}.${'A'.repeat(86)}`;
    const account = { id: 'a', name: 'n', email: 'e@example.com', picture: 'https://evil.example/x.png', plan: 'boss', until: 5 };
    expect(p.parseMe({ account, licence: null, plan: 'paid', until: null, owner: 'yes', badge, book: null })).toEqual({
      account: { ...account, picture: '', plan: 'free' }, licence: null, plan: 'paid', until: null, owner: false, badge, book: null,
    });
    expect(p.parseMe({ badge: 'x' })).toBeNull();
    expect(p.isPicture('data:image/svg+xml;base64,AAAA')).toBe(false);
    expect(p.parseHostPlan({ plan: 'paid', limits: true, badgeKey: 'short' })).toBeNull();
    expect(p.parseBadge('{"v":1,"plan":"paid","device":"d","until":9}')).toEqual({ v: 1, plan: 'paid', device: 'd', until: 9, signedIn: false });
    expect(p.parseBadge('nonsense')).toBeNull();
  });
  it('keeps the presence key in the address book', () => {
    const key = p.newSyncKey();
    const item: p.BookItem = { hostId: '482915037', server: 'https://a.example', name: 'n', alias: '', favorite: false, presence: v.presence.key, editedAt: 1 };
    expect(p.openBook(key, p.sealBook(key, [item]))).toEqual([item]);
    expect(p.presenceProof(v.presence.key)).toBe(v.presence.proof);
  });
});
