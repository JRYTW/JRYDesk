import { t } from '@jrydesk/i18n';
import { normalizeHostId, normalizeServer, parseLanInfo, parseWakeInfo, type BookItem, type LanInfo, type WakeInfo } from '@jrydesk/protocol';

/** A trusted login for another computer. Same shape as in the web client. */
export interface DeskToken { token: string; expiresAt: number | null; verified: boolean }

export interface Desk {
  /** Origin; ids are only unique within one server. */
  server: string;
  hostId: string;
  name: string;
  alias: string;
  favorite: boolean;
  /** 0 for a computer that another device added. */
  lastAt: number;
  /** Last change that other devices should get: anything but the time of use. */
  editedAt: number;
  /** Encrypted. */
  token: string | null;
  /** How to wake it, as it said itself. */
  wake?: WakeInfo;
  /** With it a server tells whether this computer is online; see presenceProof(). */
  presence?: string;
  /** Where it is on its own network. Other devices learn that by themselves. */
  lan?: LanInfo;
}

const MAX_RECENT = 60;
export const isPresence = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const deskKey = (d: { server: string; hostId: string }): string => `${d.hostId}@${d.server}`;

/** Reads what is on disk; anything malformed is left out. */
export function readDesks(raw: unknown): Desk[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((d: unknown): Desk[] => {
    if (!isObj(d) || typeof d.server !== 'string' || typeof d.hostId !== 'string') return [];
    if (normalizeServer(d.server) !== d.server || normalizeHostId(d.hostId) !== d.hostId || seen.has(deskKey(d as unknown as Desk))) return [];
    seen.add(deskKey(d as unknown as Desk));
    const wake = parseWakeInfo(d.wake);
    const lan = parseLanInfo(d.lan);
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    return [{
      server: d.server, hostId: d.hostId, name: text(d.name, 64), alias: text(d.alias, 40), favorite: d.favorite === true,
      lastAt: typeof d.lastAt === 'number' ? d.lastAt : 0,
      editedAt: typeof d.editedAt === 'number' ? d.editedAt : typeof d.lastAt === 'number' ? d.lastAt : 0, token: typeof d.token === 'string' ? d.token : null,
      ...(wake ? { wake } : {}), ...(isPresence(d.presence) ? { presence: d.presence } : {}), ...(lan ? { lan } : {}),
    }];
  });
}

/** Newest first. Favourites and saved logins are never dropped to make room, and nothing is while `all` is synchronised. A list that sync made longer stays as long. */
export function touchDesk(list: readonly Desk[], server: string, hostId: string, name: string, now: number, all = false): Desk[] {
  const key = deskKey({ server, hostId });
  const old = list.find((d) => deskKey(d) === key);
  const next: Desk = {
    alias: '', favorite: false, token: null, editedAt: now, ...old, server, hostId, name: name.trim().slice(0, 64) || old?.name || t('Windows 電腦'), lastAt: now,
  };
  if (old && next.name !== old.name) next.editedAt = Math.max(now, old.editedAt + 1);
  const marked = (d: Desk) => d.favorite || d.token !== null;
  const max = Math.max(MAX_RECENT, list.filter((d) => !marked(d)).length);
  let recent = 0;
  return [next, ...list.filter((d) => d !== old)]
    .sort((a, b) => b.lastAt - a.lastAt)
    .filter((d) => all || marked(d) || ++recent <= max);
}

/** Tokens never leave this PC. */
export const toBook = (list: readonly Desk[]): BookItem[] =>
  list.map(({ hostId, server, name, alias, favorite, wake, presence, editedAt }) => ({
    hostId, server, name, alias, favorite, ...(wake ? { wake } : {}), ...(presence ? { presence } : {}), editedAt,
  }));

/** The list as the merged book has it. What only this PC knows, such as saved logins, stays. */
export function applyBook(list: readonly Desk[], items: readonly BookItem[]): Desk[] {
  const desks = new Map(list.map((d) => [deskKey(d), d]));
  for (const { deleted, hostId, server, name, alias, favorite, wake, presence, editedAt } of items) {
    const key = deskKey({ server, hostId });
    const old = desks.get(key);
    // Whoever has not met it since 2.0 cannot say how to wake it.
    const how = wake ?? old?.wake;
    const seen = presence ?? old?.presence;
    if (deleted) desks.delete(key);
    else desks.set(key, { server, hostId, name, alias, favorite, lastAt: old?.lastAt ?? 0, editedAt, token: old?.token ?? null, ...(how ? { wake: how } : {}), ...(seen ? { presence: seen } : {}), ...(old?.lan ? { lan: old.lan } : {}) });
  }
  return readDesks([...desks.values()]).sort((a, b) => b.lastAt - a.lastAt);
}

export function parseDeskToken(v: unknown): DeskToken | null {
  if (!isObj(v) || typeof v.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(v.token)) return null;
  return { token: v.token, expiresAt: typeof v.expiresAt === 'number' ? v.expiresAt : null, verified: v.verified === true };
}
