import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { WakeInfo } from './channels.ts';
import { toBase64Url } from './crypto.ts';
import { fromBase32, toBase32 } from './totp.ts';
import { parseWakeInfo } from './validate.ts';

/**
 * The address book travels between the user's devices through their own server, which cannot read it. Everything comes
 * from one sync key: 20 random bytes that the user moves with a QR code or types.
 *
 * GET  /api/book/<id>                → 200 with the sealed book and ETag "<revision>", or 404
 * PUT  /api/book/<id>, If-Match: "<revision>" ("0" creates it) → 200 with the new ETag, or 412 when someone was faster
 * DELETE /api/book/<id>              → 204
 * All need Authorization: Bearer <auth>. The first PUT decides which auth belongs to the id.
 *
 * Login tokens and passwords never go in here.
 */
export interface BookItem {
  hostId: string;
  /** Origin of the server that knows the computer. */
  server: string;
  name: string;
  alias: string;
  favorite: boolean;
  wake?: WakeInfo;
  /** See presenceProof(). */
  presence?: string;
  /** Epoch ms of the last change by a person; the newest wins. */
  editedAt: number;
  deleted?: true;
}

export const BOOK_PATH = '/api/book/';
export const SYNC_KEY_BYTES = 20;
export const MAX_BOOK_BYTES = 256 * 1024;
export const MAX_BOOK_ITEMS = 1000;
/** Deleted entries are kept this long, so that a device that was off learns about them. */
export const TOMBSTONE_MS = 90 * 24 * 3600 * 1000;

const te = new TextEncoder();
const derive = (key: Uint8Array, info: string, bytes: number) => hkdf(sha256, key, new Uint8Array(0), te.encode(`palmdesk/1 book ${info}`), bytes);

export const newSyncKey = () => crypto.getRandomValues(new Uint8Array(SYNC_KEY_BYTES));
/** XXXX-XXXX-… , 32 characters. */
export const formatSyncKey = (key: Uint8Array) => toBase32(key).replace(/(.{4})(?=.)/g, '$1-');
export function parseSyncKey(text: string): Uint8Array | null {
  const key = fromBase32(text);
  return key?.length === SYNC_KEY_BYTES ? key : null;
}

/** For a QR code: also tells the new device which server to use. */
export const syncLink = (origin: string, key: Uint8Array) => `jrydesk-sync:${origin}#${formatSyncKey(key)}`;
export function parseSyncLink(text: string): { origin: string; key: Uint8Array } | null {
  const m = /^jrydesk-sync:(https?:\/\/[^#\s/]+)#([A-Za-z2-7-]+)$/.exec(text.trim());
  const key = m && parseSyncKey(m[2]!);
  return m && key ? { origin: m[1]!, key } : null;
}

export const bookId = (key: Uint8Array) => toBase64Url(derive(key, 'id', 16));
export const bookAuth = (key: Uint8Array) => toBase64Url(derive(key, 'auth', 32));

/** 12 bytes nonce, then AES-256-GCM of the JSON, bound to the id. */
export function sealBook(key: Uint8Array, items: BookItem[], nonce = crypto.getRandomValues(new Uint8Array(12))): Uint8Array {
  const body = gcm(derive(key, 'data', 32), nonce, te.encode(bookId(key))).encrypt(te.encode(JSON.stringify({ v: 1, items })));
  const out = new Uint8Array(12 + body.length);
  out.set(nonce);
  out.set(body, 12);
  return out;
}

/** Null when the data was changed, belongs to another key, or is no book. */
export function openBook(key: Uint8Array, data: Uint8Array): BookItem[] | null {
  if (data.length < 28 || data.length > MAX_BOOK_BYTES) return null;
  try {
    const plain = gcm(derive(key, 'data', 32), data.subarray(0, 12), te.encode(bookId(key))).decrypt(data.subarray(12));
    const v = JSON.parse(new TextDecoder().decode(plain)) as { v?: unknown; items?: unknown } | null;
    return v?.v === 1 && Array.isArray(v.items) ? v.items.slice(0, MAX_BOOK_ITEMS).map(bookItem).filter((x) => x !== null) : null;
  } catch {
    return null;
  }
}

function bookItem(v: unknown): BookItem | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '');
  if (typeof o.hostId !== 'string' || !/^[1-9]\d{8}$/.test(o.hostId)) return null;
  if (typeof o.server !== 'string' || !/^https?:\/\/[^/\s]{1,255}$/.test(o.server)) return null;
  if (typeof o.editedAt !== 'number' || !Number.isSafeInteger(o.editedAt) || o.editedAt < 0) return null;
  const wake = parseWakeInfo(o.wake);
  return {
    hostId: o.hostId, server: o.server, name: text(o.name, 64), alias: text(o.alias, 40), favorite: o.favorite === true,
    ...(wake ? { wake } : {}), ...(typeof o.presence === 'string' && /^[A-Za-z0-9_-]{43}$/.test(o.presence) ? { presence: o.presence } : {}), editedAt: o.editedAt, ...(o.deleted === true ? { deleted: true as const } : {}),
  };
}

export const bookKey = (i: Pick<BookItem, 'server' | 'hostId'>) => `${i.server}|${i.hostId}`;

/** Same result in every order: newest edit wins, at the same moment a deletion, then the greater JSON. Sorted by key. */
export function mergeBooks(a: readonly BookItem[], b: readonly BookItem[], now = Date.now()): BookItem[] {
  const out = new Map<string, BookItem>();
  const wins = (x: BookItem, y: BookItem) =>
    x.editedAt !== y.editedAt ? x.editedAt > y.editedAt : !!x.deleted !== !!y.deleted ? !!x.deleted : JSON.stringify(x) > JSON.stringify(y);
  for (const i of [...a, ...b]) {
    const old = out.get(bookKey(i));
    if (!old || wins(i, old)) out.set(bookKey(i), i);
  }
  return [...out.values()]
    .filter((i) => !i.deleted || now - i.editedAt < TOMBSTONE_MS)
    .sort((x, y) => (bookKey(x) < bookKey(y) ? -1 : 1))
    .slice(0, MAX_BOOK_ITEMS);
}
