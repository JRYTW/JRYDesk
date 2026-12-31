import {
  MAX_CHAT_CHARS,
  MAX_CLIPBOARD_CHARS, MAX_WALLPAPER_CHARS,
  MAX_DRAW_NUMBERS,
  MAX_OFFER_ITEMS,
  MAX_TEXT_CHARS,
  NAV_KEYS,
  TOUCH_PHASES,
  type ControlFromClient,
  type ControlFromHost,
  type DisplayInfo,
  type FileEntry,
  type FileFromClient,
  type FileFromHost,
  type InputMessage,
  type Offer,
  type OfferItem,
  type Person,
  type TreeEntry,
  type LanInfo,
  type WakeInfo,
} from './channels.ts';
import { BASE_PERMISSION_KEYS, FEATURES, PERMISSION_KEYS, type Feature, type IceCandidate, type PeerFromClient, type PeerFromHost, type Permissions } from './peer.ts';
import { BADGE, parseHostPlan } from './account.ts';
import { JOIN_CODE, MAX_SESSION_NOTES, SESSION_LEVELS, type FromServer, type IceServer, type SessionEndReason, type SessionNote, type ToServer, type WakeRecord } from './signaling.ts';

/**
 * Each parse* function accepts a JSON string or an already-parsed value and returns a fresh,
 * fully checked message, or null. They never throw.
 */

type Obj = Record<string, unknown>;

function toObj(input: unknown): Obj | null {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null;
}

const str = (v: unknown, max: number, min = 0): v is string =>
  typeof v === 'string' && v.length <= max && v.length >= min;
const num = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const int = (v: unknown, min: number, max: number): v is number => num(v, min, max) && Number.isInteger(v);
const bool = (v: unknown): v is boolean => typeof v === 'boolean';
const oneOf = <T extends string>(v: unknown, list: readonly T[]): v is T => list.includes(v as T);
const b64 = (v: unknown, min: number, max: number): v is string => str(v, max, min) && /^[A-Za-z0-9_-]+$/.test(v);
/** '' or a JPEG, whatever else somebody may want to have decoded. */
export const isWallpaper = (v: unknown): v is string => v === '' || (str(v, MAX_WALLPAPER_CHARS, 100) && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(v));
const hostId = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{8}$/.test(v);
const macOrEmpty = (v: unknown): v is string => v === '' || b64(v, 43, 43);
const u32 = (v: unknown): v is number => int(v, 0, 0xffffffff);
const code = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9]{1,24}$/.test(v);

const END_REASONS: readonly SessionEndReason[] = [
  'client-left', 'host-left', 'closed-by-host', 'auth-failed', 'busy', 'replaced', 'timeout', 'error',
];
const METHODS = ['password', 'token', 'prompt'] as const;
const QUALITY = ['auto', 'smooth', 'balanced', 'sharp'] as const;
const FILE_ERRORS = ['denied', 'not-found', 'exists', 'too-large', 'io', 'busy', 'cancelled'] as const;
const MAX_PATH = 4096;
const MAX_SDP = 100_000;

function permissions(v: unknown): Permissions | null {
  const o = toObj(v);
  if (!o || !BASE_PERMISSION_KEYS.every((k) => bool(o[k]))) return null;
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, o[k] === true])) as Permissions;
}

/** Names of a newer version are dropped, not refused. */
const features = (v: unknown): Feature[] =>
  Array.isArray(v) ? FEATURES.filter((f) => v.slice(0, 64).includes(f)) : [];

const token = (v: unknown): v is string => b64(v, 8, 64);
const macAddress = (v: unknown): string | null => (typeof v === 'string' && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(v) ? v : null);
const ipv4 = (v: unknown): string | null =>
  typeof v === 'string' && /^(\d{1,3}\.){3}\d{1,3}$/.test(v) && v.split('.').every((n) => Number(n) < 256) ? v : null;

/** Path below a folder. Nothing in it may lead out of that folder or name a device or stream. */
export function isRelativePath(v: unknown): v is string {
  return str(v, 2048, 1) && v.split('/').every((p) => p !== '' && p !== '.' && p !== '..' && !/[\\:\u0000-\u001f]/.test(p));
}

function wakeRecord(v: unknown): WakeRecord | null {
  const o = toObj(v);
  const macs = o && list(o.macs, 4, macAddress);
  return o && macs && macs.length > 0 && b64(o.net, 43, 43) && b64(o.proof, 43, 43) ? { macs, net: o.net, proof: o.proof } : null;
}

/** Also for wake details that a client stored. */
export function parseWakeInfo(v: unknown): WakeInfo | null {
  const o = toObj(v);
  const macs = o && list(o.macs, 4, macAddress);
  const broadcasts = o && list(o.broadcasts, 8, ipv4);
  return o && macs && macs.length > 0 && broadcasts && b64(o.key, 43, 43) ? { macs, broadcasts, key: o.key } : null;
}

export function parseLanInfo(v: unknown): LanInfo | null {
  const o = toObj(v);
  const addresses = o && list(o.addresses, 4, ipv4);
  return o && addresses && int(o.port, 1, 65_535) && b64(o.key, 43, 43) ? { addresses, port: o.port, key: o.key } : null;
}

function iceServers(v: unknown): IceServer[] | null {
  if (!Array.isArray(v) || v.length > 16) return null;
  const out: IceServer[] = [];
  for (const item of v) {
    const o = toObj(item);
    if (!o || !Array.isArray(o.urls) || o.urls.length > 8 || !o.urls.every((u) => str(u, 512) && /^(stun|turn)s?:/.test(u))) return null;
    const s: IceServer = { urls: [...(o.urls as string[])] };
    if (str(o.username, 512)) s.username = o.username;
    if (str(o.credential, 512)) s.credential = o.credential;
    out.push(s);
  }
  return out;
}

function candidate(v: unknown): IceCandidate | null | undefined {
  if (v === null) return null;
  const o = toObj(v);
  if (!o || !str(o.candidate, 2048)) return undefined;
  const mid = o.sdpMid ?? null;
  const idx = o.sdpMLineIndex ?? null;
  if (mid !== null && !str(mid, 64)) return undefined;
  if (idx !== null && !int(idx, 0, 64)) return undefined;
  return { candidate: o.candidate, sdpMid: mid, sdpMLineIndex: idx };
}

function list<T>(v: unknown, max: number, item: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: T[] = [];
  for (const x of v) {
    const y = item(x);
    if (y === null) return null;
    out.push(y);
  }
  return out;
}

const display = (v: unknown): DisplayInfo | null => {
  const o = toObj(v);
  return o && str(o.id, 64, 1) && str(o.name, 128) && int(o.width, 1, 65535) && int(o.height, 1, 65535) && bool(o.primary)
    ? { id: o.id, name: o.name, width: o.width, height: o.height, primary: o.primary }
    : null;
};

const fileEntry = (v: unknown): FileEntry | null => {
  const o = toObj(v);
  return o && str(o.name, 1024, 1) && str(o.path, MAX_PATH, 1) && oneOf(o.kind, ['file', 'dir', 'drive'] as const) &&
    num(o.size, 0, Number.MAX_SAFE_INTEGER) && num(o.modified, 0, Number.MAX_SAFE_INTEGER)
    ? { name: o.name, path: o.path, kind: o.kind, size: o.size, modified: o.modified }
    : null;
};

const offerItem = (v: unknown): OfferItem | null => {
  const o = toObj(v);
  return o && isRelativePath(o.rel) && int(o.size, 0, Number.MAX_SAFE_INTEGER) && bool(o.dir) ? { rel: o.rel, size: o.size, dir: o.dir } : null;
};

function offer(v: unknown): Offer | null {
  const o = toObj(v);
  const items = o && list(o.items, MAX_OFFER_ITEMS, offerItem);
  return o && items && items.length > 0 && token(o.id) && oneOf(o.kind, ['image', 'files', 'print'] as const) &&
    str(o.name, 1024, 1) && int(o.size, 0, Number.MAX_SAFE_INTEGER)
    ? { id: o.id, kind: o.kind, name: o.name, size: o.size, items }
    : null;
}

const person = (v: unknown): Person | null => {
  const o = toObj(v);
  return o && str(o.id, 64, 1) && str(o.name, 64) && bool(o.input) && bool(o.recording)
    ? { id: o.id, name: o.name, input: o.input, recording: o.recording }
    : null;
};

const treeEntry = (v: unknown): TreeEntry | null => {
  const o = toObj(v);
  return o && isRelativePath(o.rel) && str(o.path, MAX_PATH, 1) && int(o.size, 0, Number.MAX_SAFE_INTEGER) && bool(o.dir)
    ? { rel: o.rel, path: o.path, size: o.size, dir: o.dir }
    : null;
};

const sessionNote = (v: unknown): SessionNote | null => {
  const o = toObj(v);
  return o && str(o.id, 64, 1) && str(o.name, 64) && int(o.since, 0, Number.MAX_SAFE_INTEGER) && oneOf(o.level, SESSION_LEVELS)
    ? { id: o.id, name: o.name, since: o.since, level: o.level, ...(o.lan === true ? { lan: true } : {}) } : null;
};

export function parseToServer(input: unknown): ToServer | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'host:register': {
      if (!int(o.v, 0, 1e6) || !b64(o.hostSecret, 43, 43) || !str(o.name, 64)) return null;
      if (o.hostId !== undefined && !hostId(o.hostId)) return null;
      if (o.serverKey !== undefined && !str(o.serverKey, 128, 1)) return null;
      const wake = o.wake === undefined ? null : wakeRecord(o.wake);
      if (o.wake !== undefined && !wake) return null;
      if (o.pass !== undefined && o.pass !== '' && !b64(o.pass, 43, 43)) return null;
      if (o.presence !== undefined && !b64(o.presence, 43, 43)) return null;
      if (o.app !== undefined && !(str(o.app, 20) && /^\d{1,5}(\.\d{1,5}){2}$/.test(o.app))) return null;
      return {
        t: o.t, v: o.v, hostSecret: o.hostSecret, name: o.name,
        ...(hostId(o.hostId) ? { hostId: o.hostId } : {}),
        ...(str(o.serverKey, 128, 1) ? { serverKey: o.serverKey } : {}),
        ...(wake ? { wake } : {}),
        ...(typeof o.pass === 'string' ? { pass: o.pass } : {}),
        ...(typeof o.presence === 'string' ? { presence: o.presence } : {}),
        ...(typeof o.app === 'string' ? { app: o.app } : {}),
        ...(o.pulse === true ? { pulse: true } : {}),
      };
    }
    case 'host:invite':
      return { t: o.t };
    case 'host:sessions': {
      const sessions = list(o.sessions, MAX_SESSION_NOTES, sessionNote);
      return sessions && { t: o.t, sessions };
    }
    case 'client:connect':
      if (o.pass !== undefined && !b64(o.pass, 43, 43)) return null;
      return int(o.v, 0, 1e6) && hostId(o.hostId) ? { t: o.t, v: o.v, hostId: o.hostId, ...(o.pass !== undefined ? { pass: o.pass } : {}) } : null;
    case 'client:prove':
      return int(o.v, 0, 1e6) && hostId(o.hostId) && b64(o.nonce, 22, 64) ? { t: o.t, v: o.v, hostId: o.hostId, nonce: o.nonce } : null;
    case 'client:wake':
      if (o.pass !== undefined && !b64(o.pass, 43, 43)) return null;
      return int(o.v, 0, 1e6) && hostId(o.hostId) && b64(o.key, 43, 43) ? { t: o.t, v: o.v, hostId: o.hostId, key: o.key, ...(o.pass !== undefined ? { pass: o.pass } : {}) } : null;
    case 'relay':
      return str(o.sessionId, 64, 1) && o.data !== undefined ? { t: o.t, sessionId: o.sessionId, data: o.data } : null;
    case 'session:end':
      return str(o.sessionId, 64, 1) && oneOf(o.reason, END_REASONS) ? { t: o.t, sessionId: o.sessionId, reason: o.reason } : null;
    default:
      return null;
  }
}

export function parseFromServer(input: unknown): FromServer | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'host:registered': {
      const ice = iceServers(o.iceServers);
      const plan = o.plan === undefined ? null : parseHostPlan(o.plan);
      return hostId(o.hostId) && ice ? { t: o.t, hostId: o.hostId, iceServers: ice, ...(plan ? { plan } : {}), ...(o.watch === true ? { watch: true } : {}), ...(o.pulse === true ? { pulse: true } : {}) } : null;
    }
    case 'pulse':
      return { t: o.t };
    case 'session:stop':
      return str(o.sessionId, 64, 1) ? { t: o.t, sessionId: o.sessionId } : null;
    case 'session:level':
      return str(o.sessionId, 64, 1) && oneOf(o.level, SESSION_LEVELS) ? { t: o.t, sessionId: o.sessionId, level: o.level } : null;
    case 'host:plan': {
      const plan = parseHostPlan(o.plan);
      return plan ? { t: o.t, plan } : null;
    }
    case 'host:invited':
      return typeof o.code === 'string' && JOIN_CODE.test(o.code) && int(o.expiresInMs, 1, 86_400_000) ? { t: o.t, code: o.code, expiresInMs: o.expiresInMs } : null;
    case 'client:proof':
      return b64(o.mac, 43, 43) ? { t: o.t, mac: o.mac } : null;
    case 'client:woken':
      return int(o.helpers, 0, 1000) ? { t: o.t, helpers: o.helpers } : null;
    case 'host:wake': {
      const macs = list(o.macs, 4, macAddress);
      return macs && macs.length > 0 ? { t: o.t, macs } : null;
    }
    case 'client:connected': {
      const ice = iceServers(o.iceServers);
      return str(o.sessionId, 64, 1) && ice ? { t: o.t, sessionId: o.sessionId, iceServers: ice } : null;
    }
    case 'session:new': {
      const ice = iceServers(o.iceServers);
      return str(o.sessionId, 64, 1) && str(o.ip, 64) && ice ? { t: o.t, sessionId: o.sessionId, ip: o.ip, iceServers: ice } : null;
    }
    case 'relay':
    case 'session:end':
      return parseToServer(o) as FromServer | null;
    case 'error':
      return oneOf(o.code, ['bad-version', 'bad-message', 'bad-secret', 'host-offline', 'host-busy', 'rate-limited', 'server-key', 'no-helper', 'blocked'] as const)
        ? { t: o.t, code: o.code, ...(str(o.message, 512) ? { message: o.message } : {}) }
        : null;
    default:
      return null;
  }
}

export function parsePeerFromClient(input: unknown): PeerFromClient | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'hello':
      return b64(o.clientNonce, 22, 64) && str(o.clientName, 64) && b64(o.deviceId, 16, 64)
        ? { t: o.t, clientNonce: o.clientNonce, clientName: o.clientName, deviceId: o.deviceId, ...(Array.isArray(o.features) ? { features: features(o.features) } : {}) }
        : null;
    case 'code':
      return b64(o.mac, 43, 43) ? { t: o.t, mac: o.mac } : null;
    case 'auth':
      return oneOf(o.method, METHODS) && macOrEmpty(o.mac) ? { t: o.t, method: o.method, mac: o.mac } : null;
    case 'sdp':
      return o.type === 'answer' && str(o.sdp, MAX_SDP, 1) && macOrEmpty(o.mac) ? { t: o.t, type: o.type, sdp: o.sdp, mac: o.mac } : null;
    case 'ice': {
      const c = candidate(o.candidate);
      return c === undefined ? null : { t: o.t, candidate: c };
    }
    default:
      return null;
  }
}

export function parsePeerFromHost(input: unknown): PeerFromHost | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'challenge': {
      const methods = list(o.methods, 3, (m) => (oneOf(m, METHODS) ? m : null));
      // The iteration cap stops a hostile server from freezing the phone; the floor stops a weak-KDF downgrade.
      return b64(o.hostNonce, 22, 64) && b64(o.salt, 22, 64) && int(o.iterations, 50_000, 1_000_000) && str(o.hostName, 64) && methods
        ? { t: o.t, hostNonce: o.hostNonce, salt: o.salt, iterations: o.iterations, hostName: o.hostName, methods }
        : null;
    }
    case 'auth-pending':
      return { t: o.t };
    case 'auth-code':
      return b64(o.mac, 43, 43) && bool(o.retry) ? { t: o.t, mac: o.mac, retry: o.retry } : null;
    case 'auth-ok': {
      const p = permissions(o.permissions);
      const ice = o.iceServers === undefined ? undefined : iceServers(o.iceServers);
      return macOrEmpty(o.mac) && p && ice !== null ? { t: o.t, mac: o.mac, permissions: p, ...(ice ? { iceServers: ice } : {}) } : null;
    }
    case 'auth-fail':
      return oneOf(o.reason, ['wrong-credentials', 'locked', 'denied', 'busy', 'method-disabled', 'timeout'] as const)
        ? { t: o.t, reason: o.reason, ...(num(o.retryAfterMs, 0, 86_400_000) ? { retryAfterMs: o.retryAfterMs } : {}) }
        : null;
    case 'sdp':
      return o.type === 'offer' && str(o.sdp, MAX_SDP, 1) && macOrEmpty(o.mac) ? { t: o.t, type: o.type, sdp: o.sdp, mac: o.mac } : null;
    case 'ice': {
      const c = candidate(o.candidate);
      return c === undefined ? null : { t: o.t, candidate: c };
    }
    default:
      return null;
  }
}

export function parseInput(input: unknown): InputMessage | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'move':
      return num(o.x, 0, 1) && num(o.y, 0, 1) ? { t: o.t, x: o.x, y: o.y } : null;
    case 'rel':
      return num(o.dx, -10_000, 10_000) && num(o.dy, -10_000, 10_000) ? { t: o.t, dx: o.dx, dy: o.dy, ...(o.raw === true ? { raw: true } : {}) } : null;
    case 'btn': {
      if (!oneOf(o.b, ['left', 'right', 'middle'] as const) || !bool(o.down)) return null;
      if (o.x === undefined && o.y === undefined) return { t: o.t, b: o.b, down: o.down };
      return num(o.x, 0, 1) && num(o.y, 0, 1) ? { t: o.t, b: o.b, down: o.down, x: o.x, y: o.y } : null;
    }
    case 'wheel':
      return num(o.dx, -12_000, 12_000) && num(o.dy, -12_000, 12_000) ? { t: o.t, dx: o.dx, dy: o.dy } : null;
    case 'key':
      return code(o.code) && bool(o.down) ? { t: o.t, code: o.code, down: o.down } : null;
    case 'text':
      return str(o.s, MAX_TEXT_CHARS, 1) ? { t: o.t, s: o.s } : null;
    case 'combo': {
      const codes = list(o.codes, 6, (c) => (code(c) ? c : null));
      return codes && codes.length > 0 ? { t: o.t, codes } : null;
    }
    case 'touch':
      return int(o.id, 0, 9) && oneOf(o.p, TOUCH_PHASES) && num(o.x, 0, 1) && num(o.y, 0, 1) ? { t: o.t, id: o.id, p: o.p, x: o.x, y: o.y } : null;
    case 'release':
      return { t: o.t };
    default:
      return null;
  }
}

export function parseControlFromClient(input: unknown): ControlFromClient | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'set-display':
      return str(o.id, 64, 1) ? { t: o.t, id: o.id } : null;
    case 'set-quality':
      return oneOf(o.quality, QUALITY) ? { t: o.t, quality: o.quality } : null;
    case 'behind':
      return num(o.fps, 0, 1000) ? { t: o.t, fps: o.fps } : null;
    case 'set-audio':
      return bool(o.enabled) ? { t: o.t, enabled: o.enabled } : null;
    case 'clipboard':
      return str(o.text, MAX_CLIPBOARD_CHARS) ? { t: o.t, text: o.text } : null;
    case 'chat':
      return str(o.text, MAX_CHAT_CHARS, 1) && num(o.at, 0, Number.MAX_SAFE_INTEGER) ? { t: o.t, text: o.text, at: o.at } : null;
    case 'nav':
      return oneOf(o.key, NAV_KEYS) ? { t: o.t, key: o.key } : null;
    case 'system':
      return oneOf(o.action, ['lock', 'sleep', 'restart', 'shutdown', 'sas'] as const) ? { t: o.t, action: o.action } : null;
    case 'privacy':
    case 'recording':
      return bool(o.on) ? { t: o.t, on: o.on } : null;
    case 'draw': {
      const points = list(o.points, MAX_DRAW_NUMBERS, (n) => (num(n, 0, 1) ? n : null));
      return points && points.length % 2 === 0 && u32(o.id) && typeof o.color === 'string' && /^#[0-9a-f]{6}$/.test(o.color) &&
        num(o.width, 0.0005, 0.1) && bool(o.end)
        ? { t: o.t, id: o.id, color: o.color, width: o.width, points, end: o.end }
        : null;
    }
    case 'clip-set':
      return token(o.id) && oneOf(o.kind, ['image', 'files'] as const) ? { t: o.t, id: o.id, kind: o.kind } : null;
    case 'ping':
      return num(o.id, 0, Number.MAX_SAFE_INTEGER) ? { t: o.t, id: o.id } : null;
    case 'badge':
      return typeof o.badge === 'string' && BADGE.test(o.badge) ? { t: o.t, badge: o.badge } : null;
    case 'trust':
    case 'draw-undo':
    case 'draw-clear':
    case 'bye':
      return { t: o.t };
    default:
      return null;
  }
}

export function parseControlFromHost(input: unknown): ControlFromHost | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'welcome': {
      const p = permissions(o.permissions);
      const d = list(o.displays, 32, display);
      return p && d && str(o.hostName, 64) && str(o.activeDisplayId, 64) && oneOf(o.quality, QUALITY)
        ? { t: o.t, hostName: o.hostName, permissions: p, displays: d, activeDisplayId: o.activeDisplayId, quality: o.quality, ...(Array.isArray(o.features) ? { features: features(o.features) } : {}) }
        : null;
    }
    case 'people': {
      const people = list(o.people, 32, person);
      return people && str(o.you, 64, 1) ? { t: o.t, you: o.you, people } : null;
    }
    case 'desk':
      return oneOf(o.where, ['user', 'lock', 'login', 'secure'] as const) && bool(o.service) ? { t: o.t, where: o.where, service: o.service } : null;
    case 'privacy':
      return bool(o.on) ? { t: o.t, on: o.on } : null;
    case 'offer': {
      const x = offer(o.offer);
      return x ? { t: o.t, offer: x } : null;
    }
    case 'offer-gone':
      return token(o.id) ? { t: o.t, id: o.id } : null;
    case 'clip-done':
      return token(o.id) && bool(o.ok) ? { t: o.t, id: o.id, ok: o.ok } : null;
    case 'wake': {
      const wake = parseWakeInfo(o.wake);
      return wake ? { t: o.t, wake } : null;
    }
    case 'lan': {
      const lan = parseLanInfo(o.lan);
      return lan ? { t: o.t, lan } : null;
    }
    case 'presence':
      return b64(o.key, 43, 43) ? { t: o.t, key: o.key } : null;
    case 'limit':
      return o.leftMs === null || int(o.leftMs, 0, 86_400_000) ? { t: o.t, leftMs: o.leftMs } : null;
    case 'wallpaper':
      return isWallpaper(o.image) ? { t: o.t, image: o.image } : null;
    case 'displays': {
      const d = list(o.displays, 32, display);
      return d && str(o.activeDisplayId, 64) ? { t: o.t, displays: d, activeDisplayId: o.activeDisplayId } : null;
    }
    case 'permissions': {
      const p = permissions(o.permissions);
      return p ? { t: o.t, permissions: p } : null;
    }
    case 'quality':
      return oneOf(o.quality, QUALITY) ? { t: o.t, quality: o.quality } : null;
    case 'cursor':
      return num(o.x, 0, 1) && num(o.y, 0, 1) && bool(o.inside) ? { t: o.t, x: o.x, y: o.y, inside: o.inside } : null;
    case 'clipboard':
      return str(o.text, MAX_CLIPBOARD_CHARS) ? { t: o.t, text: o.text } : null;
    case 'chat':
      return str(o.text, MAX_CHAT_CHARS, 1) && num(o.at, 0, Number.MAX_SAFE_INTEGER) ? { t: o.t, text: o.text, at: o.at } : null;
    case 'token':
      return b64(o.token, 43, 43) && bool(o.persistent) && (o.expiresAt === null || num(o.expiresAt, 0, Number.MAX_SAFE_INTEGER))
        ? { t: o.t, token: o.token, expiresAt: o.expiresAt, persistent: o.persistent }
        : null;
    case 'pong':
      return num(o.id, 0, Number.MAX_SAFE_INTEGER) ? { t: o.t, id: o.id } : null;
    case 'notice':
      return oneOf(o.code, ['permission-denied', 'action-failed'] as const)
        ? { t: o.t, code: o.code, ...(str(o.detail, 256) ? { detail: o.detail } : {}) }
        : null;
    case 'bye':
      return oneOf(o.reason, ['closed-by-host', 'replaced', 'host-quit', 'handoff', 'time-limit', 'guest-limit'] as const) ? { t: o.t, reason: o.reason } : null;
    default:
      return null;
  }
}

export function parseFileFromClient(input: unknown): FileFromClient | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'list':
      return u32(o.req) && str(o.path, MAX_PATH) ? { t: o.t, req: o.req, path: o.path } : null;
    case 'tree':
      return u32(o.req) && str(o.path, MAX_PATH, 1) ? { t: o.t, req: o.req, path: o.path } : null;
    case 'mkdir':
      if (!u32(o.req) || !isRelativePath(o.rel) || !token(o.batch) || (o.dir !== undefined && !str(o.dir, MAX_PATH, 1))) return null;
      if (o.clip !== undefined && !token(o.clip)) return null;
      return {
        t: o.t, req: o.req, rel: o.rel, batch: o.batch,
        ...(typeof o.dir === 'string' ? { dir: o.dir } : {}), ...(typeof o.clip === 'string' ? { clip: o.clip } : {}),
      };
    case 'download': {
      const from = o.offer === undefined ? null : toObj(o.offer);
      if (!u32(o.id) || !str(o.path, MAX_PATH, from ? 0 : 1)) return null;
      if (o.offer !== undefined && !(from && token(from.id) && int(from.index, 0, MAX_OFFER_ITEMS - 1))) return null;
      if (o.offset !== undefined && !int(o.offset, 0, Number.MAX_SAFE_INTEGER)) return null;
      if (o.stamp !== undefined && !str(o.stamp, 64, 1)) return null;
      return {
        t: o.t, id: o.id, path: o.path,
        ...(typeof o.offset === 'number' ? { offset: o.offset } : {}), ...(typeof o.stamp === 'string' ? { stamp: o.stamp } : {}),
        ...(from ? { offer: { id: from.id as string, index: from.index as number } } : {}),
      };
    }
    case 'upload':
      if (!u32(o.id) || !str(o.name, 1024, 1) || !int(o.size, 0, Number.MAX_SAFE_INTEGER)) return null;
      if (o.dir !== undefined && !str(o.dir, MAX_PATH, 1)) return null;
      if (o.rel !== undefined && !isRelativePath(o.rel)) return null;
      if ([o.batch, o.key, o.clip].some((x) => x !== undefined && !token(x))) return null;
      return {
        t: o.t, id: o.id, name: o.name, size: o.size,
        ...(typeof o.dir === 'string' ? { dir: o.dir } : {}), ...(typeof o.rel === 'string' ? { rel: o.rel } : {}),
        ...(typeof o.batch === 'string' ? { batch: o.batch } : {}), ...(typeof o.key === 'string' ? { key: o.key } : {}),
        ...(typeof o.clip === 'string' ? { clip: o.clip } : {}),
      };
    case 'upload-end':
    case 'file-cancel':
      return u32(o.id) ? { t: o.t, id: o.id } : null;
    default:
      return null;
  }
}

export function parseFileFromHost(input: unknown): FileFromHost | null {
  const o = toObj(input);
  switch (o?.t) {
    case 'listing': {
      const entries = list(o.entries, 5000, fileEntry);
      return u32(o.req) && str(o.path, MAX_PATH) && (o.parent === null || str(o.parent, MAX_PATH)) && entries && bool(o.truncated)
        ? { t: o.t, req: o.req, path: o.path, parent: o.parent, entries, truncated: o.truncated }
        : null;
    }
    case 'list-error':
      return u32(o.req) && oneOf(o.code, FILE_ERRORS) ? { t: o.t, req: o.req, code: o.code } : null;
    case 'made':
      return u32(o.req) ? { t: o.t, req: o.req } : null;
    case 'tree': {
      const entries = list(o.entries, 5000, treeEntry);
      return u32(o.req) && entries && bool(o.last) && int(o.skipped, 0, Number.MAX_SAFE_INTEGER)
        ? { t: o.t, req: o.req, entries, last: o.last, skipped: o.skipped }
        : null;
    }
    case 'file-start':
      return u32(o.id) && str(o.name, 1024, 1) && int(o.size, 0, Number.MAX_SAFE_INTEGER)
        ? {
            t: o.t, id: o.id, name: o.name, size: o.size,
            ...(int(o.offset, 0, o.size) ? { offset: o.offset } : {}), ...(str(o.stamp, 64, 1) ? { stamp: o.stamp } : {}),
          }
        : null;
    case 'upload-ready':
      return u32(o.id) ? { t: o.t, id: o.id, ...(int(o.offset, 0, Number.MAX_SAFE_INTEGER) ? { offset: o.offset } : {}) } : null;
    case 'upload-done':
      return u32(o.id) && str(o.path, MAX_PATH, 1) ? { t: o.t, id: o.id, path: o.path } : null;
    case 'file-error':
      return u32(o.id) && oneOf(o.code, FILE_ERRORS) ? { t: o.t, id: o.id, code: o.code } : null;
    case 'file-end':
    case 'file-cancel':
      return u32(o.id) ? { t: o.t, id: o.id } : null;
    default:
      return null;
  }
}
