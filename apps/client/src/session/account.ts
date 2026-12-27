import { t } from '@jrydesk/i18n';
import {
  ACCOUNT_PATH, ACCOUNT_PROBLEMS, challengeOf, normalizeLicence, parseMe, randomToken, signInCode, signInUrl,
  type AccountDevice, type AccountInfo, type AccountProblem, type DeviceInfo, type Me,
} from '@jrydesk/protocol';
import { KEYS, type KeyValue } from '../lib/storage.ts';
import { withCode } from './failures.ts';

export type AccountError = AccountProblem | 'unreachable' | 'cancelled';
const TEXTS: Record<AccountError, () => string> = {
  off: () => t('這個伺服器尚未開放登入'),
  'bad-request': () => t('無法完成'),
  'signed-out': () => t('已登出'),
  expired: () => t('登入逾時，請再試一次'),
  'rate-limited': () => t('嘗試太多次，請稍後再試'),
  full: () => t('伺服器已滿'),
  forbidden: () => t('沒有權限'),
  'not-found': () => t('找不到資料'),
  unreachable: () => t('連不上伺服器'),
  cancelled: () => t('已取消登入'),
  'licence-unknown': () => t('授權碼不正確'),
  'licence-expired': () => t('授權碼已過期'),
  'licence-revoked': () => t('授權碼已停用'),
  'licence-devices': () => t('授權碼的裝置數已滿'),
};
export const accountErrorText = (e: AccountError): string => withCode(TEXTS[e](), `account:${e}`);

export interface AccountState {
  /** Null: not known yet, or a server without accounts. Then nothing about accounts is shown. */
  info: AccountInfo | null;
  /** This browser has a pass, so `me` is on its way when it is null. */
  signedIn: boolean;
  me: Me | null;
  devices: AccountDevice[] | null;
  busy: boolean;
  error: AccountError | null;
  /** The sheet is open, wherever it was asked for. */
  shown: boolean;
}

/** Badges are good for 48 hours. */
const REFRESH_MS = 6 * 60 * 60_000;
const LOOK_MS = 60_000;

class Refused extends Error {
  readonly code: AccountError;
  constructor(code: AccountError) {
    super(code);
    this.code = code;
  }
}

/** Account and licence of this browser. Its pass is stored like the trusted logins; the page of another origin cannot read it. */
export class Account {
  private current: AccountState = { info: null, signedIn: false, me: null, devices: null, busy: false, error: null, shown: false };
  private listeners = new Set<() => void>();
  private readonly local: KeyValue;
  private readonly session: KeyValue;
  private readonly origin: string;
  private readonly device: () => DeviceInfo;
  private readonly fetch: typeof globalThis.fetch;
  private readonly open: (url: string) => void;
  private asked = 0;
  private running: Promise<void> | null = null;

  /** `session` forgets with the tab. */
  constructor(o: { local: KeyValue; session: KeyValue; origin: string; device(): DeviceInfo; open?(url: string): void; fetch?: typeof globalThis.fetch }) {
    this.local = o.local;
    this.session = o.session;
    this.origin = o.origin;
    this.device = o.device;
    this.open = o.open ?? ((url) => location.assign(url));
    this.fetch = o.fetch ?? ((...a) => globalThis.fetch(...a));
    this.current.signedIn = this.pass !== null;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  state = (): AccountState => this.current;

  /** `answer`: the fragment that the sign-in came back with, already gone from the address bar. */
  async start(answer: string | null): Promise<void> {
    if (answer) await this.finish(answer);
    await this.refresh(true);
    setInterval(() => document.visibilityState === 'visible' && void this.refresh(), LOOK_MS);
  }

  /** Whether something changed elsewhere. Asks at most every six hours, unless `now`. */
  async refresh(now = false): Promise<void> {
    await this.running;
    if (!now && this.current.info && Date.now() - this.asked < REFRESH_MS) return;
    this.asked = Date.now();
    try {
      const r = await this.fetch(`${this.origin}${ACCOUNT_PATH}/info`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      if (r.status === 404) return this.set({ info: null });
      if (!r.ok) throw new Refused('unreachable');
      const { signIn, limits, guests } = (await r.json()) as Partial<AccountInfo>;
      this.set({ info: { signIn: signIn === true, limits: limits === true, guests: guests !== false } });
      if (this.pass) await this.take(await this.call('GET', '/me'));
    } catch (e) {
      // Nobody asked for this, so nobody needs to hear that it failed.
      if (e instanceof Refused && e.code === 'signed-out') this.keep(null, null);
      else this.asked = Date.now() - REFRESH_MS + LOOK_MS;
    }
  }

  /** What a computer gets to see about the plan. */
  async badge(): Promise<string | null> {
    if (!this.current.me && this.pass) await this.refresh(true);
    return this.current.me?.badge ?? null;
  }

  // ----------------------------------------------------------------- sign-in

  /** Leaves this page; the answer arrives in the fragment when it is loaded again. */
  signIn(): void {
    const [verifier, state] = [randomToken(32), randomToken(32)];
    this.session.set(KEYS.signIn, JSON.stringify({ verifier, state }));
    this.open(signInUrl(this.origin, { redirect: 'web', challenge: challengeOf(verifier), state }));
  }

  private async finish(answer: string): Promise<void> {
    const started = this.session.get(KEYS.signIn);
    this.session.set(KEYS.signIn, null);
    let mine: { verifier?: unknown; state?: unknown } = {};
    try {
      mine = JSON.parse(started ?? '{}') as typeof mine;
    } catch {
      // As if nothing had been started.
    }
    // A link that somebody sent must not sign this browser in to a foreign account.
    if (typeof mine.state !== 'string' || typeof mine.verifier !== 'string') return;
    const { verifier, state } = mine;
    this.show();
    const code = signInCode(answer, state);
    const q = new URLSearchParams(answer.replace(/^#/, ''));
    await this.work(async () => {
      if (!code) throw new Refused(q.get('error') === 'cancelled' ? 'cancelled' : q.get('error') ? 'unreachable' : 'expired');
      await this.receive(await this.call('POST', '/token', { code, verifier, device: this.device() }));
    });
  }

  signOut(): Promise<void> {
    return this.work(async () => this.left(await this.call('POST', '/signout')));
  }

  /** The account and everything about it, on the server. */
  erase(): Promise<void> {
    return this.work(async () => {
      await this.call('DELETE', '');
      this.keep(null, null);
    });
  }

  // ----------------------------------------------------------------- licence

  /** Resolves to whether it worked. */
  async activate(input: string): Promise<boolean> {
    await this.work(async () => {
      const code = normalizeLicence(input);
      if (!code) throw new Refused('licence-unknown');
      await this.receive(await this.call('POST', '/licence', { code, device: this.device() }));
    });
    return this.current.error === null;
  }

  dropLicence(): Promise<void> {
    return this.work(async () => this.left(await this.call('DELETE', '/licence')));
  }

  // ----------------------------------------------------------------- devices

  loadDevices(): Promise<void> {
    return this.work(async () => {
      const { devices } = (await (await this.call('GET', '/devices')).json()) as { devices?: AccountDevice[] };
      this.set({ devices: Array.isArray(devices) ? devices.filter((d) => typeof d?.id === 'string' && typeof d.name === 'string') : [] });
    });
  }

  dropDevice(id: string): Promise<void> {
    return this.work(async () => {
      await this.call('DELETE', `/devices/${encodeURIComponent(id)}`);
      this.set({ devices: this.current.devices?.filter((d) => d.id !== id) ?? null });
    });
  }

  show = (shown = true): void => this.set({ shown, error: null, devices: null });

  // ------------------------------------------------------------------ server

  private get pass(): string | null {
    const pass = this.local.get(KEYS.pass);
    return pass && /^[A-Za-z0-9_-]{43}$/.test(pass) ? pass : null;
  }

  private work(fn: () => Promise<void>): Promise<void> {
    const before = this.running;
    const run = (async () => {
      await before;
      this.set({ busy: true, error: null });
      try {
        await fn();
        this.set({ busy: false });
      } catch (e) {
        const code = e instanceof Refused ? e.code : 'unreachable';
        if (code === 'signed-out') this.keep(null, null);
        this.set({ busy: false, error: code });
      }
    })();
    this.running = run.finally(() => {
      if (this.running === mine) this.running = null;
    });
    const mine = this.running;
    return mine;
  }

  private async call(method: string, path: string, body?: object): Promise<Response> {
    const { pass } = this;
    const r = await this.fetch(`${this.origin}${ACCOUNT_PATH}${path}`, {
      method, cache: 'no-store', signal: AbortSignal.timeout(20_000),
      headers: { ...(pass ? { Authorization: `Bearer ${pass}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (r.ok) return r;
    const { error } = (await r.json().catch(() => ({}))) as { error?: AccountProblem };
    throw new Refused(error && ACCOUNT_PROBLEMS.includes(error) ? error : 'unreachable');
  }

  private async receive(r: Response): Promise<void> {
    const { pass, me } = (await r.json()) as { pass?: unknown; me?: unknown };
    const who = parseMe(me);
    if (typeof pass !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(pass) || !who) throw new Refused('unreachable');
    this.keep(pass, who);
  }
  private async take(r: Response): Promise<void> {
    const me = parseMe(await r.json());
    if (me) this.keep(this.pass, me);
  }
  /** 204: neither account nor licence is left. */
  private async left(r: Response): Promise<void> {
    if (r.status === 204) this.keep(null, null);
    else await this.take(r);
  }
  private keep(pass: string | null, me: Me | null): void {
    this.local.set(KEYS.pass, pass);
    this.set({ signedIn: pass !== null, me, ...(me?.account ? {} : { devices: null }) });
  }
  private set(patch: Partial<AccountState>): void {
    this.current = { ...this.current, ...patch };
    for (const fn of this.listeners) fn();
  }
}
