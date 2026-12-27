import { normalizeServer, parseHostPlan, PERMISSION_KEYS, type HostPlan, type Permissions, type WakeRecord } from '@jrydesk/protocol';
import type { ServerMode } from '../shared/ipc.ts';
import type { Origin, TrustedDevice } from './auth.ts';
import type { Identity } from './signaling-client.ts';
import { parseTwoFactor, type TwoFactorSecret } from './two-factor.ts';

// What the app and the sign-in host tell each other through the system service. The two can be one version apart.

/** Everything the sign-in host needs to be this computer. */
export interface SignInStore {
  mode: ServerMode;
  /** Of the server on the internet; '' in the local network. */
  server: string;
  serverKey: string | null;
  identity: Identity;
  wake: WakeRecord | null;
  /** For the server, see presenceProof(). */
  presence?: string;
  /** What the server said last about this computer. */
  plan?: HostPlan;
  salt: string;
  /** base64url of the key, not the password. */
  unattended: string | null;
  /** More unattended passwords, with what each may do before signing in. */
  others?: { id: string; key: string; input: boolean; system: boolean }[];
  twoFactor: TwoFactorSecret | null;
  trusted: TrustedDevice[];
  allowMany: boolean;
  /** Mouse and keyboard, restart and shutdown: all that is possible before signing in. */
  input: boolean;
  system: boolean;
  /** The same for trusted devices with a role of their own. */
  special?: Record<string, { input: boolean; system: boolean }>;
}

/** A login that goes on with the next host. */
export interface ResumeGrant {
  deviceId: string;
  /** base64url */
  token: string;
  origin: Origin;
  /** The session belongs to the unattended password that is valid now, so the device may still become trusted. */
  current: boolean;
  /** That password, when it is not the first one. */
  by?: string | undefined;
  /** Null when the giving host knows nothing better than the receiving one. */
  permissions: Permissions | null;
  /** When that connection began: a limit goes on from there. */
  since?: number | undefined;
}

const MAX_GRANTS = 50;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SECRET = /^[A-Za-z0-9_-]{4,64}$/;
const DEVICE = /^[A-Za-z0-9_-]{8,128}$/;
const ORIGINS: readonly unknown[] = ['one-time', 'unattended', 'persistent', 'prompt'] satisfies Origin[];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

function json(blob: string): unknown {
  try {
    return JSON.parse(blob);
  } catch {
    return null;
  }
}

/** '' when nobody could sign in with it, so that there is no sign-in host at all. */
export const packStore = (s: SignInStore): string => (s.identity.hostId && (s.unattended || s.others?.length || s.trusted.length > 0) ? JSON.stringify(s) : '');

export function parseStore(blob: string): SignInStore | null {
  const o = json(blob);
  if (!isObj(o) || !isObj(o.identity)) return null;
  const { mode, server, serverKey, identity: { hostId, hostSecret }, salt, unattended, wake } = o;
  if (mode !== 'lan' && mode !== 'internet') return null;
  if (mode === 'internet' && (typeof server !== 'string' || normalizeServer(server) !== server)) return null;
  if (!text(hostId, 9) || !/^[1-9]\d{8}$/.test(hostId) || !text(hostSecret, 43) || !TOKEN.test(hostSecret)) return null;
  if (!text(salt, 64) || !/^[A-Za-z0-9_-]{22,64}$/.test(salt)) return null;
  const twoFactor = o.twoFactor ? parseTwoFactor(JSON.stringify(o.twoFactor)) : null;
  // Unreadable must never look like switched off.
  const locked = Boolean(o.twoFactor) && !twoFactor;
  const net = isObj(wake) && text(wake.net, 64) && text(wake.proof, 64) && Array.isArray(wake.macs) && wake.macs.length <= 4 && wake.macs.every((m) => text(m, 17));
  const plan = parseHostPlan(o.plan);
  const special = isObj(o.special)
    ? Object.fromEntries(Object.entries(o.special).slice(0, MAX_GRANTS).filter(([id]) => DEVICE.test(id)).map(([id, v]) => [id, { input: isObj(v) && v.input === true, system: isObj(v) && v.system === true }]))
    : null;
  const others = (Array.isArray(o.others) && !locked ? o.others : []).slice(0, MAX_GRANTS).flatMap((v: unknown) =>
    isObj(v) && text(v.id, 64) && SECRET.test(v.id) && text(v.key, 43) && TOKEN.test(v.key) ? [{ id: v.id, key: v.key, input: v.input === true, system: v.system === true }] : []);
  return {
    mode, server: mode === 'internet' ? (server as string) : '', serverKey: text(serverKey, 128) && serverKey ? serverKey : null,
    identity: { hostId, hostSecret }, salt, wake: net ? (wake as unknown as WakeRecord) : null,
    unattended: !locked && text(unattended, 43) && TOKEN.test(unattended) ? unattended : null, twoFactor,
    trusted: (Array.isArray(o.trusted) ? o.trusted : []).slice(0, MAX_GRANTS).filter((d): d is TrustedDevice =>
      isObj(d) && text(d.deviceId, 128) && text(d.name, 64) && text(d.token, 43) && TOKEN.test(d.token) &&
      typeof d.createdAt === 'number' && typeof d.lastUsedAt === 'number'),
    ...(others.length > 0 ? { others } : {}), allowMany: o.allowMany !== false, input: o.input === true, system: o.system === true,
    ...(special ? { special } : {}), ...(plan ? { plan } : {}), ...(text(o.presence, 43) && TOKEN.test(o.presence) ? { presence: o.presence } : {}),
  };
}

/** A recovery code that was used at the sign-in screen is gone here as well. Null when nothing changes. */
export function mergeRecovery(ours: TwoFactorSecret | null, theirs: TwoFactorSecret | null): TwoFactorSecret | null {
  if (!ours || !theirs || ours.secret !== theirs.secret) return null;
  const recovery = ours.recovery.filter((c) => theirs.recovery.includes(c));
  return recovery.length < ours.recovery.length ? { ...ours, recovery } : null;
}

export const packGrants = (grants: readonly ResumeGrant[]): string => JSON.stringify({ resume: grants.slice(0, MAX_GRANTS) });

export function parseGrants(blob: string): ResumeGrant[] {
  const o = json(blob);
  if (!isObj(o) || !Array.isArray(o.resume)) return [];
  return o.resume.slice(0, MAX_GRANTS).flatMap((g: unknown): ResumeGrant[] => {
    if (!isObj(g) || !text(g.deviceId, 128) || !DEVICE.test(g.deviceId) || !text(g.token, 43) || !TOKEN.test(g.token) || !ORIGINS.includes(g.origin)) return [];
    const p = isObj(g.permissions) ? g.permissions : null;
    return [{
      deviceId: g.deviceId, token: g.token, origin: g.origin as Origin, current: g.current === true, ...(text(g.by, 64) && SECRET.test(g.by) ? { by: g.by } : {}),
      // What is missing was not granted.
      permissions: p && (Object.fromEntries(PERMISSION_KEYS.map((k) => [k, p[k] === true])) as Permissions),
      ...(typeof g.since === 'number' && Number.isSafeInteger(g.since) && g.since > 0 ? { since: g.since } : {}),
    }];
  });
}
