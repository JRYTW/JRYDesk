import { t } from '@jrydesk/i18n';
import {
  BOOK_PATH, bookAuth, bookId, bookKey, formatSyncKey, mergeBooks, newSyncKey, openBook, parseSyncKey, parseSyncLink, sealBook, syncLink,
  type BookItem,
} from '@jrydesk/protocol';
import { KEYS, editedNow, type AppStorage, type KeyValue, type KnownHost } from '../lib/storage.ts';

export type BookError = 'offline' | 'not-found' | 'damaged' | 'refused' | 'busy' | 'gone' | 'bad-key' | 'other-server';
export const bookErrorText = (e: BookError): string => ({
  offline: t('連不上伺服器（PD-801）'),
  'not-found': t('找不到這個同步碼（PD-802）'),
  damaged: t('無法解開同步資料（PD-803）'),
  refused: t('同步碼無效（PD-804）'),
  busy: t('伺服器忙碌中（PD-805）'),
  gone: t('同步已停止（PD-807）'),
  'bad-key': t('同步碼不正確（PD-808）'),
  'other-server': t('這個同步碼屬於另一個伺服器（PD-809）'),
})[e];

export interface BookState {
  /** Null: not syncing. */
  key: string | null;
  link: string | null;
  busy: boolean;
  /** Epoch ms of the last success. */
  at: number;
  error: BookError | null;
  /** All devices of the account share it; there is no code to pass on. */
  account: boolean;
}

interface Stored {
  key: string;
  /** Revision seen last; null before the first contact. */
  rev: string | null;
  /** The book as it was then, with deletions and the computers of other servers. */
  items: BookItem[];
  at: number;
  /** The key came with the account: it goes with it, too. */
  account?: true;
}

const EDIT_MS = 2000;
const AFTER_ERROR_MS = 60_000;
const EVERY_MS = 15 * 60_000;
declare const __FORMER_URL__: string;
/** The former name of the server of this build. Computers noted under it are here. */
const FORMER = (typeof __FORMER_URL__ === 'string' && __FORMER_URL__) || null;
const TRIES = 5;

class BookFailure extends Error {
  readonly code: BookError;
  constructor(code: BookError) {
    super(code);
    this.code = code;
  }
}

/** Keeps the computers of this device equal to those of the user's other devices. The server only sees sealed data. */
export class BookSync {
  private readonly kv: KeyValue;
  private readonly storage: AppStorage;
  private readonly origin: string;
  private readonly fetch: typeof globalThis.fetch;
  private stored: Stored | null;
  private current: BookState;
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** What the server had last, to notice edits. */
  private synced = '';

  constructor(o: { kv: KeyValue; storage: AppStorage; origin: string; fetch?: typeof globalThis.fetch }) {
    this.kv = o.kv;
    this.storage = o.storage;
    this.origin = o.origin;
    this.fetch = o.fetch ?? ((...a) => globalThis.fetch(...a));
    this.stored = this.load();
    this.current = this.view();
    this.watch();
    this.storage.subscribe(() => this.changed());
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  state = (): BookState => this.current;

  /** Call when the page starts. */
  start(): void {
    void this.sync();
    setInterval(() => document.visibilityState === 'visible' && void this.sync(), EVERY_MS);
  }

  // ------------------------------------------------------------------ on/off

  /** A new book with the computers of this device. */
  create(): Promise<void> {
    return this.adopt(newSyncKey(), false);
  }

  /** Joins the book of another device: its sync code, or the whole link of its QR code. */
  async join(text: string): Promise<void> {
    const link = parseSyncLink(text);
    if (link && link.origin !== this.origin) return this.set({ error: 'other-server' });
    const key = link?.key ?? parseSyncKey(text);
    if (!key) return this.set({ error: 'bad-key' });
    await this.adopt(key, true);
  }

  private async adopt(key: Uint8Array, mustExist: boolean, more: Partial<Stored> = {}): Promise<void> {
    if (this.running) return;
    const next: Stored = { key: formatSyncKey(key), rev: null, items: [], at: 0, ...more };
    await this.work(async () => {
      await this.exchange(next, mustExist);
      this.save(next);
    });
  }

  /** The book of the account that this browser is signed in to; null without one. What was in another book comes along. */
  async follow(text: string | null): Promise<void> {
    const key = text === null ? null : parseSyncKey(text);
    await this.running;
    if (!key) {
      if (this.stored?.account) this.stop();
    } else if (this.stored?.key !== formatSyncKey(key)) await this.adopt(key, false, { items: this.stored?.items ?? [], account: true });
    else if (!this.stored.account) this.save({ ...this.stored, account: true });
  }

  /** Only this device stops; its list of computers stays. */
  stop(): void {
    this.save(null);
    this.set(this.view());
  }

  /** Removes the book from the server; the other devices stop when they notice. */
  async erase(): Promise<void> {
    const { stored } = this;
    if (!stored) return;
    await this.running;
    await this.work(async () => {
      const r = await this.request(stored, 'DELETE');
      if (!r.ok && r.status !== 404) throw this.failure(r);
      this.save(null);
    });
  }

  // -------------------------------------------------------------------- sync

  async sync(): Promise<void> {
    const { stored } = this;
    if (!stored || this.running) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.work(async () => {
      await this.exchange(stored, false);
      if (this.stored === stored) this.save(stored);
    });
  }

  private work(fn: () => Promise<void>): Promise<void> {
    this.set({ busy: true, error: null });
    this.running = fn().then(
      () => this.set(this.view()),
      (e: unknown) => {
        const error = e instanceof BookFailure ? e.code : 'offline';
        if (error === 'gone') this.save(null);
        this.set({ ...this.view(), error });
      },
    ).finally(() => {
      this.running = null;
      // Something may have been edited meanwhile.
      this.changed();
    });
    return this.running;
  }

  /** Read, merge, write; again when another device was faster. */
  private async exchange(s: Stored, mustExist: boolean): Promise<void> {
    const key = parseSyncKey(s.key)!;
    for (let i = 0; i < TRIES; i++) {
      const got = await this.request(s, 'GET');
      let remote: BookItem[] = [];
      let rev = '0';
      if (got.ok) {
        const opened = openBook(key, new Uint8Array(await got.arrayBuffer()));
        if (!opened) throw new BookFailure('damaged');
        remote = mergeBooks(opened.map((x) => (x.server === FORMER ? { ...x, server: this.origin } : x)), []);
        rev = revision(got) ?? '0';
      } else if (got.status !== 404) throw this.failure(got);
      else if (mustExist) throw new BookFailure('not-found');
      // It was there once, so someone deleted it. Writing it again would undo that.
      else if (s.rev !== null) throw new BookFailure('gone');

      // Before the first contact, a computer without a mark of the user's says less than what the others know about it.
      const known = new Set(s.rev === null ? remote.filter((i) => !i.deleted && i.server === this.origin).map((i) => i.hostId) : []);
      const merged = mergeBooks(this.mine(s.items, known), remote);
      let next = rev;
      if (!got.ok || JSON.stringify(merged) !== JSON.stringify(remote)) {
        const put = await this.request(s, 'PUT', sealBook(key, merged), rev);
        if (put.status === 412) continue;
        if (!put.ok) throw this.failure(put);
        next = revision(put) ?? rev;
      }
      this.synced = JSON.stringify(merged);
      // Edits made while this was on its way are newer, and go out with the next one.
      const items = this.mine(mergeBooks(merged, s.items), known);
      Object.assign(s, { rev: next, items, at: Date.now() });
      this.storage.applyBook(items.filter((x) => x.server === this.origin));
      return;
    }
    throw new BookFailure('busy');
  }

  /** The book as this device would have it. Computers in `known` only count when they have a name or a star from here. */
  private mine(items: BookItem[], known?: ReadonlySet<string>): BookItem[] {
    const own = this.storage.hosts().filter((h) => h.alias || h.favorite || !known?.has(h.id)).map((h): BookItem => ({
      hostId: h.id, server: this.origin, name: h.name, alias: h.alias ?? '', favorite: h.favorite, ...(h.wake ? { wake: h.wake } : {}), ...(h.presence ? { presence: h.presence } : {}), editedAt: h.editedAt,
    }));
    return mergeBooks(items, own);
  }

  private changed(): void {
    const { stored } = this;
    if (!stored || this.running || this.timer !== undefined) return;
    if (JSON.stringify(this.mine(stored.items)) === this.synced) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.sync();
    }, this.current.error ? AFTER_ERROR_MS : EDIT_MS);
  }

  private removed({ id, editedAt }: KnownHost): void {
    const { stored } = this;
    if (!stored) return;
    const gone: BookItem = { hostId: id, server: this.origin, name: '', alias: '', favorite: false, editedAt: editedNow(editedAt), deleted: true };
    stored.items = mergeBooks(stored.items.filter((i) => bookKey(i) !== bookKey(gone)), [gone]);
    this.save(stored);
    this.changed();
  }

  // ------------------------------------------------------------------ server

  private request(s: Stored, method: 'GET' | 'PUT' | 'DELETE', body?: Uint8Array, rev?: string): Promise<Response> {
    const key = parseSyncKey(s.key)!;
    return this.fetch(`${this.origin}${BOOK_PATH}${bookId(key)}`, {
      method, cache: 'no-store', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${bookAuth(key)}`, ...(body ? { 'Content-Type': 'application/octet-stream', 'If-Match': `"${rev}"` } : {}) },
      ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}),
    });
  }

  private failure(r: Response): BookFailure {
    return new BookFailure(r.status === 401 || r.status === 403 ? 'refused' : 'busy');
  }

  // ------------------------------------------------------------------- state

  private load(): Stored | null {
    try {
      const v = JSON.parse(this.kv.get(KEYS.book) ?? 'null') as Partial<Stored> | null;
      if (!v || typeof v.key !== 'string' || !parseSyncKey(v.key)) return null;
      return { key: v.key, rev: typeof v.rev === 'string' ? v.rev : null, items: Array.isArray(v.items) ? v.items : [], at: typeof v.at === 'number' ? v.at : 0, ...(v.account === true ? { account: true } : {}) };
    } catch {
      return null;
    }
  }
  private save(s: Stored | null): void {
    this.stored = s;
    this.kv.set(KEYS.book, s && JSON.stringify(s));
    this.watch();
  }
  private watch(): void {
    this.storage.onRemoved = this.stored ? (host) => this.removed(host) : null;
  }
  private view(): BookState {
    const s = this.stored;
    return { key: s?.key ?? null, link: s && syncLink(this.origin, parseSyncKey(s.key)!), busy: false, at: s?.at ?? 0, error: null, account: s?.account === true };
  }
  private set(patch: Partial<BookState>): void {
    this.current = { ...this.current, ...patch };
    for (const fn of this.listeners) fn();
  }
}

/** Proxies that compress mark the tag as weak. */
const revision = (r: Response): string | null => /^(?:W\/)?"([^"]+)"$/.exec(r.headers.get('ETag') ?? '')?.[1] ?? null;
