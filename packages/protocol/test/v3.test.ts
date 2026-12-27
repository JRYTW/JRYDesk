import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as p from '../src/index.ts';
// @ts-expect-error plain script
import { vectors as fresh } from '../vectors/make.mjs';

const v = JSON.parse(readFileSync(new URL('../vectors/v3.json', import.meta.url), 'utf8')) as typeof fresh;
const parsers: Record<string, (m: unknown) => unknown> = {
  peerFromHost: p.parsePeerFromHost, peerFromClient: p.parsePeerFromClient, fromServer: p.parseFromServer, toServer: p.parseToServer,
  controlFromHost: p.parseControlFromHost, controlFromClient: p.parseControlFromClient, fileFromHost: p.parseFileFromHost, fileFromClient: p.parseFileFromClient,
};

it('the shared vectors are up to date (node vectors/make.mjs)', () => expect(v).toEqual(JSON.parse(JSON.stringify(fresh))));

describe('messages of 3.0', () => {
  for (const [kind, list] of Object.entries(v.good as Record<string, unknown[]>)) {
    it.each(list)(`${kind} accepts %j`, (m) => expect(parsers[kind]!(JSON.stringify(m))).toEqual(m));
  }
  for (const [kind, list] of Object.entries(v.bad as Record<string, unknown[]>)) {
    it.each(list)(`${kind} refuses %j`, (m) => expect(parsers[kind]!(m)).toBeNull());
  }
  it('treats missing permissions as refused and drops unknown features', () => {
    expect(p.parseControlFromHost({ t: 'permissions', permissions: v.permissions.from })).toEqual({ t: 'permissions', permissions: v.permissions.to });
    const hello = { t: 'hello', clientNonce: 'c'.repeat(22), clientName: 'x', deviceId: 'd'.repeat(22) };
    expect(p.parsePeerFromClient({ ...hello, features: ['teleport', 'clip'] })).toEqual({ ...hello, features: ['clip'] });
    expect(p.parsePeerFromClient(hello)).toEqual(hello);
  });
  it('keeps relative paths inside their folder', () => {
    for (const x of v.relative.good) expect(p.isRelativePath(x), x).toBe(true);
    for (const x of v.relative.bad) expect(p.isRelativePath(x), x).toBe(false);
  });
  it.each([
    { t: 'draw', id: 1, color: 'red', width: 0.01, points: [0, 0], end: false }, { t: 'draw', id: 1, color: '#000000', width: 0.01, points: [0, 0, 1], end: false },
    { t: 'draw', id: 1, color: '#000000', width: 0.01, points: [0, 1.5], end: false }, { t: 'clip-set', id: '../../x', kind: 'image' },
  ])('refuses %j', (m) => expect(p.parseControlFromClient(m)).toBeNull());
  it('refuses a wake record without addresses', () => {
    const reg = { t: 'host:register', v: 1, hostSecret: 'A'.repeat(43), name: 'x' };
    const wake = { macs: ['0a:1b:2c:3d:4e:5f'], net: 'A'.repeat(43), proof: 'B'.repeat(43) };
    expect(p.parseToServer({ ...reg, wake })).toEqual({ ...reg, wake });
    expect(p.parseToServer({ ...reg, wake: { ...wake, macs: [] } })).toBeNull();
  });
});

it('makes the codes of RFC 6238', () => {
  const secret = p.fromBase32(v.totp.secret)!;
  expect(new TextDecoder().decode(secret)).toBe('12345678901234567890');
  expect(p.totpCode(secret, p.totpStep(59_000))).toBe('287082');
  expect(p.totpCode(secret, p.totpStep(1_111_111_109_000))).toBe('081804');
  expect(p.totpCode(secret, p.totpStep(20_000_000_000_000))).toBe('353130');
  expect(p.fromBase32('0189')).toBeNull();
});

describe('address book', () => {
  const key = p.newSyncKey();
  const item = (hostId: string, editedAt: number): p.BookItem => ({ hostId, server: 'https://a.example', name: 'n', alias: '', favorite: false, editedAt });
  it('opens only with its key and unchanged', () => {
    const sealed = p.sealBook(key, [item('123456789', 1)]);
    expect(p.openBook(key, sealed)).toEqual([item('123456789', 1)]);
    expect(p.openBook(p.newSyncKey(), sealed)).toBeNull();
    sealed[20]! ^= 1;
    expect(p.openBook(key, sealed)).toBeNull();
  });
  it('round-trips the sync key and link', () => {
    expect(p.parseSyncKey(p.formatSyncKey(key).toLowerCase())).toEqual(key);
    expect(p.parseSyncLink(p.syncLink('https://a.example', key))).toEqual({ origin: 'https://a.example', key });
    expect(p.parseSyncLink('jrydesk-sync:https://a.example/x#AAAA')).toBeNull();
  });
  it('merges to the same result in every order', () => {
    const { a, b, now, out } = v.book.merge;
    expect(p.mergeBooks(a, b, now)).toEqual(out);
    expect(p.mergeBooks(b, a, now)).toEqual(out);
    expect(p.mergeBooks(out, a, now)).toEqual(out);
    expect(out.find((i: p.BookItem) => i.hostId === '222222222')?.deleted).toBe(true);
    expect(p.mergeBooks([{ ...item('123456789', 1), deleted: true }], [], 1 + p.TOMBSTONE_MS)).toEqual([]);
  });
});

it('writes a zip that names, sizes and checksums agree in', () => {
  const parts: Uint8Array[] = [];
  const z = new p.ZipWriter((x) => parts.push(x));
  z.begin('相片', true); z.end();
  z.begin('相片/a.txt'); z.data(new TextEncoder().encode('123')); z.data(new TextEncoder().encode('456789')); z.end();
  z.finish();
  const b = Buffer.concat(parts);
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  expect(b.readUInt16LE(end + 10)).toBe(2);
  let i = b.readUInt32LE(end + 16);
  i += 46 + b.readUInt16LE(i + 28);
  expect(b.readUInt32LE(i)).toBe(0x02014b50);
  expect(b.readUInt32LE(i + 16)).toBe(0xcbf43926); // CRC-32 of "123456789"
  expect(b.readUInt32LE(i + 24)).toBe(9);
  expect(b.toString('utf8', i + 46, i + 46 + b.readUInt16LE(i + 28))).toBe('相片/a.txt');
});
