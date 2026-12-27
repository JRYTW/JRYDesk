import { pbkdf2Sync, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as p from '../src/index.ts';

const ctx: p.AuthContext = { hostId: '123456789', method: 'password', clientNonce: 'c'.repeat(22), hostNonce: 'h'.repeat(22), deviceId: 'd'.repeat(22) };
const mac = 'A'.repeat(43);

describe('crypto', () => {
  afterEach(() => vi.unstubAllGlobals());
  const salt = p.toBase64Url(new Uint8Array(16).fill(7));
  const expected = new Uint8Array(pbkdf2Sync('密碼abc', Buffer.alloc(16, 7), 50_000, 32, 'sha256'));

  it('derives the same key with WebCrypto', async () => {
    expect(await p.deriveKey('密碼abc', salt, 50_000)).toEqual(expected);
  });
  it('derives the same key without crypto.subtle (plain http)', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => real.getRandomValues(a as Uint8Array<ArrayBuffer>) });
    expect(await p.deriveKey('密碼abc', salt, 50_000)).toEqual(expected);
  });
  it('matches node HMAC and separates roles and contexts', () => {
    const k = new Uint8Array(32).fill(1);
    const want = createHmac('sha256', k)
      .update(JSON.stringify(['palmdesk/1 client', ctx.hostId, ctx.method, ctx.clientNonce, ctx.hostNonce, ctx.deviceId]))
      .digest('base64url');
    expect(p.clientProof(k, ctx)).toBe(want);
    const all = [p.clientProof(k, ctx), p.hostProof(k, ctx), p.toBase64Url(p.sessionKey(k, ctx)), p.clientProof(k, { ...ctx, method: 'token' })];
    expect(new Set(all).size).toBe(4);
    expect(p.sdpMac(k, 'offer', 'x')).not.toBe(p.sdpMac(k, 'answer', 'x'));
  });
  it('round-trips tokens', () => {
    const t = p.randomToken();
    expect(t).toHaveLength(43);
    expect(p.toBase64Url(p.fromBase64Url(t))).toBe(t);
    expect(p.safeEqual(t, t)).toBe(true);
    expect(p.safeEqual(t, t.slice(1) + '!')).toBe(false);
  });
});

describe('validation', () => {
  it('accepts JSON strings and strips unknown fields', () => {
    expect(p.parseInput('{"t":"move","x":0.5,"y":1,"evil":1}')).toEqual({ t: 'move', x: 0.5, y: 1 });
  });
  it.each([
    [p.parseInput, { t: 'move', x: 1.1, y: 0 }],
    [p.parseInput, { t: 'move', x: NaN, y: 0 }],
    [p.parseInput, { t: 'btn', b: 'left', down: true, x: 0.5 }],
    [p.parseInput, { t: 'combo', codes: [] }],
    [p.parseInput, { t: 'key', code: '../x', down: true }],
    [p.parseInput, null],
    [p.parseInput, '{bad'],
    [p.parseInput, []],
    [p.parseToServer, { t: 'client:connect', v: 1, hostId: '012345678' }],
    [p.parseToServer, { t: 'relay', sessionId: 's' }],
    [p.parsePeerFromClient, { t: 'auth', method: 'password', mac: 'short' }],
    [p.parsePeerFromHost, { t: 'challenge', hostNonce: ctx.hostNonce, salt: ctx.hostNonce, iterations: 1, hostName: 'x', methods: [] }],
    [p.parseControlFromClient, { t: 'system', action: 'format-c' }],
    [p.parseFileFromClient, { t: 'upload', id: -1, name: 'a', size: 1 }],
  ])('rejects malformed input %#', (fn, value) => {
    expect((fn as (v: unknown) => unknown)(value)).toBeNull();
  });
  it('accepts the handshake', () => {
    const perms = { input: true, clipboard: true, files: false, audio: true, system: false, draw: false, record: false, print: false, privacy: false, tunnel: false };
    for (const m of [
      { t: 'challenge', hostNonce: ctx.hostNonce, salt: ctx.hostNonce, iterations: 100_000, hostName: 'PC', methods: ['password', 'prompt'] },
      { t: 'auth-ok', mac, permissions: perms },
      { t: 'auth-fail', reason: 'locked', retryAfterMs: 60_000 },
      { t: 'sdp', type: 'offer', sdp: 'v=0', mac: '' },
      { t: 'ice', candidate: null },
    ]) expect(p.parsePeerFromHost(m)).toEqual(m);
  });
});

it('encodes file chunks', () => {
  const c = p.decodeChunk(p.encodeChunk(0xfffffffe, new Uint8Array([1, 2, 3])));
  expect(c).toEqual({ id: 0xfffffffe, data: new Uint8Array([1, 2, 3]) });
  expect(p.decodeChunk(new Uint8Array(3))).toBeNull();
  expect(p.decodeChunk(new Uint8Array(5 + p.FILE_CHUNK_BYTES))).toBeNull();
});

it('normalizes host ids', () => {
  expect(p.normalizeHostId('123 456-789')).toBe('123456789');
  expect(p.normalizeHostId('023456789')).toBeNull();
  expect(p.formatHostId('123456789')).toBe('123 456 789');
});
