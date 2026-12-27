import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyBook, deskKey, parseDeskToken, readDesks, toBook, touchDesk, type Desk } from '../src/main/desk-book.ts';
import { download, fetchUpdate, isNewer, isOffer, openEnvelope, readPublicKey, type Fetch } from '../src/main/update-core.ts';

const desk = (hostId: string, patch: Partial<Desk> = {}): Desk => ({ server: 'https://desk.example.com', hostId, name: 'PC', alias: '', favorite: false, lastAt: 1, editedAt: 1, token: null, ...patch });

describe('address book', () => {
  it('keeps the same id on two servers apart', () => {
    let list = touchDesk([], 'https://a.example', '482915037', 'A', 1);
    list = touchDesk(list, 'https://b.example', '482915037', 'B', 2);
    expect(list.map((d) => d.name)).toEqual(['B', 'A']);
    list = touchDesk(list, 'https://a.example', '482915037', '', 3);
    expect(list.map((d) => [d.name, d.lastAt])).toEqual([['A', 3], ['B', 2]]);
  });
  it('keeps alias, favourite and login when a computer is used again', () => {
    const list = touchDesk([desk('482915037', { alias: '書房', favorite: true, token: 'x' })], 'https://desk.example.com', '482915037', '新名稱', 9);
    expect(list).toEqual([desk('482915037', { alias: '書房', favorite: true, token: 'x', name: '新名稱', lastAt: 9, editedAt: 9 })]);
    // Being used is nothing that other devices have to know.
    expect(touchDesk(list, 'https://desk.example.com', '482915037', '新名稱', 20)[0]).toMatchObject({ lastAt: 20, editedAt: 9 });
  });
  it('drops only old computers that nobody marked', () => {
    let list = [desk('100000000', { favorite: true, lastAt: 0 }), desk('100000001', { token: 'x', lastAt: 0 }), desk('100000002', { lastAt: 0 })];
    for (let i = 0; i < 60; i++) list = touchDesk(list, 'https://desk.example.com', String(200000000 + i), 'PC', 10 + i);
    expect(list).toHaveLength(62);
    expect(list.slice(-2).map((d) => d.hostId)).toEqual(['100000000', '100000001']);
  });
  it('takes over the merged book, but keeps what only this PC knows', () => {
    const wake = { macs: ['aa:bb:cc:dd:ee:ff'], broadcasts: [], key: 'k'.repeat(43) };
    const list = [desk('482915037', { token: 'x', lastAt: 7 }), desk('482915038')];
    const items = [
      { ...toBook([desk('482915037')])[0]!, alias: '書房', wake, editedAt: 9 },
      { ...toBook([desk('482915038')])[0]!, deleted: true as const },
      ...toBook([desk('482915039', { name: '新的' })]),
      ...toBook([desk('482915040', { server: 'http://evil.example' })]),
    ];
    expect(applyBook(list, items)).toEqual([
      desk('482915037', { token: 'x', lastAt: 7, alias: '書房', wake, editedAt: 9 }), desk('482915039', { name: '新的', lastAt: 0 }),
    ]);
    expect(JSON.stringify(toBook(list))).not.toContain('token');
  });
  it('still knows how to wake a computer when the others do not', () => {
    const wake = { macs: ['aa:bb:cc:dd:ee:ff'], broadcasts: [], key: 'k'.repeat(43) };
    const merged = applyBook([desk('482915037', { wake })], toBook([desk('482915037', { alias: '書房', editedAt: 9 })]));
    expect(merged).toMatchObject([{ alias: '書房', wake }]);
  });
  it('gives the key to its presence to the other devices, and does not lose it to one that has none', () => {
    const presence = 'p'.repeat(43);
    expect(toBook([desk('482915037', { presence })])[0]).toMatchObject({ presence });
    expect(applyBook([desk('482915037', { presence })], toBook([desk('482915037', { alias: '書房', editedAt: 9 })]))).toMatchObject([{ alias: '書房', presence }]);
    expect(readDesks([{ ...desk('482915037'), presence: 'x' }])[0]).not.toHaveProperty('presence');
  });
  it('drops nothing while it is synchronised', () => {
    let list: Desk[] = [];
    for (let i = 0; i < 70; i++) list = touchDesk(list, 'https://desk.example.com', String(200000000 + i), 'PC', 10 + i, true);
    expect(list).toHaveLength(70);
    // Sync was stopped: the list stays as long as it is.
    const kept = list.length;
    expect(touchDesk(list, 'https://desk.example.com', list.at(-1)!.hostId, 'PC', 500)).toHaveLength(kept);
  });
  it('leaves out whatever is malformed on disk', () => {
    const good = desk('482915037');
    expect(readDesks([good, good, { ...good, hostId: '1' }, { ...good, server: 'http://evil.example' }, { ...good, server: 'https://x.example/path' }, null, 5])).toEqual([good]);
    expect(readDesks('x')).toEqual([]);
    expect(deskKey(good)).toBe('482915037@https://desk.example.com');
  });
  it('accepts only real tokens', () => {
    const token = 'a'.repeat(43);
    expect(parseDeskToken({ token, expiresAt: null, verified: true, more: 1 })).toEqual({ token, expiresAt: null, verified: true });
    for (const bad of [null, {}, { token: 'short' }, { token: `${token}=` }]) expect(parseDeskToken(bad)).toBeNull();
  });
});

describe('updates', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = (k: KeyObject) => (k.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');
  const key = readPublicKey(raw(publicKey))!;
  const setup = Buffer.from('the new program');
  const file = { file: 'JRYDesk-Setup-2.1.0.exe', size: setup.length, sha256: createHash('sha256').update(setup).digest('hex') };
  const info = { schema: 1, publishedAt: 1, windows: { version: '2.1.0', notes: [], setup: file } };
  const envelope = (v: unknown, k = privateKey) => {
    const payload = Buffer.from(JSON.stringify(v));
    return JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, k).toString('base64') });
  };
  let dir: string;
  beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-update-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const answering = (body: BodyInit, status = 200) => vi.fn<Fetch>(async () => new Response(body, { status }));

  it('accepts what we signed and nothing else', () => {
    expect(openEnvelope(envelope(info), key)).toEqual(info);
    expect(() => openEnvelope(envelope(info, generateKeyPairSync('ed25519').privateKey), key)).toThrow('簽章');
    const e = JSON.parse(envelope(info));
    e.payload = Buffer.from(JSON.stringify({ ...info, publishedAt: 2 })).toString('base64');
    expect(() => openEnvelope(JSON.stringify(e), key)).toThrow('簽章');
    expect(() => openEnvelope(envelope({ ...info, schema: 2 }), key)).toThrow('PD-841');
    expect(() => openEnvelope('<html>', key)).toThrow('PD-841');
    expect(readPublicKey('')).toBeNull();
    expect(readPublicKey('AAAA')).toBeNull();
  });
  it('says so when a server has no updates, and refuses an endless answer', async () => {
    await expect(fetchUpdate('https://s.example', 'secret', key, answering('', 404))).rejects.toThrow('PD-844');
    const get = answering(envelope(info));
    await fetchUpdate('https://s.example', 'secret', key, get);
    expect(get.mock.calls[0]![0]).toBe('https://s.example/updates/secret/latest.json');
    expect((await fetchUpdate('https://s.example', 'secret', key, answering(envelope(info)))).windows?.version).toBe('2.1.0');
    await expect(fetchUpdate('https://s.example', 'secret', key, answering('x'.repeat(70_000)))).rejects.toThrow('PD-841');
    await expect(fetchUpdate('https://s.example', 'secret', key, answering('', 500))).rejects.toThrow('PD-844');
  });
  it('goes by the build where there is one, whatever the version says', () => {
    const own = { version: '5.0.0', build: 52 };
    expect([isOffer({ version: '5.0.0', build: '52' }, own), isOffer({ version: '5.0.0', build: '54' }, own), isOffer({ version: '5.0.0', build: '53' }, own), isOffer({ version: '5.0.1' }, own), isOffer({ version: '5.0.0' }, own)])
      .toEqual([false, true, true, true, false]);
  });
  it('only goes forward', () => {
    expect([isNewer('2.1.0', '2.0.9'), isNewer('2.0.0', '2.0.0'), isNewer('1.9.9', '2.0.0'), isNewer('9', '2.0.0')]).toEqual([true, false, false, false]);
  });
  it('downloads once, checks it, and clears older installers', async () => {
    fs.writeFileSync(path.join(dir, 'JRYDesk-Setup-2.0.5.exe'), 'old');
    const get = answering(setup);
    const target = await download('https://s.example', 'secret', file, dir, get, () => {});
    expect(get.mock.calls[0]![0]).toBe('https://s.example/updates/secret/JRYDesk-Setup-2.1.0.exe');
    expect(fs.readdirSync(dir)).toEqual(['JRYDesk-Setup-2.1.0.exe']);
    expect(await download('https://s.example', 'secret', file, dir, get, () => {})).toBe(target);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('never leaves a damaged, short or oversized file under the final name', async () => {
    for (const body of ['the new progran', 'the new', 'the new program and more']) {
      await expect(download('https://s.example', 'secret', file, dir, answering(body), () => {})).rejects.toThrow();
      expect(fs.existsSync(path.join(dir, file.file))).toBe(false);
    }
  });
});
