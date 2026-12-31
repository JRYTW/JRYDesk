import { sha256 } from '@noble/hashes/sha2.js';
import { toBase64Url } from './crypto.ts';

/**
 * Accounts, plans and licence codes. Everything goes over https to the server under /api/account/, as JSON.
 * A device has one secret for all of it, its `pass`: Authorization: Bearer <pass>. The server only keeps the hash.
 *
 * GET    /api/account/info                      → AccountInfo
 * GET    /api/account/start?redirect=&challenge=&state=[&port=]  opens in the browser of the system → Google → the redirect with ?code=&state=
 * POST   /api/account/token   {code, verifier, device}           → {pass, me}; with a pass in the header that one is kept
 * POST   /api/account/tv    {state, challenge, name}            → {code, ms}: a television shows it, and somebody opens /tv?code= on a phone
 * POST   /api/account/tv/answer {code, state}                  → {} | {code} for /token | {error: 'cancelled' | 'unreachable'}
 * GET    /api/account/me                        → Me
 * POST   /api/account/signout                   → Me | 204 when nothing is left of the pass
 * POST   /api/account/licence {code, device}    → {pass, me}
 * DELETE /api/account/licence                   → Me | 204
 * GET    /api/account/devices                   → {devices: AccountDevice[]}
 * DELETE /api/account/devices/<id>              → 204
 * POST   /api/account/confirm {code, verifier}  → {ticket}, good for ten minutes: the person of the account has just signed in again
 * DELETE /api/account         {ticket, email}   → 204; everything about the account is gone
 * POST   /api/status {hosts: [{id, proof}]}     → {online: string[]}
 * Problems: {error: AccountProblem} with a 4xx status.
 */
export const ACCOUNT_PATH = '/api/account';
export const STATUS_PATH = '/api/status';

/** From the least to the most. */
export type Plan = 'free' | 'paid' | 'admin';
export const PLANS: readonly Plan[] = ['free', 'paid', 'admin'];
export const betterPlan = (a: Plan, b: Plan): Plan => (PLANS.indexOf(a) >= PLANS.indexOf(b) ? a : b);
/** Without an account on either side: all connections of a computer in one day. */
export const GUEST_DAY_MS = 30 * 60_000;
/** Of the free plan, signed in: one connection. The next one may start at once. null: as long as it likes. */
export const FREE_SESSION_MS = 10 * 60_000;
export const planLimit = (plan: Plan): number | null => (plan === 'free' ? FREE_SESSION_MS : null);

export type AccountProblem =
  | 'off' | 'bad-request' | 'signed-out' | 'expired' | 'rate-limited' | 'full' | 'forbidden' | 'not-found' | 'other-account' | 'suspended'
  | 'licence-unknown' | 'licence-expired' | 'licence-revoked' | 'licence-devices';
export const ACCOUNT_PROBLEMS: readonly AccountProblem[] = [
  'off', 'bad-request', 'signed-out', 'expired', 'rate-limited', 'full', 'forbidden', 'not-found', 'other-account', 'suspended',
  'licence-unknown', 'licence-expired', 'licence-revoked', 'licence-devices',
];

/** The pass is of no use any more. */
export const passGone = (code: string | undefined): boolean => code === 'signed-out' || code === 'suspended';

export type DeviceKind = 'windows' | 'web' | 'ios' | 'android';
export const DEVICE_KINDS: readonly DeviceKind[] = ['windows', 'web', 'ios', 'android'];
/** `id` is the random id that the device shows to computers, too; it is no secret. */
export interface DeviceInfo { id: string; name: string; kind: DeviceKind }

export interface AccountInfo {
  /** Google is set up on this server. */
  signIn: boolean;
  /** Connections of the free plan end after a while. False until the server has accounts at all. */
  limits: boolean;
  /** Computers may use the server without anybody signing in. */
  guests: boolean;
  /** Programs that have to be the newest before they go on. Missing from a server before 5.0. */
  forced?: UpdateTarget[];
}

export const UPDATE_TARGETS = ['windows', 'ios', 'android'] as const;
export type UpdateTarget = (typeof UPDATE_TARGETS)[number];
export const readForced = (v: unknown): UpdateTarget[] => (Array.isArray(v) ? UPDATE_TARGETS.filter((t) => v.includes(t)) : []);

export interface Me {
  account: {
    id: string;
    name: string;
    email: string;
    /** Small JPEG, PNG or WebP as data: URL; '' without one. */
    picture: string;
    plan: Plan;
    until: number | null;
  } | null;
  licence: { hint: string; plan: Plan; until: number | null } | null;
  /** The better one of both, now. */
  plan: Plan;
  until: number | null;
  /** May decide who has which plan. */
  owner: boolean;
  /** Shows the plan to a computer after the login; see Badge. */
  badge: string;
  /** Sync key of the address book of this account (formatSyncKey), so that all its devices share one list. */
  book: string | null;
}

export interface AccountDevice extends DeviceInfo { hostId: string | null; online: boolean; seenAt: number; current: boolean }

/** Payload of a badge: base64url(JSON) '.' base64url(Ed25519 signature of the text before the dot). Computers check it with `badgeKey`. */
export interface Badge { v: 1; plan: Plan; device: string; until: number; signedIn: boolean; /** Id of the account; the server tells a computer who that is, see BadgePerson. */ who?: string }
export const BADGE = /^[A-Za-z0-9_-]{20,1000}\.[A-Za-z0-9_-]{86}$/;
/** Answer to `POST /api/account/person` with the badge that somebody showed: whose device it is. */
export interface BadgePerson { name: string; picture: string }
/** What the server tells a computer about itself. `badgeKey`: raw Ed25519 public key, base64url. */
export interface HostPlan { plan: Plan; limits: boolean; badgeKey: string; signedIn: boolean }

// ------------------------------------------------------------- licences

/** What the server makes up: 20 letters without look-alikes, about 99 bits. */
export const LICENCE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** The owner may choose a code, too. */
export const LICENCE_CODE = /^[A-Z0-9]{8,32}$/;
export const formatLicence = (code: string): string => (code.length === 20 ? code.replace(/(.{5})(?=.)/g, '$1-') : code);
/** As people type or paste it. */
export function normalizeLicence(input: string): string | null {
  const code = input.normalize('NFKC').replace(/[\s\-‐-―]/g, '').toUpperCase();
  return LICENCE_CODE.test(code) ? code : null;
}

// -------------------------------------------------------------- sign-in

export type SignInRedirect = 'loopback' | 'app' | 'web';
/** The mobile apps come back with jrydesk://signin?code=…&state=… */
export const APP_REDIRECT = 'jrydesk://signin';
/** PKCE, S256. The verifier is randomToken(32). */
export const challengeOf = (verifier: string): string => toBase64Url(sha256(new TextEncoder().encode(verifier)));
export function signInUrl(server: string, o: { redirect: SignInRedirect; challenge: string; state: string; port?: number }): string {
  const q = new URLSearchParams({ redirect: o.redirect, challenge: o.challenge, state: o.state, ...(o.port ? { port: String(o.port) } : {}) });
  return `${server}${ACCOUNT_PATH}/start?${q}`;
}
/** Address that the browser came back with → the code, or null when it is not the answer to this sign-in. */
export function signInCode(url: string, state: string): string | null {
  const at = url.search(/[?#]/);
  const q = new URLSearchParams(at < 0 ? '' : url.slice(at + 1));
  const code = q.get('code') ?? '';
  return q.get('state') === state && /^[A-Za-z0-9_-]{43}$/.test(code) ? code : null;
}

/** Where somebody signs a television in that has no browser. */
export const TV_PATH = '/tv';
export const TV_SIGN_IN_MS = 10 * 60_000;
/** Without vowels and what looks alike. */
export const TV_CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ23456789';
export const formatTvCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;
export function normalizeTvCode(input: unknown): string | null {
  const code = typeof input === 'string' ? input.slice(0, 40).normalize('NFKC').replace(/[\s\-‐-―]/g, '').toUpperCase() : '';
  return code.length === 8 && [...code].every((c) => TV_CODE_LETTERS.includes(c)) ? code : null;
}

// ------------------------------------------------------------- presence

/** The server tells who is online only to those who were connected to that computer: they know its presence key. */
export const presenceProof = (key: string): string => toBase64Url(sha256(new TextEncoder().encode(`palmdesk/1 presence ${key}`)));
export const MAX_STATUS_HOSTS = 200;

// -------------------------------------------------------------- reading

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const plan = (v: unknown): Plan => (PLANS.includes(v as Plan) ? (v as Plan) : 'free');
const when = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null);
/** Anything else could make an app fetch or run something. */
export const isPicture = (v: unknown): v is string => typeof v === 'string' && v.length < 90_000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

export function parseMe(input: unknown): Me | null {
  const o = obj(input);
  if (!o || typeof o.badge !== 'string' || !BADGE.test(o.badge)) return null;
  const a = obj(o.account);
  const l = obj(o.licence);
  return {
    account: a && typeof a.id === 'string' ? {
      id: str(a.id, 64), name: str(a.name, 100), email: str(a.email, 254), picture: isPicture(a.picture) ? a.picture : '', plan: plan(a.plan), until: when(a.until),
    } : null,
    licence: l ? { hint: str(l.hint, 8), plan: plan(l.plan), until: when(l.until) } : null,
    plan: plan(o.plan), until: when(o.until), owner: o.owner === true, badge: o.badge, book: typeof o.book === 'string' ? o.book.slice(0, 64) : null,
  };
}

export function parseBadgePerson(input: unknown): BadgePerson | null {
  const o = obj(input);
  return o && typeof o.name === 'string' && o.name.trim() ? { name: str(o.name, 100).trim(), picture: isPicture(o.picture) ? o.picture : '' } : null;
}

export function parseHostPlan(input: unknown): HostPlan | null {
  const o = obj(input);
  return o && PLANS.includes(o.plan as Plan) && typeof o.limits === 'boolean' && typeof o.badgeKey === 'string' && /^[A-Za-z0-9_-]{43}$/.test(o.badgeKey)
    ? { plan: o.plan as Plan, limits: o.limits, badgeKey: o.badgeKey, signedIn: o.signedIn === true } : null;
}

/** Call only with a payload whose signature has been checked. */
export function parseBadge(payload: string): Badge | null {
  try {
    const o = obj(JSON.parse(payload));
    return o?.v === 1 && PLANS.includes(o.plan as Plan) && typeof o.device === 'string' && when(o.until) !== null
      ? { v: 1, plan: o.plan as Plan, device: o.device, until: o.until as number, signedIn: o.signedIn === true, ...(typeof o.who === 'string' && o.who.length <= 64 ? { who: o.who } : {}) } : null;
  } catch {
    return null;
  }
}
