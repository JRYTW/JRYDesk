import { t } from '@jrydesk/i18n';
import {
  ACCOUNT_PATH, ACCOUNT_PROBLEMS, challengeOf, isPicture, normalizeLicence, parseBadge, parseBadgePerson, parseMe, PLANS, randomToken, readForced, signInUrl, DEVICE_KINDS, type AccountDevice, type AccountInfo, type AccountProblem, type BadgePerson, type DeviceInfo, type DeviceKind, type Me, type Plan,
} from '@jrydesk/protocol';
import type { AccountView, Answer } from '../shared/ipc.ts';
import { Loopback } from './loopback.ts';

/** `me`: as the server said last, so that plan and picture are there without the internet. */
export interface SavedAccount { pass: string; me: Me | null }

export interface AccountDeps {
  /** The server in use; null when there is none on the internet. */
  origin(): string | null;
  load(origin: string): Promise<SavedAccount | null>;
  save(origin: string, account: SavedAccount | null): Promise<void>;
  device(): DeviceInfo;
  browse(url: string): Promise<void>;
  /** The view, the badge or the address book. */
  changed(): void;
  /** The server should hear with whose pass this computer is registered. */
  passChanged(): void;
  fetch?: typeof fetch;
}

export const SIGN_IN_MS = 5 * 60_000;
export const EVERY_MS = 3600_000;
const FIRST_RETRY_MS = 30_000;
const LAST_RETRY_MS = 30 * 60_000;
const REQUEST_MS = 20_000;
/** A list of users has their pictures in it. */
const MAX_BYTES = 32 * 1024 * 1024;
/** A badge that is about to run out is replaced before it is shown. */
const BADGE_MS = 3600_000;
const BADGE_WAIT_MS = 3000;

type Code = AccountProblem | 'unreachable';
class Failure extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}

function errorText(code: Code): string {
  switch (code) {
    case 'off': return t('這個伺服器尚未開放登入（PD-901）');
    case 'bad-request': return t('無法完成登入（PD-902）');
    case 'signed-out': return t('請重新登入（PD-903）');
    case 'expired': return t('登入已逾時（PD-904）');
    case 'rate-limited': return t('嘗試太多次，請稍後再試（PD-905）');
    case 'full': return t('伺服器空間已滿（PD-906）');
    case 'forbidden': return t('沒有權限（PD-907）');
    case 'not-found': return t('已經不存在（PD-908）');
    case 'unreachable': return t('無法連線到伺服器（PD-909）');
    case 'licence-unknown': return t('授權碼不正確（PD-921）');
    case 'licence-expired': return t('授權碼已到期（PD-922）');
    case 'licence-revoked': return t('授權碼已停用（PD-923）');
    case 'licence-devices': return t('授權碼的裝置數已滿（PD-924）');
  }
}

interface Seat {
  origin: string;
  info: AccountInfo | null;
  /** The server knows no accounts. */
  off: boolean;
  /** '' without one. */
  pass: string;
  me: Me | null;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** The account and the licence of this PC on the server in use (V4_SPEC 2). No Electron in here. */
export class Account {
  private seat: Seat | null = null;
  private timer: NodeJS.Timeout | undefined;
  private failures = 0;
  private refreshing: Promise<void> | null = null;
  /** The sign-in that is under way; `loopback` is there a moment later. */
  private attempt: { cancelled: boolean; loopback: Loopback | null } | null = null;
  private busy = 0;
  private error: Code | null = null;

  constructor(private readonly d: AccountDeps) {}

  /** The program starts, or uses another server now. */
  async use(): Promise<void> {
    const origin = this.d.origin();
    if (origin === (this.seat?.origin ?? null)) return;
    this.close();
    this.seat = null;
    this.error = null;
    if (origin) {
      const saved = await this.d.load(origin);
      // It may have changed again meanwhile; whoever changed it calls this, too.
      if (this.d.origin() !== origin) return;
      this.seat = { origin, info: null, off: false, pass: saved?.pass ?? '', me: saved?.me ?? null };
      void this.refresh();
    }
    this.d.changed();
  }

  close(): void {
    clearTimeout(this.timer);
    this.cancelSignIn();
  }

  // --------------------------------------------------------- what is known

  get view(): AccountView {
    const { seat } = this;
    const me = seat?.me ?? null;
    return {
      state: !seat || seat.off ? 'off' : this.attempt ? 'signing' : me?.account ? 'in' : 'out',
      signIn: seat?.info?.signIn ?? null, limits: seat?.info?.limits ?? false,
      me: me && { account: me.account, licence: me.licence, plan: me.plan, until: me.until, owner: me.owner },
      error: this.error ? errorText(this.error) : '', busy: this.busy > 0,
    };
  }

  /** The server lets no computer in where nobody signed in. */
  get required(): boolean {
    const info = this.seat?.info;
    return info?.signIn === true && !info.guests;
  }

  /** A computer needs a code to join, because nobody has to sign in. */
  get open(): boolean {
    const { seat } = this;
    return seat !== null && (seat.off || seat.info !== null) && !this.required;
  }

  /** This program has to be the newest before it goes on. */
  get forced(): boolean {
    return this.seat?.info?.forced?.includes('windows') === true;
  }

  /** For the registration of this computer; '' says that there is none any more. */
  get pass(): string {
    return this.seat?.pass ?? '';
  }

  /** Sync key of the address book of the account; null without an account, undefined while nobody knows. */
  get book(): string | null | undefined {
    const { seat } = this;
    if (!seat || (seat.pass && !seat.me)) return undefined;
    return seat.me?.account ? seat.me.book : null;
  }

  /** What a computer behind this server is shown after the login: the plan, and whose device this is. */
  async badge(origin: string): Promise<string | null> {
    const { seat } = this;
    if (!seat?.me || seat.origin !== origin) return null;
    const until = () => parseBadge(Buffer.from(seat.me?.badge.split('.')[0] ?? '', 'base64url').toString('utf8'))?.until ?? 0;
    if (until() < Date.now() + BADGE_MS) await Promise.race([this.refresh(), new Promise((r) => setTimeout(r, BADGE_WAIT_MS))]);
    return seat.me && (seat.me.account || seat.me.plan !== 'free') && until() > Date.now() ? seat.me.badge : null;
  }

  /** Who showed this badge; null when the server does not say. */
  async person(badge: string): Promise<BadgePerson | null> {
    const { seat } = this;
    if (!seat || seat.off) return null;
    return this.request(seat, 'POST', `${ACCOUNT_PATH}/person`, { badge }, parseBadgePerson).catch(() => null);
  }

  // -------------------------------------------------------------- refresh

  /** Quiet: without the internet everything stays as it was last. */
  refresh(): Promise<void> {
    return (this.refreshing ??= this.look().finally(() => (this.refreshing = null)));
  }

  private async look(): Promise<void> {
    const { seat } = this;
    if (!seat) return;
    let next = EVERY_MS;
    try {
      seat.info = await this.info(seat);
      seat.off = seat.info === null;
      if (seat.pass && !seat.off) {
        const me = await this.request(seat, 'GET', `${ACCOUNT_PATH}/me`, undefined, parseMe);
        await this.keep(seat, seat.pass, me);
        // The plan may end before the next look.
        if (me?.until) next = Math.min(next, Math.max(FIRST_RETRY_MS, me.until - Date.now() + 1000));
      }
      this.failures = 0;
    } catch (e) {
      if (e instanceof Failure && e.code === 'signed-out') await this.keep(seat, '', null);
      else next = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** this.failures++);
    }
    if (this.seat !== seat) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), next);
    this.timer.unref?.();
    this.d.changed();
  }

  /** null from a server that is older than accounts. */
  private async info(seat: Seat): Promise<AccountInfo | null> {
    try {
      return await this.request(seat, 'GET', `${ACCOUNT_PATH}/info`, undefined, (v) => {
        const o = obj(v);
        return typeof o.signIn === 'boolean' && typeof o.limits === 'boolean' ? { signIn: o.signIn, limits: o.limits, guests: o.guests !== false, forced: readForced(o.forced) } : null;
      });
    } catch (e) {
      if (e instanceof Failure && e.code === 'not-found') return null;
      throw e;
    }
  }

  // -------------------------------------------------------------- sign-in

  /** Resolves to an error message or null, like the others here. */
  async signIn(): Promise<string | null> {
    const { seat } = this;
    if (!seat || seat.off || seat.info?.signIn === false) return this.fail('off');
    this.cancelSignIn();
    this.error = null;
    const attempt: NonNullable<typeof this.attempt> = (this.attempt = { cancelled: false, loopback: null });
    let last = '';
    try {
      const [state, verifier] = [randomToken(32), randomToken(32)];
      this.d.changed();
      const loopback = (attempt.loopback = await Loopback.open(state, SIGN_IN_MS));
      if (attempt.cancelled) loopback.cancel();
      else await this.d.browse(signInUrl(seat.origin, { redirect: 'loopback', challenge: challengeOf(verifier), state, port: loopback.port }));
      const end = await loopback.end;
      if ('problem' in end) {
        if (end.problem !== 'cancelled') throw new Failure(end.problem);
        last = t('已取消登入');
        return null;
      }
      await this.enter(seat, `${ACCOUNT_PATH}/token`, { code: end.code, verifier, device: this.d.device() });
      last = t('登入完成，可以關閉這個分頁');
      return null;
    } catch (e) {
      last = errorText(codeOf(e));
      // Another attempt, or another server: this one is nobody's business any more.
      return this.attempt === attempt && this.seat === seat ? this.fail(codeOf(e)) : null;
    } finally {
      attempt.loopback?.close(last);
      if (this.attempt === attempt) {
        this.attempt = null;
        this.d.changed();
      }
    }
  }

  cancelSignIn(): void {
    if (!this.attempt) return;
    this.attempt.cancelled = true;
    this.attempt.loopback?.cancel();
  }

  /** The two ways to get a pass, or more out of the one that is there. */
  private async enter(seat: Seat, path: string, body: object): Promise<void> {
    const got = await this.request(seat, 'POST', path, body, (v) => {
      const o = obj(v);
      const me = parseMe(o.me);
      return me && typeof o.pass === 'string' && /^[A-Za-z0-9_-]{43}$/.test(o.pass) ? { pass: o.pass, me } : null;
    });
    if (!got) throw new Failure('unreachable');
    await this.keep(seat, got.pass, got.me);
  }

  private async keep(seat: Seat, pass: string, me: Me | null): Promise<void> {
    const other = seat.pass !== pass;
    const same = !other && JSON.stringify(seat.me) === JSON.stringify(me);
    Object.assign(seat, { pass, me });
    if (!same) await this.d.save(seat.origin, pass ? { pass, me } : null);
    if (this.seat === seat && other) this.d.passChanged();
  }

  signOut(): Promise<string | null> {
    return this.act((seat) => this.detach(seat, 'POST', `${ACCOUNT_PATH}/signout`));
  }

  deleteAccount(): Promise<string | null> {
    return this.act(async (seat) => {
      await this.request(seat, 'DELETE', ACCOUNT_PATH);
      await this.keep(seat, seat.pass, seat.me && { ...seat.me, account: null, book: null, owner: false });
      // Whether a licence code is left, and what it is good for.
      await this.refreshing;
      await this.refresh();
    });
  }

  activateLicence(text: string): Promise<string | null> {
    return this.act(async (seat) => {
      const code = normalizeLicence(text);
      if (!code) throw new Failure('licence-unknown');
      await this.enter(seat, `${ACCOUNT_PATH}/licence`, { code, device: this.d.device() });
    });
  }

  removeLicence(): Promise<string | null> {
    return this.act((seat) => this.detach(seat, 'DELETE', `${ACCOUNT_PATH}/licence`));
  }

  private async detach(seat: Seat, method: Method, path: string): Promise<void> {
    if (!seat.pass) return;
    try {
      const me = await this.request(seat, method, path, undefined, parseMe);
      await this.keep(seat, me ? seat.pass : '', me);
    } catch (e) {
      // The server does not know the pass any more: that is what was wanted.
      if (codeOf(e) !== 'signed-out') throw e;
      await this.keep(seat, '', null);
    }
  }

  // -------------------------------------------------------------- devices

  devices(): Promise<Answer<AccountDevice[]>> {
    return this.ask('GET', `${ACCOUNT_PATH}/devices`, undefined, (v) => list(obj(v).devices, readDevice));
  }

  async removeDevice(id: string): Promise<string | null> {
    if (id === this.d.device().id) return this.signOut();
    return this.act((seat) => this.request(seat, 'DELETE', `${ACCOUNT_PATH}/devices/${encodeURIComponent(id)}`));
  }

  // ------------------------------------------------------------- requests

  private fail(code: Code): string {
    this.error = code;
    this.d.changed();
    return errorText(code);
  }

  private async act(fn: (seat: Seat) => Promise<unknown>): Promise<string | null> {
    const { seat } = this;
    if (!seat || seat.off) return this.fail('off');
    this.error = null;
    this.busy++;
    this.d.changed();
    try {
      await fn(seat);
      return null;
    } catch (e) {
      const code = codeOf(e);
      if (code === 'signed-out') await this.keep(seat, '', null);
      return this.seat === seat ? this.fail(code) : errorText(code);
    } finally {
      this.busy--;
      this.d.changed();
    }
  }

  private async ask<T>(method: Method, path: string, body: object | undefined, read: (v: unknown) => T | null): Promise<Answer<T>> {
    let value: T | null = null;
    const error = await this.act(async (seat) => {
      value = await this.request(seat, method, path, body, read);
      if (value === null) throw new Failure('unreachable');
    });
    return error === null ? { ok: true, value: value! } : { ok: false, error };
  }

  /** null for an answer without content. */
  private async request<T>(seat: Seat, method: Method, path: string, body?: object, read: (v: unknown) => T | null = () => null): Promise<T | null> {
    const r = await (this.d.fetch ?? fetch)(seat.origin + path, {
      // A redirect would carry the pass to another server.
      method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(REQUEST_MS),
      headers: { ...(seat.pass ? { Authorization: `Bearer ${seat.pass}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const value = await readJson(r);
    if (!r.ok) {
      const code = obj(value).error as AccountProblem;
      throw new Failure(ACCOUNT_PROBLEMS.includes(code) ? code : r.status === 404 ? 'not-found' : 'unreachable');
    }
    return read(value);
  }
}

const codeOf = (e: unknown): Code => (e instanceof Failure ? e.code : 'unreachable');

async function readJson(r: Response): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of r.body ?? []) {
    if ((size += part.length) > MAX_BYTES) throw new Failure('unreachable');
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    // Pages of older servers and of proxies.
    return null;
  }
}

// The answers are for a page of ours: every value has the type that it says.
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const number = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const when = (v: unknown): number | null => number(v) || null;
const planOf = (v: unknown): Plan => (PLANS.includes(v as Plan) ? (v as Plan) : 'free');
const list = <T>(v: unknown, read: (v: unknown) => T | null): T[] | null => (Array.isArray(v) ? v.map(read).filter((x) => x !== null) : null);

function readDevice(v: unknown): AccountDevice | null {
  const o = obj(v);
  if (typeof o.id !== 'string') return null;
  return {
    id: o.id, name: text(o.name, 64), kind: DEVICE_KINDS.includes(o.kind as DeviceKind) ? (o.kind as DeviceKind) : 'web',
    hostId: typeof o.hostId === 'string' ? o.hostId.slice(0, 16) : null, online: o.online === true, seenAt: number(o.seenAt), current: o.current === true,
  };
}
