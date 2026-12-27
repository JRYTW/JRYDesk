import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bookId, formatSyncKey, newSyncKey, parseSyncKey, syncLink } from '@jrydesk/protocol';
import { startServer, type RunningServer } from '@jrydesk/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookSync, EDIT_MS, LOOK_MS, type SavedBook } from '../src/main/book-sync.ts';
import { applyBook, toBook, type Desk } from '../src/main/desk-book.ts';

let dir: string;
let server: RunningServer;
let origin: string;
const pcs: Pc[] = [];

/** A PC with its list, as DeskWindows wires it. */
class Pc {
  desks: Desk[] = [];
  saved: SavedBook | null = null;
  at: string | null = origin;
  calls: string[] = [];
  visible = false;
  before: (method: string) => Promise<void> = async () => {};
  book = this.make();
  constructor() {
    pcs.push(this);
  }
  make(): BookSync {
    return new BookSync({
      origin: () => this.at,
      items: () => toBook(this.desks),
      apply: (items) => (this.desks = applyBook(this.desks, items)),
      save: (b) => (this.saved = structuredClone(b)),
      changed: () => {},
      visible: () => this.visible,
      fetch: async (url, init) => {
        this.calls.push(init!.method!);
        await this.before(init!.method!);
        return fetch(url, init);
      },
    });
  }
  add(hostId: string, name = 'PC', patch: Partial<Desk> = {}): void {
    this.desks.push({ server: 'https://desk.example', hostId, name, alias: '', favorite: false, lastAt: 5, editedAt: 5, token: 'secret-login', ...patch });
  }
  change(hostId: string, patch: Partial<Desk>, editedAt = Date.now()): void {
    this.desks = this.desks.map((d) => (d.hostId === hostId ? { ...d, ...patch, editedAt } : d));
  }
  remove(hostId: string): void {
    const d = this.desks.find((x) => x.hostId === hostId)!;
    this.desks = this.desks.filter((x) => x !== d);
    this.book.removed(d);
  }
  get code(): string {
    return formatSyncKey(this.book.secret!.key);
  }
  names = () => this.desks.map((d) => d.alias || d.name).sort();
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-book-'));
  server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir });
  origin = `http://127.0.0.1:${server.port}`;
});
afterEach(async () => {
  for (const p of pcs.splice(0)) p.book.close();
  await server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function pair(): Promise<[Pc, Pc]> {
  const [a, b] = [new Pc(), new Pc()];
  a.add('100000001', 'Anna');
  b.add('100000002', 'Ben');
  expect(await a.book.create()).toBeNull();
  expect(await b.book.join(a.code)).toBeNull();
  await a.book.sync();
  return [a, b];
}

describe('two address books', () => {
  it('become one, without the logins', async () => {
    const [a, b] = await pair();
    expect([a.names(), b.names()]).toEqual([['Anna', 'Ben'], ['Anna', 'Ben']]);
    expect(a.desks.map((d) => d.token)).toEqual(['secret-login', null]);
    const disk = fs.readdirSync(path.join(dir, 'books')).map((f) => fs.readFileSync(path.join(dir, 'books', f), 'utf8')).join();
    expect(disk).not.toMatch(/Anna|secret-login/);
  });

  it('keep the names of the others when a PC joins that knows the same computers without a name', async () => {
    const [a, b] = [new Pc(), new Pc()];
    a.add('100000001', 'DESKTOP-1', { alias: '書房', favorite: true, editedAt: 10 });
    a.add('100000002', 'DESKTOP-2', { alias: '客廳', editedAt: 10 });
    b.add('100000001', 'DESKTOP-1', { editedAt: 99 });
    b.add('100000002', 'DESKTOP-2', { alias: '媒體主機', editedAt: 99 });
    b.add('100000003', 'DESKTOP-3', { editedAt: 99 });
    expect(await a.book.create()).toBeNull();
    expect(await b.book.join(a.code)).toBeNull();
    await a.book.sync();
    for (const p of [a, b]) {
      expect(p.names()).toEqual(['DESKTOP-3', '媒體主機', '書房']);
      expect(p.desks.find((d) => d.hostId === '100000001')).toMatchObject({ favorite: true, token: 'secret-login' });
    }
  });

  it('pass on edits and deletions in both directions', async () => {
    const [a, b] = await pair();
    a.change('100000002', { alias: '書房', favorite: true });
    b.remove('100000001');
    await a.book.sync();
    await b.book.sync();
    await a.book.sync();
    expect([a.names(), b.names()]).toEqual([['書房'], ['書房']]);
    expect(b.desks[0]!.token).toBe('secret-login');
    // Connecting to it again brings it back everywhere.
    a.add('100000001', 'Anna', { editedAt: Date.now() + 1 });
    await a.book.sync();
    await b.book.sync();
    expect(b.names()).toEqual(['Anna', '書房']);
  });

  it('merge when both write at the same moment', async () => {
    const [a, b] = await pair();
    a.change('100000001', { alias: 'A1' });
    b.change('100000002', { alias: 'B1' });
    // Both have read before either writes.
    let waiting = 0;
    let go!: () => void;
    const both = new Promise<void>((r) => (go = r));
    a.before = b.before = async (m) => {
      if (m === 'PUT' && ++waiting <= 2) {
        if (waiting === 2) go();
        await both;
      }
    };
    await Promise.all([a.book.sync(), b.book.sync()]);
    expect([...a.calls, ...b.calls].filter((m) => m === 'PUT').length).toBeGreaterThan(3);
    await Promise.all([a.book.sync(), b.book.sync()]);
    expect([a.names(), b.names()]).toEqual([['A1', 'B1'], ['A1', 'B1']]);
  });

  it('keep an edit that was made while a sync was on its way', async () => {
    const [a] = await pair();
    a.change('100000001', { alias: 'first' });
    a.before = async (m) => void (m === 'PUT' && a.change('100000001', { alias: 'second' }, Date.now() + 5));
    await a.book.sync();
    expect(a.names()).toContain('second');
  });

  it('only read when nothing has changed', async () => {
    const [a] = await pair();
    a.calls = [];
    await a.book.sync();
    a.desks = a.desks.map((d) => ({ ...d, lastAt: 99 }));
    await a.book.sync();
    expect(a.calls).toEqual(['GET', 'GET']);
  });
});

describe('sync', () => {
  it('starts two seconds after an edit, once', async () => {
    const [a] = await pair();
    a.calls = [];
    vi.useFakeTimers();
    try {
      a.change('100000001', { alias: 'x' });
      a.book.edited();
      vi.advanceTimersByTime(EDIT_MS - 1);
      a.change('100000001', { alias: 'xy' });
      a.book.edited();
      expect(a.calls).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(a.calls).toEqual(['GET']);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(a.calls).toEqual(['GET', 'PUT']));
  });

  it('goes on after a restart of the program, without bringing back what was deleted meanwhile', async () => {
    const [a, b] = await pair();
    a.book.close();
    b.remove('100000001');
    await b.book.sync();
    a.book = a.make();
    a.book.start(structuredClone(a.saved));
    await vi.waitFor(() => expect(a.names()).toEqual(['Ben']));
  });

  it('stops on this PC only; deleting it from the server ends it for the others too', async () => {
    const [a, b] = await pair();
    await a.book.stop();
    expect([a.saved, a.book.view.on, a.names()]).toEqual([null, false, ['Anna', 'Ben']]);
    expect(await b.book.erase()).toBeNull();
    expect(b.book.view.on).toBe(false);
    expect(await a.book.join(formatSyncKey(newSyncKey()))).toMatch(/PD-802/);

    const [c, d] = await pair();
    await c.book.erase();
    await d.book.sync();
    expect(d.book.view).toMatchObject({ on: false, error: expect.stringMatching(/PD-807/) as string });
    expect(d.names()).toEqual(['Anna', 'Ben']);
  });

  it('leaves the list alone when the server sends rubbish or is away', async () => {
    const [a] = await pair();
    const [file] = fs.readdirSync(path.join(dir, 'books'));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'books', file!), 'utf8'));
    fs.writeFileSync(path.join(dir, 'books', file!), JSON.stringify({ ...saved, data: Buffer.alloc(200).toString('base64') }));
    await a.book.sync();
    expect(a.book.view).toMatchObject({ on: true, error: expect.stringMatching(/PD-803/) as string });
    await server.close();
    await a.book.sync();
    expect(a.book.view).toMatchObject({ on: true, error: expect.stringMatching(/PD-801/) as string });
    expect(a.names()).toEqual(['Anna', 'Ben']);
  });

  it('never talks to a server that this PC does not use', async () => {
    const [a] = await pair();
    a.calls = [];
    a.at = null;
    await a.book.sync();
    a.change('100000001', { alias: 'x' });
    a.book.edited();
    expect(await a.book.erase()).toMatch(/另一個伺服器/);
    expect([a.calls, a.book.view.on, a.book.view.error]).toEqual([[], true, expect.stringMatching(/另一個伺服器/)]);
    const lan = new Pc();
    lan.at = null;
    expect(await lan.book.create()).toMatch(/伺服器/);
    const other = new Pc();
    expect(await other.book.join(syncLink('https://elsewhere.example', newSyncKey()))).toMatch(/另一個伺服器/);
    expect([lan.calls, other.calls]).toEqual([[], []]);
  });

  it('takes the code as people type it, and the link of the QR code', async () => {
    const [a] = await pair();
    const c = new Pc();
    expect(await c.book.join('abc')).toMatch(/不正確/);
    expect(await c.book.join(` ${a.code.toLowerCase().replaceAll('-', ' ')} `)).toBeNull();
    const d = new Pc();
    expect(await d.book.join(syncLink(origin, a.book.secret!.key))).toBeNull();
    expect(d.names()).toEqual(['Anna', 'Ben']);
    expect(bookId(parseSyncKey(a.code)!)).toHaveLength(22);
  });

  it('does not follow a redirect with its token', async () => {
    const [a] = await pair();
    const { createServer } = await import('node:http');
    let asked = 0;
    const evil = createServer((_q, r) => (asked++, r.writeHead(200).end()));
    await new Promise<void>((r) => evil.listen(0, '127.0.0.1', r));
    const front = createServer((_q, r) => r.writeHead(307, { Location: `http://127.0.0.1:${(evil.address() as { port: number }).port}/` }).end());
    await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));
    a.at = a.saved!.origin = `http://127.0.0.1:${(front.address() as { port: number }).port}`;
    a.book.close();
    a.book = a.make();
    a.book.start(a.saved);
    await vi.waitFor(() => expect(a.book.view.error).toMatch(/連不上/));
    expect(asked).toBe(0);
    evil.close();
    front.close();
  });
});

describe('the book of an account', () => {
  const key = formatSyncKey(newSyncKey());

  it('takes in what a PC had, also from a book of its own, and stays when the PC signs out', async () => {
    const [a, b] = [new Pc(), new Pc()];
    a.add('100000001', 'Anna');
    await a.book.create();
    a.add('100000003', 'Gone');
    await a.book.sync();
    a.remove('100000003');
    b.add('100000002', 'Ben');
    b.add('100000003', 'Gone');
    await Promise.all([a.book.follow(key), a.book.follow(key)]);
    await b.book.follow(key);
    await a.book.sync();
    expect([a.names(), b.names()]).toEqual([['Anna', 'Ben'], ['Anna', 'Ben']]);
    expect([a.book.view.account, a.saved?.account, a.book.id]).toEqual([true, true, bookId(parseSyncKey(key)!)]);
    const { length } = a.calls;
    await a.book.follow(key);
    expect(a.calls).toHaveLength(length);
    await a.book.follow(null);
    expect([a.book.view.on, a.saved, a.names()]).toEqual([false, null, ['Anna', 'Ben']]);
  });

  it('is joined as soon as the server answers, and leaves a book of the PC alone when there is no account', async () => {
    const pc = new Pc();
    pc.add('100000001', 'Anna');
    pc.before = async () => { throw new Error('offline'); };
    await pc.book.follow(key);
    expect(pc.book.view).toMatchObject({ on: true, account: true, error: '連不上伺服器（PD-801）' });
    pc.before = async () => {};
    await pc.book.sync();
    expect(pc.book.view).toMatchObject({ error: '', account: true });
    const own = new Pc();
    await own.book.create();
    await own.book.follow(null);
    expect(own.book.view).toMatchObject({ on: true, account: false });
  });
});

it('shows what another device added within seconds, while somebody sees the list', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const [a, b] = await pair();
    // The clock of the first two books started before this test could stop it.
    a.book.close();
    a.book = a.make();
    a.book.start(a.saved);
    await vi.waitFor(() => expect(a.book.view.busy).toBe(false));
    b.add('100000003', 'New');
    await b.book.sync();
    const before = a.calls.length;
    await vi.advanceTimersByTimeAsync(LOOK_MS);
    expect([a.calls.length, a.names()]).toEqual([before, ['Anna', 'Ben']]);
    a.visible = true;
    await vi.advanceTimersByTimeAsync(LOOK_MS);
    await vi.waitFor(() => expect(a.names()).toEqual(['Anna', 'Ben', 'New']));
    await vi.waitFor(() => expect(a.book.view.busy).toBe(false));
    a.calls.length = 0;
    await vi.advanceTimersByTimeAsync(LOOK_MS);
    await vi.waitFor(() => expect(a.calls).toEqual(['GET']));
  } finally {
    vi.useRealTimers();
  }
});
