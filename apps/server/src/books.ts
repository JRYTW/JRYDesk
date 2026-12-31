import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { BOOK_PATH, MAX_BOOK_BYTES } from '@jrydesk/protocol';
import { readBody } from './http.ts';
import { clientIp, limitKey, sameOrigin } from './ip.ts';
import { RateLimiter } from './limits.ts';
import { replace } from './replace.ts';

const DAY_MS = 24 * 3600_000;
const UNUSED_MS = 365 * DAY_MS;
/** Smaller than the nonce and the tag of a sealed book. */
const MIN_BOOK_BYTES = 28;

interface Book {
  /** SHA-256 of the token that the first device brought, hex. */
  hash: string;
  rev: string;
  /** Sealed by the devices; nobody else can read it. */
  data: string;
}

export interface BookLimits { maxBooks?: number; perMinute?: number; newPerHour?: number }

const sha256 = (text: string) => createHash('sha256').update(text).digest();
/** Not the id itself: file systems that ignore case would mix two of them up. */
const fileOf = (id: string) => `${sha256(id).toString('hex').slice(0, 40)}.json`;

/** The sealed address books of `/api/book/<id>` (protocol/src/book.ts), one file each. */
export class BookStore {
  /** File name → last use. */
  private readonly books = new Map<string, number>();
  /** One request after the other, so that reading the revision and writing the next one cannot be interleaved. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly requests: RateLimiter;
  private readonly creations: RateLimiter;
  private readonly maxBooks: number;
  private timer: NodeJS.Timeout | undefined;

  private constructor(
    private readonly dir: string,
    private readonly trustProxy: boolean,
    private readonly log: (message: string) => void,
    limits: BookLimits,
  ) {
    this.maxBooks = limits.maxBooks ?? 5000;
    this.requests = new RateLimiter(limits.perMinute ?? 180);
    // Otherwise one address could fill the store in an hour and a half.
    this.creations = new RateLimiter(limits.newPerHour ?? 20, 3600_000);
  }

  static async load(dataDir: string, trustProxy: boolean, log: (message: string) => void, limits: BookLimits = {}): Promise<BookStore> {
    const store = new BookStore(join(dataDir, 'books'), trustProxy, log, limits);
    await mkdir(store.dir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(store.dir)) {
      if (/^[0-9a-f]{40}\.json$/.test(name)) store.books.set(name, (await stat(join(store.dir, name))).mtimeMs);
      else if (name.endsWith('.tmp')) await rm(join(store.dir, name), { force: true });
    }
    await store.sweep();
    store.timer = setInterval(() => void store.exclusive(() => store.sweep()).catch((e: Error) => log(`could not clean up books: ${e.message}`)), DAY_MS);
    return store;
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.queue;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private async sweep(now = Date.now()): Promise<void> {
    this.creations.sweep(now);
    for (const [name, used] of this.books) {
      if (now - used < UNUSED_MS) continue;
      await rm(join(this.dir, name), { force: true });
      this.books.delete(name);
    }
  }

  // ----------------------------------------------------------------- http

  readonly handle: RequestListener = (req, res) => {
    this.serve(req, res).catch((e: Error) => {
      this.log(`book request failed: ${e.message}`);
      if (res.headersSent) res.destroy();
      else answer(res, 500);
    });
  };

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const { method } = req;
    if (!sameOrigin(req.headers.origin, req.headers.host)) return answer(res, 403);
    if (method !== 'GET' && method !== 'PUT' && method !== 'DELETE') {
      res.setHeader('Allow', 'GET, PUT, DELETE');
      return answer(res, 405);
    }
    const from = limitKey(clientIp(req, this.trustProxy));
    this.requests.sweep();
    if (!this.requests.allow(from)) {
      res.setHeader('Retry-After', '60');
      return answer(res, 429);
    }
    const id = req.url!.slice(BOOK_PATH.length);
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return answer(res, 404);
    const auth = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!auth) return answer(res, 401);
    // Read before waiting in line: a slow sender must not hold up everyone.
    const body = method === 'PUT' ? await readBody(req, MAX_BOOK_BYTES) : null;
    if (method === 'PUT' && !body) {
      res.setHeader('Connection', 'close');
      return answer(res, 413);
    }
    await this.exclusive(async () => {
      const name = fileOf(id);
      const book = this.books.has(name) ? await this.read(name) : null;
      if (book && !timingSafeEqual(Buffer.from(book.hash, 'hex'), sha256(auth))) return answer(res, 403);
      if (method === 'DELETE') {
        if (book) await rm(join(this.dir, name), { force: true });
        this.books.delete(name);
        return answer(res, 204);
      }
      if (!body) {
        if (!book) return answer(res, 404);
        await this.touch(name);
        res.setHeader('ETag', `"${book.rev}"`);
        return answer(res, 200, Buffer.from(book.data, 'base64'));
      }
      // Proxies that compress mark the tag as weak.
      const match = /^(?:W\/)?"([^"]*)"$/.exec(req.headers['if-match'] ?? '')?.[1];
      if (match === undefined) return answer(res, 428);
      if (match !== (book?.rev ?? '0')) return answer(res, 412);
      if (body.length < MIN_BOOK_BYTES) return answer(res, 400);
      if (!book) {
        if (this.books.size >= this.maxBooks) return answer(res, 507);
        if (!this.creations.allow(from)) return answer(res, 429);
      }
      // Random, so a book that was deleted and made again never looks like the old one.
      const rev = randomBytes(9).toString('base64url');
      await this.write(name, { hash: sha256(auth).toString('hex'), rev, data: body.toString('base64') });
      this.books.set(name, Date.now());
      res.setHeader('ETag', `"${rev}"`);
      answer(res, 200);
    });
  }

  /** For the server itself, when the owner of the book is gone. */
  remove(id: string): Promise<void> {
    return this.exclusive(async () => {
      const name = fileOf(id);
      await rm(join(this.dir, name), { force: true });
      this.books.delete(name);
    });
  }

  // ----------------------------------------------------------------- disk

  private async read(name: string): Promise<Book> {
    const b = JSON.parse(await readFile(join(this.dir, name), 'utf8')) as Partial<Book>;
    // Never "not found": the devices would take that for a deletion.
    if (typeof b.hash !== 'string' || !/^[0-9a-f]{64}$/.test(b.hash) || typeof b.rev !== 'string' || typeof b.data !== 'string') throw new Error(`${name} is damaged`);
    return { hash: b.hash, rev: b.rev, data: b.data };
  }

  /** The time of the file says when the book was last used. Once a day is exact enough. */
  private async touch(name: string): Promise<void> {
    const now = Date.now();
    if (now - this.books.get(name)! < DAY_MS) return;
    this.books.set(name, now);
    await utimes(join(this.dir, name), now / 1000, now / 1000);
  }

  private async write(name: string, book: Book): Promise<void> {
    const file = join(this.dir, name);
    const temp = `${file}.tmp`;
    await writeFile(temp, JSON.stringify(book), { mode: 0o600 });
    await replace(temp, file);
  }
}

function answer(res: ServerResponse, status: number, body?: Buffer): void {
  res.writeHead(status, body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } : status === 204 ? {} : { 'Content-Length': 0 });
  res.end(body);
}
