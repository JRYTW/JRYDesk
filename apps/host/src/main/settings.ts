import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { readLook, type Look } from '@jrydesk/paper';
import {
  fromBase64Url, openBook, parseHostPlan, parseMe, parseSyncKey, PERMISSION_KEYS, randomToken, sealBook, toBase64Url, type HostPlan, type Permissions,
} from '@jrydesk/protocol';
import type { TunnelRule } from '../../../client/src/desktop/bridge.ts';
import { config, joinTicket, renamed } from '../shared/config.ts';
import type { HardwareMode, PasswordView, ServerMode } from '../shared/ipc.ts';
import { readEntries, readRoles, type Entry, type Role } from '../shared/roles.ts';
import type { SavedAccount } from './account.ts';
import { MAIN, type TrustedDevice } from './auth.ts';
import { readBlocks, type Blocked } from './blocks.ts';
import type { SavedBook } from './book-sync.ts';
import { readDesks, type Desk } from './desk-book.ts';
import { readRules } from './desk-tunnel.ts';
import { readDetours, type DetourList } from './detour.ts';
import { readGuestDay, type GuestDay } from './session-limit.ts';
import type { Identity } from './signaling-client.ts';
import { parseTwoFactor, type TwoFactorSecret } from './two-factor.ts';

interface Stored {
  salt: string;
  mode: ServerMode;
  serverUrl: string;
  allowPrompt: boolean;
  /** Several people may be connected at the same time. */
  allowMany: boolean;
  /** Other devices on the network see this one. */
  discoverable: boolean;
  /** Phones on the network may show their screen here. */
  allowCast: boolean;
  roles: Role[];
  /** Which role each way in leads to. */
  entries: Record<Entry, string>;
  /** What is only for whoever looks after the server is shown. */
  developer: boolean;
  adapter: string | null;
  trayHintShown: boolean;
  /** Keyed by 'lan' or the server origin: every server hands out its own ids. */
  identities: Record<string, { hostId?: string; secret: string }>;
  /** Encrypted keys by server origin. */
  serverKeys: Record<string, string>;
  /** Encrypted. Whoever has it may ask the server to have this computer woken. */
  wakeKey: string | null;
  lanKey: string | null;
  /** Encrypted. A new one forgets the phones that may show their screen without asking. */
  castKey: string | null;
  autoUpdate: boolean;
  /** Version that was installed, or tried, last. */
  updateTried: string;
  /** Version that people were asked about. */
  updateAsked: string;
  updateReopen: boolean;
  look: Look;
  hardware: HardwareMode;
  /** What each server said last about this computer: it counts without the internet, too. */
  plans: Record<string, HostPlan>;
  /** The news show only their heading. */
  newsFolded: boolean;
  /** What a membership brings has been shown. */
  welcomed: boolean;
  toured: boolean;
  /** What was used today without an account. */
  guest: GuestDay;
  /** Devices for which the direct way does not last, with the network they were in, and since when. */
  detours: DetourList;
  /** Encrypted pass and Me, by server origin. */
  accounts: Record<string, string>;
  /** Address books that this PC was put into; it must not come back after somebody deleted it there. */
  listed: string[];
  /** Keys of iPhones and Macs that may show their screen here without asking. */
  airplay: string[];
  /** Devices that are refused without a question. */
  blocked: Blocked[];
  /** Computers this one controls. */
  desks: Desk[];
  deskPrefs: string;
  /** Tunnels to computers this one controls, by their key in the address book. */
  tunnels: Record<string, TunnelRule[]>;
  /** The synchronised address book: its key encrypted, its items sealed with that key. */
  book: { origin: string; key: string; rev: string | null; at: number; data: string; account?: true } | null;
  /** What trusted logins on other computers are bound to. */
  deviceId: string;
  /** The first one has the id `main`. `role` '': the one in `entries`. */
  passwords: StoredPassword[];
  twoFactor: string | null;
  trusted: { deviceId: string; name: string; token: string; createdAt: number; lastUsedAt: number; role?: string; by?: string }[];
}

interface StoredPassword extends PasswordView { key: string }
const MAX_PASSWORDS = 10;

type Plain =
  | 'salt' | 'mode' | 'serverUrl' | 'allowPrompt' | 'allowMany' | 'discoverable' | 'allowCast' | 'roles' | 'entries' | 'developer' | 'adapter' | 'trayHintShown' | 'autoUpdate' | 'updateTried' | 'updateAsked' | 'updateReopen'
  | 'look' | 'hardware' | 'listed' | 'airplay' | 'blocked' | 'desks' | 'deskPrefs' | 'tunnels' | 'deviceId' | 'guest' | 'detours' | 'newsFolded' | 'welcomed' | 'toured';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);

const MAX_LISTED = 50;

/** Keys that a file of an older version lacks get their default: everything but the tunnel, which opens the whole network. */
export function readPermissions(raw: unknown): Permissions {
  const o = isObj(raw) ? raw : {};
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, typeof o[k] === 'boolean' ? o[k] : k !== 'tunnel'])) as Permissions;
}

/** Versions before had a single one, without a name. */
function readPasswords(o: Record<string, unknown>): StoredPassword[] {
  if (!Array.isArray(o.passwords)) return typeof o.unattended === 'string' ? [{ id: MAIN, name: '', role: '', createdAt: 0, lastUsedAt: 0, key: o.unattended }] : [];
  const time = (v: unknown) => (typeof v === 'number' && v > 0 ? v : 0);
  return o.passwords.filter(isObj).filter((p) => /^[A-Za-z0-9_-]{4,64}$/.test(text(p.id)) && text(p.key)).slice(0, MAX_PASSWORDS)
    .map((p) => ({ id: text(p.id), name: text(p.name).slice(0, 40), role: text(p.role), createdAt: time(p.createdAt), lastUsedAt: time(p.lastUsedAt), key: text(p.key) }));
}

const readBook = (v: unknown): Stored['book'] =>
  isObj(v) && typeof v.key === 'string' && typeof v.origin === 'string'
    ? { origin: v.origin, key: v.key, rev: typeof v.rev === 'string' ? v.rev : null, at: typeof v.at === 'number' ? v.at : 0, data: text(v.data), ...(v.account === true ? { account: true } : {}) } : null;
const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(isObj(v) ? v : {}).filter((e): e is [string, string] => typeof e[1] === 'string'));

/** Settings file. Secrets are stored only as DPAPI ciphertext, never in plain text. */
export class Settings {
  private data: Stored;
  private secure = false;
  private writing: Promise<void> = Promise.resolve();
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, 'settings.json');
    this.data = this.read();
  }

  private read(): Stored {
    let raw: unknown;
    try {
      raw = JSON.parse(renamed(fs.readFileSync(this.file, 'utf8')));
    } catch {
      raw = null;
    }
    const o = isObj(raw) ? raw : {};
    const identities: Stored['identities'] = {};
    for (const [k, v] of Object.entries(isObj(o.identities) ? o.identities : {})) {
      if (isObj(v) && typeof v.secret === 'string') {
        identities[k] = { secret: v.secret, ...(typeof v.hostId === 'string' ? { hostId: v.hostId } : {}) };
      }
    }
    const old = isObj(o.permissions) && !Array.isArray(o.roles) ? readPermissions(o.permissions) : null;
    const roles = readRoles(o.roles, old);
    return {
      salt: /^[A-Za-z0-9_-]{22,64}$/.test(text(o.salt)) ? text(o.salt) : randomToken(16),
      // A build made for a server uses it unless the user chose otherwise. Without an address there was nothing to choose yet,
      // so settings of a version that knew no server move to it as well.
      mode: o.mode === 'internet' || (!text(o.serverUrl) && config.serverUrl) ? 'internet' : 'lan',
      serverUrl: text(o.serverUrl) || config.serverUrl,
      allowPrompt: o.allowPrompt !== false,
      allowMany: o.allowMany !== false,
      discoverable: o.discoverable !== false,
      allowCast: o.allowCast !== false,
      roles,
      entries: readEntries(o.entries, roles, old !== null),
      developer: o.developer === true,
      adapter: typeof o.adapter === 'string' ? o.adapter : null,
      trayHintShown: o.trayHintShown === true,
      identities,
      serverKeys: strings(o.serverKeys),
      wakeKey: typeof o.wakeKey === 'string' ? o.wakeKey : null,
      lanKey: typeof o.lanKey === 'string' ? o.lanKey : null,
      castKey: typeof o.castKey === 'string' ? o.castKey : null,
      autoUpdate: o.autoUpdate !== false,
      updateTried: text(o.updateTried),
      updateAsked: text(o.updateAsked),
      updateReopen: o.updateReopen === true,
      look: readLook(o.look),
      hardware: o.hardware === 'off' ? 'off' : 'auto',
      plans: Object.fromEntries(Object.entries(isObj(o.plans) ? o.plans : {}).flatMap(([k, v]) => {
        const plan = parseHostPlan(v);
        return plan ? [[k, plan]] : [];
      })),
      // Until release 57 they could only be hidden.
      newsFolded: o.newsFolded === true || o.newsHidden === true,
      welcomed: o.welcomed === true,
      toured: o.toured === true,
      guest: readGuestDay(o.guest),
      detours: readDetours(o.detours),
      accounts: strings(o.accounts),
      airplay: (Array.isArray(o.airplay) ? o.airplay : []).filter((v): v is string => typeof v === 'string').slice(-50),
      blocked: readBlocks(o.blocked),
      listed: (Array.isArray(o.listed) ? o.listed : []).filter((v): v is string => typeof v === 'string').slice(-MAX_LISTED),
      desks: readDesks(o.desks),
      deskPrefs: text(o.deskPrefs),
      tunnels: Object.fromEntries(Object.entries(isObj(o.tunnels) ? o.tunnels : {}).map(([k, v]) => [k, readRules(v)])),
      book: readBook(o.book),
      deviceId: /^[A-Za-z0-9_-]{16,64}$/.test(text(o.deviceId)) ? text(o.deviceId) : randomToken(24),
      passwords: readPasswords(o),
      twoFactor: typeof o.twoFactor === 'string' ? o.twoFactor : null,
      trusted: (Array.isArray(o.trusted) ? o.trusted : []).filter(
        (d): d is Stored['trusted'][number] =>
          isObj(d) && typeof d.deviceId === 'string' && typeof d.name === 'string' && typeof d.token === 'string' &&
          typeof d.createdAt === 'number' && typeof d.lastUsedAt === 'number' && (d.role === undefined || typeof d.role === 'string') && (d.by === undefined || typeof d.by === 'string'),
      ),
    };
  }

  async init(): Promise<void> {
    this.secure = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
    await this.save();
  }

  get secureStorage(): boolean {
    return this.secure;
  }

  get<K extends Plain>(k: K): Stored[K] {
    return this.data[k];
  }

  async set(patch: Partial<Omit<Pick<Stored, Plain>, 'salt' | 'deviceId'>>): Promise<void> {
    Object.assign(this.data, patch);
    await this.save();
  }

  /** Written beside and renamed, so a crash cannot leave half a file. */
  save(): Promise<void> {
    this.writing = this.writing.then(async () => {
      const tmp = `${this.file}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      // Another program that is just reading the file, such as a virus scanner, stops this for a moment.
      for (let wait = 20; ; wait *= 2) {
        try {
          await fs.promises.rename(tmp, this.file);
          break;
        } catch (e) {
          if (wait > 1000) throw e;
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    }).catch((e: NodeJS.ErrnoException) => console.error(`settings: cannot save (${e.code ?? 'error'})`));
    return this.writing;
  }

  // ------------------------------------------------------------- secrets

  async seal(plain: string): Promise<string | null> {
    if (!this.secure) return null;
    try {
      return (await safeStorage.encryptStringAsync(plain)).toString('base64');
    } catch {
      return null;
    }
  }

  async open(sealed: string): Promise<string | null> {
    try {
      return (await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'))).result;
    } catch {
      return null;
    }
  }

  /** Stays the same for ever: other devices keep it to wake this computer, or to know it on their network. Without DPAPI it lasts until the app is closed. */
  async secretKey(which: 'wakeKey' | 'lanKey' | 'castKey'): Promise<string> {
    const sealed = this.data[which];
    const known = sealed && (await this.open(sealed));
    if (known && /^[A-Za-z0-9_-]{43}$/.test(known)) return known;
    const key = randomToken(32);
    this.data[which] = await this.seal(key);
    await this.save();
    return key;
  }

  forgetKey(which: 'castKey'): void {
    this.data[which] = null;
  }

  hasServerKey(origin: string): boolean {
    return this.data.serverKeys[origin] !== undefined;
  }

  /** What a new computer shows to the server: what was typed in, else the ticket of the installer. */
  async serverKey(origin: string): Promise<string | null> {
    const sealed = this.data.serverKeys[origin];
    return sealed ? this.open(sealed) : (origin === config.serverUrl && joinTicket) || null;
  }

  /** '' removes it. false when it cannot be stored safely. */
  async saveServerKey(origin: string, key: string): Promise<boolean> {
    const sealed = key && (await this.seal(key));
    if (key && !sealed) return false;
    if (sealed) this.data.serverKeys[origin] = sealed;
    else delete this.data.serverKeys[origin];
    await this.save();
    return true;
  }

  plan(origin: string): HostPlan | null {
    return this.data.plans[origin] ?? null;
  }

  async savePlan(origin: string, plan: HostPlan | null): Promise<void> {
    if (JSON.stringify(plan) === JSON.stringify(this.plan(origin))) return;
    if (plan) this.data.plans[origin] = plan;
    else delete this.data.plans[origin];
    await this.save();
  }

  async account(origin: string): Promise<SavedAccount | null> {
    const sealed = this.data.accounts[origin];
    const plain = sealed && (await this.open(sealed));
    try {
      const o: unknown = plain && JSON.parse(plain);
      if (!isObj(o) || typeof o.pass !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(o.pass)) return null;
      return { pass: o.pass, me: parseMe(o.me) };
    } catch {
      return null;
    }
  }

  /** Without DPAPI nothing is kept, and the account lasts until the app is closed. */
  async saveAccount(origin: string, account: SavedAccount | null): Promise<void> {
    const sealed = account && (await this.seal(JSON.stringify(account)));
    if (sealed) this.data.accounts[origin] = sealed;
    else delete this.data.accounts[origin];
    await this.save();
  }

  /** The id that a server gave to this computer. */
  hostIdAt(origin: string): string | null {
    return this.data.identities[origin]?.hostId ?? null;
  }

  async identity(key: string): Promise<Identity> {
    const known = this.data.identities[key];
    const secret = known && (await this.open(known.secret));
    if (known && secret && /^[A-Za-z0-9_-]{43}$/.test(secret)) {
      return { hostSecret: secret, ...(known.hostId ? { hostId: known.hostId } : {}) };
    }
    return { hostSecret: randomToken(32) };
  }

  async saveIdentity(key: string, id: Identity): Promise<void> {
    const old = this.data.identities[key];
    if (old && old.hostId === id.hostId && (await this.open(old.secret)) === id.hostSecret) return;
    const secret = await this.seal(id.hostSecret);
    if (!secret) return;
    this.data.identities[key] = { secret, ...(id.hostId ? { hostId: id.hostId } : {}) };
    await this.save();
  }

  async book(): Promise<SavedBook | null> {
    const { book } = this.data;
    const text = book && (await this.open(book.key));
    const key = text && parseSyncKey(text);
    if (!book || !text || !key) return null;
    return { origin: book.origin, key: text, rev: book.rev, at: book.at, items: (openBook(key, Buffer.from(book.data, 'base64')) ?? []).map((i) => ({ ...i, server: renamed(i.server) })), ...(book.account ? { account: true } : {}) };
  }

  private bookJob: Promise<void> = Promise.resolve();

  /** Without DPAPI it is not kept: whoever has the key can read the list. */
  saveBook(book: SavedBook | null): Promise<void> {
    const next = book && {
      origin: book.origin, rev: book.rev, at: book.at, data: Buffer.from(sealBook(parseSyncKey(book.key)!, book.items)).toString('base64'), ...(book.account ? { account: true as const } : {}),
    };
    const plain = book?.key;
    this.bookJob = this.bookJob.then(async () => {
      const key = plain && (await this.seal(plain));
      this.data.book = next && key ? { ...next, key } : null;
      await this.save();
    });
    return this.bookJob;
  }

  get passwords(): PasswordView[] {
    return this.data.passwords.map(({ key: _, ...view }) => view);
  }

  get passwordsFull(): boolean {
    return this.data.passwords.length >= MAX_PASSWORDS;
  }

  /** Those that can be read on this computer. */
  async passwordKeys(): Promise<{ id: string; key: Uint8Array }[]> {
    const all = await Promise.all(this.data.passwords.map(async ({ id, key }) => ({ id, key: fromBase64Url((await this.open(key)) ?? '') })));
    return all.filter((p) => p.key.length === 32);
  }

  /** Adds it or changes what is given. false when the key cannot be stored safely. */
  async savePassword(id: string, change: Partial<Omit<PasswordView, 'id'>>, key?: Uint8Array): Promise<boolean> {
    const sealed = key && (await this.seal(toBase64Url(key)));
    if (key && !sealed) return false;
    const now = this.data.passwords.find((p) => p.id === id);
    if (now) Object.assign(now, change, sealed ? { key: sealed } : {});
    else if (sealed && !this.passwordsFull) this.data.passwords.push({ id, name: '', role: '', createdAt: Date.now(), lastUsedAt: 0, ...change, key: sealed });
    else return false;
    await this.save();
    return true;
  }

  async removePassword(id: string): Promise<void> {
    this.data.passwords = this.data.passwords.filter((p) => p.id !== id);
    await this.save();
  }

  /** 'broken' when it is switched on but cannot be read: that must never look like switched off. */
  async twoFactor(): Promise<TwoFactorSecret | null | 'broken'> {
    if (!this.data.twoFactor) return null;
    const text = await this.open(this.data.twoFactor);
    return (text && parseTwoFactor(text)) || 'broken';
  }

  /** false when it cannot be stored safely. */
  async saveTwoFactor(s: TwoFactorSecret | null): Promise<boolean> {
    const sealed = s && (await this.seal(JSON.stringify(s)));
    if (s && !sealed) return false;
    this.data.twoFactor = sealed;
    await this.save();
    return true;
  }

  async trusted(): Promise<TrustedDevice[]> {
    const out: TrustedDevice[] = [];
    for (const d of this.data.trusted) {
      const token = await this.open(d.token);
      if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) out.push({ ...d, token });
    }
    return out;
  }

  private trustedJob: Promise<void> = Promise.resolve();

  saveTrusted(list: readonly TrustedDevice[]): Promise<void> {
    this.trustedJob = this.trustedJob.then(async () => {
      const sealed: Stored['trusted'] = [];
      for (const d of list) {
        const token = await this.seal(d.token);
        if (token) sealed.push({ ...d, token });
      }
      this.data.trusted = sealed;
      await this.save();
    });
    return this.trustedJob;
  }
}
