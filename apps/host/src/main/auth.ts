import {
  clientProof, deriveKey, hostProof, randomToken, safeEqual, fromBase64Url, toBase64Url,
  PBKDF2_ITERATIONS, type AuthContext, type Permissions,
} from '@jrydesk/protocol';
import type { ResumeGrant } from './handover.ts';
import { TwoFactor } from './two-factor.ts';

/** How the current session proved itself. Resuming keeps the origin of the session it resumes. */
export type Origin = 'one-time' | 'unattended' | 'persistent' | 'prompt';

export type AuthResult =
  /** `code`: the password was right, but nobody gets in before checkCode() says so too. */
  | { ok: true; key: Uint8Array; proof: string; origin: Origin; epoch: number; code: boolean; /** With the token of an earlier connection. */ resumed?: boolean }
  | { ok: false; reason: 'wrong-credentials' }
  | { ok: false; reason: 'locked'; retryAfterMs: number };

export type CodeResult = { ok: true } | Extract<AuthResult, { ok: false }>;

export interface TrustedDevice {
  deviceId: string;
  name: string;
  /** base64url of the raw 32-byte token. */
  token: string;
  createdAt: number;
  lastUsedAt: number;
  /** Only for this device; without it the role of its password counts. */
  role?: string;
  /** The unattended password that it was trusted with; without it the first one. */
  by?: string;
}

/** What a device was allowed when it left. */
export interface ParkedRights {
  origin: Origin;
  /** The unattended password behind it. */
  by?: string | undefined;
  role: string;
  chosen: boolean;
  /** What the role had given; null when that is not known. */
  base: Permissions | null;
  permissions: Permissions;
}

interface ResumeRecord {
  key: Uint8Array;
  origin: Origin;
  epoch: number;
  /** null while the session is alive; the clock starts when it drops. */
  expiresAt: number | null;
}

export const RESUME_MS = 10 * 60_000;
export const MAX_FAILURES = 5;
export const FIRST_LOCK_MS = 60_000;
export const MAX_LOCK_MS = 60 * 60_000;
export const MIN_UNATTENDED_CHARS = 8;
/** The first unattended password; older versions had only this one. */
export const MAIN = 'main';
const MAX_TRUSTED = 50;

/** No i, l, o, 0, 1; lower case so a phone keyboard needs no shift. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function generatePassword(length = 8, random = (n: number) => crypto.getRandomValues(new Uint8Array(n))): string {
  let out = '';
  const limit = 256 - (256 % ALPHABET.length);
  while (out.length < length) {
    for (const b of random(length * 2)) {
      if (b < limit && out.length < length) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return out;
}

/** What is tried first. Whoever picks one of these might as well pick none. */
const COMMON = /^(password|passw0rd|jrydesk|letmein|welcome|iloveyou|qwerty|qwertyui|qwertyuiop|asdfghjk|asdfghjkl|zxcvbnm|1q2w3e4r|1qaz2wsx|abc12345|abcd1234|admin|administrator)[\d!@#.]{0,4}$/i;

/** Few different characters, a run such as 12345678, or a common word. */
export function isWeakPassword(password: string): boolean {
  const chars = [...password.toLowerCase()];
  if (new Set(chars).size < 4 || COMMON.test(password)) return true;
  const steps = chars.slice(1).map((c, i) => c.codePointAt(0)! - chars[i]!.codePointAt(0)!);
  return steps.filter((d) => Math.abs(d) <= 1).length >= steps.length - 1;
}

/** Global to the host: neither a new session nor a new IP address resets it. */
export class Lockout {
  private failures = 0;
  private until = 0;

  constructor(private readonly now: () => number) {}

  remaining(): number {
    return Math.max(0, this.until - this.now());
  }

  get lockedUntil(): number | null {
    return this.remaining() > 0 ? this.until : null;
  }

  fail(): void {
    this.failures++;
    if (this.failures >= MAX_FAILURES) {
      this.until = this.now() + Math.min(MAX_LOCK_MS, FIRST_LOCK_MS * 2 ** (this.failures - MAX_FAILURES));
    }
  }

  reset(): void {
    this.failures = 0;
    this.until = 0;
  }
}

export class HostAuth {
  readonly iterations = PBKDF2_ITERATIONS;
  readonly lockout: Lockout;
  readonly twoFactor: TwoFactor;
  /** Called whenever the persistent device list changes. */
  onTrustedChange: (list: TrustedDevice[]) => void = () => {};
  /** Called once a new one-time password can be used. */
  onOneTimeChange: () => void = () => {};
  /** Somebody came in with this unattended password. */
  onSecretUsed: (id: string) => void = () => {};

  private password = '';
  private oneTimeKey: Uint8Array | null = null;
  private generation = 0;
  /** A password gets another epoch with every change; a session from before cannot gain trust. */
  private readonly secrets = new Map<string, { key: Uint8Array | null; epoch: number }>([[MAIN, { key: null, epoch: 0 }]]);
  private lastEpoch = 0;
  private readonly resume = new Map<string, ResumeRecord>();
  private readonly trusted = new Map<string, TrustedDevice>();
  /** What each phone was allowed when it left, whatever it uses to come back. */
  private readonly parked = new Map<string, ParkedRights & { until: number }>();

  constructor(
    /** One per install, so a phone derives K once and reuses it. */
    readonly salt: string,
    private readonly now: () => number = Date.now,
  ) {
    this.lockout = new Lockout(now);
    this.twoFactor = new TwoFactor(now);
  }

  // ------------------------------------------------------------ passwords

  get oneTimePassword(): string {
    return this.password;
  }

  async rotateOneTime(): Promise<string> {
    const gen = ++this.generation;
    this.oneTimeKey = null;
    const password = generatePassword();
    this.password = password;
    const key = await deriveKey(password, this.salt, this.iterations);
    if (gen === this.generation) {
      this.oneTimeKey = key;
      this.onOneTimeChange();
    }
    return this.password;
  }

  loadUnattended(key: Uint8Array | null, id = MAIN): void {
    const s = this.secrets.get(id);
    if (s) s.key = key;
    else this.secrets.set(id, { key, epoch: ++this.lastEpoch });
  }

  get hasUnattended(): boolean {
    return [...this.secrets.values()].some((s) => s.key !== null);
  }

  /** For the sign-in host. */
  unattended(id = MAIN): string | null {
    const key = this.secrets.get(id)?.key;
    return key ? toBase64Url(key) : null;
  }

  /** Returns K for storage, or null when another password is the same. Devices trusted through the previous one stop being trusted. */
  async setUnattended(password: string, id = MAIN): Promise<Uint8Array | null> {
    if ([...password].length < MIN_UNATTENDED_CHARS) throw new Error('password too short');
    const key = await deriveKey(password, this.salt, this.iterations);
    for (const [other, s] of this.secrets) if (other !== id && s.key && safeEqual(toBase64Url(s.key), toBase64Url(key))) return null;
    this.loadUnattended(key, id);
    this.renew(id);
    return key;
  }

  clearUnattended(id = MAIN): void {
    const s = this.secrets.get(id);
    if (!s) return;
    s.key = null;
    this.renew(id);
    if (id !== MAIN) this.secrets.delete(id);
  }

  /** The password that a session of this epoch came in with, as long as it is valid. */
  secretAt(epoch: number): string | undefined {
    for (const [id, s] of this.secrets) if (s.epoch === epoch) return id;
    return undefined;
  }

  private epochOf(id = MAIN): number {
    return this.secrets.get(id)?.epoch ?? -1;
  }

  // --------------------------------------------------------------- checks

  /**
   * Tokens are outside the lockout: 256 random bits cannot be guessed, a stranger's failures must
   * not shut out trusted devices, and a phone retrying an expired token must not lock its owner out.
   * For passwords, a locked host answers before looking at the proof, so the reply says nothing about it.
   */
  check(ctx: AuthContext, mac: string): AuthResult {
    if (ctx.method === 'token') return this.checkToken(ctx, mac);

    const retryAfterMs = this.lockout.remaining();
    if (retryAfterMs > 0) return { ok: false, reason: 'locked', retryAfterMs };

    if (ctx.method === 'password') {
      // Both comparisons always run, so timing does not tell which password exists.
      const one = this.matches(this.oneTimeKey, ctx, mac);
      let un: string | null = null;
      for (const [id, s] of this.secrets) if (this.matches(s.key, ctx, mac)) un = id;
      const key = un !== null ? this.secrets.get(un)!.key : one ? this.oneTimeKey : null;
      if (key) {
        const code = un !== null && this.twoFactor.recoveryLeft !== null;
        // Otherwise whoever knows the password could clear the count between guesses of the code.
        if (!code) this.lockout.reset();
        if (un !== null && !code) this.onSecretUsed(un);
        return { ok: true, key, proof: hostProof(key, ctx), origin: un !== null ? 'unattended' : 'one-time', epoch: un !== null ? this.epochOf(un) : -1, code };
      }
      return this.failed();
    }

    return { ok: false, reason: 'wrong-credentials' };
  }

  private failed(): Extract<AuthResult, { ok: false }> {
    this.lockout.fail();
    const locked = this.lockout.remaining();
    return locked > 0 ? { ok: false, reason: 'locked', retryAfterMs: locked } : { ok: false, reason: 'wrong-credentials' };
  }

  /** The second step after a check() that asked for one. Wrong codes count like wrong passwords. */
  checkCode(session: Uint8Array, mac: string, epoch: number): CodeResult {
    const retryAfterMs = this.lockout.remaining();
    if (retryAfterMs > 0) return { ok: false, reason: 'locked', retryAfterMs };
    // The password was changed or the codes were set up anew in the meantime.
    const secret = this.secretAt(epoch);
    if (secret === undefined) return { ok: false, reason: 'wrong-credentials' };
    if (!this.twoFactor.check(session, mac)) return this.failed();
    this.lockout.reset();
    this.onSecretUsed(secret);
    return { ok: true };
  }

  /** Whoever was trusted never had to show a code. Resolves to the recovery codes. */
  confirmTwoFactor(code: string): string[] | null {
    const codes = this.twoFactor.confirm(code);
    if (codes) this.revokeAll();
    return codes;
  }

  private checkToken(ctx: AuthContext, mac: string): AuthResult {
    const r = this.liveResume(ctx.deviceId);
    if (this.matches(r?.key ?? null, ctx, mac) && r) {
      return { ok: true, key: r.key, proof: hostProof(r.key, ctx), origin: r.origin, epoch: r.epoch, code: false, resumed: true };
    }
    const t = this.trusted.get(ctx.deviceId);
    const key = t ? fromBase64Url(t.token) : null;
    if (this.matches(key, ctx, mac) && t && key) {
      t.lastUsedAt = this.now();
      this.trustedChanged();
      return { ok: true, key, proof: hostProof(key, ctx), origin: 'persistent', epoch: this.epochOf(t.by), code: false };
    }
    return { ok: false, reason: 'wrong-credentials' };
  }

  private matches(key: Uint8Array | null, ctx: AuthContext, mac: string): boolean {
    const same = safeEqual(clientProof(key ?? new Uint8Array(32), ctx), mac);
    return key !== null && same;
  }

  // --------------------------------------------------------------- resume

  private liveResume(deviceId: string): ResumeRecord | null {
    const r = this.resume.get(deviceId);
    if (!r) return null;
    if (r.expiresAt !== null && r.expiresAt <= this.now()) {
      this.resume.delete(deviceId);
      return null;
    }
    return r;
  }

  /** Reuses a live token, so a phone that missed the message on a flaky link can still resume. */
  issueResume(deviceId: string, origin: Origin, epoch: number): string {
    const key = this.liveResume(deviceId)?.key ?? crypto.getRandomValues(new Uint8Array(32));
    this.resume.set(deviceId, { key, origin, epoch, expiresAt: null });
    return toBase64Url(key);
  }

  /** The link dropped: keep the token usable for a while. */
  parkResume(deviceId: string): void {
    const r = this.resume.get(deviceId);
    if (r) r.expiresAt = this.now() + RESUME_MS;
  }

  dropResume(deviceId: string): void {
    this.resume.delete(deviceId);
  }

  /** Logins of all sessions, which have to be over, for the host that continues them. */
  exportResume(withPermissions: boolean): ResumeGrant[] {
    return [...this.resume.keys()].flatMap((deviceId): ResumeGrant[] => {
      const r = this.liveResume(deviceId);
      return r ? [{
        deviceId, token: toBase64Url(r.key), origin: r.origin, current: this.secretAt(r.epoch) !== undefined, ...(this.byOf(r.epoch) ? { by: this.byOf(r.epoch) } : {}),
        permissions: withPermissions ? this.parkedRights(deviceId)?.permissions ?? null : null,
      }] : [];
    });
  }

  importResume(grants: readonly ResumeGrant[]): void {
    for (const g of grants) {
      this.resume.set(g.deviceId, { key: fromBase64Url(g.token), origin: g.origin, epoch: g.current ? this.epochOf(g.by) : -1, expiresAt: this.now() + RESUME_MS });
      if (g.permissions) this.parkRights(g.deviceId, { origin: g.origin, by: g.current ? g.by ?? MAIN : undefined, role: '', chosen: false, base: null, permissions: g.permissions });
    }
  }

  // -------------------------------------------------- parked permissions

  /** Otherwise a phone could undo what the user switched off simply by connecting again. */
  parkRights(deviceId: string, rights: ParkedRights): void {
    for (const [id, p] of this.parked) if (p.until <= this.now()) this.parked.delete(id);
    this.parked.set(deviceId, { ...rights, permissions: { ...rights.permissions }, until: this.now() + RESUME_MS });
  }

  parkedRights(deviceId: string): ParkedRights | null {
    const p = this.parked.get(deviceId);
    return p && p.until > this.now() ? p : null;
  }

  // -------------------------------------------------------------- trusted

  loadTrusted(list: readonly TrustedDevice[]): void {
    this.trusted.clear();
    for (const d of list) this.trusted.set(d.deviceId, { ...d });
  }

  get trustedDevices(): TrustedDevice[] {
    return [...this.trusted.values()].map((d) => ({ ...d }));
  }

  /** Only for others than the first one. */
  private byOf(epoch: number): string | undefined {
    const id = this.secretAt(epoch);
    return id === MAIN ? undefined : id;
  }

  /** Returns null unless this session is backed by an unattended password that is still valid. */
  trust(deviceId: string, name: string, origin: Origin, epoch: number): string | null {
    if (this.secretAt(epoch) === undefined) return null;
    const by = this.byOf(epoch);
    const existing = this.trusted.get(deviceId);
    if (origin === 'persistent') return existing?.token ?? null;
    if (origin !== 'unattended') return null;
    const token = randomToken(32);
    this.trusted.set(deviceId, { deviceId, name, token, createdAt: this.now(), lastUsedAt: this.now(), ...(existing?.role ? { role: existing.role } : {}), ...(by ? { by } : {}) });
    while (this.trusted.size > MAX_TRUSTED) {
      const oldest = this.trustedDevices.sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]!;
      this.trusted.delete(oldest.deviceId);
    }
    this.trustedChanged();
    return token;
  }

  /** '': the usual one. */
  setRole(deviceId: string, role: string): void {
    const d = this.trusted.get(deviceId);
    if (!d) return;
    if (role) d.role = role;
    else delete d.role;
    this.trustedChanged();
  }

  renamed(deviceId: string, name: string): void {
    const d = this.trusted.get(deviceId);
    if (!d || d.name === name) return;
    d.name = name;
    this.trustedChanged();
  }

  revoke(deviceId: string): void {
    this.dropResume(deviceId);
    if (this.trusted.delete(deviceId)) this.trustedChanged();
  }

  private revokeAll(): void {
    for (const id of this.secrets.keys()) this.renew(id);
  }

  /** Nobody who came in with this password is trusted any longer. */
  private renew(id: string): void {
    const s = this.secrets.get(id)!;
    for (const [device, r] of this.resume) {
      // What is left from a password before belongs to nobody either.
      if ((r.origin === 'unattended' || r.origin === 'persistent') && (r.epoch === s.epoch || this.secretAt(r.epoch) === undefined)) this.resume.delete(device);
    }
    s.epoch = ++this.lastEpoch;
    const gone = [...this.trusted.values()].filter((d) => (d.by ?? MAIN) === id);
    for (const d of gone) this.trusted.delete(d.deviceId);
    if (gone.length > 0) this.trustedChanged();
  }

  private trustedChanged(): void {
    this.onTrustedChange(this.trustedDevices);
  }
}

/** Keeps strangers from burying the user under dialogs: one at a time, then a growing pause. */
export class PromptGate {
  private busy = false;
  private denials = 0;
  private until = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** null when a dialog may open; otherwise why not. */
  blocked(): { reason: 'busy' } | { reason: 'denied'; retryAfterMs: number } | null {
    if (this.busy) return { reason: 'busy' };
    const wait = this.until - this.now();
    return wait > 0 ? { reason: 'denied', retryAfterMs: wait } : null;
  }

  open(): void {
    this.busy = true;
  }

  close(result: 'accepted' | 'denied' | 'cancelled'): void {
    this.busy = false;
    if (result === 'accepted') {
      this.denials = 0;
      return;
    }
    const base = result === 'denied' ? 30_000 : 10_000;
    this.until = this.now() + Math.min(10 * 60_000, base * 2 ** this.denials);
    this.denials++;
  }
}
