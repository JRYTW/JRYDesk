import { t } from '@jrydesk/i18n';
import { DEFAULT_LOOK, readLook, type Look } from '@jrydesk/paper';
import { NO_PADS, readPads, type PadBook } from '../input/pads.ts';
import { MAX_BOOK_ITEMS, fromBase64Url, isWallpaper, normalizeHostId, parseWakeInfo, randomToken, type BookItem, type WakeInfo } from '@jrydesk/protocol';

/** Storage may be missing or full (private browsing); then values simply do not outlive the page. */
export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export function webStorage(pick: () => Storage): KeyValue {
  const memory = new Map<string, string>();
  return {
    get(key) {
      try {
        return pick().getItem(key) ?? memory.get(key) ?? null;
      } catch {
        return memory.get(key) ?? null;
      }
    },
    set(key, value) {
      if (value === null) memory.delete(key);
      else memory.set(key, value);
      try {
        if (value === null) pick().removeItem(key);
        else pick().setItem(key, value);
      } catch {
        // Kept in memory above.
      }
    },
  };
}

function readJson(kv: KeyValue, key: string): unknown {
  try {
    return JSON.parse(kv.get(key) ?? 'null');
  } catch {
    return null;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface StoredToken {
  token: string;
  expiresAt: number | null;
  /** Whether the chain of logins behind this token started with a password. */
  verified: boolean;
}

export interface KnownHost {
  id: string;
  /** Name reported by the PC. */
  name: string;
  alias?: string;
  favorite: boolean;
  /** 0: known from another device, never connected to from here. */
  lastAt: number;
  /** Last change that other devices should hear about. */
  editedAt: number;
  wake?: WakeInfo;
  /** Lets this device ask the server whether the computer is online. */
  presence?: string;
}

const MAX_RECENT = 20;
/** The clock of another device may be ahead, and the newest edit wins. */
export const editedNow = (last = 0): number => Math.max(Date.now(), last + 1);
/** Followed by the id of the computer. */
export const COVER = 'pd.cover.';
export const KEYS = { device: 'pd.device', hosts: 'pd.hosts', trusted: 'pd.trusted', resume: 'pd.resume', active: 'pd.active', stay: 'pd.stay', wanted: 'pd.wanted', prefs: 'pd.prefs', book: 'pd.book', pass: 'pd.pass', signIn: 'pd.signin' };

export interface Prefs {
  mode: 'touch' | 'trackpad';
  speed: number;
  /** The gestures of 2.0 have been shown; 1.x had others. */
  tutorialSeen: boolean;
  installDismissed: boolean;
  /** Windows only: real pixels instead of a picture fitted to the window. */
  actualSize: boolean;
  syncClipboard: boolean;
  /** A small ring shows where the finger has moved the pointer, ahead of the picture. */
  aim: boolean;
  /** Delay, pictures per second and route stay on the screen. */
  showStatus: boolean;
  look: Look;
  /** Windows only: where the handle of the toolbar is in full screen, 0 to 1 from the left. */
  handleAt: number;
  /** Keys on the screen. */
  pads: PadBook;
  /** What a membership brings has been shown. */
  welcomed: boolean;
}
const DEFAULT_PREFS: Prefs = { mode: 'trackpad', speed: 1, tutorialSeen: false, installDismissed: false, actualSize: false, syncClipboard: true, aim: true, showStatus: false, look: DEFAULT_LOOK, handleAt: 0.5, pads: NO_PADS, welcomed: false };

export class AppStorage {
  private readonly local: KeyValue;
  private readonly session: KeyValue;
  private readonly resume: KeyValue;
  private listeners = new Set<() => void>();
  private hostsCache: KnownHost[];
  private prefsCache: Prefs;
  readonly deviceId: string;
  /** Address book sync: hears of computers that the user removed, and wants all of them kept. */
  onRemoved: ((host: KnownHost) => void) | null = null;

  /** `resume`: for the way back into a connection. A web app on the home screen forgets its session every time the phone needs room. */
  constructor(local: KeyValue, session: KeyValue, resume = session) {
    this.local = local;
    this.session = session;
    this.resume = resume;
    const saved = local.get(KEYS.device);
    this.deviceId = saved && /^[A-Za-z0-9_-]{16,64}$/.test(saved) ? saved : randomToken(24);
    if (saved !== this.deviceId) local.set(KEYS.device, this.deviceId);
    this.hostsCache = this.loadHosts();
    const p = readJson(local, KEYS.prefs);
    this.prefsCache = { ...DEFAULT_PREFS, ...(isObj(p) ? { ...p, look: readLook(p.look), pads: readPads(p.pads) } : {}) };
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  hosts = (): KnownHost[] => this.hostsCache;
  prefs = (): Prefs => this.prefsCache;

  setPrefs(patch: Partial<Prefs>): void {
    this.prefsCache = { ...this.prefsCache, ...patch };
    this.local.set(KEYS.prefs, JSON.stringify(this.prefsCache));
    this.emit();
  }

  // ------------------------------------------------------------ known hosts

  touchHost(id: string, name: string): void {
    const old = this.hostsCache.find((h) => h.id === id);
    const now = Date.now();
    const next: KnownHost = { favorite: false, editedAt: now, ...old, id, name: name || old?.name || t('Windows 電腦'), lastAt: now };
    if (old && next.name !== old.name) next.editedAt = editedNow(old.editedAt);
    this.saveHosts([next, ...this.hostsCache.filter((h) => h.id !== id)]);
  }
  updateHost(id: string, patch: { alias?: string; favorite?: boolean; wake?: WakeInfo; presence?: string }): void {
    const old = this.hostsCache.find((h) => h.id === id);
    if (!old || JSON.stringify({ ...old, ...patch }) === JSON.stringify(old)) return;
    this.saveHosts(this.hostsCache.map((h) => (h === old ? { ...h, ...patch, editedAt: editedNow(h.editedAt) } : h)));
  }
  removeHost(id: string): void {
    const old = this.hostsCache.find((h) => h.id === id);
    if (old) this.onRemoved?.(old);
    this.setToken('trusted', id, null);
    this.setToken('resume', id, null);
    this.saveHosts(this.hostsCache.filter((h) => h.id !== id));
  }
  /** What the other devices know about the computers of this server. */
  applyBook(items: readonly BookItem[]): void {
    const hosts = new Map(this.hostsCache.map((h) => [h.id, h]));
    for (const { hostId: id, name, alias, favorite, wake, presence, editedAt, deleted } of items) {
      if (deleted) {
        if (!hosts.delete(id)) continue;
        this.setToken('trusted', id, null);
        continue;
      }
      const old = hosts.get(id);
      const how = wake ?? old?.wake;
      const key = presence ?? old?.presence;
      hosts.set(id, { id, name, favorite, lastAt: old?.lastAt ?? 0, editedAt, ...(alias ? { alias } : {}), ...(how ? { wake: how } : {}), ...(key ? { presence: key } : {}) });
    }
    if (JSON.stringify([...hosts.values()]) !== JSON.stringify(this.hostsCache)) this.saveHosts([...hosts.values()]);
  }

  /** Desktop background of a computer, as base64 JPEG. */
  cover(id: string): string | null {
    const image = this.local.get(COVER + id);
    return image && isWallpaper(image) ? image : null;
  }
  setCover(id: string, image: string): void {
    if ((this.local.get(COVER + id) ?? '') === image) return;
    this.local.set(COVER + id, image || null);
    // New objects, so that whoever shows the list draws it again.
    this.hostsCache = this.hostsCache.map((h) => (h.id === id ? { ...h } : h));
    this.emit();
  }

  private loadHosts(): KnownHost[] {
    const raw = readJson(this.local, KEYS.hosts);
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((h: unknown) =>
      isObj(h) && typeof h.id === 'string' && normalizeHostId(h.id) && typeof h.name === 'string' && typeof h.lastAt === 'number'
        ? [knownHost(h.id, h.name, h.lastAt, h)]
        : [],
    );
  }
  private saveHosts(hosts: KnownHost[]): void {
    let recent = 0;
    // Whoever stops syncing keeps the whole list.
    const max = this.onRemoved ? MAX_BOOK_ITEMS : Math.max(MAX_RECENT, this.hostsCache.filter((h) => !h.favorite).length);
    const before = this.hostsCache;
    this.hostsCache = hosts.sort((a, b) => b.lastAt - a.lastAt).filter((h) => h.favorite || ++recent <= max);
    this.local.set(KEYS.hosts, JSON.stringify(this.hostsCache));
    for (const { id } of before) if (!this.hostsCache.some((h) => h.id === id)) this.local.set(COVER + id, null);
    this.emit();
  }

  // ----------------------------------------------------------------- tokens

  /** `resume` lives as long as the tab or an hour, `trusted` until it is revoked. */
  token(kind: 'resume' | 'trusted', hostId: string): StoredToken | null {
    const all = readJson(kind === 'resume' ? this.resume : this.local, KEYS[kind]);
    const t = isObj(all) ? all[hostId] : null;
    if (!isObj(t) || typeof t.token !== 'string') return null;
    try {
      if (fromBase64Url(t.token).length !== 32) return null;
    } catch {
      return null;
    }
    const expiresAt = typeof t.expiresAt === 'number' ? t.expiresAt : null;
    return { token: t.token, expiresAt, verified: t.verified === true };
  }

  setToken(kind: 'resume' | 'trusted', hostId: string, token: StoredToken | null): void {
    const kv = kind === 'resume' ? this.resume : this.local;
    const raw = readJson(kv, KEYS[kind]);
    const all: Record<string, unknown> = isObj(raw) ? { ...raw } : {};
    if (token) all[hostId] = token;
    else delete all[hostId];
    kv.set(KEYS[kind], Object.keys(all).length ? JSON.stringify(all) : null);
    this.emit();
  }

  /** The session to pick up again if this tab is reloaded. */
  get active(): string | null {
    return normalizeHostId(this.session.get(KEYS.active) ?? '');
  }
  set active(hostId: string | null) {
    this.session.set(KEYS.active, hostId);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

function knownHost(id: string, name: string, lastAt: number, h: Record<string, unknown>): KnownHost {
  const wake = parseWakeInfo(h.wake);
  return {
    id, name, favorite: h.favorite === true, lastAt, editedAt: typeof h.editedAt === 'number' ? h.editedAt : lastAt,
    ...(typeof h.alias === 'string' && h.alias ? { alias: h.alias } : {}), ...(wake ? { wake } : {}),
    ...(typeof h.presence === 'string' && /^[A-Za-z0-9_-]{43}$/.test(h.presence) ? { presence: h.presence } : {}),
  };
}
