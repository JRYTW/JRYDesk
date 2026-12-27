import { t } from '@jrydesk/i18n';
import { PERMISSION_KEYS, type PermissionKey, type Permissions, type SessionLevel } from '@jrydesk/protocol';

/** A named set of permissions that is given to whoever connects. */
export interface Role {
  id: string;
  name: string;
  permissions: Permissions;
}

/** The ways in; each one leads to a role. A trusted device may have one of its own. */
export type Entry = 'oneTime' | 'prompt' | 'unattended';
export const ENTRIES: readonly Entry[] = ['oneTime', 'prompt', 'unattended'];

/** These three always exist. */
export const FULL = 'full';
export const STANDARD = 'standard';
export const VIEW = 'view';
export const MAX_ROLES = 10;
export const MAX_ROLE_NAME = 20;

const only = (...on: PermissionKey[]): Permissions => Object.fromEntries(PERMISSION_KEYS.map((k) => [k, on.includes(k)])) as Permissions;
export const NOTHING: Permissions = only();

/** The tunnel opens the whole network of this PC, so nobody gets it unless the user says so. */
export const builtInRoles = (): Role[] => [
  { id: FULL, name: '完整控制', permissions: only(...PERMISSION_KEYS.filter((k) => k !== 'tunnel')) },
  { id: STANDARD, name: '一般操作', permissions: only('input', 'clipboard', 'files', 'audio', 'draw') },
  { id: VIEW, name: '只能觀看', permissions: only('audio') },
];

/** The most that the owner of a server leaves to a connection. */
export const levelOf = (level: SessionLevel): Permissions => (level === FULL ? only(...PERMISSION_KEYS) : builtInRoles().find((r) => r.id === level)?.permissions ?? NOTHING);

/** As people see it: the names of the built-in ones follow the language. */
export function shownRole(r: Role): Role {
  const name = r.id === FULL ? t('完整控制') : r.id === STANDARD ? t('一般操作') : r.id === VIEW ? t('只能觀看') : r.name;
  return { ...r, name };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const cleanRoleName = (v: unknown): string =>
  typeof v === 'string' ? [...v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()].slice(0, MAX_ROLE_NAME).join('') : '';

/**
 * Reads what is on disk. `before` are the permissions that a version without roles gave to everyone: they become those of
 * the full role, so that nothing changes for people who already connect. What cannot be read is not granted.
 */
export function readRoles(raw: unknown, before: Permissions | null): Role[] {
  const roles = builtInRoles();
  if (before) roles[0]!.permissions = { ...before };
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!isObj(r) || typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(r.id) || !isObj(r.permissions)) continue;
    const p = r.permissions;
    const permissions = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, p[k] === true])) as Permissions;
    const known = roles.find((x) => x.id === r.id);
    if (known) known.permissions = permissions;
    else if (roles.length < MAX_ROLES) roles.push({ id: r.id, name: cleanRoleName(r.name) || t('權限組'), permissions });
  }
  return roles;
}

/** Strangers at the door get the everyday role; whoever has a password that the user gave out gets the full one. */
export function readEntries(raw: unknown, roles: readonly Role[], before: boolean): Record<Entry, string> {
  const o = isObj(raw) ? raw : {};
  const role = (k: Entry, usual: string) => (roles.some((r) => r.id === o[k]) ? (o[k] as string) : usual);
  return { oneTime: role('oneTime', FULL), prompt: role('prompt', before ? FULL : STANDARD), unattended: role('unattended', FULL) };
}
