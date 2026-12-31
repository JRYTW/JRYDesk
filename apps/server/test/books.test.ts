import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOOK_PATH, bookAuth, bookId, MAX_BOOK_BYTES, newSyncKey, openBook, randomToken, sealBook, type BookItem } from '@jrydesk/protocol';
import { BookStore } from '../src/books.ts';
import { start, tempDir } from './helpers.ts';

const ITEM: BookItem = { hostId: '123456789', server: 'https://desk.example', name: 'PC', alias: '', favorite: false, editedAt: 1 };
const book = (port: number, key = newSyncKey(), ip = '1.1.1.1') => {
  const url = `http://127.0.0.1:${port}${BOOK_PATH}${bookId(key)}`;
  const call = (method: string, o: { rev?: string; body?: Uint8Array; auth?: string; headers?: Record<string, string> } = {}) =>
    fetch(url, {
      method, body: o.body as Uint8Array<ArrayBuffer> | undefined,
      headers: { 'X-Forwarded-For': ip, Authorization: `Bearer ${o.auth ?? bookAuth(key)}`, ...(o.rev !== undefined ? { 'If-Match': `"${o.rev}"` } : {}), ...o.headers },
    });
  return { key, url, call, put: (rev: string, items = [ITEM]) => call('PUT', { rev, body: sealBook(key, items) }) };
};
const tag = (r: Response) => r.headers.get('ETag')!.replaceAll('"', '');

describe('address books', () => {
  it('are created, read, replaced and deleted', async () => {
    const { port } = await start();
    const b = book(port);
    expect((await b.call('GET')).status).toBe(404);
    const made = await b.put('0');
    expect(made.status).toBe(200);
    const got = await b.call('GET');
    expect([got.status, tag(got), got.headers.get('Cache-Control')]).toEqual([200, tag(made), 'no-store']);
    expect(openBook(b.key, new Uint8Array(await got.arrayBuffer()))).toEqual([ITEM]);
    const next = await b.put(tag(made), []);
    expect([next.status, tag(next) !== tag(made)]).toEqual([200, true]);
    expect((await b.call('DELETE')).status).toBe(204);
    expect((await b.call('GET')).status).toBe(404);
    expect((await b.call('DELETE')).status).toBe(204);
  });

  it('are as many as the owner of the server wants', async () => {
    const { port } = await start({ maxBooks: 2 });
    const [a, b, c] = [book(port), book(port), book(port)];
    expect([await a.put('0'), await b.put('0'), await c.put('0')].map((r) => r.status)).toEqual([200, 200, 507]);
    await a.call('DELETE');
    expect((await c.put('0')).status).toBe(200);
  });

  it('let one of two devices win, and tell the other', async () => {
    const { port } = await start();
    const b = book(port);
    expect((await Promise.all([b.put('0'), b.put('0'), b.put('0')])).map((r) => r.status).sort()).toEqual([200, 412, 412]);
    const rev = tag(await b.call('GET'));
    expect((await Promise.all([b.put(rev), b.put(rev)])).map((r) => r.status).sort()).toEqual([200, 412]);
    expect((await b.put('0')).status).toBe(412);
    // A book that was deleted and made again is not the old one.
    await b.call('DELETE');
    await b.put('0');
    expect((await b.put(rev)).status).toBe(412);
    expect((await b.call('PUT', { rev: `x`, headers: { 'If-Match': `W/"${tag(await b.call('GET'))}"` }, body: sealBook(b.key, []) })).status).toBe(200);
  });

  it('belong to whoever made them', async () => {
    const { port } = await start();
    const b = book(port);
    await b.put('0');
    const auth = randomToken(32);
    for (const method of ['GET', 'DELETE']) expect((await b.call(method, { auth })).status).toBe(403);
    expect((await b.call('PUT', { auth, rev: '0', body: sealBook(b.key, []) })).status).toBe(403);
    for (const Authorization of ['', 'Bearer', 'Bearer x', `Basic ${auth}`]) expect((await b.call('GET', { headers: { Authorization } })).status).toBe(401);
    expect((await b.call('GET')).status).toBe(200);
  });

  it('refuse other websites, wrong ids, methods and sizes', async () => {
    const { port } = await start();
    const b = book(port);
    await b.put('0');
    expect((await b.call('GET', { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await b.call('GET', { headers: { Origin: `http://127.0.0.1:${port}` } })).status).toBe(200);
    for (const id of ['', 'short', '%2e%2e%2fhosts.json', `${bookId(b.key)}/x`, `${bookId(b.key)}?x`]) {
      expect((await fetch(`http://127.0.0.1:${port}${BOOK_PATH}${id}`, { headers: { Authorization: `Bearer ${bookAuth(b.key)}` } })).status).toBe(404);
    }
    for (const method of ['POST', 'OPTIONS', 'PATCH']) expect((await b.call(method)).status).toBe(405);
    const rev = tag(await b.call('GET'));
    expect((await b.call('PUT', { rev, body: new Uint8Array(MAX_BOOK_BYTES + 1) })).status).toBe(413);
    expect((await b.call('PUT', { rev, body: new Uint8Array(MAX_BOOK_BYTES) })).status).toBe(200);
    expect((await b.call('PUT', { rev: tag(await b.call('GET')), body: new Uint8Array(3) })).status).toBe(400);
    expect((await b.call('PUT', { body: new Uint8Array(100) })).status).toBe(428);
  });

  it('allow sixty requests a minute from one address', async () => {
    const { port } = await start({ trustProxy: true });
    const b = book(port);
    const codes: number[] = [];
    for (let i = 0; i < 181; i++) codes.push((await b.call('GET')).status);
    expect(codes).toEqual([...Array(180).fill(404), 429]);
    expect((await book(port, b.key, '2.2.2.2').call('GET')).status).toBe(404);
  });

  it('survive a restart, and the disk holds neither the token nor anything readable', async () => {
    const dataDir = await tempDir();
    const first = await start({ dataDir });
    const b = book(first.port);
    const rev = tag(await b.put('0'));
    await first.close();
    const names = await readdir(join(dataDir, 'books'));
    expect(names).toEqual([expect.stringMatching(/^[0-9a-f]{40}\.json$/)]);
    const text = await readFile(join(dataDir, 'books', names[0]!), 'utf8');
    for (const secret of [bookAuth(b.key), bookId(b.key), ITEM.hostId, 'desk.example']) expect(text).not.toContain(secret);
    const again = book((await start({ dataDir })).port, b.key);
    expect(tag(await again.call('GET'))).toBe(rev);
  });

  it('that are damaged on disk are an error, never "not found"', async () => {
    const dataDir = await tempDir();
    const { port } = await start({ dataDir });
    const b = book(port);
    await b.put('0');
    const [name] = await readdir(join(dataDir, 'books'));
    await writeFile(join(dataDir, 'books', name!), '{');
    expect((await b.call('GET')).status).toBe(500);
    expect((await b.put('0')).status).toBe(500);
  });

  it('are thrown away after a year without use; leftovers of a crash too', async () => {
    const dataDir = await tempDir();
    const first = await start({ dataDir });
    const [old, used] = [book(first.port), book(first.port)];
    await old.put('0');
    const [name] = await readdir(join(dataDir, 'books'));
    await used.put('0');
    await first.close();
    const longAgo = Date.now() / 1000 - 366 * 24 * 3600;
    await utimes(join(dataDir, 'books', name!), longAgo, longAgo);
    await writeFile(join(dataDir, 'books', 'x.json.tmp'), 'half');
    await mkdir(join(dataDir, 'books', 'folder'));
    const { port } = await start({ dataDir });
    expect((await book(port, old.key).call('GET')).status).toBe(404);
    expect((await book(port, used.key).call('GET')).status).toBe(200);
    expect((await readdir(join(dataDir, 'books'))).length).toBe(2);
  });

  it('stop at the limits for new ones, while the others still work', async () => {
    const { createServer } = await import('node:http');
    const serve = async (limits: object) => {
      const store = await BookStore.load(await tempDir(), true, () => {}, limits);
      const http = createServer(store.handle);
      await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
      return { port: (http.address() as { port: number }).port, close: async () => { http.closeAllConnections(); http.close(); await store.close(); } };
    };
    const full = await serve({ maxBooks: 1 });
    const mine = book(full.port);
    const rev = tag(await mine.put('0'));
    expect((await book(full.port).put('0')).status).toBe(507);
    expect((await mine.put(rev)).status).toBe(200);
    await full.close();
    const few = await serve({ newPerHour: 2 });
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await book(few.port).put('0')).status);
    expect(codes).toEqual([200, 200, 429]);
    expect((await book(few.port, undefined, '2.2.2.2').put('0')).status).toBe(200);
    await few.close();
  });
});
