import { describe, expect, it } from 'vitest';
import { randomToken } from '@jrydesk/protocol';
import { iceServerFactory } from '../src/ice.ts';
import { limitKey } from '../src/ip.ts';
import { RateLimiter } from '../src/limits.ts';
import { HostRegistry } from '../src/registry.ts';
import { tempDir } from './helpers.ts';

describe('RateLimiter', () => {
  it('resets after the window and stays bounded', () => {
    const r = new RateLimiter(2, 1000, 3);
    expect([r.allow('a', 0), r.allow('a', 1), r.allow('a', 2), r.allow('a', 1000)]).toEqual([true, true, false, true]);
    for (let i = 0; i < 50; i++) r.allow(`k${i}`, 1001);
    expect(r.size).toBe(3);
    r.sweep(3000);
    expect(r.size).toBe(0);
  });
});

it('groups IPv6 addresses by /64', () => {
  expect(limitKey('2001:db8:0:1::5')).toBe(limitKey('2001:0db8:0:1:ffff:1:2:3'));
  expect(limitKey('2001:db8:0:1::5')).not.toBe(limitKey('2001:db8:0:2::5'));
  expect(limitKey('::1')).toBe('0:0:0:0');
  expect(limitKey('192.168.1.2')).toBe('192.168.1.2');
});

it('evicts the least recently seen offline host when full', async () => {
  const reg = await HostRegistry.load(await tempDir(), () => {}, 2);
  const [a, b] = [randomToken(), randomToken()];
  reg.claim('111111111', a, () => false);
  reg.claim('222222222', b, () => false);
  reg.claim('333333333', randomToken(), (id) => id === '111111111');
  expect(reg.claim('111111111', randomToken(), () => true)).toBeNull();
  expect(reg.claim('222222222', randomToken(), (id) => id === '111111111')).toBe('222222222');
  await reg.flush();
});

it('leaves out TURN without a secret and drops malformed URLs', () => {
  const logs: string[] = [];
  const ice = iceServerFactory({ stunUrls: ['stun:a', 'http://b'], turnUrls: ['turn:c'] }, (m) => logs.push(m));
  expect(ice()).toEqual([{ urls: ['stun:a'] }]);
  expect(logs).toHaveLength(2);
  expect(iceServerFactory({}, () => {})()).toEqual([{ urls: ['stun:stun.l.google.com:19302'] }]);
});
