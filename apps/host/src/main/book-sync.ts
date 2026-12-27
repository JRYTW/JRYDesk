import { t } from '@jrydesk/i18n';
import { renamed } from '../shared/config.ts';
import {
  BOOK_PATH, bookAuth, bookId, bookKey, formatSyncKey, MAX_BOOK_BYTES, mergeBooks, newSyncKey, openBook, parseSyncKey, parseSyncLink, sealBook,
  type BookItem,
} from '@jrydesk/protocol';

export interface SavedBook {
  /** The server that holds the book. */
  origin: string;
  /** XXXX-XXXX-… */
  key: string;
  /** Revision seen last; null before the first contact. */
  rev: string | null;
  /** The book as it was then, with deletions. */
  items: BookItem[];
  at: number;
  /** It belongs to the account that this PC is signed in to. */
  account?: true;
}

export interface BookDeps {
  /** The server that this PC uses now; null without one. */
  origin(): string | null;
  /** The computers of this PC. */
  items(): BookItem[];
  /** Makes the computers of this PC like these. */
  apply(items: BookItem[]): void;
  save(book: SavedBook | null): void;
  changed(): void;
  /** Somebody can see the list. */
  visible?(): boolean;
  fetch?: typeof fetch;
}

export const EDIT_MS = 2000;
export const AFTER_ERROR_MS = 60_000;
export const EVERY_MS = 15 * 60_000;
/** While somebody sees the list, a device that has just signed in should appear at once. */
export const LOOK_MS = 10_000;
const TRIES = 5;

const TEXT = {
  offline: () => t('連不上伺服器（PD-801）'),
  'not-found': () => t('找不到這個同步碼（PD-802）'),
  damaged: () => t('無法解開同步資料（PD-803）'),
  refused: () => t('同步碼無效（PD-804）'),
  busy: () => t('伺服器忙碌中（PD-805）'),
  full: () => t('伺服器空間已滿（PD-806）'),
  gone: () => t('同步已停止（PD-807）'),
  'bad-key': () => t('同步碼不正確（PD-808）'),
  'other-server': () => t('這個同步碼屬於另一個伺服器（PD-809）'),
  'no-server': () => t('尚未連上伺服器（PD-810）'),
  paused: () => t('清單在另一個伺服器上（PD-809）'),
} as const;
type Code = keyof typeof TEXT;

class BookFailure extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}

/** Keeps the address book of this PC equal to those of the user's other devices (spec 2.9). No Electron in here. */
export class BookSync {
  private book: SavedBook | null = null;
  private running: Promise<void> | null = null;
  private error: Code | null = null;
  private edit: NodeJS.Timeout | undefined;
  private regular: NodeJS.Timeout | undefined;
  private often: NodeJS.Timeout | undefined;
  private looking = false;
  /** What the server had last, to notice edits. */
  private synced = '';

  constructor(private readonly d: BookDeps) {}

  start(saved: SavedBook | null): void {
    this.book = saved;
    this.regular = setInterval(() => void this.sync(), EVERY_MS);
    this.often = setInterval(() => void this.look(), LOOK_MS);
    void this.sync();
  }

  close(): void {
    clearInterval(this.regular);
    clearInterval(this.often);
    clearTimeout(this.edit);
  }

  /** For the window. The sync key is not in it. */
  get view(): { on: boolean; account: boolean; busy: boolean; at: number; error: string } {
    const paused = this.book !== null && this.book.origin !== this.d.origin();
    const code = paused ? 'paused' : this.error;
    return { on: this.book !== null, account: this.book?.account === true, busy: this.running !== null, at: this.book?.at ?? 0, error: code ? TEXT[code]() : '' };
  }

  get secret(): { origin: string; key: Uint8Array } | null {
    return this.book && { origin: this.book.origin, key: parseSyncKey(this.book.key)! };
  }

  // --------------------------------------------------------------- on, off

  /** A new book with the computers of this PC. Resolves to an error message or null, like the others here. */
  create(): Promise<string | null> {
    return this.adopt(newSyncKey(), false);
  }

  /** Joins the book of another device: its sync code, or what its QR code says. */
  async join(text: string): Promise<string | null> {
    const link = parseSyncLink(text);
    if (link && renamed(link.origin) !== this.d.origin()) return TEXT['other-server']();
    const key = link?.key ?? parseSyncKey(text);
    return key ? this.adopt(key, true) : TEXT['bad-key']();
  }

  /** The book of the account, or null without one. A book of this PC's own is poured into it. Signing out only ends the synchronisation. */
  async follow(key: string | null): Promise<void> {
    const wanted = () => (key === null ? !this.book?.account : this.book?.account === true && this.book.key === key && this.book.origin === this.d.origin());
    if (wanted()) return;
    await this.running;
    // Two calls may have waited for the same thing.
    if (wanted()) return;
    if (key === null) return this.stop();
    const origin = this.d.origin();
    if (!origin || !parseSyncKey(key)) return;
    this.keep({ origin, key, rev: null, items: this.book?.origin === origin ? this.book.items : [], at: 0, account: true });
    await this.sync();
  }

  private async adopt(key: Uint8Array, mustExist: boolean): Promise<string | null> {
    const origin = this.d.origin();
    if (!origin) return TEXT['no-server']();
    await this.running;
    const book: SavedBook = { origin, key: formatSyncKey(key), rev: null, items: [], at: 0 };
    await this.work(async () => {
      await this.exchange(book, mustExist);
      this.keep(book);
    });
    return this.error && TEXT[this.error]();
  }

  /** Only this PC stops; its list stays. */
  async stop(): Promise<void> {
    await this.running;
    clearTimeout(this.edit);
    this.edit = undefined;
    this.error = null;
    this.keep(null);
    this.d.changed();
  }

  /** Removes the book from the server; the other devices stop when they notice. */
  async erase(): Promise<string | null> {
    await this.running;
    const { book } = this;
    if (!book) return null;
    if (book.origin !== this.d.origin()) return TEXT.paused();
    await this.work(async () => {
      const r = await this.request(book, 'DELETE');
      if (!r.ok && r.status !== 404) throw failure(r);
      this.keep(null);
    });
    return this.error && TEXT[this.error]();
  }

  // ----------------------------------------------------------------- sync

  async sync(): Promise<void> {
    const { book } = this;
    if (!book || this.running || book.origin !== this.d.origin()) return;
    clearTimeout(this.edit);
    this.edit = undefined;
    await this.work(async () => {
      await this.exchange(book, false);
      this.keep(book);
    });
  }

  /** Has another device changed the book? Quiet as long as it has not. */
  private async look(): Promise<void> {
    const { book } = this;
    if (!book || this.looking || this.running || this.edit || this.error || book.origin !== this.d.origin() || !this.d.visible?.()) return;
    this.looking = true;
    try {
      const r = await this.request(book, 'GET');
      const same = r.ok && revision(r) === book.rev;
      await r.body?.cancel();
      if (same || r.status === 429) return;
    } catch {
      return;
    } finally {
      this.looking = false;
    }
    if (this.book === book) await this.sync();
  }

  /** The list was edited, or the server changed. */
  edited(): void {
    const { book } = this;
    if (!book || this.running || this.edit || book.origin !== this.d.origin()) return;
    if (JSON.stringify(this.mine(book.items)) === this.synced) return;
    this.edit = setTimeout(() => {
      this.edit = undefined;
      void this.sync();
    }, this.error ? AFTER_ERROR_MS : EDIT_MS);
  }

  /** Without this the computer would come back from the other devices. */
  removed(desk: { server: string; hostId: string }): void {
    const { book } = this;
    if (!book) return;
    const gone: BookItem = { hostId: desk.hostId, server: desk.server, name: '', alias: '', favorite: false, editedAt: Date.now(), deleted: true };
    // Wins also when the clock of the device that edited it last runs ahead.
    const old = book.items.find((i) => bookKey(i) === bookKey(gone));
    if (old) gone.editedAt = Math.max(gone.editedAt, old.editedAt);
    book.items = mergeBooks(book.items, [gone]);
    this.keep(book);
    this.edited();
  }

  private work(fn: () => Promise<void>): Promise<void> {
    this.error = null;
    this.running = fn().catch((e: unknown) => {
      this.error = e instanceof BookFailure ? e.code : 'offline';
      if (this.error === 'gone') this.keep(null);
    }).finally(() => {
      this.running = null;
      this.d.changed();
      // Something may have been edited meanwhile, or has to be tried again.
      this.edited();
    });
    this.d.changed();
    return this.running;
  }

  /** Read, merge, write; again when another device was faster. */
  private async exchange(book: SavedBook, mustExist: boolean): Promise<void> {
    const key = parseSyncKey(book.key)!;
    for (let i = 0; i < TRIES; i++) {
      const got = await this.request(book, 'GET');
      let remote: BookItem[] = [];
      let rev = '0';
      if (got.ok) {
        const data = await read(got);
        const opened = data && openBook(key, data);
        if (!opened) throw new BookFailure('damaged');
        remote = mergeBooks(opened.map((i) => ({ ...i, server: renamed(i.server) })), []);
        rev = revision(got);
      } else if (got.status !== 404) throw failure(got);
      else if (mustExist) throw new BookFailure('not-found');
      // It was there once, so someone deleted it. Writing it again would undo that.
      else if (book.rev !== null) throw new BookFailure('gone');

      // Before the first contact, a computer without a mark of the user's says less than what the others know about it.
      const known = new Set(book.rev === null ? remote.filter((i) => !i.deleted).map(bookKey) : []);
      const merged = mergeBooks(this.mine(book.items, known), remote);
      let next = rev;
      if (!got.ok || JSON.stringify(merged) !== JSON.stringify(remote)) {
        const put = await this.request(book, 'PUT', sealBook(key, merged), rev);
        if (put.status === 412) continue;
        if (!put.ok) throw failure(put);
        next = revision(put);
      }
      this.synced = JSON.stringify(merged);
      // Edits made while this was on its way are newer, and go out with the next one.
      const items = this.mine(mergeBooks(merged, book.items), known);
      Object.assign(book, { rev: next, items, at: Date.now() });
      this.d.apply(items);
      return;
    }
    throw new BookFailure('busy');
  }

  /** The book as this PC would have it. Computers in `known` only count when they have a name or a star from here. */
  private mine(items: BookItem[], known?: ReadonlySet<string>): BookItem[] {
    return mergeBooks(items, this.d.items().filter((i) => i.alias || i.favorite || !known?.has(bookKey(i))));
  }

  /** Names this book without giving its key away. */
  get id(): string | null {
    return this.book && bookId(parseSyncKey(this.book.key)!);
  }

  private keep(book: SavedBook | null): void {
    this.book = book;
    this.d.save(book);
  }

  private request(book: SavedBook, method: 'GET' | 'PUT' | 'DELETE', body?: Uint8Array, rev?: string): Promise<Response> {
    const key = parseSyncKey(book.key)!;
    return (this.d.fetch ?? fetch)(`${book.origin}${BOOK_PATH}${bookId(key)}`, {
      // A redirect would carry the token to another server.
      method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${bookAuth(key)}`, ...(body ? { 'Content-Type': 'application/octet-stream', 'If-Match': `"${rev}"` } : {}) },
      ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}),
    });
  }
}

const failure = (r: Response) => new BookFailure(r.status === 401 || r.status === 403 ? 'refused' : r.status === 507 ? 'full' : 'busy');

/** Proxies that compress mark the tag as weak. */
function revision(r: Response): string {
  const rev = /^(?:W\/)?"([^"]+)"$/.exec(r.headers.get('ETag') ?? '')?.[1];
  if (!rev) throw new BookFailure('busy');
  return rev;
}

/** null when there is more than a book may have. */
async function read(r: Response): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of r.body ?? []) {
    if ((size += part.length) > MAX_BOOK_BYTES) return null;
    parts.push(part);
  }
  return new Uint8Array(Buffer.concat(parts));
}
