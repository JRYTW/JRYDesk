import { codeProof, fromBase32, normalizeCode, safeEqual, toBase32, totpCode, totpStep } from '@jrydesk/protocol';

/** What has to be stored, encrypted. */
export interface TwoFactorSecret { secret: string; recovery: string[] }

const RECOVERY_CODES = 8;
/** 160 bits, what RFC 4226 recommends. */
const SECRET_BYTES = 20;

const recoveryCode = () => toBase32(crypto.getRandomValues(new Uint8Array(5))).replace(/^(.{4})/, '$1-');

export function parseTwoFactor(text: string): TwoFactorSecret | null {
  try {
    const { secret, recovery } = JSON.parse(text) as Partial<TwoFactorSecret>;
    if (typeof secret !== 'string' || fromBase32(secret)?.length !== SECRET_BYTES) return null;
    return Array.isArray(recovery) && recovery.every((c) => typeof c === 'string') ? { secret, recovery } : null;
  } catch {
    return null;
  }
}

/** Codes of an authenticator app, and the recovery codes for when the phone is lost (spec 2.2). */
export class TwoFactor {
  /** Called after every change that has to be saved. */
  onChange: () => void = () => {};
  private active: TwoFactorSecret | null = null;
  private offered: Uint8Array | null = null;
  /** Steps whose code has been accepted. A code that someone looked at is worth nothing afterwards. */
  private used: number[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  load(s: TwoFactorSecret | null): void {
    this.active = s;
  }

  get stored(): TwoFactorSecret | null {
    return this.active;
  }

  /** null when switched off. */
  get recoveryLeft(): number | null {
    return this.active?.recovery.length ?? null;
  }

  /** A new secret to show. Nothing changes until `confirm` gets a code made from it. */
  offer(): Uint8Array {
    this.offered = crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
    return this.offered;
  }

  /** Resolves to the recovery codes, which are shown this once. */
  confirm(code: string): string[] | null {
    const secret = this.offered;
    const step = secret && this.steps().find((s) => safeEqual(totpCode(secret, s), normalizeCode(code)));
    if (!secret || !step) return null;
    this.offered = null;
    this.used = [step];
    this.active = { secret: toBase32(secret), recovery: Array.from({ length: RECOVERY_CODES }, recoveryCode) };
    return [...this.active.recovery];
  }

  disable(): void {
    this.active = null;
    this.offered = null;
  }

  /** `mac` is what the client made of the code and the key of this very handshake. */
  check(session: Uint8Array, mac: string): boolean {
    const { active } = this;
    const secret = active && fromBase32(active.secret);
    if (!active || !secret) return false;
    // Every candidate is computed, so timing does not tell which kind of code came close.
    const steps = this.steps().filter((s) => safeEqual(codeProof(session, totpCode(secret, s)), mac) && !this.used.includes(s));
    const recovery = active.recovery.filter((c) => safeEqual(codeProof(session, c), mac));
    if (steps[0] !== undefined) {
      this.used = [...this.used, steps[0]].filter((s) => s >= totpStep(this.now()) - 1);
      return true;
    }
    if (recovery.length === 0) return false;
    this.active = { ...active, recovery: active.recovery.filter((c) => !recovery.includes(c)) };
    this.onChange();
    return true;
  }

  /** One step to either side, for clocks that are a little off. */
  private steps(): number[] {
    const now = totpStep(this.now());
    return [now, now - 1, now + 1];
  }
}
